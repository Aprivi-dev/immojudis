"""Adresse du cabinet poursuivant masquée par un script sur Avoventes (page, noms et adresses fictifs).

L'adresse décodée part au seul registre interne de l'agent (``internal_contacts``) et n'apparaît dans aucun champ publié,
aucun point de reprise ni aucun journal.
"""

from __future__ import annotations

import json
import logging
from collections import Counter
from contextlib import nullcontext
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from src import source_checkpoint
from src.internal_contact_readings import PARTIAL_READING_KEY
from src.models import INTERNAL_CONTACTS_KEY
from src.normalize import normalize_sale
from src.sources import avoventes, avoventes_contacts
from src.sources.avoventes import parse_avoventes_detail_html
from src.sources.licitor import DECODE_ENV as LICITOR_DECODE_ENV
from src.sources.licitor import parse_licitor_detail_html
from src.storage import internal_contacts as registry
from src.storage.column_sets import UPSERT_COLUMNS
from tests import test_licitor_cloudflare_email as licitor_page

URL = "https://avoventes.fr/enchere/un-appartement-a-exempleville"
CABINET = "SELARL Exemple & Durand Avocats"
EMAIL = "contact.ventes-2@cabinet-exemple.test"
ALPHABET = "tQ7kZ.mB3xL@aR9wE_cY1nH+vU5sJ0dP-gT8fK4iW2oN6qS" + "rAbCeDhFjGlIpMuOyVzX"
REPOSITORY = Path(__file__).resolve().parents[3]


def _encode(email: str) -> str:
    """Le codage du site : chaque caractère est remplacé par celui qui occupe son rang trié dans l'alphabet mélangé."""
    return email.translate(str.maketrans("".join(sorted(ALPHABET)), ALPHABET))


def _masked(email: str, *, label: str = "Email. : ", identifier: str = "mw0a1b2c", alphabet: str = ALPHABET) -> str:
    return (
        f'<span class="text-secondary"><svg></svg></span> {label}<span id="{identifier}">[javascript protected email address]'
        '</span><script type="text/javascript">/*<![CDATA[*/eval("var a=\\"' + alphabet + '\\";'
        'var b=a.split(\\"\\").sort().join(\\"\\");var c=\\"' + _encode(email) + '\\";var d=\\"\\";'
        "for(var e=0;e<c.length;e++)d+=b.charAt(a.indexOf(c.charAt(e)));"
        'document.getElementById(\\"' + identifier + '\\").innerHTML=\\"<a href=\\\\\\"mailto:\\"+d+\\"\\\\\\">\\"+d+\\"</a>\\"")'
        "/*]]>*/</script><br>"
    )


def _block(name: str = CABINET, contact: str | None = None) -> str:
    return (
        '<div class="p-4 border"><p><img src="/logo.png" class="logo-poursuivant" alt=""></p>'
        f'<p><span class="font-bold">{name.replace("&", "&amp;")}</span></p><p>1 rue Fictive 33000 EXEMPLEVILLE</p>'
        f'<p>Tél. : <a href="tel:+33500000001">+33500000001</a><br>{_masked(EMAIL) if contact is None else contact}'
        'Site. : <a href="https://www.cabinet-exemple.test/">https://www.cabinet-exemple.test/</a></p>'
        '<a href="/cabinet/exemple-durand">Voir toutes les ventes de ce cabinet</a>'
        "<p><a href=\"javascript:void(0);\">Demande d'informations</a></p></div>"
    )


def _page(block: str | None = None, *, before: str = "", after: str = "") -> str:
    return (
        "<html><body><nav><a href='/liste-cabinets'>Liste des cabinets</a></nav><h1>Un appartement à EXEMPLEVILLE</h1>"
        "<p>Mise à prix : 50 000,00 €</p><p>Vente 16 octobre 2030 à 15h00</p><h2>À propos du bien</h2>"
        "<div>DESIGNATION Sur la commune de EXEMPLEVILLE (33000), un appartement de type 3.</div>"
        f"{before}<div><h4>Documents*</h4><p>* Pour tout autre document, veuillez vous adresser au cabinet.</p></div>"
        f"{_block() if block is None else block}{after}</body></html>"
    )


def _card() -> dict[str, Any]:
    return {
        "source_name": "avoventes",
        "source_url": URL,
        "title": "Un appartement",
        "department": "33",
        "starting_price_eur": "50 000 €",
        "sale_date": "mercredi 16 octobre 2030 à 15h00",
        "lawyer_name": CABINET,
        "status": None,
    }


def _collected(html: str, counts: Counter[str] | None = None, errors: list[str] | None = None) -> dict[str, Any]:
    sale = _card()
    client = SimpleNamespace(get=lambda url: html)
    avoventes._enrich_sale_from_detail(client, sale, errors if errors is not None else [], counts)
    return sale


def _emails(html: str) -> list[str]:
    return [contact["email"] for contact in _collected(html).get(INTERNAL_CONTACTS_KEY) or []]


def _text(value: object) -> str:
    return json.dumps(value, ensure_ascii=False, default=str)


@pytest.fixture(autouse=True)
def _decoding_enabled(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(avoventes_contacts.DECODE_ENV, "true")


def test_the_address_of_the_selling_cabinet_is_read_with_its_exact_name_and_role() -> None:
    assert _collected(_page())[INTERNAL_CONTACTS_KEY] == [
        {"email": EMAIL, "name": CABINET, "role": "lawyer", "source_name": "avoventes"}
    ]


@pytest.mark.parametrize(
    ("name", "role"),
    [
        ("SCP Exemple, Commissaires de Justice associés", "commissaire_de_justice"),
        ("SELARL Exemple, Mandataire judiciaire", "source_contact"),
    ],
)
def test_the_role_is_the_one_the_title_states(name: str, role: str) -> None:
    [contact] = parse_avoventes_detail_html(_page(_block(name)), URL, name)[INTERNAL_CONTACTS_KEY]
    assert (contact["name"], contact["role"]) == (name, role)


def test_nothing_that_leaves_the_collection_carries_the_address(caplog: pytest.LogCaptureFixture) -> None:
    errors: list[str] = []
    counts: Counter[str] = Counter()
    with caplog.at_level(logging.DEBUG):
        raw = _collected(_page(), counts, errors)
        sale = normalize_sale(raw)
        avoventes_contacts.log_contact_counts(counts)

    assert sale.internal_contacts == [
        {"email": EMAIL, "name": CABINET, "role": "lawyer", "source_name": "avoventes", "source_url": URL}
    ]
    stored = sale.to_storage_dict(exclude_none=False)
    published = {
        "vente brute": {key: value for key, value in raw.items() if key != INTERNAL_CONTACTS_KEY},
        "lawyer_contact": sale.lawyer_contact,
        "raw_payload": sale.raw_payload,
        "observations": sale.observations,
        "colonnes": {column: stored.get(column) for column in UPSERT_COLUMNS},
        "modèle": sale.model_dump(),
        "repr": repr(sale),
        "journal": caplog.text,
        "erreurs": errors,
    }
    for label, value in published.items():
        # Ni l'adresse, ni sa forme masquée, que n'importe qui pourrait décoder.
        assert EMAIL not in _text(value), label
        assert _encode(EMAIL) not in _text(value), label
    assert raw["source_blocks"]["page_text"] and INTERNAL_CONTACTS_KEY not in sale.raw_payload


def test_the_checkpoint_of_the_collection_never_holds_the_address(monkeypatch: pytest.MonkeyPatch) -> None:
    written: list[Any] = []

    class _Db:
        def transaction(self):
            return nullcontext()

        def execute(self, statement: str, params: Any = None) -> SimpleNamespace:
            written.append(params)
            return SimpleNamespace(fetchall=lambda: [])

    monkeypatch.setattr(source_checkpoint, "_context", lambda: ("postgresql://local", "run-1", {}, {}))
    monkeypatch.setattr(source_checkpoint, "_checkpoint_connect", lambda *_: nullcontext(_Db()))
    monkeypatch.setattr("src.collection_evidence.record_items", lambda *args, **kwargs: None)
    source_checkpoint._connections.clear()
    try:
        rows = source_checkpoint.CheckpointSales()
        rows.append({**_collected(_page()), "_checkpoint_signature": "signature"})
    finally:
        source_checkpoint._connections.clear()

    payloads = [param.obj for params in written for param in params or () if hasattr(param, "obj")]
    assert payloads and EMAIL not in _text(payloads)
    assert rows[0][INTERNAL_CONTACTS_KEY][0]["email"] == EMAIL


def test_the_registry_row_names_avoventes_as_its_origin() -> None:
    [row] = registry.contact_rows([normalize_sale(_collected(_page()))], {URL: "sale"}, "2026-10-14T10:00:00+00:00")
    assert (row["source_name"], row["source_url"], row["role"], row["name"]) == ("avoventes", URL, "lawyer", CABINET)
    assert row["metadata"]["observation_channel"] == registry.AVOVENTES_CHANNEL
    assert row["provenance"][0]["source_name"] == "avoventes"


@pytest.mark.parametrize(
    "address",
    [
        "contact@avoventes.fr",
        "support@www.avoventes.fr",
        "ventes@cnb.avocat.fr",
        "greffe@tj-exemple.justice.fr",
        "maitre@avocat-conseil.fr",
        "contact@ordre-avocats-exemple.test",
        "noreply@cabinet-exemple.test",
        "pas-une-adresse",
    ],
)
def test_an_address_that_is_not_the_cabinet_s_is_refused(address: str) -> None:
    counts: Counter[str] = Counter()
    raw = _collected(_page(_block(contact=_masked(address))), counts)
    assert raw[INTERNAL_CONTACTS_KEY] == [] and address not in _text(raw)
    assert +counts == Counter({"read", "refused"})


@pytest.mark.parametrize(
    ("page", "outcome"),
    [
        pytest.param(_page(""), "without_block", id="aucun bloc cabinet"),
        pytest.param(_page("", before=f"<div>Créancier : {_masked(EMAIL)}</div>"), "without_block", id="autre partie"),
        pytest.param(_page(_block(contact="")), "without_address", id="bloc sans adresse"),
        pytest.param(
            _page(_block(contact=""), before=f"<div>Occupant : {_masked(EMAIL)}</div>"), "without_address", id="tiers"
        ),
        pytest.param(_page(_block(contact=_masked(EMAIL, label="Occupant : "))), "without_address", id="autre intitulé"),
        pytest.param(_page(_block("SELARL Autre Cabinet")), "name_not_confirmed", id="cabinet non publié"),
        pytest.param(_page(after=_block("SELARL Autre Cabinet")), "name_not_confirmed", id="deux cabinets"),
        pytest.param(
            _page(_block("Maître Exemple, avocat de la partie saisie")), "name_not_confirmed", id="conseil non publié"
        ),
        pytest.param(_page(_block(contact=_masked(EMAIL, alphabet="aab"))), "refused", id="script illisible"),
    ],
)
def test_in_doubt_nothing_is_kept(page: str, outcome: str) -> None:
    counts: Counter[str] = Counter()
    raw = _collected(page, counts)
    assert not raw.get(INTERNAL_CONTACTS_KEY) and EMAIL not in _text(raw)
    assert +counts == Counter({"read", outcome})


@pytest.mark.parametrize(
    ("page", "proven"),
    [
        pytest.param(_page(_block(contact="")), True, id="bloc sans adresse"),
        pytest.param(_page(_block("SELARL Autre Cabinet")), True, id="cabinet non publié"),
        pytest.param(_page(""), False, id="aucun bloc cabinet"),
        pytest.param(_page(_block(contact=_masked(EMAIL, alphabet="aab"))), False, id="adresse illisible"),
        pytest.param(
            _page(_block(contact="<p>Email : [javascript protected email address]</p>")), False, id="script non reconnu"
        ),
    ],
)
def test_only_a_cabinet_read_in_full_proves_that_there_is_no_address(
    monkeypatch: pytest.MonkeyPatch, page: str, proven: bool
) -> None:
    assert bool(normalize_sale(_collected(page)).internal_contact_readings) is proven
    monkeypatch.setenv(avoventes_contacts.DECODE_ENV, "false")
    assert normalize_sale(_collected(page)).internal_contact_readings == []


@pytest.mark.parametrize(
    "name", ["Maître Exemple, avocat de la partie saisie", "Maître Exemple, avocat du débiteur", "SELARL Exemple, conseil du saisi"]
)
def test_the_counsel_of_another_party_is_read_as_no_address_on_both_sites(monkeypatch: pytest.MonkeyPatch, name: str) -> None:
    """Liste vide, pas clé absente : l'adresse d'une lecture plus ancienne ne sert plus."""
    monkeypatch.setenv(LICITOR_DECODE_ENV, "true")
    licitor = licitor_page._page(licitor_page._trust(name, email=EMAIL))
    for raw in (
        parse_avoventes_detail_html(_page(_block(name)), URL, name),
        parse_licitor_detail_html(licitor, licitor_page.URL),
    ):
        assert raw[INTERNAL_CONTACTS_KEY] == []


def test_an_unreadable_address_next_to_a_kept_one_proves_nothing_about_the_others() -> None:
    both = _masked(EMAIL) + _masked(EMAIL, identifier="mw1", alphabet="aab")
    sale = normalize_sale(_collected(_page(_block(contact=both))))
    assert [contact["email"] for contact in sale.internal_contacts] == [EMAIL]
    assert sale.internal_contact_readings == []
    assert PARTIAL_READING_KEY not in _text([sale.to_storage_dict(exclude_none=False), sale.internal_contacts]) + repr(sale)


def test_a_nearby_listing_never_gives_its_cabinet() -> None:
    nearby = f'<h4>Autres biens à proximité</h4><div data-link="/enchere/autre">{_block("SELARL Autre Cabinet")}</div>'
    assert _emails(_page(after=nearby)) == [EMAIL]
    assert _emails(_page(_block(contact=""), after=nearby)) == []


def test_reading_the_address_does_not_change_the_rest_of_the_listing(monkeypatch: pytest.MonkeyPatch) -> None:
    with_address = _collected(_page())
    del with_address[INTERNAL_CONTACTS_KEY]
    monkeypatch.setenv(avoventes_contacts.DECODE_ENV, "false")
    assert _collected(_page()) == with_address


@pytest.mark.parametrize("value", [None, "", "false", "0", "peut-être"])
def test_without_the_switch_no_address_is_decoded(monkeypatch: pytest.MonkeyPatch, value: str | None) -> None:
    if value is None:
        monkeypatch.delenv(avoventes_contacts.DECODE_ENV)
    else:
        monkeypatch.setenv(avoventes_contacts.DECODE_ENV, value)
    monkeypatch.setenv("LICITOR_DECODE_PROTECTED_EMAILS", "true")
    monkeypatch.setattr(avoventes_contacts, "_decode", lambda *_: pytest.fail("adresse décodée, interrupteur coupé"))
    counts: Counter[str] = Counter()
    assert INTERNAL_CONTACTS_KEY not in _collected(_page(), counts)
    assert +counts == Counter({"read", "not_decoded"})


def test_the_scheduled_workflow_decodes_unless_the_repository_variable_says_otherwise() -> None:
    workflow = (REPOSITORY / ".github/workflows/data-pipeline.yml").read_text(encoding="utf-8")
    assert "AVOVENTES_DECODE_PROTECTED_EMAILS: ${{ vars.AVOVENTES_DECODE_PROTECTED_EMAILS || 'true' }}" in workflow


def test_a_pass_reads_each_page_once_and_logs_numbers_only(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    fetched: list[str] = []
    listing = (
        f'<article data-link="{URL}"><h2>Vente aux enchères Appartement</h2><a href="{URL}">Voir la vente</a>'
        "<p>1 rue Test 33000 Bordeaux</p><p>Mise à prix : 50 000 €</p>"
        f"<p>Date de la vente : mercredi 16 octobre 2030 à 15h00</p><p>Cabinet : {CABINET.replace('&', '&amp;')}</p></article>"
    )

    class _Client:
        def __init__(self, **_: object) -> None:
            pass

        def get(self, url: str) -> str:
            fetched.append(url)
            return _page() if url == URL else listing

    monkeypatch.setattr(avoventes, "AvoventesClient", _Client)
    with caplog.at_level(logging.INFO):
        result = avoventes.scrape_avoventes_aquitaine_result()

    assert len(fetched) == 2 and fetched[1] == URL
    assert [contact["email"] for contact in result.sales[0][INTERNAL_CONTACTS_KEY]] == [EMAIL]
    assert EMAIL not in _text([result.errors, result.coverage]) and EMAIL not in caplog.text
    [line] = [record.getMessage() for record in caplog.records if "Avoventes contacts" in record.getMessage()]
    assert "1 fiche(s) lue(s)" in line and "1 adresse gardée" in line
    assert CABINET not in line and URL not in line

"""Adresses e-mail des avocats Licitor masquées par Cloudflare (fixtures fictives, domaine exemple.test).

Décision du propriétaire (14/10/2026) : l'adresse décodée est conservée uniquement dans le registre interne de
l'agent d'information (``internal_contacts``) et n'apparaît dans aucun champ publié.
"""

import json
from collections import Counter
from pathlib import Path
from typing import Any

import pytest
from bs4 import BeautifulSoup

from src.dedupe import merge_duplicate_sales
from src.information_sufficiency import usable_contact_emails
from src.internal_contact_readings import PARTIAL_READING_KEY
from src.models import AuctionSale
from src.normalize import normalize_sale
from src.sources.common import decode_cloudflare_email, extract_cloudflare_emails, is_plausible_email
from src.sources.licitor import _internal_lawyer_contacts, parse_licitor_detail_html
from src.sources.licitor_extraction import counsel_shares_name, refresh_licitor_raw_sale, title_quality
from src.storage.column_sets import UPSERT_COLUMNS
from tests.test_licitor_extraction import DETAIL_HTML, MULTI_LOT_TEXT, URL

# Le second bloc dit une autre profession : un seul avocat possible sur la page.
ONE_LAWYER_HTML = DETAIL_HTML.replace("SCP Fictive et Associés, Avocats", "SCP Fictive et Associés, Commissaires de Justice")
PLACEHOLDER_BLOCK = (
    '<p><a href="/cdn-cgi/l/email-protection#00"><span class="__cf_email__" data-cfemail="00">'
    "[email&#160;protected]</span></a></p>"
)
CONTACT_WITHOUT_EMAIL = (
    "1, rue du Palais - 75001 Paris | Tél.: 01 00 00 00 01 | Fax : 01 00 00 00 02 | www.exemple-avocats.test"
)


@pytest.fixture(autouse=True)
def _decoding_enabled(monkeypatch: pytest.MonkeyPatch) -> None:
    """Le décodage est désactivé par défaut : les tests de décodage l'activent explicitement.

    Les tests de l'interrupteur (plus bas) posent ou retirent eux-mêmes la variable.
    """
    monkeypatch.setenv("LICITOR_DECODE_PROTECTED_EMAILS", "true")


def cloudflare_encode(email: str, key: int = 0x2A) -> str:
    """Encodage Cloudflare : la clé, puis chaque octet XOR la clé (hexadécimal)."""
    return f"{key:02x}" + "".join(f"{byte ^ key:02x}" for byte in email.encode())


def _html(block: str) -> str:
    assert PLACEHOLDER_BLOCK in DETAIL_HTML
    return ONE_LAWYER_HTML.replace(PLACEHOLDER_BLOCK, block)


def _data_cfemail_block(email: str) -> str:
    encoded = cloudflare_encode(email)
    return (
        f'<p><a href="/cdn-cgi/l/email-protection#{encoded}"><span class="__cf_email__" '
        f'data-cfemail="{encoded}">[email&#160;protected]</span></a></p>'
    )


def _published_text(raw: dict) -> str:
    return json.dumps(raw, ensure_ascii=False, default=str)


def test_decoder_follows_cloudflare_xor_scheme() -> None:
    assert decode_cloudflare_email("2a474b435e584f6a4f524f475a464f045e4f595e") == "maitre@exemple.test"
    assert decode_cloudflare_email(cloudflare_encode("Maitre.Test@Exemple.test", key=0xFE)) == "maitre.test@exemple.test"
    assert decode_cloudflare_email(" 2A474B435E584F6A4F524F475A464F045E4F595E ") == "maitre@exemple.test"


@pytest.mark.parametrize(
    "encoded",
    [
        None,
        42,
        "",
        "00",  # la clé seule, aucun octet
        "2a4",  # longueur impaire
        "zz474b435e",  # pas de l'hexadécimal
        cloudflare_encode("pas une adresse"),
        cloudflare_encode("a@b"),
        cloudflare_encode("deux@@exemple.test"),
        "ffffffff",  # octets 0x00 : pas une adresse
        "2ad4d4d4d4d4d4",  # octets 0xFE : pas de l'UTF-8
    ],
)
def test_decoder_ignores_invalid_data_silently(encoded: object) -> None:
    assert decode_cloudflare_email(encoded) is None


def test_plausible_email_rejects_malformed_addresses() -> None:
    assert is_plausible_email("maitre@exemple.test")
    for value in ("maitre@exemple", "@exemple.test", "ma itre@exemple.test", ".a@exemple.test", "a@exemple..test", None):
        assert not is_plausible_email(value)


LAWYER_EMAIL = "maitre@exemple.test"
LAWYER_NAME = "Maître Jeanne Exemple, membre de la SELARL Exemple Avocats, Avocat"


def _storage_json(sale: AuctionSale) -> str:
    """Tout ce qui part vers auction_sales : colonnes d'écriture, raw_payload et observations compris."""
    data = sale.to_storage_dict(exclude_none=False)
    row = {column: data.get(column) for column in UPSERT_COLUMNS}
    return json.dumps([row, sale.raw_payload, sale.observations, data], ensure_ascii=False, default=str)


@pytest.mark.parametrize(
    ("title", "role"),
    [
        (LAWYER_NAME, "lawyer"),
        ("Maître Jeanne Exemple", "lawyer"),
        ("Maître Jeanne Exemple, Notaire", "notary"),
        ("SCP Exemple, Commissaires de Justice associés", "commissaire_de_justice"),
        ("SCP Exemple, Huissier de Justice", "commissaire_de_justice"),
        ("SELARL Exemple, Mandataire judiciaire", "source_contact"),
        ("Maître Anne Lhuissier", "lawyer"),
    ],
)
def test_the_registry_role_is_the_profession_of_the_block_title(title: str, role: str) -> None:
    html = _html(_data_cfemail_block(LAWYER_EMAIL)).replace(LAWYER_NAME, title)
    soup = BeautifulSoup(html, "html.parser")
    [contact] = [entry for block in _internal_lawyer_contacts(soup, soup.select(".Trust")) for entry in block]
    assert (contact["email"], contact["name"], contact["role"]) == (LAWYER_EMAIL, title, role)


@pytest.mark.parametrize("title", ["Maître Paul Exemple, Avocat de la partie saisie", "Maître Paul Exemple, Avocat du débiteur"])
def test_the_counsel_of_another_party_never_reaches_the_registry(title: str) -> None:
    html = _html(_data_cfemail_block(LAWYER_EMAIL)).replace(LAWYER_NAME, title)
    raw = parse_licitor_detail_html(html, URL)
    assert raw["internal_contacts"] == []
    assert LAWYER_EMAIL not in json.dumps(raw, ensure_ascii=False, default=str)


# Intitulés communs avec le site, lus aussi par ``src/lib/information-agent-listing-recipients.test.ts``.
_TITLES = json.loads((Path(__file__).parent / "fixtures" / "professional_title_cases.json").read_text("utf-8"))["cases"]
_QUALITY = {"lawyer": "avocat", "notary": "notaire"}


@pytest.mark.parametrize(
    "case",
    json.loads((Path(__file__).parent / "fixtures" / "party_counsel_name_cases.json").read_text("utf-8"))["cases"],
    ids=lambda case: f"{case['counsel']} / {case['name']}",
)
def test_the_counsel_of_another_party_is_recognised_by_the_words_of_the_name(case: dict[str, Any]) -> None:
    assert counsel_shares_name(case["counsel"], case["name"]) is case["same"]


def test_a_firm_whose_lawyer_is_the_counsel_of_another_party_is_never_used() -> None:
    other = _trust("Maître Jeanne Exemple, SELARL Exemple, avocat du débiteur", email=CONFRERE_EMAIL)
    assert _read(_page(_trust("SELARL Exemple, Avocats", email=LAWYER_EMAIL), other)) == ("SELARL Exemple, Avocats", [])


@pytest.mark.parametrize("case", _TITLES, ids=lambda case: case["title"] or "vide")
def test_the_quality_of_a_title_is_the_one_read_by_the_site(case: dict[str, str | None]) -> None:
    assert title_quality(case["title"]) == _QUALITY.get(case["quality"], case["quality"])


def test_data_cfemail_address_is_kept_apart_and_never_published() -> None:
    raw = parse_licitor_detail_html(_html(_data_cfemail_block(LAWYER_EMAIL)), URL)

    assert raw["internal_contacts"] == [
        {"email": LAWYER_EMAIL, "name": LAWYER_NAME, "role": "lawyer", "source_name": "licitor"}
    ]
    # Aucun champ de la vente brute ne porte l'adresse, hormis la clé interne.
    published = {key: value for key, value in raw.items() if key != "internal_contacts"}
    assert LAWYER_EMAIL not in _published_text(published)
    assert "protected" not in _published_text(published)
    assert raw["lawyer_contact"] == CONTACT_WITHOUT_EMAIL
    assert raw["source_blocks"]["contact_avocat"] == CONTACT_WITHOUT_EMAIL
    assert LAWYER_EMAIL not in raw["raw_text"] and LAWYER_EMAIL not in raw["source_blocks"]["page_text"]
    lawyers = raw["source_property_features"]["lawyers"]
    assert all("email" not in lawyer for lawyer in lawyers)
    assert "contact" not in raw["source_property_features"]


def test_email_protection_link_alone_is_kept_apart() -> None:
    encoded = cloudflare_encode("cabinet@exemple.test", 0x5C)
    link = f'<p><a href="/cdn-cgi/l/email-protection#{encoded}">[email&#160;protected]</a></p>'
    raw = parse_licitor_detail_html(_html(link), URL)

    assert [item["email"] for item in raw["internal_contacts"]] == ["cabinet@exemple.test"]
    published = {key: value for key, value in raw.items() if key != "internal_contacts"}
    assert "cabinet@exemple.test" not in _published_text(published)
    assert "protected" not in _published_text(published)


def test_invalid_hex_is_ignored_and_the_placeholder_is_dropped() -> None:
    invalid = (
        '<p><a href="/cdn-cgi/l/email-protection#zz12"><span data-cfemail="zz12">'
        "[email&#160;protected]</span></a></p>"
    )
    raw = parse_licitor_detail_html(_html(invalid), URL)

    assert "internal_contacts" not in raw
    assert raw["lawyer_contact"] == CONTACT_WITHOUT_EMAIL
    assert "protected" not in _published_text(raw)
    assert raw["lawyer_name"] == LAWYER_NAME


@pytest.mark.parametrize("court_email", ["greffe@tj-exemple.justice.fr", "accueil@ta-exemple.justice.gouv.fr"])
def test_court_address_is_never_decoded_nor_stored(court_email: str) -> None:
    raw = parse_licitor_detail_html(_html(_data_cfemail_block(court_email)), URL)

    assert "internal_contacts" not in raw
    assert raw["lawyer_contact"] == CONTACT_WITHOUT_EMAIL
    assert court_email not in _published_text(raw)
    assert "protected" not in _published_text(raw)


def test_court_address_is_dropped_but_the_lawyer_address_kept_on_the_same_page() -> None:
    court = _data_cfemail_block("greffe@tj-exemple.justice.fr")
    lawyer = _data_cfemail_block(LAWYER_EMAIL)
    raw = parse_licitor_detail_html(_html(court + lawyer), URL)

    assert [item["email"] for item in raw["internal_contacts"]] == [LAWYER_EMAIL]
    assert "greffe@" not in _published_text(raw)


def test_page_without_email_is_unchanged() -> None:
    raw = parse_licitor_detail_html(_html(""), URL)

    assert raw["internal_contacts"] == []
    assert raw["lawyer_contact"] == CONTACT_WITHOUT_EMAIL
    lawyer = raw["source_property_features"]["lawyers"][0]
    assert "email" not in lawyer and "email_published" not in lawyer


def test_extract_returns_each_address_once_in_page_order_and_removes_the_elements() -> None:
    first, second = cloudflare_encode("a.b@exemple.test"), cloudflare_encode("c@exemple.test", 0x11)
    soup = BeautifulSoup(
        f'<p><a href="/cdn-cgi/l/email-protection#{first}"><span data-cfemail="{first}">x</span></a>'
        f'<span data-cfemail="{second}">y</span><a href="/cdn-cgi/l/email-protection#{first}">z</a>'
        "<b>reste</b></p>",
        "html.parser",
    )

    assert extract_cloudflare_emails(soup) == ["a.b@exemple.test", "c@exemple.test"]
    assert soup.get_text("|") == "reste"


def test_stored_page_text_with_the_placeholder_has_no_address_to_decode() -> None:
    text = MULTI_LOT_TEXT.replace("Tél.: 01 00 00 00 03", "Tél.: 01 00 00 00 03\n[email protected]")
    raw = {"source_name": "licitor", "source_url": URL, "source_blocks": {"page_text": text}}

    assert refresh_licitor_raw_sale(raw) is True
    assert raw["lawyer_contact"] == "3, rue des États - 78000 Versailles | Tél.: 01 00 00 00 03"
    assert raw["source_property_features"]["lawyers"][0]["email_published"] is True
    assert "internal_contacts" not in raw


@pytest.mark.parametrize(
    "excluded",
    [
        "maitre@avocat-conseil.fr",  # messagerie RPVA : réservée à la procédure
        "maitre@Avocat-Conseil.FR",
        "contact@ordre-avocats-exemple.test",
        "carpa@cabinet-exemple.test",
        "noreply@cabinet-exemple.test",
    ],
)
def test_decoded_address_filtered_like_a_clear_one_is_dropped(excluded: str) -> None:
    raw = parse_licitor_detail_html(_html(_data_cfemail_block(excluded)), URL)

    assert "internal_contacts" not in raw
    assert raw["lawyer_contact"] == CONTACT_WITHOUT_EMAIL
    assert excluded.lower() not in _published_text(raw).lower()
    assert "protected" not in _published_text(raw)


def test_only_the_professional_blocks_are_decoded() -> None:
    # Une adresse masquée hors du bloc d'un professionnel (texte de l'annonce, pied de page) n'est pas décodée.
    outside = _data_cfemail_block("particulier@exemple.test")
    html = _html(_data_cfemail_block(LAWYER_EMAIL)).replace('<div class="Trusts">', outside + '<div class="Trusts">')
    raw = parse_licitor_detail_html(html, URL)

    assert "particulier@exemple.test" not in _published_text(raw)
    assert [item["email"] for item in raw["internal_contacts"]] == [LAWYER_EMAIL]


def test_corrupt_strings_never_raise_and_never_leave_an_address() -> None:
    corrupt = ["", "0", "zz", "2a4", "ffffffff", "2ad4d4d4d4d4d4", "00" * 400, "é" * 6]
    block = "".join(
        f'<p><a href="/cdn-cgi/l/email-protection#{value}"><span data-cfemail="{value}">'
        "[email&#160;protected]</span></a></p>"
        for value in corrupt
    )
    raw = parse_licitor_detail_html(_html(block), URL)

    assert "internal_contacts" not in raw
    assert raw["lawyer_contact"] == CONTACT_WITHOUT_EMAIL
    assert "protected" not in _published_text(raw)


def test_vench_pages_are_never_decoded() -> None:
    from pathlib import Path

    from src.sources.vench import parse_vench_detail_html

    html = (Path(__file__).parent / "fixtures" / "vench_fiche_avocat_cabinet.html").read_text(encoding="utf-8")
    # La fiche porte bien des adresses décodables : c'est le parseur Vench qui ne les décode pas.
    soup = BeautifulSoup(html, "html.parser")
    decodable = {decode_cloudflare_email(node["data-cfemail"]) for node in soup.find_all(attrs={"data-cfemail": True})}
    assert decodable and None not in decodable

    sale = parse_vench_detail_html(html, "https://www.vench.fr/vente-170001-un-bien-exempleville.html")

    published = _published_text(sale)
    assert all(address not in published for address in decodable)
    assert "[email protected]" in sale["source_blocks"]["page_text"]
    assert "internal_contacts" not in sale


def test_masked_address_outside_trust_blocks_is_logged_not_failed(caplog: pytest.LogCaptureFixture) -> None:
    import logging

    outside = _data_cfemail_block("particulier@exemple.test")
    html = _html(_data_cfemail_block(LAWYER_EMAIL)).replace('<div class="Trusts">', outside + '<div class="Trusts">')
    with caplog.at_level(logging.DEBUG, logger="src.sources.licitor"):
        raw = parse_licitor_detail_html(html, URL)
    assert raw["internal_contacts"]
    assert any("hors des blocs .Trust" in record.getMessage() for record in caplog.records)
    assert all(LAWYER_EMAIL not in record.getMessage() for record in caplog.records)

    caplog.clear()
    no_trust = _html("").replace('class="Trust"', 'class="Autre"')
    with caplog.at_level(logging.DEBUG, logger="src.sources.licitor"):
        parse_licitor_detail_html(no_trust, URL)
    assert any("aucun bloc .Trust" in record.getMessage() for record in caplog.records)


# --- Non-fuite : rien de ce qui part vers auction_sales ne porte l'adresse -----------------------------------


def test_normalized_sale_keeps_the_address_out_of_every_persisted_field() -> None:
    raw = parse_licitor_detail_html(_html(_data_cfemail_block(LAWYER_EMAIL)), URL)
    sale = normalize_sale(raw)

    assert sale.internal_contacts == [
        {"email": LAWYER_EMAIL, "name": LAWYER_NAME, "role": "lawyer", "source_name": "licitor", "source_url": URL}
    ]
    assert LAWYER_EMAIL not in _storage_json(sale)
    assert "internal_contacts" not in _storage_json(sale)
    assert "protected" not in _storage_json(sale)
    assert sale.lawyer_contact == CONTACT_WITHOUT_EMAIL
    # Ni sérialisation du modèle (prompt, export), ni copie profonde ne l'exposent.
    assert LAWYER_EMAIL not in json.dumps(sale.model_dump(), default=str)
    assert sale.model_copy(deep=True).internal_contacts == sale.internal_contacts


def test_normalize_does_not_consume_the_raw_sale_and_is_repeatable() -> None:
    raw = parse_licitor_detail_html(_html(_data_cfemail_block(LAWYER_EMAIL)), URL)

    first, second = normalize_sale(raw), normalize_sale(raw)

    assert raw["internal_contacts"][0]["email"] == LAWYER_EMAIL
    assert first.internal_contacts == second.internal_contacts
    assert "internal_contacts" not in first.raw_payload


def test_sale_without_internal_address_has_none() -> None:
    assert normalize_sale(parse_licitor_detail_html(_html(""), URL)).internal_contacts == []


def test_merged_duplicates_keep_the_internal_address_once() -> None:
    sale = normalize_sale(parse_licitor_detail_html(_html(_data_cfemail_block(LAWYER_EMAIL)), URL))
    twin = sale.model_copy(deep=True)
    twin.source_name, twin.source_url = "vench", "https://www.vench.fr/vente-170001-un-bien.html"
    twin.internal_contacts = [
        {"email": LAWYER_EMAIL, "name": "", "role": "lawyer", "source_url": URL},
        {"email": "autre@exemple.test", "name": "", "role": "lawyer", "source_url": URL},
    ]

    merged = merge_duplicate_sales([sale, twin])

    assert len(merged) == 1
    assert sorted(item["email"] for item in merged[0].internal_contacts) == ["autre@exemple.test", LAWYER_EMAIL]
    assert LAWYER_EMAIL not in _storage_json(merged[0])


def test_publication_gate_ignores_internal_addresses() -> None:
    # Verdict stable d'un run à l'autre et identique au miroir TypeScript, qui ne voit que la vente publiée.
    sale = AuctionSale(
        source_name="licitor",
        source_url=URL,
        internal_contacts=[{"email": LAWYER_EMAIL, "name": "", "role": "lawyer", "source_url": URL}],
    )

    assert usable_contact_emails(sale) == set()


def test_merged_duplicate_keeps_licitor_as_the_source_of_the_address() -> None:
    sale = normalize_sale(parse_licitor_detail_html(_html(_data_cfemail_block(LAWYER_EMAIL)), URL))
    twin = AuctionSale(source_name="vench", source_url="https://www.vench.fr/vente-170001-un-bien.html")

    merged = merge_duplicate_sales([twin, sale])

    contacts = [item for sale_ in merged for item in sale_.internal_contacts]
    assert [item["source_name"] for item in contacts] == ["licitor"]


def test_a_failing_decoder_never_fails_the_page(monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture) -> None:
    from src.sources import licitor

    def boom(*_args: object) -> list[dict[str, str]]:
        raise ValueError(f"cannot decode {LAWYER_EMAIL}")

    monkeypatch.setattr(licitor, "_internal_lawyer_contacts", boom)
    raw = parse_licitor_detail_html(_html(_data_cfemail_block(LAWYER_EMAIL)), URL)

    assert "internal_contacts" not in raw
    assert raw["lawyer_name"] == LAWYER_NAME
    assert "ValueError" in caplog.text and LAWYER_EMAIL not in caplog.text


# --- Plusieurs blocs .Trust : seule l'adresse du bloc de l'avocat publié (audit du 24/11/2026) -------------

SECOND_TRUST = "<p>2, place du Test - 92000 Nanterre</p></div>"
CONFRERE_EMAIL = "scp-fictive@exemple.test"


def _with_second_trust_email(html: str, email: str) -> str:
    assert SECOND_TRUST in html
    return html.replace(SECOND_TRUST, "<p>2, place du Test - 92000 Nanterre</p>" + _data_cfemail_block(email) + "</div>")


def test_two_trust_blocks_keep_only_the_address_of_the_published_lawyer() -> None:
    raw = parse_licitor_detail_html(_with_second_trust_email(_html(_data_cfemail_block(LAWYER_EMAIL)), CONFRERE_EMAIL), URL)

    assert raw["lawyer_name"] == LAWYER_NAME
    assert raw["internal_contacts"] == [
        {"email": LAWYER_EMAIL, "name": LAWYER_NAME, "role": "lawyer", "source_name": "licitor"}
    ]
    assert CONFRERE_EMAIL not in _published_text({k: v for k, v in raw.items() if k != "internal_contacts"})


def test_an_address_readable_only_in_another_trust_block_is_never_the_prosecuting_lawyer() -> None:
    raw = parse_licitor_detail_html(_with_second_trust_email(_html(""), CONFRERE_EMAIL), URL)

    assert raw["lawyer_name"] == LAWYER_NAME
    assert raw["internal_contacts"] == []
    assert CONFRERE_EMAIL not in _published_text(raw)
    assert "protected" not in _published_text(raw)
    assert normalize_sale(raw).internal_contacts == []


def _trust(heading: str, *lines: str, email: str | None = None) -> str:
    body = "".join(f"<p>{line}</p>" for line in lines)
    return f'<div class="Trust"><h3>{heading}</h3>{body}{_data_cfemail_block(email) if email else ""}</div>'


def _page(*trusts: str, before: str = "") -> str:
    """La fiche type, ses blocs de professionnels remplacés, avec le lien de pied de page du site."""
    start, end = DETAIL_HTML.index('<div class="Trusts">'), DETAIL_HTML.index('<p class="AdditionalText">Le cahier')
    html = f'{DETAIL_HTML[:start]}{before}<div class="Trusts">{"".join(trusts)}</div>{DETAIL_HTML[end:]}'
    return html.replace("</body>", '<footer><a href="/avocat.html">Contacts avocats</a></footer></body>')


def _read(html: str) -> tuple[str | None, list[str]]:
    raw = parse_licitor_detail_html(html, URL)
    return raw["lawyer_name"], [contact["email"] for contact in raw.get("internal_contacts", [])]


POSTAL = "2, rue des Notaires - 75001 Paris"


@pytest.mark.parametrize(
    "prose", ["S'adresser à l'avocat poursuivant pour toute question", "Travaux suivis par le maître d'ouvrage"]
)
@pytest.mark.parametrize("heading", ["Maître Jeanne Exemple, Avocat", "SELARL Exemple"])
def test_a_sentence_of_the_listing_never_hides_the_block_of_the_lawyer(prose: str, heading: str) -> None:
    html = _page(_trust(heading, POSTAL, email=LAWYER_EMAIL), before=f"<p>{prose}</p>")
    assert _read(html) == (heading, [LAWYER_EMAIL])


@pytest.mark.parametrize("name", ["SELARL Exemple", "Me Exemple", "Cabinet Exemple", "SCP Exemple - Fictif", "Maître Exemple"])
def test_a_firm_without_the_word_avocat_is_recognised(name: str) -> None:
    raw = parse_licitor_detail_html(_page(_trust(name, POSTAL, "Tél.: 01 00 00 00 01", email=LAWYER_EMAIL)), URL)
    assert raw["lawyer_name"] == name
    assert raw["lawyer_contact"] == f"{POSTAL} | Tél.: 01 00 00 00 01"
    assert raw["internal_contacts"] == [{"email": LAWYER_EMAIL, "name": name, "role": "lawyer", "source_name": "licitor"}]


@pytest.mark.parametrize("prose", ["", "<p>Consignation remise à la SELARL Fictive, avocat poursuivant</p>"])
def test_the_lawyer_declared_as_prosecuting_is_published_before_another_one(prose: str) -> None:
    prosecuting = "Maître Jeanne Exemple, Avocat poursuivant"
    html = _page(_trust(prosecuting, POSTAL), _trust("Maître Paul Fictif, Avocat", POSTAL), before=prose)
    assert _read(html)[0] == prosecuting


def test_a_title_cut_by_a_tag_is_read_whole() -> None:
    assert _read(_page(_trust("SELARL <b>Exemple</b>", POSTAL, email=LAWYER_EMAIL))) == ("SELARL Exemple", [LAWYER_EMAIL])


@pytest.mark.parametrize("name", ["SELARL Exemple", "Maître Jeanne Exemple, Avocat"])
def test_the_address_of_another_block_is_never_borrowed(name: str) -> None:
    other = _trust("SELARL Fictive", POSTAL, email=CONFRERE_EMAIL)
    assert _read(_page(_trust(name, POSTAL), other)) == (name, [])


@pytest.mark.parametrize("swapped", [False, True])
def test_a_lawyer_and_a_name_without_profession_are_equal_candidates(swapped: bool) -> None:
    plain = ("Maître Paul Fictif", _trust("Maître Paul Fictif", POSTAL, email=CONFRERE_EMAIL))
    declared = "Maître Jeanne Exemple, Avocat au barreau de Ville-Fictive"
    other = (declared, _trust(declared, "Intervenant pour Madame Fictive", POSTAL, email=LAWYER_EMAIL))
    first, second = (other, plain) if swapped else (plain, other)
    assert _read(_page(first[1], second[1])) == (first[0], [])


@pytest.mark.parametrize(
    ("published", "other", "kept"),
    [
        (LAWYER_NAME, "SELARL Fictive", False),
        (LAWYER_NAME, "Maître Paul Fictif, avocat de la SCI Modèle", False),
        (LAWYER_NAME, "Maître Paul Fictif, Notaire", True),
        (LAWYER_NAME, "SCP Fictive, Commissaires de Justice associés", True),
        (LAWYER_NAME, "SELARL Fictive, Mandataire judiciaire", True),
        (LAWYER_NAME, "Maître Paul Fictif, avocat du débiteur", True),
        (LAWYER_NAME, LAWYER_NAME, True),
        ("Maître Jeanne Exemple, Avocat", "Maître Jeanne Exemple, Avocat au Barreau de Paris", True),
        ("Maître Jeanne Exemple, Avocat", "MAITRE JEANNE EXEMPLE", True),
        ("Maître Jeanne Exemple, Avocat", "Maître Paul Exemple, Avocat", False),
        ("Maître Jeanne Exemple, Avocat", "Maître Exemple, Avocat", False),
        ("Cabinet d'avocats Exemple", "Cabinet d'avocats Fictif", False),
        # Un client nommé peut être l'autre partie : ce n'est pas le même interlocuteur.
        ("Maître Jeanne Exemple, Avocat", "Maître Jeanne Exemple, avocat de la SCI Modèle", False),
        ("Maître Anne Modèle, Notaire", "Maître Paul Fictif, Notaire", False),
        ("Maître Anne Modèle, Notaire", "Étude Fictive", False),
        ("Maître Anne Modèle, Notaire", "SCP Fictive, Commissaires de Justice associés", True),
    ],
)
def test_an_address_is_kept_only_without_another_possible_name(published: str, other: str, kept: bool) -> None:
    html = _page(_trust(published, POSTAL, email=LAWYER_EMAIL), _trust(other, POSTAL, email=CONFRERE_EMAIL))
    assert _read(html) == (published, [LAWYER_EMAIL] if kept else [])


@pytest.mark.parametrize(
    ("other", "kept"),
    [("Maître Jeanne Exemple, Avocat", True), ("Maître Jeanne Exemple, avocat de la SCI Modèle", False)],
)
def test_two_blocks_with_the_very_same_address_are_one_interlocutor(other: str, kept: bool) -> None:
    firm = "SELARL Exemple, Avocat"
    html = _page(_trust(firm, POSTAL, email=LAWYER_EMAIL), _trust(other, POSTAL, email=LAWYER_EMAIL))
    assert _read(html) == (firm, [LAWYER_EMAIL] if kept else [])


@pytest.mark.parametrize(
    ("other", "lines", "email", "kept"),
    [
        ("Maître Jeanne Exemple, avocat du débiteur", (), CONFRERE_EMAIL, False),
        ("Maître Jeanne Exemple, avocat du débiteur", (), None, False),
        ("Me Jeanne EXEMPLE avocate de la partie saisie", (), CONFRERE_EMAIL, False),
        ("Maître Jeanne Exemple, conseil du saisi", (), CONFRERE_EMAIL, False),
        ("Maître Jeanne Exemple", ("Avocat de la partie saisie",), CONFRERE_EMAIL, False),
        ("Avocat de la partie saisie", ("Maître Jeanne Exemple",), CONFRERE_EMAIL, False),
        ("Maître Paul Fictif, avocat du débiteur", (), LAWYER_EMAIL, False),
        ("Maître Paul Fictif, avocat du débiteur", (_data_cfemail_block(CONFRERE_EMAIL),), LAWYER_EMAIL, False),
        ("Maître Paul Exemple, avocat du débiteur", (), CONFRERE_EMAIL, True),
        ("Cabinet d'avocats Fictif, conseil du saisi", (), CONFRERE_EMAIL, True),
        ("Maître Jeanne Exemple - avocat du débiteur", (), CONFRERE_EMAIL, False),
        ("Maître Jeanne Exemple (avocat du débiteur)", (), CONFRERE_EMAIL, False),
        ("Avocat du débiteur : Maître Jeanne Exemple", (), CONFRERE_EMAIL, False),
        ("Maître Exemple, avocat du débiteur", (), CONFRERE_EMAIL, False),
        ("Madame Jeanne Exemple, avocat du débiteur", (), CONFRERE_EMAIL, False),
        ("Maître Jeanne Exemple, avocat adverse", (), CONFRERE_EMAIL, False),
        ("Maître Paul Fictif, avocat du débiteur", ("2, rue Jeanne Exemple - 75001 Paris",), CONFRERE_EMAIL, True),
    ],
)
@pytest.mark.parametrize("title", ["Maître Jeanne Exemple, Avocat", LAWYER_NAME])
def test_the_name_or_address_of_another_party_s_counsel_is_never_used(
    title: str, other: str, lines: tuple[str, ...], email: str | None, kept: bool
) -> None:
    counts: Counter[str] = Counter()
    html = _page(_trust(title, POSTAL, email=LAWYER_EMAIL), _trust(other, *lines, POSTAL, email=email))
    raw = parse_licitor_detail_html(html, URL, contact_counts=counts)
    assert raw["lawyer_name"] == title
    assert [contact["email"] for contact in raw["internal_contacts"]] == ([LAWYER_EMAIL] if kept else [])
    assert +counts == Counter({"read", "kept" if kept else "several_names"})
    assert CONFRERE_EMAIL not in _published_text(raw) and "None" not in _published_text(raw["internal_contacts"])


@pytest.mark.parametrize("unread", ["00", "zz"])
def test_an_unreadable_address_next_to_a_kept_one_proves_nothing_about_the_others(unread: str) -> None:
    masked = f'<span data-cfemail="{unread}">[email&#160;protected]</span>'
    raw = parse_licitor_detail_html(_page(_trust(LAWYER_NAME, masked, email=LAWYER_EMAIL)), URL)
    sale = normalize_sale(raw)
    assert [(contact["email"], contact["role"]) for contact in sale.internal_contacts] == [(LAWYER_EMAIL, "lawyer")]
    assert sale.internal_contact_readings == []
    assert PARTIAL_READING_KEY not in _storage_json(sale) + repr(sale) + json.dumps(sale.internal_contacts)
    # Une adresse refusée par le filtre est lue : la page reste lue en entier.
    refused = _data_cfemail_block("greffe@tj-exemple.justice.fr")
    assert normalize_sale(
        parse_licitor_detail_html(_page(_trust(LAWYER_NAME, refused, email=LAWYER_EMAIL)), URL)
    ).internal_contact_readings[0]["emails"] == [LAWYER_EMAIL]


def test_a_block_that_only_mentions_the_published_lawyer_does_not_lend_its_address() -> None:
    other = _trust("Maître Paul Fictif, Notaire", LAWYER_NAME, POSTAL, email=CONFRERE_EMAIL)
    assert _read(_page(other, _trust(LAWYER_NAME, POSTAL, email=LAWYER_EMAIL))) == (LAWYER_NAME, [LAWYER_EMAIL])


@pytest.mark.parametrize("site", ["www.exemple-avocats.test", "exemple-avocats.test"])
def test_a_website_is_neither_a_name_nor_a_profession(site: str) -> None:
    assert _read(_page(_trust("Régie Exemple", site, email=LAWYER_EMAIL))) == (None, [])
    assert _read(_page(_trust("SELARL Exemple", site, email=LAWYER_EMAIL))) == ("SELARL Exemple", [LAWYER_EMAIL])


@pytest.mark.parametrize("line", ["Commissaires de Justice associés", "Notaires", "Mandataire judiciaire"])
def test_a_firm_of_another_profession_is_not_the_lawyer(line: str) -> None:
    assert _read(_page(_trust("SELARL Exemple", line, POSTAL, email=LAWYER_EMAIL))) == (None, [])


def test_the_counsel_of_another_party_named_on_a_second_line_never_reaches_the_registry() -> None:
    html = _page(_trust("Maître Paul Exemple", "Avocat de la partie saisie", POSTAL, email=LAWYER_EMAIL))
    assert _read(html)[1] == []


@pytest.mark.parametrize("trusts", [(), (_trust("Régie Exemple", POSTAL, email=LAWYER_EMAIL),)])
def test_the_footer_link_is_never_a_lawyer(trusts: tuple[str, ...]) -> None:
    assert _read(_page(*trusts)) == (None, [])


@pytest.mark.parametrize(
    ("trusts", "outcome"),
    [
        ((), {"without_block"}),
        ((_trust(LAWYER_NAME, POSTAL),), {"without_address"}),
        ((_trust(LAWYER_NAME, POSTAL, "www.exemple-avocats.test"),), {"without_address", "website_only"}),
        ((_trust(LAWYER_NAME, POSTAL), _trust("SELARL Fictive", email=CONFRERE_EMAIL)), {"without_address"}),
        ((_trust(LAWYER_NAME, email=LAWYER_EMAIL), _trust("SELARL Fictive", POSTAL)), {"several_names"}),
        ((_trust(LAWYER_NAME, email="greffe@tj-exemple.justice.fr"),), {"refused"}),
        ((_trust("Régie Exemple", POSTAL, email=LAWYER_EMAIL),), {"name_not_found"}),
        ((_trust(LAWYER_NAME, "www.exemple-avocats.test", email=LAWYER_EMAIL),), {"kept"}),
    ],
)
def test_each_page_has_one_contact_outcome(trusts: tuple[str, ...], outcome: set[str]) -> None:
    counts: Counter[str] = Counter()
    raw = parse_licitor_detail_html(_page(*trusts), URL, contact_counts=counts)
    assert +counts == Counter({"read", *outcome})
    assert "website_only" not in json.dumps(raw, default=str)


@pytest.mark.parametrize(
    ("trusts", "proven"),
    [
        ((_trust(LAWYER_NAME, POSTAL),), True),
        ((_trust("Régie Exemple", POSTAL, email=LAWYER_EMAIL),), True),
        ((_trust(LAWYER_NAME, email=LAWYER_EMAIL), _trust("SELARL Fictive", POSTAL)), True),
        ((_trust("Maître Jeanne Exemple, avocat du débiteur", POSTAL, email=LAWYER_EMAIL),), True),
        ((_trust("Maître Jeanne Exemple", "Avocat de la partie saisie", POSTAL, email=LAWYER_EMAIL),), True),
        ((_trust(LAWYER_NAME, email="greffe@tj-exemple.justice.fr"),), False),
        ((), False),
    ],
)
def test_a_page_read_without_an_address_says_so(
    monkeypatch: pytest.MonkeyPatch, trusts: tuple[str, ...], proven: bool
) -> None:
    """Liste vide : la page ne donne pas d'adresse, celle d'une lecture plus ancienne ne sert plus. Absente : rien n'est prouvé."""
    assert parse_licitor_detail_html(_page(*trusts), URL).get("internal_contacts") == ([] if proven else None)
    monkeypatch.setenv("LICITOR_DECODE_PROTECTED_EMAILS", "false")
    assert "internal_contacts" not in parse_licitor_detail_html(_page(*trusts), URL)


def test_an_address_left_masked_by_the_switch_is_counted_apart(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LICITOR_DECODE_PROTECTED_EMAILS", "false")
    counts: Counter[str] = Counter()
    parse_licitor_detail_html(_page(_trust(LAWYER_NAME, email=LAWYER_EMAIL)), URL, contact_counts=counts)
    assert +counts == Counter({"read", "not_decoded"})


# --- Interrupteur de suspension : LICITOR_DECODE_PROTECTED_EMAILS -----------------------------------------


@pytest.mark.parametrize(
    "value", [None, "", "false", "0", "off", "no", "non", "disabled", "FALSE", "Off", " false ", "garbage"]
)
def test_switch_is_off_by_default_and_for_any_value_that_is_not_explicitly_true(
    monkeypatch: pytest.MonkeyPatch, value: str | None
) -> None:
    from src.sources import common

    if value is None:
        monkeypatch.delenv("LICITOR_DECODE_PROTECTED_EMAILS", raising=False)
    else:
        monkeypatch.setenv("LICITOR_DECODE_PROTECTED_EMAILS", value)

    def never(_encoded: object) -> str:
        raise AssertionError("aucune adresse ne doit être décodée quand l'interrupteur est coupé")

    monkeypatch.setattr(common, "decode_cloudflare_email", never)
    raw = parse_licitor_detail_html(_html(_data_cfemail_block(LAWYER_EMAIL)), URL)

    assert "internal_contacts" not in raw
    assert LAWYER_EMAIL not in _published_text(raw)
    assert "protected" not in _published_text(raw)
    assert raw["lawyer_contact"] == CONTACT_WITHOUT_EMAIL
    assert normalize_sale(raw).internal_contacts == []


@pytest.mark.parametrize("value", ["true", "1", "on", "yes", "oui", "enabled", "TRUE", " true "])
def test_switch_is_active_only_for_an_explicitly_true_value(
    monkeypatch: pytest.MonkeyPatch, value: str
) -> None:
    monkeypatch.setenv("LICITOR_DECODE_PROTECTED_EMAILS", value)

    raw = parse_licitor_detail_html(_html(_data_cfemail_block(LAWYER_EMAIL)), URL)

    assert [item["email"] for item in raw["internal_contacts"]] == [LAWYER_EMAIL]


def test_extract_without_decoding_still_removes_every_element() -> None:
    encoded = cloudflare_encode("a@exemple.test")
    soup = BeautifulSoup(f'<p><span data-cfemail="{encoded}">x</span><b>reste</b></p>', "html.parser")

    assert extract_cloudflare_emails(soup, decode=False) == []
    assert soup.get_text("|") == "reste"


def test_an_unrecognised_switch_value_stays_off_and_warns_once_without_the_value(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    from src.sources import licitor, protected_emails

    monkeypatch.setattr(protected_emails, "_warned_values", set())
    monkeypatch.setenv("LICITOR_DECODE_PROTECTED_EMAILS", "peut-etre")

    with caplog.at_level("WARNING"):
        assert licitor.decode_protected_emails_enabled() is False
        assert licitor.decode_protected_emails_enabled() is False

    messages = [record.getMessage() for record in caplog.records if "LICITOR_DECODE_PROTECTED_EMAILS" in record.getMessage()]
    assert len(messages) == 1 and "peut-etre" not in messages[0] and "true" in messages[0]


def test_recognised_switch_values_never_warn(monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture) -> None:
    from src.sources import licitor, protected_emails

    monkeypatch.setattr(protected_emails, "_warned_values", set())
    with caplog.at_level("WARNING"):
        for value in ("", "true", "false", "0", "off", "no", "non", "disabled", "oui", "enabled"):
            monkeypatch.setenv("LICITOR_DECODE_PROTECTED_EMAILS", value)
            licitor.decode_protected_emails_enabled()
    assert not [r for r in caplog.records if "LICITOR_DECODE_PROTECTED_EMAILS" in r.getMessage()]


def test_the_internal_contacts_never_appear_in_the_repr_of_a_sale() -> None:
    sale = AuctionSale(
        source_name="licitor",
        source_url=URL,
        internal_contacts=[{"email": LAWYER_EMAIL, "name": "", "role": "lawyer", "source_url": URL}],
    )

    assert LAWYER_EMAIL not in repr(sale) and LAWYER_EMAIL not in str(sale)

"""Une fiche qui répond sans la description du bien ne remplace pas le texte connu et ne lève aucun conflit.

Les vrais collecteurs lisent ici des pages fictives rendues avec succès : maintenance, vide, connexion, gabarit inconnu,
accueil et liste d'annonces.
"""

from __future__ import annotations

import json
from copy import deepcopy
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest
from merged_sale_rounds import ALPHA, BETA
from test_page_conflicts import (
    CONTRADICTORY,
    COURT,
    FIXED_PRICE,
    OTHER_FIXED_PRICE,
    _is_visible,
    _of_another_property,
    _page,
)
from test_page_last_text import SHORT, Collected, _collected, _text

from src.admission import quarantine_reason
from src.base_reads import PAGE_DESCRIBED_KEY, read_in_full
from src.models import AuctionSale
from src.page_conflicts import UNREAD_PAGE_LIMIT
from src.personal_data import redact_storage_row
from src.publication_identity import conflicting_identity
from src.source_detail import fetch_public_detail
from src.sources import (
    avoventes,
    cessions_etat,
    encheres_immobilieres,
    encheres_publiques,
    info_encheres,
    licitor,
    notaires,
    petites_affiches,
    vench,
)
from src.sources.agrasc_operators import AGORA_ORIGIN, enrich_agrasc_operator


def _card(number: int) -> str:
    """Une annonce d'une page générale, avec les classes que les sites donnent à leurs cartes."""
    return (
        f"<article class='card AdResults'><a class='Ad' href='/annonce/{number}.html'><h3 class='fr-card__title'>Vente aux "
        f"enchères Maison</h3><p class='City'>Dax</p><p>12 rue des Tilleuls, 40100 Dax</p>"
        f"<div class='field--name-body fr-card__desc Description'>Maison de 120 m² avec cave, libre.</div>"
        f"<p>Mise à prix : {number} 000 €</p><p>Date de la vente : jeudi 10 janvier 2030 à 09h00</p></a></article>"
    )


def _site_page(title: str, heading: str = "Description") -> str:
    about = "Toutes les ventes aux enchères immobilières des tribunaux et des notaires."
    return (
        f"<html><head><title>{title}</title><meta name='description' content='{about}'></head><body><nav>Accueil Ventes"
        f"</nav><h1>{title}</h1><h2>{heading}</h2><p class='int2'>{about}</p>{''.join(map(_card, range(40, 46)))}"
        "<footer>Cabinet Testeur, 1 place du Site, 75001 Paris</footer></body></html>"
    )


PAGES = {
    "maintenance": "<html><head><title>Maintenance</title></head><body><h1>Site en maintenance</h1><p>Merci de "
    "revenir plus tard.</p></body></html>",
    "vide": "<html><body></body></html>",
    "connexion": "<html><head><title>Connexion</title></head><body><form><input name='mdp'>Connectez-vous pour "
    "continuer</form></body></html>",
    "gabarit inconnu": "<html><head><title>Maison à Dax - annonce</title></head><body><main><h1 class='v2'>Maison à Dax "
    "40100</h1><div class='bloc-v2'>Maison 120 m2, 40100 Dax. Mise à prix : 100 000 €</div></main></body></html>",
    "accueil": _site_page("Ventes aux enchères immobilières"),
    "liste": _site_page("6 annonces dans les Landes", heading="Résultats"),
}
URLS = {
    avoventes: "https://avoventes.fr/enchere/1001",
    cessions_etat: f"{cessions_etat.BASE_URL}/biens/maison-dax-1",
    vench: f"{vench.BASE_URL}/vente-1001-maison-dax.html",
    info_encheres: f"{info_encheres.BASE_URL}/vente-1001.html",
    petites_affiches: f"{petites_affiches.BASE_URL}/vente-maison-dax-40-1001.html",
    encheres_immobilieres: f"{encheres_immobilieres.BASE_URL}/ventes/1001-maison",
    encheres_publiques: f"{encheres_publiques.BASE_URL}/encheres/immobilier/maison_1001",
    notaires: "https://www.immobilier.notaires.fr/fr/annonce-immo/vente/maison/dax-40/1001",
    licitor: "https://www.licitor.com/annonce/1/2/vente/1002.html",
}
NAMES = [module.__name__.rsplit(".", 1)[1] for module in URLS]


class _Answers:
    """Un site qui répond toujours la même page."""

    def __init__(self, body: str) -> None:
        self.body = body

    def get(self, *_args: Any, **_kwargs: Any) -> str:
        return self.body


def _known(module: Any, text: str) -> dict[str, Any]:
    name = module.__name__.rsplit(".", 1)[1]
    return {**_page(URLS[module], text), "source_name": name}


def _reread(module: Any, body: str) -> dict[str, Any]:
    """La vignette, puis la fiche ouverte par le collecteur."""
    card = {**_known(module, "Maison à Dax avec jardin"), "raw_text": "Maison Dax", "external_id": "1001"}
    card.pop("source_detail_status")
    card.pop(PAGE_DESCRIBED_KEY)
    if module is licitor:
        with pytest.MonkeyPatch.context() as patch:
            patch.setattr(licitor, "LicitorClient", lambda **_kwargs: _Answers(body))
            patch.setattr(licitor, "_collect_list_sales", lambda *_args, **_kwargs: [card])
            [sale] = licitor.scrape_licitor_aquitaine_result(max_pages=1).sales
        return sale
    module._enrich_sale_from_detail(_Answers(body), card, [])
    return card


@pytest.mark.parametrize("body", PAGES.values(), ids=PAGES)
@pytest.mark.parametrize("module", URLS, ids=NAMES)
def test_a_page_without_the_description_of_the_property_keeps_the_known_text(module, body) -> None:
    raw = _reread(module, body)
    assert not read_in_full(raw)
    assert _text(_after(_known(module, COURT), raw)) == COURT


@pytest.mark.parametrize("body", PAGES.values(), ids=PAGES)
@pytest.mark.parametrize("module", URLS, ids=NAMES)
def test_a_page_without_the_description_of_the_property_keeps_the_mask(module, body) -> None:
    known = _known(module, CONTRADICTORY)
    assert not _shown(_collected(known).stored())
    assert not _shown(_after(known, _reread(module, body)))


def _after(known: dict[str, Any], raw: dict[str, Any]) -> AuctionSale:
    """La vente après cette lecture, que la publication refuse si elle y lit l'adresse d'un autre bien."""
    catalogue = _collected(known)
    if not conflicting_identity(catalogue.stored(), catalogue.reading(raw)):
        catalogue.read(raw)
    return catalogue.stored()


def _shown(sale: AuctionSale) -> bool:
    return _is_visible(sale.to_storage_dict(exclude_none=False)) and quarantine_reason(sale) is None


def _licitor_page(designation: str) -> str:
    return (
        "<h1>Annonce n°1002 : une maison d'habitation à Dax (Landes), mise à prix : 100 000 €</h1><article class='LegalAd'>"
        "<section class='AddressBlock'><div class='Lot'><div class='FirstSousLot SousLot'><h2>Une maison d'habitation</h2>"
        f"{designation}</div><h3>Mise à prix : 100 000 €</h3></div><div class='Location'><p class='City'>Dax</p></div>"
        "</section></article>"
    )


# La rubrique du bien telle que chaque source la présente, sans autre fait que ce que la source montre toujours.
DESCRIBED = {
    avoventes: f"<h1>Maison à Dax</h1><p>Mise à prix : 80 000 €</p><h2>À propos du bien</h2><div>{SHORT}</div>",
    cessions_etat: f"<h1>Maison à vendre</h1><div id='panel-bien'><div class='texte'><div class='fr-text'>{SHORT}</div></div></div>",
    vench: f"<h1>UNE MAISON • Dax</h1><div class='descriptionContener'>{SHORT}</div>",
    info_encheres: "<table><tr><td><b>Référence : </b></td><td>1001</td></tr></table><div class='cadre'><div class='titre'>"
    f"Description</div><div class='int2'>{SHORT}</div></div>",
    encheres_immobilieres: f"<h1>Maison à DAX (40)</h1><p>Annonce n° 1001</p><h2>Descriptif du bien</h2><p>{SHORT}</p>",
    encheres_publiques: "<script id='__NEXT_DATA__' type='application/json'>" + json.dumps({"props": {"pageProps": {
        "apolloState": {"data": {"Lot:1001": {"id": "1001", "categorie": "immobilier", "nom": "Maison", "description": SHORT}}}
    }}}) + "</script>",
    notaires: json.dumps({"typeTransaction": "VNI", "vni": {"descriptions": [{"langue": "fr", "descLongue": SHORT}]}}),
    licitor: _licitor_page(f"<p>{SHORT}</p>"),
    petites_affiches: (Path(__file__).parent / "fixtures/petites_affiches_fiche_annonce_legale.html")
    .read_text("utf-8").replace("46000 Testbourg", "40100 Dax").replace("Testbourg", "Dax"),
}


@pytest.mark.parametrize("module", URLS, ids=NAMES)
def test_a_page_that_describes_the_property_replaces_the_known_text(module) -> None:
    raw = _reread(module, DESCRIBED[module])
    assert read_in_full(raw)
    text = _text(_collected(_known(module, COURT), raw).stored())
    assert COURT not in text and (module is petites_affiches or SHORT in text)


def test_a_licitor_block_whose_designation_is_not_read_is_not_a_full_reading() -> None:
    page = _licitor_page("").replace("<h2>Une maison d'habitation</h2>", "<div class='v2'>Une maison d'habitation</div>")
    assert not read_in_full(_reread(licitor, page))


def test_a_licitor_page_that_only_names_the_property_is_a_full_reading() -> None:
    raw = _reread(licitor, _licitor_page(""))
    assert raw["description"] == raw["title"] and read_in_full(raw)
    assert _shown(_collected(_known(licitor, CONTRADICTORY), raw).stored())


@pytest.mark.parametrize("body", PAGES.values(), ids=PAGES)
def test_an_operator_page_without_a_description_is_not_a_full_reading(body) -> None:
    url = f"{AGORA_ORIGIN}/vente-occasion/immobilier/maison-dax-1001.aspx"
    sale = {"source_name": "agrasc", "source_url": url}
    settings = {"user_agent": "test", "request_delay_seconds": 0, "request_timeout_seconds": 1}
    enrich_agrasc_operator(sale, {AGORA_ORIGIN: _Answers(body)}, settings, [])
    assert not read_in_full(sale)


def test_a_notary_record_without_a_description_is_not_a_full_reading() -> None:
    record = {"bien": {"typeBien": "MAI"}, "transaction": {}, "description": {}}
    assert not read_in_full(_reread(notaires, json.dumps(record)))


@pytest.mark.parametrize("module", [avoventes, cessions_etat, info_encheres, petites_affiches], ids=lambda m: m.__name__)
def test_the_detail_task_does_not_take_a_maintenance_page_for_a_full_reading(module) -> None:
    name = module.__name__.rsplit(".", 1)[1]
    client = _Answers(PAGES["maintenance"])
    try:
        _, _, raw = fetch_public_detail(name, URLS[module], {"user_agent": "test"}, {module.BASE_URL: client})
    except ValueError:
        return
    assert not read_in_full(raw)


# Un conflit et une page qui ne donne pas sa description


def _undescribed(url: str, text: str = SHORT) -> dict[str, Any]:
    raw = _page(url, text, description=None)
    assert not read_in_full(raw)
    return raw


@pytest.mark.parametrize("others", [[], [_page(ALPHA, SHORT)]], ids=["une source", "deux sources"])
def test_a_page_that_never_describes_lifts_its_conflict_only_after_a_while(others) -> None:
    url = BETA if others else ALPHA
    catalogue = _collected(*others, _page(url, CONTRADICTORY))
    for _ in range(3):
        assert not _shown(catalogue.read(_undescribed(url)))
    catalogue.hours += UNREAD_PAGE_LIMIT // timedelta(hours=1)
    for _ in range(3):
        sale = catalogue.read(_undescribed(url))
        assert _shown(sale) and CONTRADICTORY not in str(_text(sale))


def test_a_conflict_stated_again_starts_the_wait_again() -> None:
    catalogue = _collected(_page(ALPHA, SHORT), _page(BETA, CONTRADICTORY), _undescribed(BETA))
    catalogue.hours += UNREAD_PAGE_LIMIT // timedelta(hours=1)
    catalogue.read(_page(BETA, CONTRADICTORY))
    assert not _shown(catalogue.read(_undescribed(BETA)))


def test_a_main_page_without_description_still_wins_over_a_fixed_price_read_elsewhere() -> None:
    catalogue = _collected(_page(ALPHA, SHORT), OTHER_FIXED_PRICE)
    assert not _shown(catalogue.stored())
    for _ in range(2):
        assert _shown(catalogue.read(_undescribed(ALPHA)))
        assert not _shown(catalogue.read(OTHER_FIXED_PRICE))


@pytest.mark.parametrize(
    "other", [_page(BETA, CONTRADICTORY), _of_another_property(_page(BETA, SHORT))], ids=["procédure", "autre annonce"]
)
def test_a_main_page_without_description_does_not_lift_the_contradiction_of_another_page(other) -> None:
    catalogue = _collected(_page(ALPHA, SHORT), _page(BETA, SHORT), other)
    for _ in range(3):
        assert not _shown(catalogue.read(_undescribed(ALPHA)))


@pytest.mark.parametrize("text", [FIXED_PRICE, CONTRADICTORY], ids=["prix fixe", "procédure"])
@pytest.mark.parametrize("others", [[], [_page(BETA, SHORT)]], ids=["une source", "deux sources"])
def test_the_conflict_of_the_main_page_waits_for_its_description_or_for_a_while(others, text) -> None:
    catalogue = _collected(_page(ALPHA, text), *others)
    for _ in range(3):
        assert not _shown(catalogue.read(_undescribed(ALPHA)))
    catalogue.hours += UNREAD_PAGE_LIMIT // timedelta(hours=1)
    for _ in range(2):
        assert _shown(catalogue.read(_undescribed(ALPHA)))


def test_the_proof_is_not_written_in_the_database() -> None:
    row = {"raw_payload": {PAGE_DESCRIBED_KEY: True}, "observations": [{"raw_payload": {PAGE_DESCRIBED_KEY: True}}]}
    assert PAGE_DESCRIBED_KEY not in json.dumps(redact_storage_row(deepcopy(row)))
    assert PAGE_DESCRIBED_KEY not in json.dumps(Collected.store(Collected(), Collected().reading(_page(ALPHA, SHORT))).raw_payload)

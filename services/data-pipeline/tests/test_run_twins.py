"""Deux annonces lues dans le même passage : celles qui se réunissent avant la publication (``merge_run_sales``)."""

from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

import pytest
from merged_sale_rounds import hearing

from src import hearing_twin
from src.hearing_twin import merge_run_sales
from src.models import AuctionSale
from src.normalize import normalize_sale

LICITOR = "https://www.licitor.com/annonce/10/20/30/vente/un-appartement/dax/40/1001.html"
AVOVENTES = "https://avoventes.fr/enchere/2002"
VENCH = "https://www.vench.fr/vente-170001-un-appartement-dax.html"
SITES = {LICITOR: "licitor", AVOVENTES: "avoventes", VENCH: "vench"}

STREET = {"address": "12 rue Pasteur, 40100 Dax"}
BIS = {"address": "12 bis rue Pasteur, 40100 Dax"}
CONTACT = {"lawyer_contact": "contact@durand.example"}
LAWYER = {"lawyer_name": "Maître Claire Durand", **CONTACT}
SURFACE = {"surface_m2": "52,30"}


def page(url: str, **facts: Any) -> dict[str, Any]:
    piece = {"url": f"https://{SITES[url]}.test/cahier.pdf", "label": "Cahier des conditions"}
    return {
        "source_name": SITES[url], "source_url": url, "title": "Appartement", "city": "Dax", "postal_code": "40100",
        "address": "Dax", "tribunal": "Tribunal judiciaire de Dax", "tribunal_code": "dax", "property_type": "apartment",
        "starting_price_eur": "60000", "sale_date": hearing(30), "source_detail_status": "complete",
        "documents": [piece], "_checkpoint_checked_at": datetime.now(UTC).isoformat(), **facts,
    }


# Ce que la règle ne réunit pas : un fait sépare les deux annonces, ou rien ne les rattache.
KEPT_APART = {
    "lots en ordinal, une surface inconnue": (
        {**STREET, **SURFACE, "description": "Premier lot : un appartement"}, {"description": "Deuxième lot : un appartement"},
    ),
    "lots en ordinal et en chiffre": ({"description": "Premier lot"}, {"description": "Lot n° 2"}),
    "lots en lettre, même adresse": ({**STREET, "description": "Lot A : appartement"}, {**STREET, "description": "Lot B : appartement"}),
    "surfaces proches sans indice": ({"surface_m2": "50"}, {"surface_m2": "49,2"}),
    "deux avocats": ({**SURFACE, **LAWYER}, {**SURFACE, "lawyer_name": "Maître Paul Martin", **CONTACT}),
}
kept_apart = pytest.mark.parametrize(("first", "second"), KEPT_APART.values(), ids=KEPT_APART)


def _sale(url: str, **facts: Any) -> AuctionSale:
    return normalize_sale(page(url, **facts))


def _joined(first: dict[str, Any], second: dict[str, Any], *others: AuctionSale, known: dict | None = None) -> bool:
    """Les deux annonces font-elles une seule vente, dans les deux ordres de lecture ?"""
    results = []
    for order in ((LICITOR, AVOVENTES), (AVOVENTES, LICITOR)):
        facts = {LICITOR: first, AVOVENTES: second}
        rivals = [other.model_copy(deep=True) for other in others]
        sales = merge_run_sales([*(_sale(url, **facts[url]) for url in order), *rivals], known)
        results.append(any({LICITOR, AVOVENTES} <= set(sale.source_urls) for sale in sales))
        assert len(sales) == 2 + len(others) - results[-1]
    assert results[0] == results[1]
    return results[0]


CLUE = {**SURFACE, **LAWYER}


@kept_apart
def test_two_listings_that_a_fact_separates_or_nothing_links_stay_two(first, second) -> None:
    assert not _joined(first, second)


def test_the_same_surface_and_a_clue_join_two_new_listings() -> None:
    assert _joined({**STREET, **CLUE}, CLUE)
    [sale] = merge_run_sales([_sale(AVOVENTES, **CLUE), _sale(LICITOR, **STREET, **CLUE)])
    assert (sale.dedupe_confidence, sale.address) == ("hearing_twin", "12 rue Pasteur, 40100 Dax")


def test_the_court_is_read_as_the_publication_will_read_it() -> None:
    """La lecture d'une page ne donne que le nom du tribunal : son code n'est posé qu'à la préparation."""
    unknown = {"tribunal_code": None}
    assert _joined({**CLUE, **unknown}, {**CLUE, **unknown})
    assert not _joined({**CLUE, **unknown}, {**CLUE, **unknown, "tribunal": "Tribunal judiciaire de Bordeaux"})


def test_a_listing_that_cannot_be_prepared_joins_nothing(monkeypatch) -> None:
    def fail(_sale: AuctionSale) -> None:
        raise ValueError

    monkeypatch.setattr(hearing_twin, "derive_sale_facts", fail)
    assert not _joined(CLUE, CLUE)


def test_a_page_that_was_not_read_joins_nothing() -> None:
    assert not _joined(CLUE, {**CLUE, "_detail_fetch_failed": True})


def test_a_second_listing_of_one_site_stops_the_pair() -> None:
    rival = _sale(AVOVENTES, source_url="https://avoventes.fr/enchere/2003")
    assert not _joined(CLUE, CLUE, rival)


@pytest.mark.parametrize(
    ("first", "second", "joined"),
    [
        ({}, {}, True),
        ({"lawyer_name": "Maître Claire Durand"}, {"lawyer_name": "Maître Paul Martin"}, True),
        ({"description": "Lot unique"}, {"description": "Lot n° 1"}, True),
        ({"description": "Premier lot"}, {"description": "Appartement"}, True),
        ({"description": "Premier lot"}, {"description": "Lot n° 2"}, False),
        ({"description": "Appartement au 1er étage"}, {"description": "Appartement au 3ème étage"}, False),
    ],
)
def test_one_address_is_one_sale_unless_the_lot_or_the_floor_differs(first, second, joined) -> None:
    assert _joined({**STREET, **first}, {**STREET, **second}) is joined


# --- Déjà en ligne ------------------------------------------------------------------------------


def _online(*rows: tuple[str, ...]) -> dict[str, dict[str, Any]]:
    """Les fiches en ligne, chacune par ses adresses, la principale d'abord."""
    return {url: {"source_url": row[0], "source_urls": list(row)} for row in rows for url in row}


@kept_apart
def test_what_a_published_sale_already_joins_stays_together(first, second) -> None:
    assert _joined(first, second, known=_online((LICITOR, AVOVENTES)))
    assert _joined(first, second, known=_online((VENCH, LICITOR, AVOVENTES)))


def test_the_publication_decides_as_soon_as_one_of_the_two_is_online() -> None:
    for online in ([(LICITOR,)], [(LICITOR,), (AVOVENTES,)]):
        assert not _joined({**STREET, **CLUE}, CLUE, known=_online(*online))


def test_a_page_with_a_sale_of_its_own_does_not_follow_the_other_that_cites_it() -> None:
    known = {**_online((LICITOR, AVOVENTES)), **_online((AVOVENTES,))}
    assert not _joined(CLUE, CLUE, known=known)
    known[AVOVENTES] = known[LICITOR]  # la première fiche lue répond pour cette adresse
    known[VENCH] = {"source_url": AVOVENTES, "source_urls": [AVOVENTES, VENCH]}
    assert not _joined(CLUE, CLUE, known=known)


@pytest.mark.parametrize("change", [{"starting_price_eur": "45000"}, {"sale_date": hearing(60)}, BIS])
def test_pages_of_one_published_sale_that_disagree_are_left_to_the_publication(change) -> None:
    assert not _joined({**STREET, **CLUE}, {**CLUE, **change}, known=_online((LICITOR, AVOVENTES)))

"""Deux annonces lues dans le même passage : celles qui se réunissent avant la publication (``merge_run_sales``)."""

from __future__ import annotations

from datetime import UTC, datetime
from itertools import permutations
from typing import Any

import pytest
from merged_sale_rounds import hearing

from src import hearing_twin, named_home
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
        ({"description": "Appartement au rez-de-chaussée"}, {"description": "Appartement en rez-de-jardin"}, True),
        ({"description": "Appartement au rez-de-chaussée"}, {"description": "Appartement au 1er étage"}, False),
        # Un grand numéro peut être celui de la copropriété.
        ({"description": "Premier lot"}, {"description": "LOT N° 102 : un appartement"}, True),
        ({"description": "Un appartement (lot 45)"}, {"description": "Lot n° 12 : une cave. Un appartement"}, True),
        ({"description": "Lot 45, et lot 3 : une cave"}, {"description": "Premier lot"}, True),
        ({"description": "Lot n° 3"}, {"description": "Lot n° 4"}, False),
        ({"description": "Premier lot, lot n° 45"}, {"description": "Deuxième lot, lot n° 46"}, False),
        ({"rooms_count": 2, "surface_m2": "40"}, {"rooms_count": 3, "surface_m2": "42"}, True),
        ({}, {"property_type": "parking", "title": "Garage"}, False),
        ({}, {"property_type": "commercial", "title": "Local commercial"}, False),
        ({}, {"property_type": None, "title": "Bien immobilier"}, True),
        # Deux sites ne classent pas toujours un même bien sous le même type.
        *(({"property_type": first}, {"property_type": second}, True) for first, second in (
            ("apartment", "house"), ("apartment", "building"), ("house", "building"), ("building", "commercial"),
            ("house", "land"), ("building", "land"), ("parking", "mixed"))),
        *(({"property_type": first}, {"property_type": second}, False) for first, second in (
            ("house", "commercial"), ("land", "apartment"), ("land", "commercial"), ("parking", "house"),
            ("parking", "building"), ("parking", "land"), ("parking", "commercial"))),
    ],
)
def test_one_address_is_one_sale_unless_the_lot_or_the_floor_differs(first, second, joined) -> None:
    assert _joined({**STREET, **first}, {**STREET, **second}) is joined


# --- Déjà en ligne ------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("first", "second"),
    [
        ({"description": "Un appartement (lot 45)"}, {"description": "Lot n° 12 : une cave. Un appartement"}),
        ({"description": "Appartement au rez-de-chaussée"}, {"description": "Appartement en rez-de-jardin"}),
    ],
)
def test_a_doubt_on_the_lot_or_the_floor_joins_nothing_without_an_address(first, second) -> None:
    assert not _joined({**CLUE, **first}, {**CLUE, **second})


@pytest.mark.parametrize(
    ("first", "second"),
    [
        ("8 chemin des Cuers", "8 Chem. des Cuers"), ("8 traverse des Cuers", "8 Trav. des Cuers"),
        ("8 rue de la Porte Neuve", "8 rue de la Prte Neuve"), ("234 avenue d'Auch", "234 avenue d’Auch"),
    ],
)
def test_one_street_written_two_ways_is_one_address(first, second) -> None:
    assert _joined({"address": f"{first}, 40100 Dax"}, {"address": f"{second}, 40100 Dax"})


def _numbered(url: str, number: int, **facts: Any) -> AuctionSale:
    """Une autre page du même site."""
    return _sale(url, **{"source_url": url.replace("1001", f"100{number}").replace("2002", f"200{number}"), **STREET, **facts})


FLAT, GARAGE = {"description": "Un appartement"}, {"property_type": "parking", "title": "Garage", "description": "Un garage"}
HOUSE = {"property_type": "house", "title": "Maison", "description": "Une maison"}
UNSAID = {"property_type": None, "title": "Bien immobilier", "description": "Un bien"}
TWELVE, THIRTEEN = {"description": "Lot n° 12"}, {"description": "Lot n° 13"}


@pytest.mark.parametrize(
    ("first", "second", "joined"),
    [(FLAT, GARAGE, True), (FLAT, HOUSE, True), (TWELVE, THIRTEEN, True), ({"surface_m2": "40,12"}, {"surface_m2": "45,30"}, True), (FLAT, FLAT, False)],
    ids=["types", "types proches", "lots", "surfaces", "rien ne les distingue"],
)
def test_two_properties_on_two_sites_at_one_address_never_mix(first, second, joined) -> None:
    pages = [(url, number, facts) for url in (LICITOR, AVOVENTES) for number, facts in ((1, first), (2, second))]
    for order in permutations(pages):
        sales = merge_run_sales([_numbered(url, number, **facts) for url, number, facts in order])
        numbers = sorted(sorted(url.rstrip(".html")[-1] for url in sale.source_urls) for sale in sales)
        assert numbers == ([["1", "1"], ["2", "2"]] if joined else [["1"], ["1"], ["2"], ["2"]])


@pytest.mark.parametrize("middle", [{"property_type": "building", "title": "Immeuble", "description": "Un immeuble"}, UNSAID])
def test_a_type_close_to_two_others_does_not_join_them(middle) -> None:
    shop = {"property_type": "commercial", "title": "Local commercial", "description": "Un local"}
    pages = [{**STREET, **facts, "source_url": url} for url, facts in ((LICITOR, FLAT), (AVOVENTES, middle), (VENCH, shop))]
    for order in permutations(pages):
        assert len(merge_run_sales([_sale(facts["source_url"], **facts) for facts in order])) == 3


def test_a_type_left_unsaid_beside_a_close_one_joins_nothing() -> None:
    pages = [(LICITOR, 1, HOUSE), (LICITOR, 2, UNSAID), (AVOVENTES, 1, FLAT)]
    for order in permutations(pages):
        assert len(merge_run_sales([_numbered(url, number, **facts) for url, number, facts in order])) == 3


def test_the_texts_of_one_address_are_read_once_each(monkeypatch) -> None:
    read: list[str] = []
    claims = named_home.unit_floor_claims
    monkeypatch.setattr(named_home, "unit_floor_claims", lambda text, kind: read.append(text) or claims(text, kind))
    texts = [{"description": f"Appartement avec {number} fenêtres"} for number in range(12)]
    merge_run_sales([_numbered(url, number, **facts) for url in (LICITOR, AVOVENTES) for number, facts in enumerate(texts)])
    assert 12 <= len(read) == len(set(read))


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


def test_two_sales_online_at_one_address_each_keep_their_listing() -> None:
    two_rows = _online((LICITOR,), (AVOVENTES,))
    assert _joined(STREET, STREET, known=_online((LICITOR,)))
    assert not _joined(STREET, STREET, known=two_rows)
    assert not _joined({**STREET, **SURFACE}, {**STREET, **SURFACE}, known=two_rows)


def test_a_pair_that_the_database_holds_back_is_left_to_the_publication() -> None:
    sales = [_sale(LICITOR, **STREET, **CLUE), _sale(AVOVENTES, **CLUE)]
    assert len(merge_run_sales(sales, free_to_join=lambda pairs: [])) == 2
    assert len(merge_run_sales(sales, free_to_join=lambda pairs: pairs)) == 1


@pytest.mark.parametrize("change", [{"starting_price_eur": "45000"}, {"sale_date": hearing(60)}, BIS])
def test_pages_of_one_published_sale_that_disagree_are_left_to_the_publication(change) -> None:
    assert not _joined({**STREET, **CLUE}, {**CLUE, **change}, known=_online((LICITOR, AVOVENTES)))

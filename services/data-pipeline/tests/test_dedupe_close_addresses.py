"""Deux annonces dont l'adresse diffère à peine : proposées par le balayage seul, si rien de connu ne les distingue."""

from __future__ import annotations

from itertools import permutations

import pytest

from src.dedupe import merge_duplicate_sales
from src.dedupe_close_addresses import CLOSE_ADDRESS_CONFIDENCE, contradicts, merge_close_addresses
from src.normalize import normalize_sale
from src.publication_identity import conflicting_identity
from src.storage.duplicate_sweep import build_plan, candidate_lines, candidates_as_dicts, markdown_summary

HEARING = "mardi 10 novembre 2026 à 14h"


class _NoAlias:
    def protected_source_urls(self):
        return frozenset()


def _sale(source: str, address: str, number: int = 1, court: str | None = "court", **fields: object):
    raw = {
        "source_name": source,
        "source_url": f"https://{source}.test/annonce/{number}",
        "address": address,
        "sale_date": HEARING,
        **fields,
    }
    sale = normalize_sale({key: value for key, value in raw.items() if value is not None})
    sale.tribunal_code = court
    sale.id = f"{source}-{number}"
    return sale


def _commercial(source: str, address: str, number: int = 1, **fields: object):
    facts = {
        "city": "Sète", "department": "34", "property_type": "commercial", "surface_m2": "20,09",
        "starting_price_eur": "5 000 €",
    }
    return _sale(source, address, number, **{**facts, **fields})


def _house(source: str, address: str, number: int = 1, **fields: object):
    facts = {
        "city": "Montréal", "department": "11", "property_type": "house", "surface_m2": "65",
        "starting_price_eur": "9 000 €",
    }
    return _sale(source, address, number, **{**facts, **fields})


def _flat(source: str, address: str, number: int = 1, **fields: object):
    facts = {
        "city": "Montreuil", "department": "93", "property_type": "apartment", "surface_m2": "39,36",
        "starting_price_eur": "55 000 €",
    }
    return _sale(source, address, number, **{**facts, **fields})


def _range_pair():
    return [
        _commercial("avoventes", "24, rue Pierre Sémard, 34200 SETЕ", city="SETЕ", postal_code="34200"),
        _commercial("licitor", "22/24, rue Pierre Sémard, Sète"),
    ]


def _misspelt_pair():
    known = _house("info_encheres", "4 Rue Verte de Cers 11290 MONTREAL", city="MONTREAL", postal_code="11290")
    for number, source in enumerate(("licitor", "encheres_immobilieres"), start=2):
        url = f"https://{source}.test/annonce/{number}"
        known.source_urls.append(url)
        known.observations.append({"source_name": source, "source_url": url})
    return [known, _house("avoventes", "4 Rue Vrte de Cers, 11290 Montréal, France", court=None, postal_code="11290")]


def _two_numbers_pair():
    return [
        _flat("licitor", "19, place du Général de Gaulle, Montreuil"),
        _flat("avoventes", "23 Pl. du Général de Gaulle, 93100 Montreuil, France", postal_code="93100"),
    ]


def _plan(sales, **options: object):
    return build_plan([sale.model_copy(deep=True) for sale in sales], _NoAlias(), **{"to_review": True, **options})


def _groups(sales) -> set[frozenset[str]]:
    groups = _plan(sales).groups
    assert all(group.reason == CLOSE_ADDRESS_CONFIDENCE for group in groups)
    return {frozenset({group.primary.id, *(row.id for row in group.secondaries)}) for group in groups}


@pytest.mark.parametrize("pair", [_range_pair, _misspelt_pair, _two_numbers_pair])
def test_the_sweep_proposes_the_pair_whatever_the_reading_order(pair) -> None:
    sales = pair()
    # Même commune, même audience, autre mise à prix : une autre vente, qui n'empêche rien.
    neighbour = _sale("vench", "8 rue Haute", 9, city=sales[0].city, property_type="house", starting_price_eur="70 000 €")

    results = [_plan(order) for order in permutations([*sales, neighbour])]

    kept_and_removed = {(group.primary.id, *(row.id for row in group.secondaries)) for plan in results for group in plan.groups}
    assert len(kept_and_removed) == 1
    assert set(kept_and_removed.pop()) == {sale.id for sale in sales}


@pytest.mark.parametrize(
    ("pair", "gaps", "street"),
    [
        (_range_pair, {"numéro 24 / plage 22/24, même voie", "plage 22/24 / numéro 24, même voie"}, "mard"),
        (_misspelt_pair, {"voie écrite autrement, même numéro"}, "cers"),
        (_two_numbers_pair, {"numéro 19 / numéro 23, même voie", "numéro 23 / numéro 19, même voie"}, "gaulle"),
    ],
)
def test_the_report_shows_the_gap_and_both_links_but_never_the_street(pair, gaps, street) -> None:
    sales = pair()
    plan = _plan(sales)
    reports = [candidate_lines(plan)[0], markdown_summary(plan), str(candidates_as_dicts(plan))]

    assert plan.groups[0].detail in gaps
    for report in reports:
        assert f"({plan.groups[0].detail})" in report
        assert all(sale.source_url in report for sale in sales)
        assert street not in report.lower()
        assert "tout le reste" not in report


@pytest.mark.parametrize("pair", [_range_pair, _misspelt_pair, _two_numbers_pair])
def test_only_the_reviewed_sweep_joins_the_pair(pair) -> None:
    assert len(merge_duplicate_sales(pair())) == 2
    assert build_plan(pair(), _NoAlias()).groups == []


@pytest.mark.parametrize(
    ("number", "proposed"), [("19 bis", True), ("21", True), ("23", True), ("15", True), ("20", False), ("25", False), ("187", False)]
)
def test_two_numbers_must_be_neighbours_on_the_same_side(number: str, proposed: bool) -> None:
    sales = [_flat("licitor", "19 avenue Carnot, Montreuil"), _flat("avoventes", f"{number} avenue Carnot, Montreuil")]

    assert bool(_groups(sales)) is proposed


@pytest.mark.parametrize(
    ("first", "second", "compatible"),
    [
        ({"description": "Bâtiment A"}, {"description": "bât. B"}, False),
        ({"description": "BATIMENT N° 1"}, {"description": "Bâtiment 2"}, False),
        ({"description": "Bâtiment A"}, {"description": "Bâtiment A, cave"}, True),
        ({"description": "Bâtiment A"}, {"description": "Bâtiment à usage d'habitation"}, True),
        ({"description": "Bâtiment B"}, {"description": "BATIMENT A USAGE D'HABITATION"}, True),
        ({"description": "Bâtiment B"}, {"description": "Le bâtiment a été rénové, bâtiment d'habitation"}, True),
        ({"description": "Escalier A"}, {"description": "escalier 2"}, False),
        ({"description": "Appartement n° 3"}, {"description": "Appt 7"}, False),
        ({"description": "Appartement n° 3"}, {"description": "Appartement"}, True),
        ({"description": "Appartement n° 3"}, {"description": "Appartement 2 pièces"}, True),
        ({"description": "Appartement n° 3"}, {"description": "Appartement T2, appartement 39,36 m²"}, True),
        ({"description": "Porte 3"}, {"description": "Porte 7"}, False),
        ({"description": "Entrée A"}, {"description": "Entrée B"}, False),
        ({"description": "Cage A"}, {"description": "Escalier B"}, False),
        ({"description": "Local n° 3"}, {"description": "Local n° 7"}, False),
        ({"description": "Box n° 3"}, {"description": "Box n° 7"}, False),
        ({"description": "Logement n° 3"}, {"description": "Appartement n° 7"}, False),
        ({"description": "Villa n° 3"}, {"description": "Villa n° 5"}, False),
        ({"description": "Cave n° 1"}, {"description": "Cave n° 9"}, False),
        ({"description": "Parking n° 1"}, {"description": "Parking n° 9"}, False),
        ({"description": "Escalier gauche"}, {"description": "Escalier de droite"}, False),
        ({"description": "Bâtiments A"}, {"description": "Bâtiments B"}, False),
        ({"description": "Bâtiments A et B"}, {"description": "Bâtiment B"}, True),
        ({"description": "Caves n° 3 et 4"}, {"description": "Cave n° 4"}, True),
        ({"description": "Caves n° 3 et 4"}, {"description": "Cave n° 5"}, False),
        ({"description": "Cave n° 4"}, {"description": "Cave de 12 m², cave 12 m², porte d'entrée"}, True),
        ({"description": "Parking n° 4"}, {"description": "Parking 2 places"}, True),
        ({"description": "Locaux 3 et 5"}, {"description": "Locaux 3, 5, 7"}, True),
        ({"description": "Locaux 3 et 5"}, {"description": "Locaux 3 et 7"}, False),
        ({"description": "Parcelle AB n° 123"}, {"description": "Parcelle AB n° 124"}, False),
        ({"description": "Parcelle n° 123"}, {"description": "Parcelle n° 124"}, False),
        ({"description": "Parcelle AB n° 123"}, {"description": "Cadastré section AB n° 123"}, True),
        ({"land_surface_m2": 200}, {"land_surface_m2": 900}, False),
        ({"land_surface_m2": 200}, {}, True),
        ({"carrez_surface_m2": 30}, {"carrez_surface_m2": 50}, False),
        ({"app_surface_kind": "land"}, {"app_surface_kind": "habitable"}, False),
        ({"postal_code": "93100"}, {"postal_code": "93170"}, False),
        ({"rooms_count": 2}, {"rooms_count": 3}, False),
        ({"rooms_count": 2}, {"rooms_count": 2}, True),
        ({"rooms_count": 2}, {}, True),
        ({"occupancy_status": "vacant"}, {"occupancy_status": "rented"}, False),
        ({"occupancy_status": "owner_occupied"}, {"occupancy_status": "rented"}, False),
        ({"occupancy_status": "occupied"}, {"occupancy_status": "rented"}, True),
        ({"occupancy_status": "vacant"}, {"occupancy_status": "unknown"}, True),
        ({"occupancy_status": "vacant"}, {}, True),
    ],
)
@pytest.mark.parametrize("pair", [_two_numbers_pair, _range_pair])
def test_a_home_known_as_another_on_both_sides_is_never_proposed(pair, first, second, compatible) -> None:
    sales = pair()
    for sale, facts in zip(sales, (first, second), strict=True):
        for name, value in facts.items():
            setattr(sale, name, value)

    assert bool(_groups(sales)) is compatible


@pytest.mark.parametrize("pair", [_range_pair, _misspelt_pair, _two_numbers_pair])
def test_each_page_still_updates_the_merged_sale_at_the_next_collection(pair) -> None:
    [merged], _details = merge_close_addresses(pair())

    assert not any(conflicting_identity(merged, page) for page in pair())


def test_a_partial_reading_proposes_nothing() -> None:
    assert _plan(_two_numbers_pair(), truncated=True).groups == []


@pytest.mark.parametrize("written", ["22/24", "22-24", "22 à 24", "22 et 24"])
@pytest.mark.parametrize(("number", "named"), [("22", True), ("24", True), ("23", False), ("22 bis", False), ("4", False)])
def test_a_range_names_its_bounds_only(written: str, number: str, named: bool) -> None:
    sales = [
        _commercial("licitor", f"{written} rue Pierre Sémard, Sète", surface_m2="20"),
        _commercial("avoventes", f"{number} rue Pierre Sémard, 34200 Sète", surface_m2="20"),
    ]

    assert bool(_groups(sales)) is named


@pytest.mark.parametrize(
    ("first", "second"),
    [
        ("4 rue Pasteur", "4 rue Pastour"),  # une lettre remplacée : une autre voie
        ("4 rue Martin", "4 rue Martins"),
        ("4 rue Martin", "4 rue Marin"),
        ("4 rue de la Marine", "4 rue de la Marne"),
        ("4 rue Romain", "4 rue Roman"),
        ("4 rue du Pont", "4 rue du Pot"),
        ("4 rue des Forts", "4 rue des Forêts"),
        ("4 rue des Ports", "4 rue des Portes"),
        ("4 rue des Saints", "4 rue des Saintes"),
        ("4 rue Ernst", "4 rue Ernest"),
        ("4 rue Strasse", "4 rue Satrasse"),  # « Str » commence de vrais mots
        ("4 rue Porte de Cers", "6 rue Prte de Cers"),
        ("4 rue Pasteur", "14 rue Pasteur"),  # surface entière
        ("4 rue Pasteur", "4 rue Pasteur bâtiment B"),
        ("4 rue Pasteur bâtiment A", "4 rue Pasteur bâtiment B"),
        ("4/2 rue Pasteur", "4 rue Pasteur"),  # numéro et bâtiment, pas une plage
        ("Lot 4, 8 rue Pasteur", "4 rue Pasteur"),
        ("rue du 11 novembre", "11 rue du 11 novembre"),
        ("4 rue du 11 novembre", "4 rue du 1 novembre"),
    ],
)
def test_neighbouring_addresses_stay_apart(first: str, second: str) -> None:
    assert _groups([_house("licitor", f"{first}, Montréal"), _house("avoventes", f"{second}, 11290 Montréal")]) == set()


@pytest.mark.parametrize("surface", ["65", "65,5", None])
def test_two_numbers_need_a_surface_to_the_hundredth(surface: str | None) -> None:
    sales = [
        _flat("licitor", "19 place Carnot, Montreuil", surface_m2=surface),
        _flat("avoventes", "23 place Carnot, Montreuil", surface_m2=surface),
    ]

    assert _groups(sales) == set()


@pytest.mark.parametrize(
    "change",
    [
        {"sale_date": "mardi 10 novembre 2026 à 15h"},
        {"sale_date": "10/11/2026"},
        {"starting_price_eur": "55 001 €"},
        {"starting_price_eur": None},
        {"property_type": "house"},
        {"property_type": None},
        {"surface_m2": "39,37"},
        {"surface_m2": None},
        {"city": "Bagnolet", "address": "23 place du Général de Gaulle, 93170 Bagnolet", "postal_code": "93170"},
        {"department": "62", "address": "23 place du Général de Gaulle, 62170 Montreuil", "postal_code": "62170"},
        {"department": None, "address": "23 place du Général de Gaulle, Montreuil", "postal_code": None},
        {"court": "other_court"},
        {"lot_number": "2"},
    ],
)
def test_one_fact_unknown_or_different_keeps_the_pair_apart(change: dict[str, object]) -> None:
    first = _flat("licitor", "19, place du Général de Gaulle, Montreuil", lot_number="1")
    fields = {"address": "23 Pl. du Général de Gaulle, 93100 Montreuil", "postal_code": "93100", **change}

    assert _groups([first, _flat("avoventes", number=1, **fields)]) == set()


@pytest.mark.parametrize("court", [None, "other", "unknown"])
def test_a_court_unknown_on_both_sides_proves_nothing(court: str | None) -> None:
    sales = _two_numbers_pair()
    for sale in sales:
        sale.tribunal_code = court

    assert _groups(sales) == set()


@pytest.mark.parametrize(
    ("first", "second", "compatible"),
    [
        ("Lot n° 12 de la copropriété", "Lot n° 14 de la copropriété", False),
        ("Lots 12 et 45", "Lot numéro 12", True),
        ("Appartement au 2ème étage", "Appartement au 4ème étage", False),
        ("Cadastré section AB n° 123", "Cadastré section AB n° 124", False),
        ("Cadastré section AB n° 123", "Section AB numéro 123, contenance de 5a 40ca", True),
        ("RG n° 25/00123", "N° RG 25/00124", False),
        ("RG n° 25/00123", "N° RG 2025/123", True),
        ("RG n° 25/00123", "Lot n° 14", True),
    ],
)
def test_references_read_in_both_texts_must_agree(first: str, second: str, compatible: bool) -> None:
    licitor, avoventes = _two_numbers_pair()
    licitor.description, avoventes.description = first, second

    assert bool(_groups([licitor, avoventes])) is compatible


@pytest.mark.parametrize(
    ("lawyer", "compatible"),
    [("SCP Durand et associés", True), ("Me Paul Martin", False), ("SCP Martin et associés", False), (None, True)],
)
def test_two_known_lawyers_must_share_a_name(lawyer: str | None, compatible: bool) -> None:
    licitor, avoventes = _two_numbers_pair()
    licitor.lawyer_name, avoventes.lawyer_name = "Cabinet Claire Durand et associés", lawyer

    assert bool(_groups([licitor, avoventes])) is compatible


@pytest.mark.parametrize("surface", ["39,36", "39", None])
@pytest.mark.parametrize(
    ("source", "address"),
    [
        ("licitor", "19 place du Général de Gaulle, Montreuil"),
        ("avoventes", "23 place du Général de Gaulle, Montreuil"),
        ("vench", "21 place du Général de Gaulle, Montreuil"),
        ("vench", "3 rue Haute, Montreuil"),
        ("vench", "Montreuil"),
    ],
)
def test_a_third_possible_sale_of_the_hearing_stops_the_pair(source: str, address: str, surface: str | None) -> None:
    sales = [*_two_numbers_pair(), _flat(source, address, 2, surface_m2=surface)]

    for order in permutations(sales):
        assert _groups(order) == set()


def test_a_third_source_already_joined_by_its_exact_address_is_no_other_candidate() -> None:
    sales = [*_two_numbers_pair(), _flat("vench", "19 place du Général de Gaulle, Montreuil", 2)]

    assert all(_groups(order) == {frozenset({"licitor-1", "avoventes-1", "vench-2"})} for order in permutations(sales))


def test_two_lots_of_one_source_stay_apart_even_through_a_merged_sale() -> None:
    assert _groups([_flat("licitor", "19 place Carnot, Montreuil"), _flat("licitor", "23 place Carnot, Montreuil", 2)]) == set()

    merged, other = _misspelt_pair()
    merged.observations.append({"source_name": "avoventes", "source_url": "https://avoventes.test/annonce/7"})
    assert _groups([merged, other]) == set()


@pytest.mark.parametrize(
    ("text", "compatible"),
    [
        ("Appartement\n12 rue du Port", True),
        ("Appartement 12 bis, allée du Port", True),
        ("Appartement\n12 Chaussée du Port", True),
        ("Appartement 12, rue du Port", True),
        ("Appartement n° 12\nRésidence du Port", False),
    ],
)
def test_the_number_of_the_street_is_not_the_number_of_the_flat(text: str, compatible: bool) -> None:
    flat = _commercial("licitor", "2 rue du Port, 34200 Sète", raw_text="Appartement n° 7")
    other = _commercial("avoventes", "2 rue du Port, 34200 Sète", raw_text=text)
    assert contradicts(flat, other) is not compatible

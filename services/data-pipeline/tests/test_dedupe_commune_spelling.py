"""Une même vente écrite de deux façons : lettre d'un autre alphabet, commune sans accent, surface abrégée.

Et l'inverse : deux lots distincts d'une même audience restent deux fiches, même quand presque tout concorde.
"""

from __future__ import annotations

import pytest

from src import municipality_location
from src.dedupe import SWEEP_STRICT_EXCLUDED_SOURCES, SWEEP_STRICT_MAX_GROUP, merge_duplicate_sales, same_property_among
from src.models import AuctionSale
from src.normalize import normalize_sale
from src.text_folding import with_latin_letters
from src.tribunal import LABEL_CONFLICT_KEY, TRIBUNAL_DEDUCED_FLAG

COURT = "justice_tj_1_99"
CYRILLIC_IE = "\u0415"
URLS = {
    "avoventes": "https://avoventes.fr/enchere/{}",
    "licitor": "https://www.licitor.com/annonce/{}.html",
    "info_encheres": "https://www.info-encheres.com/vente-{}.html",
    "vench": "https://www.vench.fr/vente-{}-un-bien.html",
}


@pytest.fixture(autouse=True)
def _communes(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(municipality_location, "_INDEX", municipality_location._Index([]))


def _sale(source: str, number: int = 1, **fields: object) -> AuctionSale:
    court = fields.pop("court", COURT)
    kind = fields.pop("kind", None)
    sale = normalize_sale({
        "source_name": source,
        "source_url": URLS[source].format(number),
        "property_type": "apartment",
        "starting_price_eur": "30 000 €",
        "sale_date": "mardi 5 janvier 2027 à 14h",
        **fields,
    })
    sale.tribunal_code = court
    sale.app_surface_kind = kind or sale.app_surface_kind
    return sale


def _sweep(*sales: AuctionSale) -> list[AuctionSale]:
    """Le passage du balayage, avec ses restrictions."""
    return merge_duplicate_sales(
        [sale.model_copy(deep=True) for sale in sales],
        strict_excluded_sources=SWEEP_STRICT_EXCLUDED_SOURCES,
        strict_max_group=SWEEP_STRICT_MAX_GROUP,
    )


# --- lettre d'un autre alphabet ----------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("text", "repaired"),
    [
        (f"VILL{CYRILLIC_IE}", "VILLE"),
        (f"3 rue Haute, 34990 VILL{CYRILLIC_IE}, France", "3 rue Haute, 34990 VILLE, France"),
        ("Orl\u0435ans", "Orleans"),
        ("Be\u0301ziers", "Be\u0301ziers"),
        ("Saint-Étienne", "Saint-Étienne"),
        ("L’Haÿ-les-Roses", "L’Haÿ-les-Roses"),
        ("Москва", "Москва"),
        ("Ελλάδα", "Ελλάδα"),
        ("SQLтест", "SQLтест"),
        ("PAR\u0418S", "PAR\u0418S"),
    ],
)
def test_only_a_foreign_letter_inside_a_latin_word_is_repaired(text: str, repaired: str) -> None:
    assert with_latin_letters(text) == repaired


def test_the_commune_is_repaired_when_a_listing_or_a_stored_row_is_read() -> None:
    fields = {"city": f"VILL{CYRILLIC_IE}", "address": f"3 rue Haute, 34990 VILL{CYRILLIC_IE}, France"}
    stored = AuctionSale(source_name="avoventes", source_url=URLS["avoventes"].format(1), **fields)

    for sale in (_sale("avoventes", **fields), stored):
        assert sale.city == "VILLE"
        assert "VILLE" in (sale.address or "")


def test_a_listing_without_street_joins_the_sale_whose_commune_has_a_foreign_letter() -> None:
    named = _sale(
        "avoventes", city=f"VILL{CYRILLIC_IE}", postal_code="34990", address="3 rue Haute", surface_m2="21,07"
    )
    bare = _sale("vench", city="Ville", postal_code="34990", address="Ville", surface_m2="21,07")

    assert len(_sweep(named, bare)) == 1


# --- commune écrite avec ou sans accent --------------------------------------------------------------------


@pytest.mark.parametrize(
    ("first", "second"),
    [
        (
            {"city": "Montreal", "postal_code": "11990", "address": "3 rue Haute, 11990 Montréal"},
            {"city": "Montréal", "postal_code": "11990", "address": "3 rue Haute 11990 MONTREAL"},
        ),
        (
            {"city": f"SET{CYRILLIC_IE}", "postal_code": "34990", "address": f"3 rue Haute, 34990 SET{CYRILLIC_IE}"},
            {"city": "Sète", "postal_code": "34990", "address": "3 rue Haute, Sète"},
        ),
        # La voie porte aussi le nom de la commune.
        (
            {"city": "Montreal", "postal_code": "11990", "address": "14 rue de Montréal, 11990 Montréal"},
            {"city": "Montréal", "postal_code": "11990", "address": "14 rue de Montreal - 11990 Montreal"},
        ),
        # Le même quartier des deux côtés.
        (
            {"city": "Sete", "postal_code": "34990", "address": "3 rue Haute, 34990 Sète-Bellevue"},
            {"city": "Sète", "postal_code": "34990", "address": "3 rue Haute, 34990 SETE-BELLEVUE"},
        ),
        # Autre nom relu de la même commune.
        (
            {"city": "Montreuil", "postal_code": "93990", "address": "8 rue Basse, 93990 Montreuil"},
            {"city": "Montreuil", "postal_code": "93990", "address": "8 rue Basse, 93990 Montreuil-sous-Bois"},
        ),
        # Sans code postal, avec la commune au bout ou en tête.
        (
            {"city": "Montreal", "department": "11", "address": "3 rue Haute Montréal"},
            {"city": "Montréal", "department": "11", "address": "Montreal, 3 rue Haute"},
        ),
    ],
)
def test_the_same_address_matches_whatever_the_spelling_of_its_commune(first: dict, second: dict) -> None:
    assert len(_sweep(_sale("info_encheres", **first), _sale("licitor", **second))) == 1


@pytest.mark.parametrize(
    ("first", "second"),
    [
        # Deux quartiers, ou un quartier et la commune seule.
        ("3 rue Haute, 93990 Montreuil-Bellevue", "3 rue Haute, 93990 Montreuil-Centre"),
        ("3 rue Haute, 93990 Montreuil-Bellevue", "3 rue Haute, 93990 Montreuil"),
        # Le nom de la commune fait partie de celui de la voie.
        ("14 rue de Montréuil Nord, 93990 Montreuil", "14 rue Nord, 93990 Montreuil"),
        ("8 rue de Montréuil-Bellay, 93990 Montreuil", "8 rue Bellay, 93990 Montreuil"),
        ("14 rue de Montréuil, 93990 Montreuil", "14 rue du Vieux Montréuil, 93990 Montreuil"),
    ],
)
def test_another_district_or_another_street_is_another_address(first: str, second: str) -> None:
    place = {"city": "Montreuil", "postal_code": "93990"}
    for court in (COURT, "justice_tj_1_98"):
        pair = _sale("licitor", address=first, **place), _sale("info_encheres", address=second, court=court, **place)

        assert len(_sweep(*pair)) == 2


def test_a_listing_that_only_names_a_district_is_not_absorbed_by_a_street_of_the_commune() -> None:
    place = {"city": "Montreuil", "postal_code": "93990"}
    district = _sale("vench", address="93990 Montreuil-Bellevue", **place)

    assert len(_sweep(district, _sale("licitor", address="8 rue Basse, 93990 Montreuil", **place))) == 2


@pytest.mark.parametrize(
    ("first", "second"),
    [
        ({"city": "Saint-Denis (93)", "address": "3 rue Haute"}, {"city": "Saint-Denis (974)", "address": "3 rue Haute"}),
        (
            {"city": "Saint-Denis", "address": "3 rue Haute, Saint-Denis (93)"},
            {"city": "Saint-Denis", "address": "3 rue Haute, Saint-Denis (974)"},
        ),
        (
            {"city": "Montréal", "postal_code": "11990", "address": "3 rue Haute, 11990 Montreal"},
            {"city": "Montréal", "postal_code": "32990", "address": "3 rue Haute, 32990 Montréal"},
        ),
        (
            {"city": "Montréal", "department": "11", "address": "3 rue Haute"},
            {"city": "Montréal", "department": "32", "address": "3 rue Haute"},
        ),
        ({"city": "Les Angles (30)", "address": "3 rue Haute"}, {"city": "Angles (34)", "address": "3 rue Haute"}),
    ],
)
def test_two_communes_of_the_same_name_stay_apart(first: dict, second: dict) -> None:
    for courts in ((COURT, COURT), (COURT, "justice_tj_1_98")):
        pair = [_sale(source, court=court, **fields)
                for source, court, fields in zip(("licitor", "info_encheres"), courts, (first, second), strict=True)]

        assert len(_sweep(*pair)) == 2


def test_another_postal_code_of_the_same_department_is_not_a_refusal() -> None:
    first = _sale("licitor", city="Ville", postal_code="93990", address="3 rue Haute, 93990 Ville")
    second = _sale("info_encheres", city="Ville", postal_code="93991", address="3 rue Haute, 93991 Ville")

    assert len(_sweep(first, second)) == 1


# --- tribunaux ---------------------------------------------------------------------------------------------

HOUSE = {"city": "Ville", "postal_code": "93990", "address": "8 rue Basse"}


def test_two_known_courts_keep_the_same_address_apart() -> None:
    assert len(_sweep(_sale("licitor", **HOUSE), _sale("info_encheres", court="justice_tj_1_98", **HOUSE))) == 2
    assert len(_sweep(_sale("licitor", **HOUSE), _sale("info_encheres", court=None, **HOUSE))) == 1


def test_one_sale_whose_court_was_deduced_two_ways_is_still_one_sale() -> None:
    named = _sale("licitor", court="justice_tj_1_98", **HOUSE)
    # Même libellé, remplacé par le tribunal du code INSEE de la commune.
    replaced = _sale("info_encheres", **HOUSE)
    replaced.raw_payload[LABEL_CONFLICT_KEY] = {"source_court_code": "justice_tj_1_98", "competent_court_code": COURT}
    # Tribunal tiré d'un simple lieu de vente.
    venue = _sale("info_encheres", **HOUSE)
    venue.quality_flags.append(TRIBUNAL_DEDUCED_FLAG)

    assert len(_sweep(named, replaced)) == 1
    assert len(_sweep(named, venue)) == 1


# --- deux lots distincts : jamais réunis -------------------------------------------------------------------

LOT = {"city": "Ville", "postal_code": "93990"}


@pytest.mark.parametrize(
    ("first", "second"),
    [
        # Même audience, même tribunal, même mise à prix, même surface : deux adresses.
        ({"address": "8 rue Basse", "surface_m2": "39,07"}, {"address": "21 rue Haute", "surface_m2": "39,07"}),
        # Même immeuble : deux surfaces mesurées au centième.
        ({"address": "8 rue Basse", "surface_m2": "39,07"}, {"address": "8 rue Basse", "surface_m2": "40,21"}),
        # Sans adresse d'un côté.
        ({"address": "8 rue Basse", "surface_m2": "39,07"}, {"surface_m2": "40,21"}),
        # Deux bâtiments d'une même résidence.
        ({"address": "8 rue Basse, bâtiment A"}, {"address": "8 rue Basse, bâtiment B"}),
        # Numéros de lot connus.
        ({"address": "8 rue Basse", "lot_number": "1"}, {"address": "8 rue Basse", "lot_number": "2"}),
        # Même rue dans deux communes du même tribunal.
        ({"address": "8 rue Basse"}, {"address": "8 rue Basse", "city": "Bourg", "postal_code": "93991"}),
    ],
)
def test_two_lots_of_one_hearing_stay_apart(first: dict, second: dict) -> None:
    for other_source in ("info_encheres", "vench"):
        pair = _sale("licitor", **{**LOT, **first}), _sale(other_source, **{**LOT, **second})

        assert len(_sweep(*pair)) == 2


def test_a_listing_that_could_be_either_of_two_lots_joins_neither() -> None:
    lots = [_sale("licitor", number, **LOT, surface_m2="39,07") for number in (1, 2)]

    assert len(_sweep(*lots, _sale("info_encheres", **LOT, surface_m2="39,07"))) == 3


@pytest.mark.parametrize("street", [{}, {"address": "8 rue Basse"}])
def test_a_different_surface_never_designates_the_remaining_listing(street: dict) -> None:
    ours = _sale("info_encheres", **LOT, **street, surface_m2="39,07")
    lots = [_sale("licitor", number, **LOT, **street, surface_m2=surface) for number, surface in ((1, "40,21"), (2, "40"))]

    assert len(_sweep(ours, *lots)) == 3


def test_a_different_surface_does_not_make_a_stored_sale_the_only_candidate() -> None:
    ours = _sale("info_encheres", **LOT, address="8 rue Basse", surface_m2="39,07")
    close, other, same = (
        _sale("licitor", number, **LOT, address="8 rue Basse", surface_m2=surface)
        for number, surface in ((1, "40"), (2, "40,21"), (3, "39,07"))
    )

    assert same_property_among([close, other], ours) == [close, other]
    assert same_property_among([other], ours) == []
    assert same_property_among([close, other, same], ours) == [same]


@pytest.mark.parametrize(
    ("first", "second", "kinds", "one_sale"),
    [
        ("39,07", "39", (None, None), True),
        ("39,07", "39,1", (None, None), True),
        ("71,69", "71,6", (None, None), True),  # coupé, non arrondi
        ("71,69", "75,20", ("carrez", "habitable"), True),
        ("71,69", "75,20", ("carrez", "built"), True),
        ("71,69", "75,20", ("built", "habitable"), True),
        ("71,69", "75,20", ("built", "built"), False),
        ("71,69", "75,20", ("carrez", "carrez"), False),
        ("71,69", "74,5", ("habitable", "habitable"), False),
        ("65,43", "65,34", (None, None), False),
    ],
)
def test_only_two_precise_surfaces_of_one_kind_can_differ(first: str, second: str, kinds: tuple, one_sale: bool) -> None:
    pair = [
        _sale(source, **LOT, address="8 rue Basse", surface_m2=surface, kind=kind)
        for source, surface, kind in zip(("licitor", "info_encheres"), (first, second), kinds, strict=True)
    ]

    assert (len(_sweep(*pair)) == 1) is one_sale

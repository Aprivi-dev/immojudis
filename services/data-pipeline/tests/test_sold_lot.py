"""Le lot vendu et les lots nommés par une citation (``src.sold_lot``)."""

from __future__ import annotations

import pytest

from src.sold_lot import (
    SoldLot,
    lot_numbers_named,
    names_another_lot,
    sale_lot_letters_named,
    sale_lot_numbers_named,
    sold_lot_from_sale,
)

LOT_1 = {"status": "selected", "lot_number": 1, "lot_count": 2, "lot_label": "1er lot de vente", "lot_text": "…"}


def test_sold_lot_is_known_only_when_the_listing_designates_it() -> None:
    lot = sold_lot_from_sale("apartment", "Nice", LOT_1)
    assert lot == SoldLot(1, 2, "1er lot de vente", "apartment", "Nice")
    assert sold_lot_from_sale("apartment", "Nice", None) is None  # one-lot sale
    assert sold_lot_from_sale("apartment", "Nice", {"status": "ambiguous", "lot_count": 2}) is None
    assert sold_lot_from_sale(None, None, {"status": "selected", "lot_number": "x"}) is None
    assert sold_lot_from_sale(None, None, {"status": "selected", "lot_number": 3, "lot_count": 2}) is None


def test_lot_numbers_named_by_a_quote() -> None:
    assert lot_numbers_named("Le lot n° 2 est loué") == {2}
    assert lot_numbers_named("Lots 1 et 2 : libres") == {1, 2}
    assert lot_numbers_named("Le 2ème lot de vente et le premier lot") == {1, 2}
    assert lot_numbers_named("Vente en 2019, 3 pièces") == set()
    lot_1 = SoldLot(1, 2)
    assert names_another_lot("Le lot 2 est loué", lot_1) is True
    assert names_another_lot("Lots 1 et 2 : libres", lot_1) is False
    assert names_another_lot("le lot n° 45 de la copropriété", lot_1) is False  # not a lot of the sale


def test_co_ownership_lot_numbers_are_not_lots_of_the_sale() -> None:
    lot_1 = SoldLot(1, 3)
    assert names_another_lot("lots n° 1 et 2 de l'état descriptif de division", lot_1) is False
    # Before 08/11/2026 these quotes on the sale of lot 1 were dropped as being about lot 3 or lot 2.
    assert names_another_lot("Le bien forme le lot n° 3 de l'état descriptif de division", lot_1) is False
    assert names_another_lot("le lot 2 et les 120/1000èmes tantièmes des parties communes", lot_1) is False
    assert names_another_lot("Dans la copropriété, lot n° 3 : un appartement", lot_1) is False
    # A lot of the sale is still told apart.
    assert names_another_lot("Le lot 2 est loué suivant un bail d'habitation", lot_1) is True
    assert sale_lot_numbers_named("Le 2ème lot de vente ; lot 3 de la copropriété") == {2}


@pytest.mark.parametrize(
    ("text", "letters"),
    [
        ("Lot A : un appartement", {"a"}),
        ("LOT B - APPARTEMENT", {"b"}),
        ("Premier bien\nLot n° C\nAppartement", {"c"}),
        ("Lots A et B.", {"a", "b"}),
        ("LOT A VENDRE", set()),
        ("Lot à usage d'habitation", set()),
        ("Lot d'habitation", set()),
        ("LOT D'HABITATION", set()),
        ("lot N. 3", set()),
        ("Lot B-12", set()),
        ("Lot A de la copropriété", set()),
        ("Lot A, soit les 120 tantièmes", set()),
        ("Bâtiment A, lot 3", set()),
    ],
)
def test_only_a_capital_letter_that_stands_alone_names_a_lot(text, letters):
    assert sale_lot_letters_named(text) == letters

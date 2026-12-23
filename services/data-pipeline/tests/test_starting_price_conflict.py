"""P2-11 : une mise à prix de lot ne remplace pas la valeur explicite d'une vente multi-lots."""
from decimal import Decimal

import pytest

from src.normalize import extract_starting_price, normalize_sale, resolve_starting_price


def _raw(**extra):
    return {"source_name": "avoventes", "source_url": "https://avoventes.fr/enchere/multi-lots", **extra}


def test_explicit_price_wins_over_a_price_attached_to_another_lot():
    raw = _raw(starting_price_eur=60000, raw_text="Mise à prix : 6 000 € (lot 2)")

    assert resolve_starting_price(raw) == (Decimal("60000"), True)
    assert extract_starting_price(raw) == Decimal("60000")


def test_lot_label_before_the_price_also_scopes_it():
    raw = _raw(starting_price_eur=60000, raw_text="Lot n° 2 - Mise à prix : 6 000 €")

    assert resolve_starting_price(raw) == (Decimal("60000"), True)


def test_multi_lot_sale_never_lets_the_text_override_the_explicit_price():
    raw = _raw(
        starting_price_eur=60000,
        raw_text="Mise à prix : 6 000 €",
        quality_flags=["multi_lot_sale"],
    )

    assert resolve_starting_price(raw) == (Decimal("60000"), True)


def test_text_still_corrects_an_extra_zero_when_it_names_no_lot():
    raw = _raw(starting_price_eur=60000, raw_text="Mise à prix : 6 000 €")

    assert resolve_starting_price(raw) == (Decimal("6000"), False)


def test_matching_prices_are_not_a_conflict():
    raw = _raw(starting_price_eur=6000, raw_text="Mise à prix : 6 000 € (lot 2)")

    assert resolve_starting_price(raw) == (Decimal("6000"), False)


def test_conflict_is_recorded_on_the_sale_for_the_quality_review():
    sale = normalize_sale(_raw(starting_price_eur=60000, raw_text="Mise à prix : 6 000 € (lot 2)"))

    assert sale.starting_price_eur == Decimal("60000")
    assert sale.raw_payload["price_conflict"] is True
    assert "price_conflict" in sale.quality_flags


def test_sale_without_conflict_carries_no_flag():
    sale = normalize_sale(_raw(starting_price_eur=60000, raw_text="Mise à prix : 60 000 €"))

    assert "price_conflict" not in sale.quality_flags
    assert "price_conflict" not in sale.raw_payload


def test_a_large_explicit_price_is_kept_against_a_lower_one_of_the_text():
    raw = _raw(starting_price_eur=1_200_000, raw_text="Mise à prix : 900 000 €")

    assert resolve_starting_price(raw) == (Decimal("1200000"), True)
    assert "price_conflict" in normalize_sale(raw).quality_flags


@pytest.mark.parametrize("sentence", [
    "À défaut d'enchères, mise à prix : 75 000 €",
    "En cas de désertion d'enchères, la mise à prix : 75 000 €",
    "En cas de carence d’enchères, nouvelle mise à prix : 75 000 €",
    "avec faculté de baisse de la mise à prix : 75 000 €",
    "Mise à prix : 75 000 € en cas de désertion d'enchères",
    "Mise à prix : 75 000 € à défaut d'enchères",
])
def test_a_price_lowered_for_want_of_bids_is_not_the_starting_price(sentence):
    assert resolve_starting_price(_raw(starting_price_eur=100000, raw_text=sentence)) == (Decimal("100000"), False)
    # L'ordre des phrases ne change rien, avec ou sans prix explicite.
    for text in (f"{sentence}. Mise à prix : 100 000 €", f"Mise à prix : 100 000 €. {sentence}"):
        assert resolve_starting_price(_raw(raw_text=text))[0] == Decimal("100000")
        assert resolve_starting_price(_raw(starting_price_eur=100000, raw_text=text)) == (Decimal("100000"), False)


@pytest.mark.parametrize("text", [
    "À défaut d'enchères, mise à prix : 75 000 €",
    "Baisse de la mise à prix : 75 000 €",
])
def test_a_lowered_price_alone_is_kept_and_flagged(text):
    assert resolve_starting_price(_raw(raw_text=text)) == (Decimal("75000"), True)
    assert "price_conflict" in normalize_sale(_raw(raw_text=text)).quality_flags


@pytest.mark.parametrize("text", [
    "Mise à prix : 100 000 €, à défaut d'enchères : 75 000 €",
    "Mise à prix : 100 000 € (à défaut d'enchères 75 000 €)",
    "Mise à prix : 100 000 € ; à défaut d'enchères, 75 000 euros",
    "Mise à prix : 100 000 € en cas de carence d'enchères, la mise à prix sera ramenée à 75 000 €",
    "Mise à prix : 100 000 €\nÀ défaut d'enchères, baisse d'un quart",
    "Mise à prix : 100 000 €\nFaute d'enchères\nBaisse d'un quart",
    "Mise à prix : 100 000 € faute d'enchères, baisse d'un quart",
    "Mise à prix : 100 000 € en cas de désertion d'enchères, faculté de réduction du tiers",
])
def test_the_starting_price_followed_by_its_lowering_is_kept(text):
    assert resolve_starting_price(_raw(raw_text=text)) == (Decimal("100000"), False)


@pytest.mark.parametrize("text", [
    "Suite à baisse, nouvelle mise à prix : 80 000 €",
    "Après une baisse, nouvelle mise à prix : 80 000 €",
    "Sur baisse de mise à prix\nMise à prix : 80 000 €",
])
def test_the_price_in_force_after_a_lowering_is_the_starting_price(text):
    assert resolve_starting_price(_raw(raw_text=text)) == (Decimal("80000"), False)


def test_cents_read_as_euros_are_corrected():
    raw = _raw(starting_price_eur=7_500_000, raw_text="Mise à prix : 75 000,00 €")

    assert resolve_starting_price(raw) == (Decimal("75000"), False)


@pytest.mark.parametrize("text", [
    "Mise à prix : 100 000 € avec faculté de baisse d'un quart en cas de désertion d'enchères",
    "Mise à prix : 100 000 € (faculté de baisse)",
    "Vente avec faculté de baisse. Mise à prix : 100 000 €",
])
def test_the_starting_price_next_to_a_lowering_clause_is_read(text):
    assert resolve_starting_price(_raw(raw_text=text)) == (Decimal("100000"), False)


@pytest.mark.parametrize("text", [
    "Mise à prix : 75 000 € (réduite faute d'enchères). Mise à prix : 100 000 €",
    "Suite à baisse, nouvelle mise à prix : 75 000 €. Mise à prix : 100 000 €",
    "Mise à prix : 100 000 €. Après baisse, mise à prix : 75 000 €",
    "En cas de désertion, mise à prix : 75 000 €. Mise à prix : 100 000 €",
])
def test_several_starting_prices_next_to_a_lowering_are_flagged_without_an_explicit_value(text):
    assert resolve_starting_price(_raw(raw_text=text))[1] is True


@pytest.mark.parametrize("text", [
    "Mise à prix : 100 000 €. Mise à prix : 100 000 € avec faculté de baisse d'un quart",
    "Lot 1 - Mise à prix : 100 000 €. Lot 2 - Mise à prix : 50 000 € avec faculté de baisse",
    "Mise à prix : 100 000 €. Mise à prix : 90 000 €",
])
def test_a_repeated_price_the_price_of_each_lot_or_no_lowering_is_not_flagged(text):
    assert resolve_starting_price(_raw(raw_text=text)) == (Decimal("100000"), False)

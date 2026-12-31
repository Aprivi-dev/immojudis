"""Doublons entre sources : identifiant d'annonce commun à Vench et Petites Affiches."""

import pytest

from src.dedupe import (
    merge_duplicate_sales,
    same_shared_listing,
    shared_listing_id,
)
from src.normalize import normalize_sale

NANCY = "justice_tj_1_54"
DAY = "mardi 10 novembre 2026 à 14h"


def _vench_url(listing_id: int) -> str:
    return f"https://www.vench.fr/vente-{listing_id}-une-maison-ondres.html"


def _pa_url(listing_id: int) -> str:
    return (
        "https://www.petitesaffiches.fr/encheres-immobilieres/vente/immobiliere/j/"
        f"une-maison-a-ondres-{listing_id}.html"
    )


def _sale(
    source_name: str,
    source_url: str,
    *,
    price: str | None = "50 000 €",
    sale_date: str | None = DAY,
    city: str | None = "Ondres",
    postal_code: str | None = "40440",
    property_type: str | None = "house",
    surface_m2: str | None = None,
    address: str | None = None,
    court: str | None = NANCY,
    **extra: object,
):
    raw: dict[str, object] = {"source_name": source_name, "source_url": source_url, **extra}
    for key, value in (
        ("starting_price_eur", price),
        ("sale_date", sale_date),
        ("city", city),
        ("postal_code", postal_code),
        ("property_type", property_type),
        ("surface_m2", surface_m2),
        ("address", address),
    ):
        if value is not None:
            raw[key] = value
    sale = normalize_sale(raw)
    sale.tribunal_code = court
    return sale


@pytest.mark.parametrize("listing_id", [166526, 166431, 166115, 163035])
def test_vench_and_petites_affiches_with_the_same_listing_id_are_merged(listing_id: int) -> None:
    vench = _sale("vench", _vench_url(listing_id), city="Ondres", court=None)
    petites_affiches = _sale(
        "petites_affiches", _pa_url(listing_id), city="Ondres (40)", postal_code=None, court="other", price=None
    )

    result = merge_duplicate_sales([vench, petites_affiches])

    assert len(result) == 1
    assert result[0].dedupe_confidence == "listing_id"
    assert {_vench_url(listing_id), _pa_url(listing_id)} <= set(result[0].source_urls)


def test_four_duplicate_pairs_collapse_to_four_sales_and_other_ids_stay_apart() -> None:
    ids = [166526, 166431, 166115, 163035]
    sales = [_sale("vench", _vench_url(i), court=None) for i in ids]
    sales += [_sale("petites_affiches", _pa_url(i), court=None) for i in ids]
    sales.append(_sale("petites_affiches", _pa_url(170001), court=None))

    result = merge_duplicate_sales(sales)

    assert len(result) == 5


def test_listing_id_is_read_from_each_url_and_only_for_these_two_sources() -> None:
    assert shared_listing_id(_sale("vench", _vench_url(166526))) == "166526"
    assert shared_listing_id(_sale("petites_affiches", _pa_url(166526))) == "166526"
    assert shared_listing_id(_sale("licitor", "https://www.licitor.com/annonce/10/90/00/x/166526.html")) is None
    assert shared_listing_id(_sale("petites_affiches", "https://www.petitesaffiches.fr/encheres-immobilieres/")) is None
    assert shared_listing_id(_sale("vench", "https://www.vench.fr/avocat/exemple")) is None


def test_listing_id_never_merges_contradicting_or_same_source_sales() -> None:
    vench = _sale("vench", _vench_url(166526))
    other_day = _sale("petites_affiches", _pa_url(166526), sale_date="mercredi 11 novembre 2026 à 14h")
    other_price = _sale("petites_affiches", _pa_url(166526), price="51 000 €")
    same_source = _sale("vench", _vench_url(166526) + "?x=1")

    assert not same_shared_listing(vench, other_day)
    assert not same_shared_listing(vench, other_price)
    assert not same_shared_listing(vench, same_source)
    assert len(merge_duplicate_sales([vench, other_day])) == 2


def test_listing_id_pair_needs_one_corroborating_fact_known_on_both_sides() -> None:
    vench = _sale("vench", _vench_url(166526))

    # Un seul fait commun suffit : le jour (prix inconnu d'un côté) ou le prix (jour inconnu).
    assert same_shared_listing(vench, _sale("petites_affiches", _pa_url(166526), price=None))
    assert same_shared_listing(vench, _sale("petites_affiches", _pa_url(166526), sale_date=None))
    assert same_shared_listing(
        vench, _sale("petites_affiches", _pa_url(166526), sale_date="mardi 10 novembre 2026 à 9h", price=None)
    )

    # Aucun fait connu des deux côtés : l'identifiant seul ne suffit pas.
    assert not same_shared_listing(vench, _sale("petites_affiches", _pa_url(166526), price=None, sale_date=None))
    assert not same_shared_listing(
        _sale("vench", _vench_url(166526), price=None), _sale("petites_affiches", _pa_url(166526), sale_date=None)
    )


def test_listing_id_collision_between_ondres_and_lyon_is_never_merged() -> None:
    ondres = _sale("vench", _vench_url(166526), city="Ondres", postal_code="40440")
    lyon = _sale("petites_affiches", _pa_url(166526), city="Lyon", postal_code="69003")

    assert not same_shared_listing(ondres, lyon)
    assert not same_shared_listing(lyon, ondres)
    result = merge_duplicate_sales([ondres, lyon])
    assert len(result) == 2
    assert all(len(sale.source_urls) <= 1 for sale in result)

    # Même jour, même prix, même identifiant : le lieu différent suffit à refuser.
    assert (ondres.sale_date, ondres.starting_price_eur) == (lyon.sale_date, lyon.starting_price_eur)


def test_listing_id_pair_needs_a_locality_known_on_both_sides() -> None:
    vench = _sale("vench", _vench_url(166526))
    no_locality = _sale("petites_affiches", _pa_url(166526), city=None, postal_code=None)
    other_locality_unknown = _sale("vench", _vench_url(166526), city=None, postal_code=None)

    assert not same_shared_listing(vench, no_locality)
    assert not same_shared_listing(other_locality_unknown, _sale("petites_affiches", _pa_url(166526)))
    assert len(merge_duplicate_sales([vench, no_locality])) == 2


def test_listing_id_pair_accepts_the_same_postal_code_or_the_same_normalized_city() -> None:
    vench = _sale("vench", _vench_url(166526), city="Ondres", postal_code="40440")

    same_postal_other_spelling = _sale("petites_affiches", _pa_url(166526), city="ONDRES-PLAGE", postal_code="40440")
    same_city_no_postal = _sale("petites_affiches", _pa_url(166526), city="ONDRES", postal_code=None)
    same_city_accents = _sale("petites_affiches", _pa_url(166526), city="Ôndrès", postal_code=None)
    other_postal_other_city = _sale("petites_affiches", _pa_url(166526), city="Tarnos", postal_code="40220")

    assert same_shared_listing(vench, same_postal_other_spelling)
    assert same_shared_listing(vench, same_city_no_postal)
    assert same_shared_listing(vench, same_city_accents)
    assert not same_shared_listing(vench, other_postal_other_city)

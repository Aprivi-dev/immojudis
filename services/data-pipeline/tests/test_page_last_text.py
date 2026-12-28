"""Le texte d'une vente est celui de la dernière lecture complète de chacune de ses pages. Données fictives."""

from __future__ import annotations

from collections.abc import Iterator
from datetime import timedelta
from typing import Any

import pytest
from merged_sale_rounds import ALPHA, BETA, Published
from test_base_echo_postgres import base as base  # la même base jetable, table et déclencheurs compris
from test_page_conflicts import CONTRADICTORY, COURT, MAIN, OTHER, _is_visible, _page, _seen
from test_shared_sale_facts_postgres import Passages

from src import publication_identity
from src.dedupe import merge_duplicate_sales
from src.models import AuctionSale
from src.page_conflicts import UNREAD_PAGE_LIMIT
from src.publication_identity import merge_revision
from src.sale_finalization import finalize_sale_for_app

GAMMA = "https://avoventes.fr/enchere/1003"
SHORT = "Vente sur saisie immobilière à l'audience du tribunal judiciaire de Dax."
LONG = f"{COURT} Toiture refaite, cheminée ancienne."
DAYS_AWAY = UNREAD_PAGE_LIMIT + timedelta(days=1)


def _text(sale: AuctionSale) -> str | None:
    return sale.raw_payload.get("source_description")


def _unread(url: str, text: str = "Maison à Dax", **facts: Any) -> dict[str, Any]:
    """Une vignette : l'annonce est dans la liste, sa fiche n'a pas été ouverte."""
    return _page(url, text, _known_unchanged=True, source_detail_status=None, **facts)


class Collected(Published):
    """La publication finale suit la fusion, comme à la fin d'un passage."""

    def read(self, raw: dict[str, Any]) -> AuctionSale:
        sale = super().read(raw)
        finalize_sale_for_app(sale, geocode=False)
        return self.store(sale)


def _collected(*pages: dict[str, Any]) -> Collected:
    catalogue = Collected()
    for raw in pages:
        catalogue.read(raw)
    return catalogue


# Une page relue en entier


def test_a_shorter_text_replaces_the_former_text_of_the_same_page() -> None:
    sale = _collected(_page(ALPHA, LONG), _page(ALPHA, SHORT)).stored()
    assert (_text(sale), sale.description, sale.raw_text) == (SHORT, SHORT, SHORT)


@pytest.mark.parametrize("main_afterwards", [_page(ALPHA, SHORT), _unread(ALPHA)], ids=["relue", "non relue"])
def test_a_shorter_text_of_another_source_replaces_its_former_text(main_afterwards) -> None:
    catalogue = _collected(_page(ALPHA, SHORT), _page(BETA, LONG))
    assert _text(catalogue.stored()) == LONG
    catalogue.read(_unread(ALPHA))
    for raw in (_page(BETA, COURT), main_afterwards, _page(BETA, COURT)):
        sale = catalogue.read(raw)
        assert _text(sale) == COURT and "Toiture" not in sale.raw_text


def test_the_former_text_of_the_main_page_does_not_stay_on_the_copy_of_another_page() -> None:
    restricted = _page(BETA, "Maison à Dax", source_detail_status="restricted")
    catalogue = _collected(_page(ALPHA, LONG), restricted, restricted)
    assert _text(catalogue.stored()) == LONG
    assert _text(catalogue.read(_page(ALPHA, SHORT))) == SHORT


def test_a_card_prepared_before_the_correction_of_another_page_does_not_bring_its_former_text_back() -> None:
    catalogue = _collected(_page(ALPHA, SHORT), _page(BETA, LONG))
    card = catalogue.reading(_unread(ALPHA))
    catalogue.read(_page(BETA, COURT))
    assert _text(catalogue.store(merge_revision(catalogue.stored(), card))) == COURT


@pytest.mark.parametrize("third", [[], [_page(GAMMA, SHORT)]], ids=["deux pages", "trois pages"])
def test_pages_joined_before_their_publication_each_give_their_last_text(third) -> None:
    def joined(*pages: dict[str, Any]) -> AuctionSale:
        [sale] = merge_duplicate_sales([catalogue.reading(raw) for raw in pages])
        return catalogue.store(merge_revision(catalogue.stored(), sale))

    catalogue = _collected(_page(ALPHA, SHORT), _page(BETA, LONG), *third)
    card = {**_unread(ALPHA), "source_blocks": {"bien": "maison"}}
    assert _text(joined(card, _page(BETA, "Maison à Dax", source_detail_status="restricted"))) == LONG
    assert _text(joined(card, _unread(BETA))) == LONG
    assert _text(joined(card, _page(BETA, COURT))) == COURT


# Une page lue en partie


@pytest.mark.parametrize(
    "partial",
    [
        _unread(ALPHA),
        _page(ALPHA, "Maison à Dax", _detail_fetch_failed=True, source_detail_status="failed"),
        _page(ALPHA, "Maison à Dax", _detail_fetch_failed=True, source_detail_status="deferred"),
        _page(ALPHA, "Maison à Dax", source_detail_status="restricted"),
        _page(ALPHA, "Maison à Dax", source_detail_status=None),
    ],
    ids=["vignette", "illisible", "reportée", "réservée aux abonnés", "sans preuve de lecture complète"],
)
@pytest.mark.parametrize("others", [[], [_page(BETA, SHORT)]], ids=["une source", "deux sources"])
def test_a_partial_reading_keeps_the_complete_text(partial, others) -> None:
    catalogue = _collected(_page(ALPHA, LONG), *others)
    for raw in (partial, *others, partial):
        assert _text(catalogue.read(raw)) == LONG


def test_a_partial_reading_of_another_source_keeps_its_complete_text() -> None:
    catalogue = _collected(_page(ALPHA, SHORT), _page(BETA, LONG))
    for raw in (_page(BETA, "Maison à Dax", source_detail_status="restricted"), _unread(BETA), _page(ALPHA, SHORT)):
        assert _text(catalogue.read(raw)) == LONG


def test_the_text_does_not_move_when_no_page_changes() -> None:
    pages = [_page(ALPHA, SHORT), _page(BETA, LONG)]
    catalogue = _collected(*pages)
    for raw in pages * 2:
        merged = merge_revision(catalogue.stored(), catalogue.reading(raw))
        assert _text(merged) == LONG
        assert _text(catalogue.store(merged)) == LONG


# Une page en conflit que sa source ne montre plus


def test_the_text_of_a_page_in_conflict_leaves_with_it() -> None:
    catalogue = _collected(_page(ALPHA, SHORT), OTHER, _page(BETA, CONTRADICTORY))
    assert CONTRADICTORY in catalogue.stored().raw_text
    catalogue.hours += DAYS_AWAY // timedelta(hours=1)
    for _ in range(2):
        sale = catalogue.read(_page(ALPHA, SHORT))
        assert CONTRADICTORY not in sale.raw_text and _text(sale) == SHORT and sale.description == SHORT
        assert _is_visible(sale.to_storage_dict(exclude_none=False))
    assert BETA in sale.source_urls
    # Elle est de nouveau montrée : son texte revient avec elle.
    assert LONG in catalogue.read(_page(BETA, LONG)).raw_text


def test_the_description_given_only_by_a_page_in_conflict_leaves_with_it() -> None:
    main = _page(ALPHA, SHORT, description=None)
    catalogue = _collected(main, _page(BETA, CONTRADICTORY))
    assert catalogue.stored().description == CONTRADICTORY
    catalogue.hours += DAYS_AWAY // timedelta(hours=1)
    for _ in range(2):
        sale = catalogue.read(main)
        assert sale.description is None and _text(sale) == SHORT


# La vraie publication, anticipée puis finale


@pytest.fixture(params=[publication_identity.SETTLING_SECONDS_PER_BATCH, 0.0], ids=["calculée", "reportée"])
def passages(base, monkeypatch, request) -> Iterator[Passages]:
    monkeypatch.setattr(publication_identity, "SETTLING_SECONDS_PER_BATCH", request.param)
    yield Passages(base)


@pytest.mark.parametrize("url", [ALPHA, BETA], ids=["principale", "secondaire"])
def test_a_shorter_correction_shows_the_sale_again(passages, url) -> None:
    sound = [_page(ALPHA, SHORT), _page(BETA, SHORT)]
    assert _seen(passages, *sound, _page(url, CONTRADICTORY))[-1] is False
    _seen(passages, _page(url, SHORT))
    assert all(_seen(passages, *sound))


def test_a_shorter_correction_shows_a_sale_of_one_source_again(passages) -> None:
    assert _seen(passages, _page(ALPHA, SHORT), _page(ALPHA, CONTRADICTORY), _page(ALPHA, SHORT)) == [
        True, True, False, False, True, True,
    ]


def test_a_page_in_conflict_no_longer_shown_does_not_mask_the_sale(passages) -> None:
    _seen(passages, MAIN, OTHER, _page(BETA, CONTRADICTORY))
    passages.count += 2 * DAYS_AWAY.days
    _seen(passages, MAIN)
    assert all(_seen(passages, MAIN, MAIN))

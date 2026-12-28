"""Une page qui se contredit masque la vente réunie, jusqu'à une lecture sans conflit ou sa disparition. Données fictives."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import nullcontext
from copy import deepcopy
from datetime import timedelta
from typing import Any

import pytest
from merged_sale_rounds import ALPHA, BETA, START, Catalogue, Published, page
from psycopg.types.json import Jsonb
from test_base_echo_postgres import base as base  # la même base jetable, table et déclencheurs compris
from test_shared_sale_facts_postgres import Passages

from src import page_conflicts, publication_identity
from src.admission import _QUARANTINE_PAYLOAD_KEYS
from src.dedupe import merge_duplicate_sales
from src.models import AuctionSale
from src.normalize import normalize_sale
from src.publication_identity import merge_revision, readings_ahead

PLACE = {"tribunal": "Tribunal Judiciaire de Dax", "department": "40", "postal_code": "40100", "city": "Dax",
         "address": "12 rue des Tilleuls, 40100 Dax", "property_type": "Maison", "title": "Maison", "surface_m2": 120}
COURT = (
    "Vente aux enchères publiques sur saisie immobilière à l'audience du juge de l'exécution du tribunal judiciaire de "
    "Dax. Maison à usage d'habitation de 120 m² avec jardin de 600 m², libre de toute occupation, dépendances et garage."
)
CONTRADICTORY = (
    "Vente aux enchères notariales en l'étude de Maître Testeur, notaire à Dax. Vente notariale interactive. "
    "Vente sur saisie immobilière à l'audience du juge de l'exécution du tribunal judiciaire."
)
FIXED_PRICE = "Pas d'enchères sur ce bien. Maison de 120 m²."
MISMATCH = "source_identity_mismatch"


def _page(url: str, text: str, **facts: Any) -> dict[str, Any]:
    return page(url, **{**PLACE, "description": text, "raw_text": text, **facts})


MAIN, OTHER = _page(ALPHA, COURT), _page(BETA, COURT)
MAIN_IN_CONFLICT, OTHER_IN_CONFLICT = _page(ALPHA, CONTRADICTORY), _page(BETA, CONTRADICTORY)
OTHER_FIXED_PRICE = _page(BETA, FIXED_PRICE)


def _of_another_property(raw: dict[str, Any]) -> dict[str, Any]:
    """La fiche ouverte porte un autre numéro d'annonce : le collecteur ne garde que la vignette."""
    return {
        **raw, "_detail_fetch_failed": True, "source_detail_status": "failed",
        MISMATCH: {"kind": "identity_mismatch"}, "quality_flags": [MISMATCH],
    }


def _is_visible(row: dict[str, Any]) -> bool:
    masked = any(row["raw_payload"].get(key) for key in _QUARANTINE_PAYLOAD_KEYS)
    return row["status"] != "quarantined" and not masked


@pytest.fixture(params=[publication_identity.SETTLING_SECONDS_PER_BATCH, 0.0], ids=["calculée", "reportée"])
def passages(base, monkeypatch, request) -> Iterator[Passages]:
    monkeypatch.setattr(publication_identity, "SETTLING_SECONDS_PER_BATCH", request.param)
    yield Passages(base)


def _seen(passages: Passages, *pages: dict[str, Any]) -> list[bool]:
    """La vente est-elle visible après la publication anticipée, puis la finale, de chaque passage ?"""
    seen = []
    for raw in pages:
        sale = passages.prepare(raw)
        early = passages.early(sale)
        seen.append(_is_visible(passages.row()))
        passages.final(sale, early)
        seen.append(_is_visible(passages.row()))
    return seen


def _written_again(passages: Passages) -> bool:
    """La file des pièces réécrit la vente telle qu'elle est en base, sans avoir lu aucune page."""
    sale = AuctionSale.model_validate(passages.row())
    sale.raw_payload["document_facts_version"] = "v-test"
    passages.final(sale, None)
    return _is_visible(passages.row())


# Vente réunie, écrite par la vraie publication


@pytest.mark.parametrize("between", [[], [MAIN]], ids=["corrigée aussitôt", "principale relue entre les deux"])
def test_a_corrected_page_shows_the_sale_again_at_its_own_reading(passages, between) -> None:
    assert _seen(passages, MAIN, OTHER, OTHER_IN_CONFLICT)[-2:] == [False, False]
    _seen(passages, *between)
    assert _seen(passages, OTHER)[-1]
    assert _written_again(passages) and all(_seen(passages, MAIN, OTHER))


def test_a_sale_written_again_keeps_the_verdict_of_its_pages(passages) -> None:
    _seen(passages, MAIN, OTHER)
    assert _written_again(passages) and _written_again(passages)
    _seen(passages, OTHER_IN_CONFLICT)
    assert not _written_again(passages) and not _written_again(passages)
    assert _seen(passages, OTHER)[-1]


@pytest.mark.parametrize("pages", [(MAIN, OTHER_IN_CONFLICT), (OTHER, MAIN_IN_CONFLICT)], ids=["secondaire", "principale"])
def test_a_sale_stays_masked_as_long_as_its_page_contradicts_itself(passages, pages) -> None:
    sound, conflicting = pages
    _seen(passages, MAIN, conflicting)
    for _ in range(3):
        assert _seen(passages, sound) == [False, False]
        assert not _written_again(passages)
        assert _seen(passages, conflicting) == [False, False]


# Les mêmes suites, en mémoire


def _conflicts(sale: AuctionSale) -> list[str]:
    pages = (sale.raw_payload.get("publication_conflict_evidence") or {}).get("pages", [])
    assert bool(pages) == bool(sale.raw_payload.get(MISMATCH))
    return [item["source_url"] for item in pages]


def _rewritten(catalogue: Catalogue) -> AuctionSale:
    """La file réécrit la vente enregistrée, sans aucune page."""
    return catalogue.store(merge_revision(catalogue.stored(), catalogue.stored()))


def _published(*pages: dict[str, Any]) -> Published:
    catalogue = Published()
    for raw in pages:
        catalogue.read(raw)
    return catalogue


def test_a_mask_set_by_a_person_does_not_leave_a_second_one_behind() -> None:
    catalogue = _published(MAIN, OTHER)
    hold = {"source_url": BETA, "reason": "ambiguous_persisted_identity"}
    catalogue.row.update(status="quarantined", quality_flags=["property_identity_conflict"])
    catalogue.row["raw_payload"]["publication_identity_conflict"] = hold
    sale = _rewritten(catalogue)
    assert sale.raw_payload["publication_identity_conflict"] == hold and MISMATCH not in sale.raw_payload
    assert _is_visible(catalogue.read(OTHER).to_storage_dict(exclude_none=False))


def test_the_correction_of_a_page_does_not_lift_a_reviewed_mask() -> None:
    catalogue = _published(MAIN, OTHER, OTHER_IN_CONFLICT)
    hold = {"source_url": "https://exemple.test/alias", "reason": "reviewed_alias_identity_conflict"}
    catalogue.row["raw_payload"]["publication_identity_conflict"] = hold
    sale = catalogue.read(OTHER)
    assert sale.raw_payload["publication_identity_conflict"] == hold and _conflicts(sale) == []


def test_only_the_reading_of_a_page_judges_it() -> None:
    catalogue = _published(MAIN, OTHER, OTHER_IN_CONFLICT)
    assert _conflicts(catalogue.stored()) == [BETA]
    assert _conflicts(catalogue.read(MAIN)) == [BETA]
    assert _conflicts(catalogue.read({**OTHER, "_detail_fetch_failed": True})) == [BETA]
    assert _conflicts(catalogue.read(MAIN_IN_CONFLICT)) == [BETA, ALPHA]
    assert _conflicts(catalogue.read(OTHER)) == [ALPHA]
    assert _conflicts(catalogue.read(MAIN)) == []


@pytest.mark.parametrize("known", [[MAIN, OTHER], [MAIN], []], ids=["connue", "nouvelle source", "nouvelle vente"])
def test_the_detail_of_another_property_masks_the_sale_until_it_is_read_well(known) -> None:
    catalogue = _published(*known, _of_another_property(OTHER))
    for raw in (MAIN, MAIN):
        assert _conflicts(catalogue.read(raw)) == [BETA]
        assert _conflicts(_rewritten(catalogue)) == [BETA]
    assert _conflicts(catalogue.read(OTHER)) == []


def test_pages_joined_before_their_publication_are_judged_one_by_one() -> None:
    def joined(catalogue: Catalogue, *pages: dict[str, Any]) -> AuctionSale:
        [sale] = merge_duplicate_sales([catalogue.reading(raw) for raw in pages])
        return catalogue.store(merge_revision(catalogue.stored(), sale))

    catalogue = _published(MAIN, OTHER)
    assert _conflicts(joined(catalogue, MAIN, OTHER_IN_CONFLICT)) == [BETA]
    assert _conflicts(catalogue.read(MAIN)) == [BETA]
    assert _conflicts(joined(catalogue, MAIN, OTHER_IN_CONFLICT)) == [BETA]
    assert _conflicts(joined(catalogue, MAIN, OTHER)) == []


# « Pas d'enchères sur ce bien » : la page principale relue l'emporte sur ce que dit une autre


def test_a_fixed_price_announced_by_another_source_masks_until_the_main_page_is_read() -> None:
    catalogue = _published(MAIN, OTHER, OTHER_FIXED_PRICE)
    assert _conflicts(catalogue.stored()) == [BETA]
    assert _conflicts(catalogue.read(MAIN)) == []


def test_a_page_at_a_fixed_price_that_also_contradicts_itself_stays_in_conflict() -> None:
    catalogue = _published(MAIN, OTHER, _page(BETA, f"{FIXED_PRICE} {CONTRADICTORY}"))
    assert _conflicts(catalogue.read(MAIN)) == [BETA]


# Une page en conflit qui n'est plus lue : une fiche masquée est relue à chaque collecte tant que son site la montre


def _after(catalogue: Catalogue, days: int, raw: dict[str, Any]) -> list[str]:
    """Les pages en conflit après cette lecture, ``days`` jours après la précédente."""
    catalogue.hours += 24 * days - 12
    return _conflicts(catalogue.read(raw))


def _found(raw: dict[str, Any], hours: int) -> dict[str, Any]:
    return {**raw, "_discovered_at": (START + timedelta(hours=hours)).isoformat()}


@pytest.mark.parametrize("other", [OTHER_IN_CONFLICT, _found(_of_another_property(OTHER), 36)], ids=["texte", "autre annonce"])
def test_a_page_no_longer_read_gives_way_to_the_main_page(other) -> None:
    assert _after(_published(MAIN, OTHER, other), 6, MAIN) == [BETA]
    assert _after(_published(MAIN, OTHER, other), 7, MAIN) == [BETA]
    catalogue = _published(MAIN, OTHER, other)
    assert _after(catalogue, 8, MAIN) == [] == _conflicts(_rewritten(catalogue))
    assert _conflicts(catalogue.read({**other, "_discovered_at": _found(other, 400)["_discovered_at"]})) == [BETA]


def test_a_new_sale_shown_another_page_does_not_hide_again_once_released() -> None:
    catalogue = _published(MAIN, _found(_of_another_property(OTHER), 24))
    assert _after(catalogue, 8, MAIN) == [] == _conflicts(_rewritten(catalogue))
    assert _conflicts(catalogue.read(MAIN)) == []


def test_only_a_sound_main_page_releases_the_sale() -> None:
    catalogue = _published(MAIN, OTHER, OTHER_IN_CONFLICT)
    catalogue.hours += 24 * 8
    assert _conflicts(_rewritten(catalogue)) == [BETA]
    assert _conflicts(catalogue.read({**MAIN, "_detail_fetch_failed": True})) == [BETA]
    assert _conflicts(catalogue.read(MAIN_IN_CONFLICT)) == [BETA, ALPHA]
    assert _after(catalogue, 60, OTHER) == [ALPHA]
    assert _after(catalogue, 60, MAIN_IN_CONFLICT) == [ALPHA]


def test_the_detail_of_another_property_seen_at_each_run_is_not_gone() -> None:
    catalogue = _published(MAIN, OTHER)
    for day in range(1, 12):
        catalogue.read(_found(_of_another_property(OTHER), 24 * day + 12))
        assert _conflicts(catalogue.read(MAIN)) == [BETA]


def test_a_page_seen_on_an_unknown_day_is_never_gone() -> None:
    assert _after(_published(MAIN, OTHER, _of_another_property(OTHER)), 60, MAIN) == [BETA]


def test_a_sale_shows_again_once_its_page_in_conflict_is_gone(passages) -> None:
    _seen(passages, MAIN, OTHER, _found(_of_another_property(OTHER), 36))
    passages.count += 11
    assert _seen(passages, MAIN) == [False, False]
    passages.count += 4
    assert _seen(passages, MAIN) == [True, True] and _written_again(passages)


# Ventes d'avant : la preuve, réécrite avec la vente, nommait la page principale


def _former_format(catalogue: Catalogue, reason: str, *, named: str = ALPHA, lost: str | None = None) -> None:
    catalogue.row["raw_payload"].update({
        MISMATCH: True,
        "publication_conflict_evidence": {"source_url": named, "reason": reason, "sale_procedure": {}},
    })
    if lost:
        catalogue.lose_reading(lost)


@pytest.mark.parametrize("named", [ALPHA, BETA])
def test_a_former_sale_masked_by_mistake_returns_at_the_next_reading_of_its_main_page(named) -> None:
    catalogue = _published(MAIN, OTHER, OTHER_IN_CONFLICT, OTHER)
    _former_format(catalogue, "conflicting_sale_procedure", named=named)
    assert _conflicts(catalogue.read(MAIN)) == []


def test_a_former_sale_stays_masked_by_its_page_in_conflict() -> None:
    catalogue = _published(MAIN, OTHER, OTHER_IN_CONFLICT)
    _former_format(catalogue, "conflicting_sale_procedure")
    assert _conflicts(catalogue.read(MAIN)) == [BETA]
    assert _conflicts(catalogue.read(OTHER)) == []


def test_a_former_sale_waits_for_the_page_that_opened_another_property() -> None:
    catalogue = _published(MAIN, OTHER)
    _former_format(catalogue, MISMATCH)
    catalogue.row["last_seen_at"] = (START + timedelta(hours=24)).isoformat()
    _rewritten(catalogue)
    assert _conflicts(catalogue.read(MAIN)) == [BETA]
    assert _after(catalogue, 8, MAIN) == []


def test_a_former_sale_waits_for_a_page_whose_content_is_lost() -> None:
    catalogue = _published(MAIN, OTHER)
    _former_format(catalogue, "conflicting_sale_procedure", lost=BETA)
    assert _conflicts(catalogue.read(MAIN)) == [BETA]
    assert _conflicts(catalogue.read(OTHER)) == []


# Le jugement se fait avant la transaction : sous le verrou, il ferait renoncer les autres écrivains


@pytest.fixture
def judged(monkeypatch) -> list[str]:
    """Les pages normalisées pour être jugées."""
    pages: list[str] = []

    def counted(raw: dict[str, Any]) -> AuctionSale:
        pages.append(raw["source_url"])
        return normalize_sale(raw)

    monkeypatch.setattr(page_conflicts, "normalize_sale", counted)
    return pages


class _Rows:
    """La base, à la lecture d'avance : les ventes de ces catalogues, ou une panne."""

    def __init__(self, *found: Catalogue, error: Exception | None = None) -> None:
        self.rows, self.error = [(deepcopy(catalogue.row),) for catalogue in found], error

    def execute(self, _query: str, _params: Any = None) -> _Rows:
        return self

    def fetchall(self) -> list[Any]:
        if self.error:
            raise self.error
        return self.rows


def _masked_by_mistake(main: dict[str, Any] = MAIN) -> Catalogue:
    catalogue = _published(main, OTHER)
    _former_format(catalogue, "conflicting_sale_procedure")
    return catalogue


def _ahead(database: _Rows, *sales: AuctionSale) -> Any:
    return readings_ahead(lambda: nullcontext(database), list(sales))


def test_a_former_sale_is_judged_before_the_transaction(judged) -> None:
    catalogue = _masked_by_mistake()
    incoming = catalogue.reading(MAIN)
    with _ahead(_Rows(catalogue), incoming):
        assert sorted(judged) == [ALPHA, BETA]
        judged.clear()
        assert _conflicts(merge_revision(catalogue.stored(), incoming)) == [] == judged


def test_a_page_in_conflict_is_judged_before_the_transaction(judged) -> None:
    catalogue = _published(MAIN, OTHER)
    incoming = catalogue.reading(OTHER_IN_CONFLICT)
    judged.clear()
    with _ahead(_Rows(), incoming):
        assert judged == [BETA]
        assert _conflicts(merge_revision(catalogue.stored(), incoming)) == [BETA] == judged


def test_a_verdict_never_serves_another_content(judged) -> None:
    catalogue = _masked_by_mistake()
    incoming = catalogue.reading(MAIN)
    with _ahead(_Rows(catalogue), incoming):
        judged.clear()
        for item in catalogue.row["observations"]:
            if item["source_url"] == BETA:
                changed = {"description": CONTRADICTORY, "raw_text": CONTRADICTORY}
                item["raw_payload"].update(changed)
                item["raw_payload"]["source_factual_snapshot"].update(changed)
        assert _conflicts(merge_revision(catalogue.stored(), incoming)) == [BETA] == judged


def test_a_former_sale_left_out_of_the_time_of_its_batch_waits_for_the_next_run(judged, monkeypatch) -> None:
    monkeypatch.setattr(publication_identity, "JUDGING_SECONDS_UNDER_LOCK", 1e-9)
    another = _page(ALPHA, f"{COURT} Cave.")
    first, second = _masked_by_mistake(), _masked_by_mistake(another)
    readings = [first.reading(MAIN), second.reading(another)]
    evidence = second.row["raw_payload"]["publication_conflict_evidence"]
    with _ahead(_Rows(error=RuntimeError("Maître Testeur")), *readings):
        done, waiting = (merge_revision(c.stored(), sale) for c, sale in zip((first, second), readings, strict=True))
    # Une vente au moins est réglée par lot : l'attente ne se répète pas sans fin, même si la lecture d'avance échoue.
    assert _conflicts(done) == [] and sorted(judged) == [ALPHA, BETA]
    assert waiting.raw_payload[MISMATCH] is True and waiting.raw_payload["publication_conflict_evidence"] == evidence
    second.store(waiting)
    again = second.reading(another)
    with _ahead(_Rows(second), again):
        assert _conflicts(merge_revision(second.stored(), again)) == []


def test_a_waiting_sale_remembers_the_detail_of_another_property(monkeypatch) -> None:
    monkeypatch.setattr(publication_identity, "JUDGING_SECONDS_UNDER_LOCK", 0.0)
    catalogue = _masked_by_mistake()
    incoming = catalogue.reading(_of_another_property(OTHER))
    with _ahead(_Rows(), incoming):
        catalogue.store(merge_revision(catalogue.stored(), incoming))
    assert _conflicts(catalogue.read(MAIN)) == [BETA]


def test_an_unreadable_page_keeps_the_sale_masked_and_the_publication_going(monkeypatch, caplog) -> None:
    def unreadable(_raw: dict[str, Any]) -> AuctionSale:
        raise ValueError("Maître Testeur")

    monkeypatch.setattr(page_conflicts, "normalize_sale", unreadable)
    catalogue = _masked_by_mistake()
    assert _conflicts(catalogue.read(MAIN)) == [BETA]
    assert "Testeur" not in caplog.text


def test_the_reading_ahead_finds_the_former_sales_by_their_real_columns(passages, judged, monkeypatch) -> None:
    _seen(passages, MAIN, OTHER)
    former = {MISMATCH: True, "publication_conflict_evidence": {"source_url": ALPHA, "reason": "conflicting_sale_procedure"}}
    passages.base.other_writer.execute(
        "update public.auction_sales set raw_payload=raw_payload||%s, status='quarantined'", [Jsonb(former)]
    )
    sale = passages.prepare(MAIN)
    # Sans temps sous le verrou, seul le jugement fait d'avance peut rendre la vente visible.
    monkeypatch.setattr(publication_identity, "JUDGING_SECONDS_UNDER_LOCK", 0.0)
    passages.early(sale)
    assert _is_visible(passages.row()) and sorted(judged) == [ALPHA, BETA]
    assert _written_again(passages) and len(judged) == 2


def test_a_failed_reading_ahead_leaves_the_sale_masked_until_the_next_run(passages, monkeypatch) -> None:
    _seen(passages, MAIN, OTHER)
    former = {MISMATCH: True, "publication_conflict_evidence": {"source_url": ALPHA, "reason": "conflicting_sale_procedure"}}
    passages.base.other_writer.execute("update public.auction_sales set raw_payload=raw_payload||%s", [Jsonb(former)])

    def failed(*_args: Any) -> list[AuctionSale]:
        raise RuntimeError

    monkeypatch.setattr(publication_identity, "JUDGING_SECONDS_UNDER_LOCK", 0.0)
    with monkeypatch.context() as outage:
        outage.setattr(publication_identity, "_rows_to_read_again", failed)
        assert _seen(passages, MAIN) == [False, False]
    assert _seen(passages, MAIN) == [True, True]

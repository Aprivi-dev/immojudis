"""Deux annonces lues dans le même passage, par les vraies étapes de la collecte et une base PostgreSQL jetable."""

from __future__ import annotations

import uuid
from collections.abc import Callable
from itertools import permutations
from typing import Any

import pytest
from test_base_echo_postgres import base as base
from test_run_twins import (
    AVOVENTES,
    BIS,
    FLAT,
    HOUSE,
    KEPT_APART,
    LAWYER,
    LICITOR,
    SITES,
    STREET,
    SURFACE,
    VENCH,
    kept_apart,
    page,
)

from src import base_reads
from src import main as pipeline
from src.dedupe import _merge_into
from src.models import AuctionSale
from src.normalize import normalize_sale
from src.reviewed_aliases import registry_from_rows
from src.source_readings import remember_reading
from src.storage import supabase_client as storage
from src.storage.duplicate_sweep import build_plan


@pytest.fixture
def new_run(base, monkeypatch) -> Callable[..., pipeline._PipelineRun]:
    for name in ("record_items", "record_sale_decisions", "ensure_catalogue_lock_held", "warm_image_validations",
                 "update_run_progress_in_supabase", "finish_run_in_supabase"):
        monkeypatch.setattr(pipeline, name, lambda *_args, **_kwargs: None)
    monkeypatch.setattr(pipeline, "upsert_observations_to_supabase", lambda sales: len(sales))
    for table in (
        "auction_sale_retention_tombstones(source_url text primary key, sale_date timestamptz)",
        "auction_source_state(source_name text, catalogue_withdrawn boolean)",
        "document_reading_exclusions(source_url text)",
        "source_detail_exclusions(source_url text, active boolean, expires_at timestamptz)",
    ):
        base.other_writer.execute(f"create table public.{table}")

    def start(*pages: dict[str, Any]) -> pipeline._PipelineRun:
        base_reads.reset()
        run = pipeline._PipelineRun(
            options=pipeline.PipelineOptions(source="licitor", upsert=True),
            settings={"pipeline_pdf_workers": 1, "pipeline_llm_workers": 1}, run_id=str(uuid.uuid4()),
        )
        run.known_details = storage.fetch_known_sale_details()
        run.raw_sales = [dict(raw) for raw in pages]
        return run

    return start


def _finish(run: pipeline._PipelineRun) -> pipeline._PipelineRun:
    """De la fin de la collecte à la publication finale."""
    assert pipeline._hydrate_collected_payloads(run)
    pipeline._restore_known_unchanged_sales(run)
    pipeline._normalize_and_deduplicate(run)
    pipeline._prepare_and_publish_early(run)
    run.summary = {"stage_status": {}}
    pipeline._publish_run(run)
    assert not run.publication_failed and not any(run.errors.values()), run.errors
    return run


def _rows(base) -> dict[str, dict[str, Any]]:
    rows = base.other_writer.execute("select to_jsonb(s) from public.auction_sales s order by source_url").fetchall()
    return {row["source_url"]: row for (row,) in rows}


def _pages_by_row(base) -> list[set[str]]:
    rows = _rows(base).values()
    assert all(row["status"] == "upcoming" for row in rows)
    return [set(row["source_urls"]) for row in rows]


def _facts(base) -> list[dict[str, Any]]:
    shown = ("source_url", "source_urls", "title", "address", "description", "app_surface_m2", "starting_price_eur",
             "sale_date", "status", "lawyer_name", "lawyer_contact", "documents")
    return [{name: row[name] for name in shown} for row in _rows(base).values()]


def _publish_as_one(*pages: dict[str, Any]) -> None:
    """Une fiche qui réunit déjà ces annonces, quelle que soit la règle d'aujourd'hui."""
    readings = [normalize_sale(raw) for raw in pages]
    for reading in readings:
        remember_reading(reading)
    merged = readings[0]
    for reading in readings[1:]:
        _merge_into(merged, reading, confidence="address")
    assert storage.upsert_sales_to_supabase([merged]) == 1


@kept_apart
@pytest.mark.parametrize("change", [{}, {"starting_price_eur": "45000"}], ids=["rien de neuf", "prix changé par un site"])
def test_a_sale_already_online_with_two_sites_stays_one(base, new_run, first, second, change) -> None:
    _publish_as_one(page(LICITOR, **first), page(AVOVENTES, **second))
    [identifier] = [row["id"] for row in _rows(base).values()]

    for _ in range(2):
        _finish(new_run(page(LICITOR, **first), page(AVOVENTES, **second, **change)))

        [row] = _rows(base).values()
        assert (row["id"], set(row["source_urls"]), row["status"]) == (identifier, {LICITOR, AVOVENTES}, "upcoming")
        assert float(row["starting_price_eur"]) == float(change.get("starting_price_eur", 60000))


GARAGE = {"property_type": "parking", "title": "Garage"}
SECOND_PAGE = AVOVENTES.replace("2002", "2003")


@pytest.mark.parametrize(
    "pages",
    [
        [page(LICITOR, **STREET), page(AVOVENTES, **STREET, **GARAGE)],
        [page(LICITOR, **STREET), page(AVOVENTES, **STREET), page(AVOVENTES, **STREET, source_url=SECOND_PAGE)],
    ],
    ids=["appartement et garage", "deux pages d'un site"],
)
def test_a_sale_already_online_never_splits(base, new_run, pages) -> None:
    _publish_as_one(*pages)
    [online] = _rows(base).values()

    for order in (pages, pages[::-1], pages):
        _finish(new_run(*order))
        [row] = _rows(base).values()
        assert (row["id"], row["source_urls"]) == (online["id"], sorted(raw["source_url"] for raw in pages))


@pytest.mark.parametrize("house_first", [True, False])
@pytest.mark.parametrize("sites", [1, 2])
def test_a_flat_and_a_house_at_one_address_never_mix(base, new_run, sites, house_first) -> None:
    """Le second site annonce les deux biens ; le premier, l'appartement seul ou les deux, déjà en ligne."""
    house = page(LICITOR, **STREET, **HOUSE) | {"source_url": LICITOR.replace("1001", "1002")}
    _finish(new_run(page(LICITOR, **STREET, **FLAT), *([house] if sites == 2 else [])))
    second_site = [page(AVOVENTES, **STREET, **FLAT), page(AVOVENTES, **STREET, **HOUSE, source_url=SECOND_PAGE)]
    for _ in range(2):
        _finish(new_run(*(second_site[::-1] if house_first else second_site)))
        houses = {SECOND_PAGE, house["source_url"]} if sites == 2 else {SECOND_PAGE}
        assert sorted(map(sorted, _pages_by_row(base))) == sorted(map(sorted, ({LICITOR, AVOVENTES}, houses)))


def test_one_property_under_two_types_waits_for_the_end_of_the_collection(base, new_run) -> None:
    _finish(new_run(page(LICITOR, **STREET, **FLAT)))
    run = new_run(page(AVOVENTES, **STREET, **HOUSE))
    pipeline._normalize_and_deduplicate(run)
    storage.upsert_sales_to_supabase(run.canonical_sales)
    assert _pages_by_row(base) == [{LICITOR}]
    _finish(new_run(page(AVOVENTES, **STREET, **HOUSE)))
    assert _pages_by_row(base) == [{LICITOR, AVOVENTES}]


@pytest.mark.parametrize("facts", [{}, SURFACE], ids=["surface inconnue", "même surface"])
def test_two_sales_online_at_one_address_are_both_updated(base, new_run, facts) -> None:
    second = {**BIS, "address": "14 rue Pasteur, 40100 Dax"}
    _finish(new_run(page(LICITOR, **STREET), page(AVOVENTES, **second)))
    base.other_writer.execute("update public.auction_sales set address = %s", (STREET["address"],))
    online = {url: row["id"] for url, row in _rows(base).items()}
    assert set(online) == {LICITOR, AVOVENTES}

    pages = [page(url, **STREET, **facts, starting_price_eur="45000") for url in online]
    for order in (pages, pages[::-1]):
        _finish(new_run(*order))
        rows = _rows(base)
        assert {url: (row["id"], float(row["starting_price_eur"]), row["status"]) for url, row in rows.items()} == {
            url: (identifier, 45000.0, "upcoming") for url, identifier in online.items()
        }


@kept_apart
@pytest.mark.parametrize("one_already_online", [False, True])
def test_two_listings_kept_apart_are_both_published_once_and_for_all(
    base, new_run, first, second, one_already_online
) -> None:
    pages = page(LICITOR, **first), page(AVOVENTES, **second)
    if one_already_online:
        _finish(new_run(pages[0]))
    _finish(new_run(*pages))
    published = _facts(base)
    assert _pages_by_row(base) == [{AVOVENTES}, {LICITOR}]

    run = _finish(new_run(*pages))
    assert _facts(base) == published
    assert run.timings["final_supabase_sales_changed"] == 0


def test_the_report_proposes_a_pair_kept_apart_for_want_of_proof(base, new_run) -> None:
    def proposals(name: str) -> list[tuple[str, str | None]]:
        base.other_writer.execute("truncate public.auction_sales")
        first, second = KEPT_APART[name]
        _finish(new_run(page(LICITOR, **first), page(AVOVENTES, **second)))
        fields = AuctionSale.model_fields
        sales = [
            AuctionSale.model_validate({key: value for key, value in row.items() if key in fields and value is not None})
            for row in _rows(base).values()
        ]
        return [(group.reason, group.detail) for group in build_plan(sales, registry_from_rows([]), to_review=True).groups]

    assert proposals("surfaces proches sans indice") == [("hearing_twin", "aucun indice de dossier ni d'adresse")]
    assert proposals("lots en ordinal et en chiffre") == []


@pytest.mark.parametrize("second", [{**SURFACE, **LAWYER}, {**BIS, **SURFACE}], ids=["sans voie", "voie écrite autrement"])
@pytest.mark.parametrize("read_first", [LICITOR, AVOVENTES])
def test_two_listings_of_one_sale_give_one_sale_wherever_the_run_was_cut(base, new_run, read_first, second) -> None:
    pages = {LICITOR: page(LICITOR, **STREET, **SURFACE, **LAWYER), AVOVENTES: page(AVOVENTES, **second)}
    cut = new_run(pages[read_first])
    pipeline._publish_progressive_batch(cut, cut.raw_sales)  # le passage s'arrête pendant la collecte
    assert _pages_by_row(base) == [{read_first}]

    _finish(new_run(*pages.values()))
    published = _facts(base)
    assert _pages_by_row(base) == [{LICITOR, AVOVENTES}]
    _finish(new_run(*pages.values()))
    assert _facts(base) == published


@pytest.mark.parametrize("second", [{**SURFACE, **LAWYER}, {**BIS, **SURFACE}], ids=["sans voie", "voie écrite autrement"])
def test_a_run_joins_what_it_began_to_publish_while_collecting(base, new_run, second) -> None:
    pages = page(LICITOR, **STREET, **SURFACE, **LAWYER), page(AVOVENTES, **second)
    run = new_run(*pages)
    for raw in run.raw_sales:
        pipeline._publish_progressive_batch(run, [dict(raw)])
    assert _pages_by_row(base) == [{LICITOR}]
    _finish(run)
    assert _pages_by_row(base) == [{LICITOR, AVOVENTES}]


def test_a_third_site_joins_the_two_that_share_an_address(base, new_run) -> None:
    pages = (
        page(LICITOR, **STREET, **SURFACE, **LAWYER), page(AVOVENTES, **STREET, **SURFACE),
        page(VENCH, **SURFACE, **LAWYER),
    )
    for _ in range(2):
        _finish(new_run(*pages))
        assert _pages_by_row(base) == [{LICITOR, AVOVENTES, VENCH}]


def test_three_sites_that_nothing_pairs_stay_three_sales(base, new_run) -> None:
    pages = [page(url, **SURFACE, **LAWYER) for url in SITES]
    for _ in range(2):
        _finish(new_run(*pages))
        assert sorted(map(sorted, _pages_by_row(base))) == sorted([url] for url in SITES)


@pytest.mark.parametrize("order", list(permutations(SITES)))
def test_a_listing_that_could_be_either_lot_never_brings_the_two_together(base, new_run, order) -> None:
    lots = {LICITOR: {"description": "Lot A : appartement"}, AVOVENTES: {"description": "Lot B : appartement"}, VENCH: {}}
    for _ in range(2):
        run = new_run(*(page(url, **STREET, **lots[url]) for url in order))
        _finish(run)
        assert not any({LICITOR, AVOVENTES} <= pages for pages in _pages_by_row(base))

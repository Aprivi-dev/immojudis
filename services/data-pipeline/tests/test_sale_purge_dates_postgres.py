"""Le jour où la base supprime une vente lue par plusieurs sources : lecture, finalisation, fusion, puis file de purge."""

from __future__ import annotations

import os
import re
from collections.abc import Iterator
from datetime import timedelta
from itertools import permutations

import pytest
import time_machine
from merged_sale_rounds import TODAY, Published, hearing, page
from psycopg.types.json import Jsonb
from test_autonomy_postgres import migration

from src.dedupe import merge_duplicate_sales
from src.models import AuctionSale
from src.storage.supabase_client import _postgres_connect
from src.timestamps import KEPT_UNTIL, NEW_HEARING, OPENING, SALE_DATE_ROLE

VENCH, OTHER = "https://www.vench.fr/vente-1.html", "https://autre-site.example/vente/1"
ONLINE, NOTARY = "https://www.encheres-publiques.com/encheres/lot-1", "https://www.immobilier.notaires.fr/fr/annonces/1"
LICITOR = "https://www.licitor.com/annonce/1/2/vente/1002.html"
KEPT_SALES = migration("20270104130000_keep_postponed_and_open_ended_sales.sql")


@pytest.fixture(scope="module")
def database() -> Iterator:
    url = os.getenv("PIPELINE_TEST_DB_URL")
    if not url:
        pytest.skip("Requires disposable PostgreSQL")
    with _postgres_connect(url) as db:
        try:
            db.execute("create schema if not exists app_private")
            for role in ("anon", "authenticated", "service_role"):
                db.execute(
                    f"do $$ begin if not exists(select from pg_roles where rolname='{role}') "
                    f"then create role {role}; end if; end $$"
                )
            db.execute(
                "create table public.auction_sales(id uuid default gen_random_uuid(), status text, sale_date timestamptz,"
                " sale_procedure jsonb, raw_payload jsonb, updated_at timestamptz, retention_deadline timestamptz,"
                " retention_deadline_materialized boolean, catalogue_expiry_deadline timestamptz,"
                " catalogue_expiry_materialized boolean)"
            )
            expiry = migration("20261003130000_catalogue_expiry_retention_tombstones.sql")
            db.execute(re.search(r"create or replace function app_private\.sale_catalogue_expiry\(.*?\n\$\$;", expiry, re.S)[0])
            db.execute(migration("20270104125000_disputed_sale_dates_retention.sql"))
            db.execute("-- " + KEPT_SALES.split("-- 1. ")[1].split("-- 4. La purge")[0])
            yield db
        finally:
            db.rollback()


def _purge_day(db, sale: AuctionSale) -> int | None:
    """Le premier jour (compté d'aujourd'hui, à 20 h UTC) où la vente, qui n'est plus relue, est à supprimer."""
    columns = "sale_date, status, sale_procedure, raw_payload"
    db.execute("delete from public.auction_sales")
    db.execute(
        f"insert into public.auction_sales({columns}) values (%s, %s, %s, %s)",
        (sale.sale_date, sale.status, Jsonb(sale.sale_procedure), Jsonb(sale.to_storage_dict()["raw_payload"])),
    )
    deadlines = (
        f"retention_deadline = app_private.sale_retention_deadline({columns}), retention_deadline_materialized = true,"
        f" catalogue_expiry_deadline = app_private.sale_catalogue_retention_deadline({columns}),"
        " catalogue_expiry_materialized = true"
    )
    db.execute(f"update public.auction_sales set {deadlines}")
    for day in range(260):
        now = TODAY + timedelta(days=day, hours=12)
        # Comme mark_elapsed_auction_sales, dont l'heure n'est pas un paramètre.
        db.execute(
            "update public.auction_sales set status = 'past' where status in ('active', 'upcoming', 'unknown')"
            " and retention_deadline < %s + interval '24 hours'", (now,),
        )
        db.execute(f"update public.auction_sales set {deadlines}")
        if db.execute("select count(*) from app_private.sales_due_for_purge(%s)", (now,)).fetchone()[0]:
            return day
    return None


def _in(days: float, hour: int = 8) -> str:
    return (TODAY + timedelta(days=days)).replace(hour=hour).isoformat()


def _online(closes_in: float | None, url: str = ONLINE, name: str = "encheres_publiques", **facts: object) -> dict:
    schedule = {"opens_at": _in(8), "closes_at": _in(closes_in)} if closes_in else None
    role = {} if schedule else {SALE_DATE_ROLE: OPENING}
    return page(url, **{
        "source_name": name, "status": "à venir", "sale_date": _in(8), "source_sale_schedule": schedule, **role, **facts,
    })


def _announced(sale_date: str, url: str = VENCH, name: str = "vench") -> dict:
    return page(url, source_name=name, sale_date=sale_date)


SAME_TIME, NO_TIME, AT_TWO = _announced(_in(8)), _announced(hearing(8).split(" à ")[0]), _announced(_in(8, 14))
NEXT_DAY = _announced(_in(9, 14))


def _postponed(days: int, role: str | None = None, url: str = LICITOR, name: str = "licitor") -> dict:
    return page(url, source_name=name, status="postponed", sale_date=hearing(days)) | {SALE_DATE_ROLE: role}


def _again(raw: dict, *times: int) -> list[dict]:
    """La même page, relue avec un autre texte."""
    return [{**raw, "raw_text": f"{raw['raw_text']}, relecture {time}"} for time in times]


# (nom, pages dans l'ordre de lecture, jour de suppression attendu)
ROUNDS = [
    *((f"window second, then prolonged, {name}", [other, _online(12), _online(20)], day)
      for name, other, day in (("same time", SAME_TIME, 20), ("no time", NO_TIME, 20), ("two o'clock", AT_TWO, 20))),
    *((f"window first, then prolonged, {name}", [_online(12), other, _online(20)], day)
      for name, other, day in (("same time", SAME_TIME, 20), ("no time", NO_TIME, 20), ("two o'clock", AT_TWO, 20))),
    ("long window, then two o'clock", [_online(60), AT_TWO], 60),
    ("long window, two o'clock three times", [_online(60), AT_TWO, *_again(AT_TWO, 1, 2, 3)], 60),
    ("long window read again after two o'clock", [AT_TWO, _online(60), *_again(_online(60), 1, 2, 3), *_again(AT_TWO, 1)], 60),
    *((f"window withdrawn after {name}", [*others, _online(20), _online(None)], 38)
      for name, others in (("nothing", []), ("same time", [SAME_TIME]), ("no time", [NO_TIME]), ("two o'clock", [AT_TWO]))),
    *((f"long window withdrawn after {name}", [*others, _online(60), _online(None)], 60)
      for name, others in (("nothing", []), ("same time", [SAME_TIME]), ("two o'clock", [AT_TWO]))),
    ("prolonged, then withdrawn", [SAME_TIME, _online(12), _online(20), _online(None)], 38),
    *((f"window brought forward after {name}", [*others, _online(60), _online(12)], 12)
      for name, others in (("nothing", []), ("same time", [SAME_TIME]), ("no time", [NO_TIME]))),
    ("window brought forward, another one closes later",
     [_online(20, NOTARY, "notaires"), _online(60), _online(12)], 20),
    ("window, then another day", [_online(60), NEXT_DAY], 60),
    ("another day, then window", [NEXT_DAY, _online(60), *_again(_online(60), 1, 2)], 60),
    ("two windows, the longest second", [_online(12), _online(20, NOTARY, "notaires")], 20),
    ("two windows, the longest first", [_online(20), _online(12, NOTARY, "notaires")], 20),
    ("mistyped closing, then withdrawn", [_online(400), _online(None)], 188),
    ("window withdrawn with its opening day", [_online(60), _online(None, sale_date=_in(10))], 40),
    ("date given at the closing", [_online(12), _announced(_in(12))], 12),
    ("postponement, then a later date from another source", [_postponed(8), _announced(_in(30))], 60),
    ("later date, then a postponement of the former one", [_announced(_in(30)), _postponed(8)], 60),
    *((f"opening second, {name}", [other, _online(None)], 38)
      for name, other in (("same time", SAME_TIME), ("no time", NO_TIME), ("two o'clock", AT_TWO))),
    *((f"opening first, {name}", [_online(None), other, *_again(other, 1, 2, 3)], 38)
      for name, other in (("same time", SAME_TIME), ("no time", NO_TIME), ("two o'clock", AT_TWO))),
    ("postponement without its new date, alone", [_postponed(30, NEW_HEARING), _postponed(8)], 188),
    ("postponement without its new date, echoed before",
     [_postponed(30, None, VENCH, "vench"), _postponed(30, NEW_HEARING), _postponed(8)], 210),
    ("postponement without its new date, echoed after",
     [_postponed(30, NEW_HEARING), _postponed(30, None, VENCH, "vench"), *_again(_postponed(8), 1, 2, 3)], 210),
    ("postponement whose new date returns",
     [_postponed(30, NEW_HEARING), _postponed(8), _postponed(40, NEW_HEARING)], 40),
    ("postponement whose new date returns, another source still says postponed",
     [_postponed(30, None, VENCH, "vench"), _postponed(30, NEW_HEARING), _postponed(8), _postponed(40, NEW_HEARING)], 70),
]


@pytest.mark.parametrize(("pages", "day"), [case[1:] for case in ROUNDS], ids=[case[0] for case in ROUNDS])
def test_a_sale_read_page_after_page_is_purged_after_its_end(database, pages: list[dict], day: int) -> None:
    catalogue = Published()
    for raw in pages:
        sale = catalogue.read(raw)

    assert _purge_day(database, sale) == day


ONE_RUN = [
    *((f"window, {name}", [other, _online(60)], day)
      for name, other, day in (("same time", SAME_TIME, 60), ("no time", NO_TIME, 60), ("two o'clock", AT_TWO, 60))),
    *((f"opening, {name}", [other, _online(None)], 38)
      for name, other in (("same time", SAME_TIME), ("no time", NO_TIME), ("two o'clock", AT_TWO))),
    ("two windows", [_online(12), _online(20, NOTARY, "notaires")], 20),
    ("three sources", [SAME_TIME, _announced(_in(8), OTHER, "autre_site"), _online(60)], 60),
    ("postponed twice", [_postponed(30, None, VENCH, "vench"), _postponed(30)], 210),
]


@pytest.mark.parametrize(("pages", "day"), [case[1:] for case in ONE_RUN], ids=[case[0] for case in ONE_RUN])
def test_duplicates_of_one_run_are_purged_after_the_end_in_any_order(database, pages: list[dict], day: int) -> None:
    for ordered in permutations(pages):
        [sale] = merge_duplicate_sales([Published().reading(raw) for raw in ordered])

        assert _purge_day(database, sale) == day


@pytest.mark.parametrize(("kept", "day"), [(None, 188), (50, 50), (188, 188)])
def test_the_computed_end_of_a_postponed_sale_replaces_its_margin(database, kept: int | None, day: int) -> None:
    raw = {KEPT_UNTIL: _in(kept)} if kept else {}
    sale = AuctionSale(source_name="vench", source_url=VENCH, status="postponed", sale_date=_in(8), raw_payload=raw)

    assert _purge_day(database, sale) == day


ACCEPTED_DATE = migration("20270104155000_accepted_date_replaces_sale_window.sql")


@pytest.mark.parametrize(("pages", "day"), [
    ([SAME_TIME], 41),
    ([_online(20)], 41),
    ([SAME_TIME, _online(20)], 41),
    ([SAME_TIME, _online(60)], 60),
    ([_postponed(8)], 41),
    ([_online(None)], 71),
], ids=["dated", "window", "window with another source", "inside the window", "postponed", "opening only"])
def test_a_collected_sale_follows_the_date_accepted_by_a_person(database, pages: list[dict], day: int) -> None:
    """La ligne vient de la vraie collecte : le créneau y est recopié dans ``raw_payload``."""
    database.execute("-- " + ACCEPTED_DATE.split("-- Vrai si")[1].split("create or replace function app_private.apply_info")[0])
    catalogue, accepted = Published(), TODAY.replace(hour=0) + timedelta(days=40)
    for raw in pages:
        sale = catalogue.read(raw)
    schedule = sale.raw_payload.get("source_sale_schedule")
    in_window = "app_private.sale_window_holds_day(%(schedule)s, %(day)s)"
    values = {
        "schedule": Jsonb(schedule), "day": accepted.date(), "status": sale.status,
        "procedure": Jsonb(sale.sale_procedure), "raw": Jsonb(sale.to_storage_dict()["raw_payload"]),
    }
    procedure, payload = database.execute(
        f"select case when {in_window} then %(procedure)s else app_private.sale_procedure_without_window(%(procedure)s) end,"
        f" app_private.sale_payload_at_accepted_date(%(raw)s, %(status)s, {in_window})", values,
    ).fetchone()
    sale = sale.model_copy(update={"sale_date": accepted, "sale_procedure": procedure, "raw_payload": payload})

    assert _purge_day(database, sale) == day


def test_a_passed_opening_does_not_close_a_window_still_running(database) -> None:
    catalogue = Published()
    for raw in (AT_TWO, _online(12)):
        catalogue.read(raw)
    with time_machine.travel(TODAY + timedelta(days=10), tick=False):
        [again] = _again(AT_TWO, 1)
        sale = catalogue.read(again)
        dated = Published().reading(AT_TWO)
        assert dated.status == "past"
        [merged] = merge_duplicate_sales([Published().reading(_online(12)), dated])

    assert (sale.status, merged.status) == ("upcoming", "upcoming")
    assert _purge_day(database, sale) == _purge_day(database, merged) == 12

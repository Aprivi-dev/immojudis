"""Vente dont les sources donnent des dates différentes : close 30 jours après la plus tardive, en Python et en base."""

from __future__ import annotations

import os
import re
from datetime import UTC, datetime, timedelta

import pytest
import time_machine
from merged_sale_rounds import TODAY, Catalogue, page
from psycopg.types.json import Jsonb
from test_autonomy_postgres import migration

from src.admission import UNKNOWN_END_MARGIN, is_catalogue_expired, retention_deadline
from src.lifecycle import mark_past_sales
from src.models import AuctionSale
from src.storage.supabase_client import _postgres_connect

MIGRATION = migration("20270104125000_disputed_sale_dates_retention.sql")
# Dernière définition de l'échéance de garde : la première partie de la migration suivante.
GUARD = migration("20270104130000_keep_postponed_and_open_ended_sales.sql").split("-- 2. Date limite")[0].split("-- 1. ")[1]
VENCH, LICITOR = "https://www.vench.fr/vente-1.html", "https://www.licitor.com/annonce/1.html"
ONLINE, NOTARY = "https://www.encheres-publiques.com/encheres/lot-1", "https://www.immobilier.notaires.fr/fr/annonces/1"

KEPT, LATER = "2026-09-10 12:00:00+00:00", "2026-10-01 09:30:00+00:00"


def _against(*others: object, selected: object = KEPT) -> dict:
    conflicts = [{"field": "sale_date", "selected": selected, "alternative": other} for other in others]
    return {"source_conflicts": conflicts}


def _window(closes: str) -> dict:
    return {"sale_window": {"opens_at": "2026-09-08T08:00:00Z", "closes_at": closes}}


# (nom, raw_payload, autres champs de la vente, fin de la vente attendue hors marge et garde ; ``None`` : gardée)
_DISPUTED = [
    ("the discarded date is the latest", _against(LATER), {}, "2026-10-01T09:30Z"),
    ("the kept date is the latest", _against("2026-08-01 09:30:00+00:00"), {}, "2026-09-10T12:00Z"),
    ("the sale has moved later since", _against(LATER), {"sale_date": "2026-11-01T12:00Z"}, "2026-11-01T12:00Z"),
    ("three sources", _against(LATER, "2026-11-05 08:00:00+00:00"), {}, "2026-11-05T08:00Z"),
    ("another offset", _against("2026-10-01T11:30:00+02:00"), {}, "2026-10-01T09:30Z"),
    ("no offset is UTC", _against("2026-10-01 09:30:00"), {}, "2026-10-01T09:30Z"),
    ("a bare day", _against("2026-10-01"), {}, "2026-10-01T00:00Z"),
    ("unknown status", _against(LATER), {"status": "unknown"}, "2026-10-01T09:30Z"),
    ("the window closes last", _against(LATER), {"sale_procedure": _window("2026-10-12T10:00:00Z")}, "2026-10-12T10:00Z"),
    ("the window closes first", _against(LATER), {"sale_procedure": _window("2026-09-12T10:00:00Z")}, "2026-10-01T09:30Z"),
    ("unreadable window", _against(LATER), {"sale_procedure": _window("?")}, None),
    ("postponed sale", _against(LATER), {"status": "postponed"}, None),
    ("postponed by its source", {**_against(LATER), "status": "Vente reportée"}, {}, None),
    ("no date", _against(LATER), {"sale_date": None}, None),
    ("no date, a readable window", _against(LATER),
     {"sale_date": None, "sale_procedure": _window("2026-10-12T10:00:00Z")}, None),
    ("one unreadable date among three", _against(LATER, "?"), {}, None),
    *((f"unreadable date {value!r}", _against(value), {}, None) for value in (
        None, "", "None", "1er octobre 2026", "2026-02-30 09:30:00+00:00", "2026-10-01 24:00:00+00:00",
        "infinity", LATER + "\n",
    )),
    ("a date is absent", {"source_conflicts": [{"field": "sale_date", "selected": KEPT}]}, {}, None),
    *((f"disagreements stored as {shape!r}", {"source_conflicts": shape}, {}, None) for shape in (
        {"field": "sale_date"}, "sale_date", 1, False,
    )),
]
_OPENING = {"sale_date_role": "opening"}
# L'ouverture d'une vente en ligne dont la fin n'est pas connue suit la même marge.
_DISPUTED += [
    ("an opening alone", _OPENING, {}, "2026-09-10T12:00Z"),
    ("an opening and another date", {**_against(LATER), **_OPENING}, {}, "2026-10-01T09:30Z"),
]
# Sans désaccord sur la date, ou une fois la vente passée : la règle ordinaire, sans marge.
_ORDINARY = [
    ("no disagreement", {}, {}),
    ("disagreements stored as null", {"source_conflicts": None}, {}),
    ("no disagreement on the date", {"source_conflicts": ["sale_date", None, [_against(LATER)], {"field": "city"}]}, {}),
    ("past sale", _against(LATER), {"status": "past"}),
    ("past online sale", _OPENING, {"status": "past"}),
    ("a new hearing", {"sale_date_role": "new_hearing"}, {}),
    ("quarantined sale", _against(LATER), {"status": "quarantined"}),
]
CASES = [
    (name, raw, fields, end and datetime.fromisoformat(end) + UNKNOWN_END_MARGIN + timedelta(hours=24))
    for name, raw, fields, end in _DISPUTED
] + [(name, raw, fields, datetime(2026, 9, 11, 12, tzinfo=UTC)) for name, raw, fields in _ORDINARY]


def _fields(fields: dict) -> dict:
    return {"sale_date": "2026-09-10T12:00Z", "status": "upcoming", "sale_procedure": {}, **fields}


@pytest.mark.parametrize(("raw", "fields", "deadline"), [case[1:] for case in CASES], ids=[case[0] for case in CASES])
def test_python_deadline(raw: dict, fields: dict, deadline: datetime | None) -> None:
    sale = AuctionSale(source_name="vench", source_url=VENCH, raw_payload=raw, **_fields(fields))

    assert retention_deadline(sale) == deadline


def test_the_margin_is_the_same_in_the_database() -> None:
    (hours,) = re.findall(r"function app_private\.unknown_end_margin\(\)[^;]*select interval '(\d+) hours'", MIGRATION)

    assert timedelta(hours=int(hours)) == UNKNOWN_END_MARGIN


def test_the_database_gives_the_same_deadlines() -> None:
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
                "create table public.auction_sales(status text, updated_at timestamptz,"
                " retention_deadline timestamptz, retention_deadline_materialized boolean)"
            )
            db.execute(MIGRATION)
            db.execute("-- " + GUARD)
            # Le fuseau de l'appelant ne change ni la lecture d'une date sans fuseau, ni la marge au changement d'heure.
            db.execute("set local time zone 'Europe/Paris'")
            for name, raw, fields, deadline in CASES:
                sale = _fields(fields)
                found = db.execute(
                    "select app_private.sale_retention_deadline(%s, %s, %s, %s)",
                    (sale["sale_date"], sale["status"], Jsonb(sale["sale_procedure"]), Jsonb(raw)),
                ).fetchone()[0]
                assert found == deadline, name
        finally:
            db.rollback()


# --- fusions réelles -------------------------------------------------------------------------------------


def _in(days: float) -> str:
    return (TODAY + timedelta(days=days)).isoformat()


def _hearing(url: str, name: str, days: float) -> dict:
    return page(url, source_name=name, sale_date=_in(days))


def _online(closes_in: float | None, *, url: str = ONLINE, name: str = "encheres_publiques") -> dict:
    schedule = {"opens_at": _in(8), "closes_at": _in(closes_in)} if closes_in else None
    return page(url, source_name=name, status="à venir", sale_date=_in(8), source_sale_schedule=schedule)


@pytest.mark.parametrize("pages", [
    [_hearing(VENCH, "vench", 5), _online(12)],
    [_online(12), _hearing(VENCH, "vench", 5)],
    [_hearing(VENCH, "vench", 5), _online(None)],
    [_hearing(VENCH, "vench", 5), _online(12), _online(20)],
    # La source en ligne est déjà réunie à la vente quand une troisième source en contredit la date.
    [_hearing(VENCH, "vench", 8), _online(12), _hearing(LICITOR, "licitor", 5)],
    [_hearing(VENCH, "vench", 5), _hearing(LICITOR, "licitor", 6), _online(12)],
    [_hearing(VENCH, "vench", 5), _online(12, url=NOTARY, name="notaires")],
    # Une vente notariale en ligne reprise par un site d'audiences, avec sa seule ouverture.
    [_hearing(VENCH, "vench", 8), _hearing(LICITOR, "licitor", 5)],
], ids=["online second", "online first", "no window", "prolonged", "absorbed", "three sources", "notary", "relayed"])
def test_an_online_sale_opened_on_the_eighth_is_never_closed_before_its_end(pages: list[dict]) -> None:
    catalogue = Catalogue()
    for raw in pages:
        sale = catalogue.read(raw)

    assert any(conflict.get("field") == "sale_date" for conflict in sale.raw_payload["source_conflicts"])
    assert mark_past_sales([sale], TODAY + timedelta(days=37)).marked_past == 0
    assert mark_past_sales([sale], TODAY + timedelta(days=51)).marked_past == 1


def test_a_running_online_sale_stays_open_whichever_page_is_read_again() -> None:
    catalogue = Catalogue()
    hearing = _hearing(VENCH, "vench", 5)
    for raw in (hearing, _online(12)):
        catalogue.read(raw)
    with time_machine.travel(TODAY + timedelta(days=10), tick=False):
        for raw in (_online(12), hearing, _online(12)):
            sale = catalogue.read(raw)
            assert sale.status == "upcoming"
            assert retention_deadline(sale) >= TODAY + timedelta(days=39)


def test_the_catalogue_still_follows_the_kept_date_alone() -> None:
    """La marge ferme et purge ; elle ne rend pas publique une vente dont la date retenue est passée."""
    sale = AuctionSale(source_name="vench", source_url=VENCH, raw_payload=_against(LATER), **_fields({}))

    assert is_catalogue_expired(sale, datetime(2026, 9, 11, tzinfo=UTC))

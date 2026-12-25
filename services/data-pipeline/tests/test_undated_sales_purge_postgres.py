"""Vente masquée sans date exploitable : à supprimer 30 jours après la dernière fois où une source l'affichait."""

from __future__ import annotations

import shutil
import subprocess
from datetime import UTC, datetime, timedelta
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from psycopg.types.json import Jsonb
from test_autonomy_postgres import migration
from test_sale_purge_dates_postgres import database  # noqa: F401 - la base jetable avec les règles précédentes

from src.sale_schedule import POSTPONED_MARGIN

COUNT = Path(__file__).parents[3] / "supabase/repairs/20270104160100_count_undated_sales_no_longer_shown.sql"
# Le même instant pour les dates écrites et pour la liste : la suite peut passer minuit.
NOW = datetime.now(UTC)
# La liste avant et après la durée maximale : pour une vente lue récemment, les deux rendent le même verdict.
LISTS = ("undated_sales_without_deadline", "undated_sales_with_reading_limit")
UNREADABLE = {"sale_window": {"opens_at": "?", "closes_at": "?"}}


@pytest.fixture(scope="module")
def undated(database):  # noqa: F811
    database.execute(
        "alter table public.auction_sales add source_name text, add source_url text, add source_urls jsonb,"
        " add observations jsonb, add last_seen_at timestamptz, add visible boolean not null default false;"
        " create table app_private.auction_sale_source_presence(sale_id uuid, source_name text, state text,"
        " absent_inventories integer, absent_since timestamptz, checked_at timestamptz);"
        " create table public.auction_collection_items(source_name text, source_url text, discovered_at timestamptz);"
        " create function app_private.auction_sale_is_publicly_visible(p_id uuid) returns boolean language sql stable as"
        " 'select visible from public.auction_sales where id = p_id';"
        " create table public.information_agent_fact_publications(sale_id uuid, fact_key text, new_values jsonb);"
        " create table public.information_agent_fact_candidates(sale_id uuid, fact_key text, proposed_value jsonb, status text)"
    )
    for name in ("20270104160000_undated_sales_no_longer_shown.sql", "20270104170000_tighten_undated_sales_no_longer_shown.sql"):
        database.execute(migration(name).replace("begin;\n", "", 1).rsplit("commit;", 1)[0])
    limited = migration("20270104190000_purge_undated_sales_no_longer_shown.sql")
    start = limited.index(f"create or replace function app_private.{LISTS[0]}(")
    database.execute(limited[start:limited.index("\n$$;", start) + 4].replace(LISTS[0], LISTS[1]))
    return database


def _day(days: int) -> str:
    return (NOW + timedelta(days=days)).isoformat()


def _sale(db, *, absent: tuple = (("etat", 2, 31),), seen: int = 40, collected: int | None = None,
          checked: int = 0, **values) -> UUID:
    """``absent`` : (source, inventaires complets sans la vente, jours depuis le premier) ; 0 : encore affichée. ``checked`` : jours depuis le dernier."""
    sale_id, url = uuid4(), f"https://etat.example/{uuid4()}"
    row = {
        "status": "unknown", "sale_date": None, "sale_procedure": {}, "raw_payload": {}, "visible": False,
        "source_urls": [url], "observations": [{"source_name": name} for name, *_ in absent], **values,
    }
    db.execute(
        "insert into public.auction_sales(id, source_name, source_url, source_urls, last_seen_at, status, sale_date,"
        " sale_procedure, raw_payload, visible, observations, retention_deadline_materialized, catalogue_expiry_materialized)"
        " values (%s, 'etat', %s, %s, now() - make_interval(days => %s), %s, now() + make_interval(days => %s), %s, %s, %s,"
        " %s, true, true)",
        (sale_id, url, Jsonb(row["source_urls"]), seen, row["status"], row["sale_date"], Jsonb(row["sale_procedure"]),
         Jsonb(row["raw_payload"]), row["visible"], Jsonb(row["observations"])),
    )
    columns = "sale_date, status, sale_procedure, raw_payload"
    db.execute(
        f"update public.auction_sales set retention_deadline = app_private.sale_retention_deadline({columns}),"
        f" catalogue_expiry_deadline = app_private.sale_catalogue_retention_deadline({columns}) where id = %s", (sale_id,),
    )
    for name, inventories, days in absent:
        db.execute(
            "insert into app_private.auction_sale_source_presence values"
            " (%s, %s, %s, %s, case when %s > 0 then now() - make_interval(days => %s) end, now() - make_interval(days => %s))",
            (sale_id, name, "absent" if inventories else "present", inventories, inventories, days, checked),
        )
    if collected is not None:
        db.execute(
            "insert into public.auction_collection_items values ('etat', %s, now() - make_interval(days => %s))",
            (url, collected),
        )
    return sale_id


def _dispute(*dates: str | None) -> dict:
    return {"source_conflicts": [{"field": "sale_date", "selected": dates[0], "alternative": dates[-1]}]}


def _verdict(db, sale_id: UUID) -> str | None:
    """Ce qui retient la vente : ``due`` si rien, ``None`` si elle n'est pas dans la liste."""
    row, limited = (
        db.execute(f"select due, kept_by from app_private.{name}(%s) where sale_id = %s", (NOW, sale_id)).fetchone()
        for name in LISTS
    )
    assert row == limited
    assert row is None or row[0] is (row[1] is None)
    return row and (row[1] or "due")


POSTPONED = {"status": "postponed"}
OTHER_SITE = "https://autre-site.example/vente/1"
CASES = {
    "due": {
        "undated": {},
        "withdrawn": {"status": "withdrawn"},
        "postponed without any date": POSTPONED,
        "postponed according to its page": {"raw_payload": {"status": "vente reportée"}},
        "unreadable window": {"sale_date": -60, "sale_procedure": UNREADABLE},
        "unreadable date": {"sale_date": -60, "raw_payload": _dispute("?")},
        "former date in a disagreement": {"raw_payload": _dispute(_day(-60), "?")},
        "former year in a text": {"raw_payload": {"sale_date": "jeudi 14 janvier 2021"}},
        "text without a year": {"raw_payload": {"sale_date": "date à définir, 1430 €"}},
        "to come for another field": {"raw_payload": {"source_conflicts": [{"field": "price", "selected": "2099"}]}},
        "postponed, dated 181 days ago": {**POSTPONED, "observations": [{"source_name": "etat", "sale_date": _day(-181)}]},
        "two sources": {"absent": (("etat", 2, 31), ("vench", 3, 45))},
        "address of a second source": {
            "absent": (("etat", 2, 31), ("vench", 2, 31)), "source_urls": [OTHER_SITE.replace("vente/1", "vente/2")],
            "observations": [{"source_name": "vench", "source_url": OTHER_SITE.replace("//", "//www.")}],
        },
        "nothing read": {"observations": None, "source_urls": None},
        "conflicts of another shape": {"raw_payload": {"source_conflicts": "?"}},
    },
    "shown_recently": {
        "too recent": {"absent": (("etat", 2, 29),)},
        "seen since": {"seen": 10},
        "met by a partial collection": {"collected": 10},
    },
    "absence_not_proven": {
        "one inventory only": {"absent": (("etat", 1, 31),)},
        "still shown": {"absent": (("etat", 0, 0),)},
        "no inventory": {"absent": ()},
        "shown by another source": {"absent": (("etat", 2, 31), ("vench", 0, 0))},
        "a source never inventoried": {"observations": [{"source_name": "etat"}, {"source_name": "agrasc"}]},
        "its own source never inventoried": {"observations": [{"source_name": "vench"}], "absent": (("vench", 2, 31),)},
    },
    "not_inventoried_since": {
        "outage after the absence": {"absent": (("etat", 2, 60),), "checked": 31},
        "one source stopped": {"absent": (("etat", 2, 60), ("vench", 2, 35)), "checked": 10},
    },
    "source_unknown": {
        "reading without a source": {"observations": [{"source_name": "etat"}, {"source_url": OTHER_SITE}]},
        "reading of another shape": {"observations": ["?"]},
        "address of no source": {"source_urls": [OTHER_SITE]},
        "address that is not one": {"source_urls": ["?"]},
        "readings as an object": {"observations": {"source_name": "etat"}},
        "readings as a number": {"observations": 3},
        "addresses as an object": {"source_urls": {"etat": OTHER_SITE}},
        "addresses as a text": {"source_urls": "?"},
    },
    "date_to_come": {
        "disagreement": {"raw_payload": _dispute(None, _day(20))},
        "disagreement as an object": {"raw_payload": {"source_conflicts": _dispute(_day(20))["source_conflicts"][0]}},
        "closing": {"sale_date": -60, "sale_procedure": {"sale_window": {"opens_at": "?", "closes_at": _day(20)}}},
        "opening": {"sale_procedure": {"sale_session": {"opens_at": _day(20), "closes_at": "?"}}},
        "closing today": {"raw_payload": {"source_sale_schedule": {"opens_at": "?", "closes_at": _day(0)}}},
        "text of the page": {"raw_payload": {"sale_date": "jeudi 14 janvier 2094"}},
        "short text of the page": {"raw_payload": {"sale_date": "04/01/2094"}},
        "source": {"observations": [{"source_name": "etat", "sale_date": _day(20)}]},
        "last reading": {"observations": [{"source_name": "etat", "reading": {"facts": {"sale_date": _day(20)}}}]},
        "former reading": {"observations": [
            {"source_name": "etat", "reading": {"absent": {"sale_date": {"facts": {"sale_date": _day(20)}}}}}]},
        "withdrawn closing": {"observations": [{"source_name": "etat", "reading": {"withdrawn_closing": _day(20)}}]},
        "document": {"raw_payload": {"pdf_fact_provenance": {"sale_date": {"value": _day(20)}}}},
        "reply": {"raw_payload": {"information_agent_verified_facts": {"sale_date": {"value": {"value": _day(20)[:10]}}}}},
        "kept, withdrawn": {"status": "withdrawn", "raw_payload": {"kept_until": _day(5)}},
        "postponed, dated 179 days ago": {**POSTPONED, "observations": [{"source_name": "etat", "sale_date": _day(-179)}]},
        "postponed, former closing": {**POSTPONED, "sale_procedure": {"sale_window": {"opens_at": "?", "closes_at": _day(-60)}}},
    },
    None: {
        "in the catalogue": {"visible": True},
        "sale date to come": {"sale_date": 20, "sale_procedure": UNREADABLE},
        "postponed with a former date": {"sale_date": -200, **POSTPONED},
        "passed date": {"sale_date": -1},
    },
}


@pytest.mark.parametrize(("verdict", "facts"), [
    pytest.param(verdict, facts, id=f"{verdict}: {name}") for verdict, cases in CASES.items() for name, facts in cases.items()
])
def test_a_hidden_undated_sale_is_kept_as_soon_as_there_is_a_doubt(undated, verdict: str | None, facts: dict) -> None:
    assert _verdict(undated, _sale(undated, **facts)) == verdict


@pytest.mark.parametrize(("status", "verdict"), [("pending", "date_to_come"), ("accepted", "date_to_come"), ("rejected", "due")])
def test_a_date_received_by_the_agent_keeps_the_sale(undated, status: str, verdict: str) -> None:
    sale_id = _sale(undated)
    undated.execute(
        "insert into public.information_agent_fact_candidates values (%s, 'sale_date', %s, %s)",
        (sale_id, Jsonb({"value": _day(20)[:10]}), status),
    )

    assert _verdict(undated, sale_id) == verdict


def test_a_date_published_by_the_agent_keeps_the_sale(undated) -> None:
    sale_id = _sale(undated)
    undated.execute(
        "insert into public.information_agent_fact_publications values (%s, 'sale_date', %s)",
        (sale_id, Jsonb({"sale_date": _day(20)[:10]})),
    )

    assert _verdict(undated, sale_id) == "date_to_come"


def test_the_postponed_margin_is_the_one_of_the_collection(undated) -> None:
    assert undated.execute("select app_private.postponed_margin()").fetchone() == (POSTPONED_MARGIN,)


def test_the_count_reads_and_never_writes(undated) -> None:
    undated.execute("delete from public.auction_sales")
    for table in ("user_favorites", "saved_property_reports", "lawyer_referral_requests", "information_agent_missions",
                  "information_agent_cases"):
        undated.execute(f"create table public.{table}(sale_id uuid)")
    undated.execute(
        "create table public.user_sale_unlocks(sale_id uuid, unlocked_at timestamptz);"
        " create table public.auction_sale_outcome_bridges(auction_sale_id uuid, source_key text, source_name_snapshot text,"
        " source_url_snapshot text);"
        " create function app_private.auction_sale_catalogue_source_key(p_url text) returns text language sql as 'select p_url'"
    )
    followed, attached = _sale(undated), _sale(undated, status="withdrawn")
    for facts in ({"absent": (("etat", 2, 5),)}, {"absent": (("etat", 0, 0),)}, {"absent": (("etat", 2, 60),), "checked": 31},
                  {"source_urls": [OTHER_SITE]}, {"raw_payload": {"kept_until": _day(5)}}):
        _sale(undated, **facts)
    # Plus lues depuis 180 jours : la première avec toutes les traces, la seconde avec un déblocage trop ancien pour compter.
    unread, untraced = _sale(undated, absent=(), seen=200), _sale(undated, absent=(), seen=200)
    for table in ("user_favorites", "saved_property_reports", "information_agent_cases"):
        undated.execute(f"insert into public.{table} values (%s), (%s)", (followed, unread))
    undated.execute("insert into public.lawyer_referral_requests values (%s)", (unread,))
    undated.execute(
        "insert into public.user_sale_unlocks values (%s, now()), (%s, now()), (%s, now() - interval '3 years'),"
        " (%s, now() - interval '3 years')", (followed, unread, attached, untraced),
    )
    undated.execute(
        "insert into public.auction_sale_outcome_bridges"
        " select case when id = %s then id else gen_random_uuid() end, source_url, source_name, source_url"
        " from public.auction_sales where id in (%s, %s, %s)", (followed, followed, attached, unread),
    )
    text = COUNT.read_text(encoding="utf-8")
    assert "\nbegin read only;\n" in text and text.count("rollback;") == 1 and "commit" not in text

    second = text.index("with undated as")
    kept = {row[0]: row[1:3] + row[4:] for row in undated.execute(text[text.index("with kept as"):second]).fetchall()}
    rows = {row[0]: row[1:-1] for row in undated.execute(text[second:text.index("rollback;")]).fetchall()}

    # Les traces des comptes sur la ligne du total seulement : le journal est public.
    assert kept["TOTAL"] == (7, 2, 1, 1, 1, 1, 1)
    assert kept["etat"] == (7, 2, None, None, None, None, None)
    assert kept["controle absence_not_proven"] == (3, 2, None, None, None, None, None)
    assert rows["TOTAL"] == rows["etat"] == (2, 1, 0, 1, 3, 1, 1, 0, 1, 1, 1, 1, 1)
    assert (rows["statut withdrawn"][0], rows["statut unknown"][0]) == (1, 1)


def test_the_count_asks_for_its_migration_first(tmp_path: Path) -> None:
    import os

    url = os.getenv("PIPELINE_TEST_DB_URL")
    if not url or not shutil.which("psql"):
        pytest.skip("Requires disposable PostgreSQL and psql")
    done = subprocess.run(["psql", "-X", "-d", url, "-f", str(COUNT)], capture_output=True, text=True, check=False)

    assert done.returncode != 0 and "20270104170000" in done.stderr

"""Requêtes de ``src.restore_refused_texts`` et retour arrière du runbook, sur une vraie base (PIPELINE_TEST_DB_URL)."""

from __future__ import annotations

import os
import re
from collections import Counter
from collections.abc import Iterator
from datetime import UTC, datetime
from pathlib import Path
from uuid import uuid4

import psycopg
import pytest
from psycopg import sql
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from psycopg.types.json import Jsonb

from src import restore_refused_texts as command
from src.storage.pdf_persistence_rows import PDF_EXTRACTION_PROVIDER

RUNBOOK = Path(__file__).resolve().parents[3] / "docs" / "runbooks" / "vidage-des-pieces.md"
CATALOGUE_RULE = RUNBOOK.parents[2] / "supabase/migrations/20261027100100_catalogue_visibility_projection.sql"
SALE_URL = "https://example.test/vente"
SCHEMA = """
create role anon; create role authenticated;
create schema app_private;
create table public.auction_sales (
  id uuid primary key default gen_random_uuid(), source_url text unique, source_name text, status text,
  surface_m2 numeric, raw_text text, raw_payload jsonb, updated_at timestamptz not null default now(),
  sale_date timestamptz, catalogue_expiry_materialized boolean default true, catalogue_expiry_deadline timestamptz,
  catalogue_expiry_fallback timestamptz, catalogue_state_observed_at timestamptz, catalogue_state_end_estimate date,
  search text generated always as (source_name || ' ' || status) stored
);
create table public.auction_extractions (
  id uuid primary key default gen_random_uuid(), source_url text, provider text, input_hash text,
  result jsonb, created_at timestamptz default now(), updated_at timestamptz, unique (source_url, provider, input_hash)
);
create table public.auction_document_readings (
  sale_id uuid, input_fingerprint text, prompt_version text, status text
);
"""


@pytest.fixture
def db() -> Iterator[psycopg.Connection]:
    root_dsn = os.getenv("PIPELINE_TEST_DB_URL")
    if not root_dsn:
        pytest.skip("Requires disposable PostgreSQL")
    host = str(conninfo_to_dict(root_dsn).get("host") or "")
    if host not in {"127.0.0.1", "localhost"}:
        pytest.fail(f"Refusing non-local database host: {host}")
    name = f"immojudis_restore_{os.getpid()}_{uuid4().hex[:10]}"
    with psycopg.connect(root_dsn, autocommit=True) as root:
        root.execute(sql.SQL("create database {}").format(sql.Identifier(name)))
        roles = {row[0] for row in root.execute("select rolname from pg_roles").fetchall()}
    schema = SCHEMA
    for role in ("anon", "authenticated"):  # les rôles sont communs aux bases du serveur
        if role in roles:
            schema = schema.replace(f"create role {role};", "")
    try:
        with psycopg.connect(make_conninfo(root_dsn, dbname=name), autocommit=True) as connection:
            connection.execute(schema)
            yield connection
    finally:
        with psycopg.connect(root_dsn, autocommit=True) as root:
            root.execute(sql.SQL("drop database if exists {} with (force)").format(sql.Identifier(name)))


def _sale(db: psycopg.Connection, url: str, *, source: str = command.SOURCE_NAME, status: str = "upcoming",
          reason: str | None = "robots_disallowed") -> None:  # fmt: skip
    failures = [{"url": f"{url}/a.pdf", "reason": reason}] if reason else []
    db.execute(
        "insert into public.auction_sales (source_url, source_name, status, surface_m2, raw_payload)"
        " values (%s, %s, %s, null, %s)",
        (url, source, status, Jsonb({"document_analysis": {"permanent_document_failures": failures}})),
    )


def _reading(db: psycopg.Connection, key: str, result: list, day: int, provider: str = PDF_EXTRACTION_PROVIDER) -> None:
    db.execute(
        "insert into public.auction_extractions (source_url, provider, input_hash, result, updated_at)"
        " values (%s, %s, %s, %s, %s)",
        (SALE_URL, provider, key, Jsonb(result), datetime(2026, 1, day, tzinfo=UTC)),
    )


def test_only_the_upcoming_sales_of_the_source_with_a_refusal_are_examined(db: psycopg.Connection) -> None:
    _sale(db, SALE_URL)
    _sale(db, "https://example.test/passee", status="past")
    _sale(db, "https://example.test/autre", source="licitor")
    _sale(db, "https://example.test/disparue", reason="not_found")
    _sale(db, "https://example.test/lue", reason=None)
    for name, kept in (("gardee", True), ("a-reprendre", False)):
        _sale(db, f"https://example.test/{name}", reason=None)
        db.execute(
            "update public.auction_sales set raw_payload = %s where source_url = %s",
            (
                Jsonb({"document_analysis": {"robots_refused_documents": [{"url": "a", "text_kept": kept}]}}),
                f"https://example.test/{name}",
            ),
        )
    candidates = db.execute(command.CANDIDATES_SQL, (command.SOURCE_NAME,)).fetchall()
    assert sorted(candidates) == [("https://example.test/a-reprendre",), (SALE_URL,)]


@pytest.mark.parametrize(
    ("columns", "expected"),
    [
        ("sale_date = now(), catalogue_expiry_deadline = now() + interval '1 day'", (False, True)),
        ("sale_date = now(), catalogue_expiry_deadline = now() - interval '1 minute'", (False, False)),
        ("catalogue_state_observed_at = now() - interval '1 day'", (True, True)),
        ("catalogue_state_observed_at = now() - interval '15 days'", (True, False)),
        ("catalogue_state_observed_at = now(), catalogue_state_end_estimate = current_date - 2", (True, False)),
        ("sale_date = null", (True, False)),
    ],
)
def test_a_sale_is_judged_by_the_rule_of_the_public_catalogue(
    db: psycopg.Connection, columns: str, expected: tuple[bool, bool]
) -> None:
    rule = re.search(
        r"create or replace function app_private\.sale_catalogue_projection_is_live\(.+?\$function\$;",
        CATALOGUE_RULE.read_text(encoding="utf-8"),
        re.S,
    )
    db.execute(rule.group(0))
    _sale(db, SALE_URL)
    db.execute(f"update public.auction_sales set {columns}")
    assert db.execute(command.VISIBILITY_SQL, (SALE_URL,)).fetchone() == expected


def test_the_last_reading_with_a_text_is_taken_whatever_the_empty_rows(db: psycopg.Connection) -> None:
    _sale(db, SALE_URL)
    _reading(db, "ancienne", [{"url": "a", "text": "ancien"}], 1)
    _reading(db, "derniere", [{"url": "a", "text": "dernier"}], 2)
    _reading(db, "vide", [], 3)
    _reading(db, "faits", [{"url": "a", "text": "faits"}], 4, provider="replicate")
    rows = db.execute(command.READINGS_SQL, (SALE_URL, PDF_EXTRACTION_PROVIDER)).fetchall()
    reading = command.last_reading(rows)
    assert reading.payloads["a"]["text"] == "dernier" and reading.read_at == datetime(2026, 1, 2, tzinfo=UTC)
    dates = db.execute("select created_at, updated_at from public.auction_extractions where input_hash = 'vide'")
    assert reading.later == [({}, *dates.fetchone())]
    assert command.last_reading(rows[:1]) is None


def test_the_refusals_of_a_site_are_sought_in_every_sale_of_the_source(db: psycopg.Connection, monkeypatch) -> None:
    monkeypatch.setattr(command.robots_policy_store, "load", lambda _origin: None)

    def sale(name: str, day: int, **options) -> None:
        url = f"https://example.test/{name}"
        _sale(db, url, **options)
        dates = {"http_checked_at_by_url": {f"{url}/a.pdf": f"2026-02-{day:02}T00:00:00+00:00"}}
        db.execute(
            "update public.auction_sales set raw_payload = jsonb_build_object('document_analysis',"
            " raw_payload -> 'document_analysis' || %s) where source_url = %s",
            (Jsonb(dates), url),
        )

    def refusals() -> dict:
        rows = db.execute(command.MANIFESTS_SQL, (command.SOURCE_NAME,)).fetchall()
        return command.site_refusals([row[0] for row in rows], command.StoredRobotsRules())

    first = datetime(2026, 2, 2, tzinfo=UTC)
    sale("a-venir", 20)
    sale("passee", 2, status="past")
    sale("autre-source", 1, source="licitor")
    sale("permise-avant", 1, reason=None)
    db.execute(
        "insert into public.auction_sales (source_url, source_name, raw_payload) values ('sans-manifeste', %s, '{}')",
        (command.SOURCE_NAME,),
    )
    assert refusals() == {"example.test": command.SiteRefusals(first, Counter(), [], [])}
    sale("permise-depuis", 3, reason=None, status="past")
    assert refusals() == {"example.test": command.SiteRefusals(first, Counter(rules_unknown=1), [], [])}


def test_the_reading_of_the_dossier_is_found_by_sale(db: psycopg.Connection) -> None:
    _sale(db, SALE_URL)
    assert db.execute(command.DOCUMENT_READING_SQL, (SALE_URL,)).fetchone() is None
    db.execute("insert into public.auction_document_readings select id, 'e', 'v', 'completed' from auction_sales")
    assert db.execute(command.DOCUMENT_READING_SQL, (SALE_URL,)).fetchone() == ("e", "v", "completed")


SNAPSHOT = "select to_jsonb(s) - 'updated_at' from public.auction_sales s order by source_url"
READINGS = "select provider, input_hash, result, updated_at from public.auction_extractions order by provider, input_hash"


def _state(db: psycopg.Connection) -> tuple[list, list]:
    return db.execute(SNAPSHOT).fetchall(), db.execute(READINGS).fetchall()


def _restore(db: psycopg.Connection, *, marked: bool = True) -> None:
    """La copie, puis ce que l'écriture d'une vente change : sa ligne, une lecture réécrite, une nouvelle, ses faits."""
    for _ in range(2):  # une vente copiée mais non écrite est recopiée
        db.execute(command.BACKUP_SQL)
        db.execute(command.BACKUP_ROW_SQL, (SALE_URL,))
    db.execute("update public.auction_sales set surface_m2 = 80, raw_text = 'texte', raw_payload = '{}', updated_at = now()")
    db.execute("update public.auction_extractions set result = '[]', updated_at = now() where input_hash = 'reecrite'")
    _reading(db, "nouvelle", [{"url": "a", "text": "repris"}], 9)
    if marked:
        db.execute(command.MARK_RESTORED_SQL, (SALE_URL,))


def _roll_back(db: psycopg.Connection) -> None:
    text = RUNBOOK.read_text(encoding="utf-8")
    db.execute(re.search(r"```sql\n-- retour arriere : restored_document_texts_backup\n(.+?)```", text, re.S).group(1))


@pytest.fixture
def emptied(db: psycopg.Connection) -> psycopg.Connection:
    _sale(db, SALE_URL)
    _reading(db, "intacte", [{"url": "a", "text": "plus ancien"}], 1)
    _reading(db, "reecrite", [{"url": "a", "text": "ancien"}], 2)
    _reading(db, "faits", [{"fait": 1}], 3, provider="replicate")
    return db


def test_the_copy_is_private_and_the_runbook_puts_everything_back(emptied: psycopg.Connection) -> None:
    before = _state(emptied)
    _restore(emptied)
    assert emptied.execute(f"select count(*) from {command.BACKUP_TABLE}").fetchone() == (1,)
    for role in ("anon", "authenticated"):
        query = "select has_table_privilege(%s, %s, 'select')"
        assert emptied.execute(query, (role, command.BACKUP_TABLE)).fetchone() == (False,)
    # La session du retour arrière peut avoir un autre fuseau que celle de l'écriture.
    emptied.execute("set time zone 'Europe/Paris'")

    _roll_back(emptied)

    emptied.execute("set time zone 'UTC'")
    assert _state(emptied) == before


@pytest.mark.parametrize(
    "change",
    [
        "update public.auction_sales set status = 'postponed', updated_at = now() + interval '1 minute'",
        "update public.auction_sales set raw_payload = '{\"repare\": 1}'",  # réparation SQL, date de mise à jour gardée
    ],
)
def test_a_sale_changed_since_the_restoration_is_not_rolled_back(emptied: psycopg.Connection, change: str) -> None:
    _restore(emptied)
    emptied.execute(change)
    changed = _state(emptied)
    _roll_back(emptied)
    assert _state(emptied) == changed


def test_the_rollback_removes_only_the_readings_of_the_restoration(emptied: psycopg.Connection) -> None:
    before = _state(emptied)
    _restore(emptied)
    _reading(emptied, "faits-suivants", [{"fait": 2}], 10, provider="replicate")
    _reading(emptied, "lecture-suivante", [{"url": "a", "text": "suivante"}], 11)
    _roll_back(emptied)
    sales, readings = _state(emptied)
    assert sales == before[0]
    assert {row[1] for row in readings} == {"intacte", "reecrite", "faits", "faits-suivants", "lecture-suivante"}


def test_a_write_interrupted_before_its_mark_is_not_rolled_back(emptied: psycopg.Connection) -> None:
    _restore(emptied, marked=False)
    written = _state(emptied)
    _roll_back(emptied)
    assert _state(emptied) == written

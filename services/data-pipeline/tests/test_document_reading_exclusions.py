"""Ventes exclues de la lecture automatique des pièces (lot V3b-0) : règle, commande opérateur, banc, lecture Qwen."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from psycopg.types.json import Jsonb

from scripts import compare_document_vision as bench
from scripts import document_reading_trial, fact_chunk_trial
from scripts import exclude_sale_from_document_reading as command
from src import document_reading
from src.document_reading_exclusions import (
    EXCLUDED_SALE_SQL,
    SALES_OF_URL_SQL,
    exclude_sale_from_document_reading,
    forget_readings_of_excluded_sales,
    is_sale_excluded_from_document_reading,
    record_opposition_on_existing_exclusion,
)

ROOT = Path(__file__).resolve().parents[3]
MIGRATION = ROOT / "supabase/migrations/20261208100000_document_reading_exclusions.sql"
URL = "https://example.test/vente-exclue"
REQUEST = UUID("91200000-0000-4000-8000-000000000001")


class FakeConnection:
    def __init__(self, row: tuple[Any, ...] | None, rowcount: int = 0) -> None:
        self.row = row
        self.rowcount = rowcount
        self.calls: list[tuple[str, tuple[Any, ...]]] = []

    def execute(self, sql: str, parameters: tuple[Any, ...] = ()) -> Any:
        self.calls.append((sql, parameters))
        row = self.row
        count = self.rowcount

        class Cursor:
            rowcount = count

            def fetchone(self) -> tuple[Any, ...] | None:
                return row

        return Cursor()

    def __enter__(self) -> FakeConnection:
        return self

    def __exit__(self, *exc: object) -> None:
        return None


def test_the_rule_reads_the_source_url_of_the_sale_and_the_urls_it_absorbed() -> None:
    assert is_sale_excluded_from_document_reading(FakeConnection((True,)), URL) is True
    connection = FakeConnection((False,))
    assert is_sale_excluded_from_document_reading(connection, URL) is False
    sql, parameters = connection.calls[0]
    assert EXCLUDED_SALE_SQL in sql and parameters == (URL, URL)
    assert "sale.source_urls" in EXCLUDED_SALE_SQL


def test_exclusion_keeps_a_closed_reason_and_an_optional_request() -> None:
    connection = FakeConnection((URL,))
    assert exclude_sale_from_document_reading(connection, URL, reason="opposition", request_id=REQUEST) is True
    assert connection.calls[0][1] == (URL, "opposition", str(REQUEST))
    # Déjà exclue : l'inscription existante reste.
    assert exclude_sale_from_document_reading(FakeConnection(None), URL, reason="correction") is False
    with pytest.raises(ValueError):
        exclude_sale_from_document_reading(FakeConnection(None), URL, reason="M. Dupont a appelé")


@pytest.mark.parametrize("reader", [bench, document_reading, document_reading_trial, fact_chunk_trial])
def test_every_selection_leaves_excluded_sales_out_with_the_same_rule(reader: Any) -> None:
    assert f"not {EXCLUDED_SALE_SQL}" in reader.CANDIDATES_SQL


def test_the_served_reading_of_every_excluded_sale_is_deleted() -> None:
    connection = FakeConnection(None, rowcount=1)
    assert forget_readings_of_excluded_sales(connection) == 1
    sql, parameters = connection.calls[0]
    assert "delete from public.auction_document_readings" in sql and EXCLUDED_SALE_SQL in sql and parameters == ()


@pytest.mark.parametrize(
    "argv",
    [
        ["--source-url", URL, "--reason", "autre motif"],
        ["--source-url", "vente-exclue", "--reason", "opposition"],
        ["--source-url", URL, "--reason", "opposition", "--request-id", "pas-un-uuid"],
        ["--reason", "opposition"],
    ],
)
def test_command_refuses_an_unknown_reason_a_bad_url_or_request(argv: list[str]) -> None:
    with pytest.raises(SystemExit):
        command.parse_args(argv)


def test_command_needs_the_database(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("SUPABASE_DB_URL", raising=False)
    assert command.main(["--source-url", URL, "--reason", "opposition"]) == 2


def test_an_erasure_that_fails_keeps_the_exclusion_and_reports_an_error(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from src.storage import supabase_client

    transactions: list[tuple[str, bool]] = []

    class Transaction(FakeConnection):
        def execute(self, sql: str, parameters: tuple[Any, ...] = ()) -> Any:
            if "update public.auction_sale_document_parcels" in sql:
                raise RuntimeError(URL)
            return super().execute(sql, parameters)

        def __exit__(self, kind: object, *exc: object) -> None:
            if self.calls:
                transactions.append((self.calls[0][0].split()[0], kind is None))

    monkeypatch.setenv("SUPABASE_DB_URL", "postgresql://example.test/db")
    monkeypatch.setattr(supabase_client, "_postgres_connect", lambda url, **options: Transaction((URL,), rowcount=1))
    monkeypatch.setattr(command, "withdraw", lambda *_, **__: {"sales": 1, "pending": []})
    monkeypatch.setattr(command, "rewrite_risks_of_sale", lambda *_, **__: {})

    assert command.main(["--source-url", URL, "--reason", "opposition"]) == 1
    assert transactions == [("insert", True), ("delete", True), ("select", False), ("select", True)]
    captured = capsys.readouterr()
    report = json.loads(captured.out)
    assert (report["excluded"], report["readings_removed"], report["parcel_references_removed"]) == (True, 1, None)
    assert report["findings_removed"] == 1
    assert URL not in captured.out + captured.err


def test_command_excludes_the_sale_and_prints_counts_only(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    from src.storage import supabase_client

    connection = FakeConnection((URL,), rowcount=1)
    withdrawn: list[tuple[str, str | None]] = []
    monkeypatch.setenv("SUPABASE_DB_URL", "postgresql://example.test/db")
    monkeypatch.setattr(supabase_client, "_postgres_connect", lambda url, **options: connection)

    def withdraw(db_url: str, *, source_url: str | None = None) -> dict[str, int]:
        # Le retrait vient après l'inscription : la passe ne peut plus réécrire ce qu'il enlève.
        assert connection.calls, "exclusion first"
        withdrawn.append((db_url, source_url))
        return {"sales": 1, "cleared": 2, "preserved": 0, "not_recorded": 0}

    monkeypatch.setattr(command, "withdraw", withdraw)
    monkeypatch.setattr(command, "rewrite_risks_of_sale", lambda *_, **__: {"rewritten": 1})

    assert command.main(["--source-url", URL, "--reason", "opposition", "--request-id", str(REQUEST)]) == 0

    assert connection.calls[0][1] == (URL, "opposition", str(REQUEST))
    # Puis la lecture servie aux abonnés est supprimée.
    assert "delete from public.auction_document_readings" in connection.calls[1][0]
    # La référence cadastrale lue dans ses pièces est effacée aussi.
    assert "update public.auction_sale_document_parcels" in connection.calls[3][0]
    # Les constats aussi.
    assert "delete from public.auction_sale_document_findings" in connection.calls[5][0]
    assert withdrawn == [("postgresql://example.test/db", URL)]
    output = capsys.readouterr().out
    assert json.loads(output) == {
        "excluded": True,
        "already_excluded": False,
        "readings_removed": 1,
        "parcel_references_removed": 1,
        "findings_removed": 1,
        "withdrawn": {"sales": 1, "cleared": 2, "preserved": 0, "not_recorded": 0},
        "sales_not_withdrawn": 0,
        "risks": {"rewritten": 1},
    }
    assert URL not in output


@pytest.mark.parametrize(
    "withdrawn",
    [
        {"sales": 0, "cleared": 0, "preserved": 0, "not_recorded": 0, "pending": [URL]},
        {"sales": 1, "cleared": 0, "preserved": 0, "not_recorded": 1, "pending": [URL]},
    ],
    ids=["lock_never_came", "write_discarded"],
)
def test_command_keeps_the_exclusion_and_fails_when_values_are_left(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], withdrawn: dict[str, Any]
) -> None:
    from src.storage import supabase_client

    connection = FakeConnection((URL,), rowcount=0)
    monkeypatch.setenv("SUPABASE_DB_URL", "postgresql://example.test/db")
    monkeypatch.setattr(supabase_client, "_postgres_connect", lambda url, **options: connection)
    monkeypatch.setattr(command, "withdraw", lambda db_url, *, source_url=None: withdrawn)

    assert command.main(["--source-url", URL, "--reason", "opposition"]) == 1

    # L'inscription a eu lieu avant le retrait, et reste.
    assert "insert into public.document_reading_exclusions" in connection.calls[0][0]
    output = capsys.readouterr().out
    assert json.loads(output)["sales_not_withdrawn"] == 1 and URL not in output


class ScriptedConnection(FakeConnection):
    """Connexion où l'exclusion existe déjà (l'inscription ne rend aucune ligne) et où la base efface des instantanés."""

    def __init__(self, snapshots_erased: int) -> None:
        super().__init__(None, rowcount=0)
        self.snapshots_erased = snapshots_erased

    def execute(self, sql: str, parameters: tuple[Any, ...] = ()) -> Any:
        cursor = super().execute(sql, parameters)
        if "record_document_reading_opposition" in sql:
            erased = (self.snapshots_erased,)
            cursor.fetchone = lambda: erased
        return cursor


def test_an_opposition_on_an_existing_exclusion_changes_its_reason_and_counts_the_erased_snapshots() -> None:
    connection = FakeConnection((2,))
    assert record_opposition_on_existing_exclusion(connection, URL, request_id=REQUEST) == 2
    sql, parameters = connection.calls[0]
    assert "app_private.record_document_reading_opposition" in sql and parameters == (URL, str(REQUEST))
    connection = FakeConnection((0,))
    assert record_opposition_on_existing_exclusion(connection, URL) == 0
    assert connection.calls[0][1] == (URL, None)


def _run_command_on_an_existing_exclusion(
    monkeypatch: pytest.MonkeyPatch, connection: FakeConnection, reason: str
) -> int:
    from src.storage import supabase_client

    monkeypatch.setenv("SUPABASE_DB_URL", "postgresql://example.test/db")
    monkeypatch.setattr(supabase_client, "_postgres_connect", lambda url, **options: connection)
    monkeypatch.setattr(
        command,
        "withdraw",
        lambda db_url, *, source_url=None: {"sales": 0, "cleared": 0, "preserved": 0, "not_recorded": 0},
    )
    monkeypatch.setattr(command, "rewrite_risks_of_sale", lambda *_, **__: {})
    return command.main(["--source-url", URL, "--reason", reason, "--request-id", str(REQUEST)])


def test_command_records_an_opposition_on_an_url_already_excluded_and_prints_the_erased_snapshots(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    connection = ScriptedConnection(snapshots_erased=1)

    assert _run_command_on_an_existing_exclusion(monkeypatch, connection, "opposition") == 0

    # Inscription (sans effet), puis passage au motif opposition dans la même transaction, puis les lectures servies.
    assert "insert into public.document_reading_exclusions" in connection.calls[0][0]
    assert "record_document_reading_opposition" in connection.calls[1][0]
    assert connection.calls[1][1] == (URL, str(REQUEST))
    assert "delete from public.auction_document_readings" in connection.calls[2][0]
    output = capsys.readouterr().out
    report = json.loads(output)
    assert report["already_excluded"] is True and report["snapshots_erased"] == 1
    assert URL not in output


def test_command_leaves_an_existing_exclusion_alone_for_another_reason(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    connection = ScriptedConnection(snapshots_erased=1)

    assert _run_command_on_an_existing_exclusion(monkeypatch, connection, "correction") == 0

    assert not any("record_document_reading_opposition" in sql for sql, _ in connection.calls)
    report = json.loads(capsys.readouterr().out)
    assert report["already_excluded"] is True and "snapshots_erased" not in report


# --- Exécution réelle (PIPELINE_TEST_DB_URL, base jetable, sinon ignoré) ------------------------------------------


def _connect() -> Any:
    from src.storage.supabase_client import _postgres_connect

    url = os.getenv("PIPELINE_TEST_DB_URL")
    if not url:
        pytest.skip("Requires disposable PostgreSQL")
    return _postgres_connect(url)


def test_the_rule_runs_on_postgres_for_a_sale_and_for_the_url_it_absorbed() -> None:
    text = MIGRATION.read_text()
    start = text.index("create table if not exists public.document_reading_exclusions")
    table = text[start : text.index(");", start) + 2]
    with _connect() as db:
        try:
            db.execute("create table if not exists public.data_subject_requests (id uuid primary key)")
            db.execute(table)
            db.execute("create table public.auction_sales (source_url text primary key, source_urls jsonb)")
            db.execute(
                "insert into public.auction_sales values (%s, %s), (%s, %s), (%s, null)",
                (
                    "https://example.test/conservee", Jsonb(["https://example.test/absorbee"]),
                    "https://example.test/autre", Jsonb([]),
                    "https://example.test/sans-liste",
                ),
            )
            assert exclude_sale_from_document_reading(db, "https://example.test/absorbee", reason="opposition")
            assert not exclude_sale_from_document_reading(db, "https://example.test/absorbee", reason="autre")

            assert is_sale_excluded_from_document_reading(db, "https://example.test/conservee")
            assert is_sale_excluded_from_document_reading(db, "https://example.test/absorbee")
            assert not is_sale_excluded_from_document_reading(db, "https://example.test/autre")
            assert not is_sale_excluded_from_document_reading(db, "https://example.test/sans-liste")
            excluded = db.execute(
                f"select source_url from public.auction_sales sale where {EXCLUDED_SALE_SQL} order by 1"
            ).fetchall()
            assert excluded == [("https://example.test/conservee",)]
            # Le retrait d'une vente retrouve, par la même correspondance, la vente qui a absorbé l'URL inscrite.
            for url, found in (
                ("https://example.test/absorbee", [("https://example.test/conservee",)]),
                ("https://example.test/autre", [("https://example.test/autre",)]),
                ("https://example.test/inconnue", []),
            ):
                assert db.execute(SALES_OF_URL_SQL, {"url": url}).fetchall() == found

            # La lecture servie de la vente exclue (par l'URL qu'elle a absorbée) est supprimée, pas les autres.
            db.execute("alter table public.auction_sales add column id integer")
            db.execute("update public.auction_sales set id = length(source_url)")
            db.execute("create table public.auction_document_readings (sale_id integer primary key, points jsonb)")
            db.execute(
                "insert into public.auction_document_readings select id, '[]'::jsonb from public.auction_sales"
            )
            assert forget_readings_of_excluded_sales(db) == 1
            assert forget_readings_of_excluded_sales(db) == 0
            kept = db.execute(
                "select sale.source_url from public.auction_document_readings reading"
                " join public.auction_sales sale on sale.id = reading.sale_id order by 1"
            ).fetchall()
            assert kept == [("https://example.test/autre",), ("https://example.test/sans-liste",)]
        finally:
            db.rollback()


def test_the_rule_reads_source_urls_only_when_it_is_an_array_like_the_database() -> None:
    # Même correspondance que app_private.sale_has_opposition (migration 20261213100000).
    assert "jsonb_typeof(sale.source_urls) = 'array' and sale.source_urls ?" in EXCLUDED_SALE_SQL
    assert "jsonb_typeof(sale.source_urls) = 'array' and sale.source_urls ?" in SALES_OF_URL_SQL


def test_the_rule_ignores_a_source_urls_value_that_is_not_an_array_on_postgres() -> None:
    text = MIGRATION.read_text()
    start = text.index("create table if not exists public.document_reading_exclusions")
    table = text[start : text.index(");", start) + 2]
    with _connect() as db:
        try:
            db.execute("create table if not exists public.data_subject_requests (id uuid primary key)")
            db.execute(table)
            db.execute("create table public.auction_sales (source_url text primary key, source_urls jsonb)")
            db.execute(
                "insert into public.auction_sales values (%s, %s), (%s, %s), (%s, %s)",
                (
                    "https://example.test/tableau",
                    Jsonb(["https://example.test/exclue"]),
                    "https://example.test/texte",
                    Jsonb("https://example.test/exclue"),
                    "https://example.test/objet",
                    Jsonb({"https://example.test/exclue": True}),
                ),
            )
            assert exclude_sale_from_document_reading(db, "https://example.test/exclue", reason="opposition")
            excluded = db.execute(
                f"select source_url from public.auction_sales sale where {EXCLUDED_SALE_SQL} order by 1"
            ).fetchall()
            assert excluded == [("https://example.test/tableau",)]
        finally:
            db.rollback()

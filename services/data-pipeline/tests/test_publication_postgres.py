"""Integration test against a disposable database, never the application DB."""
import os

import pytest

from src.storage import supabase_client as storage


def test_real_postgres_typed_writes_and_atomic_rollback():
    url = os.getenv("PIPELINE_TEST_DB_URL")
    if not url:
        pytest.skip("PIPELINE_TEST_DB_URL must name a disposable database")
    with storage._postgres_connect(url) as connection:
        connection.execute("create table if not exists public.pipeline_test_parent (id text primary key, data jsonb, tags text[], amount numeric)")
        connection.execute("create table if not exists public.pipeline_test_child (id text references public.pipeline_test_parent(id), kind text, value integer check(value > 0), primary key(id, kind))")
        connection.execute("truncate public.pipeline_test_parent, public.pipeline_test_child")
    try:
        with storage._postgres_connect(url) as connection:
            token = storage._PUBLICATION_CONNECTION.set(connection)
            try:
                storage._transaction_write("pipeline_test_parent", [{"id": "a", "data": {"preuve": "écrite"}, "tags": ["a", "b"], "amount": 12.5}], "id")
                storage._transaction_write("pipeline_test_child", [{"id": "a", "kind": "surface", "value": 42}], "id,kind")
                storage._transaction_write("pipeline_test_child", [{"id": "a", "kind": "surface", "value": 43}], "id,kind")
            finally:
                storage._PUBLICATION_CONNECTION.reset(token)
        with storage._postgres_connect(url) as connection:
            assert connection.execute("select value from public.pipeline_test_child").fetchone()[0] == 43
            assert connection.execute("select data->>'preuve', tags from public.pipeline_test_parent").fetchone() == ("écrite", ["a", "b"])
        with pytest.raises(storage.psycopg.errors.CheckViolation):
            with storage._postgres_connect(url) as connection:
                token = storage._PUBLICATION_CONNECTION.set(connection)
                try:
                    storage._transaction_write("pipeline_test_parent", [{"id": "b", "amount": 1}], "id")
                    storage._transaction_write("pipeline_test_child", [{"id": "b", "kind": "surface", "value": -1}], "id,kind")
                finally:
                    storage._PUBLICATION_CONNECTION.reset(token)
        with storage._postgres_connect(url) as connection:
            assert connection.execute("select count(*) from public.pipeline_test_parent where id='b'").fetchone()[0] == 0
    finally:
        with storage._postgres_connect(url) as connection:
            connection.execute("drop table public.pipeline_test_child, public.pipeline_test_parent")


@pytest.fixture
def heavy_table():
    """Table dont chaque instruction laisse une trace : on compte les tranches réellement envoyées."""
    url = os.getenv("PIPELINE_TEST_DB_URL")
    if not url:
        pytest.skip("PIPELINE_TEST_DB_URL must name a disposable database")
    drop = """drop table if exists public.pipeline_test_heavy, public.pipeline_test_heavy_log;
              drop function if exists public.pipeline_test_heavy_note()"""
    with storage._postgres_connect(url) as connection:
        connection.execute(drop)
        connection.execute("""
            create table public.pipeline_test_heavy (id text primary key, body text, note text default 'defaut', amount int check (amount > 0));
            create table public.pipeline_test_heavy_log (position serial);
            create function public.pipeline_test_heavy_note() returns trigger language plpgsql as
              $$ begin insert into public.pipeline_test_heavy_log default values; return null; end $$;
            create trigger note after insert on public.pipeline_test_heavy
              for each statement execute function public.pipeline_test_heavy_note()""")
    yield url
    with storage._postgres_connect(url) as connection:
        connection.execute(drop)


def _publish(url, rows, **options):
    with storage._postgres_connect(url) as connection:
        token = storage._PUBLICATION_CONNECTION.set(connection)
        try:
            return storage._transaction_write("pipeline_test_heavy", rows, "id", **options)
        finally:
            storage._PUBLICATION_CONNECTION.reset(token)


def _heavy(name, amount=1, **more):
    return {"id": name, "body": name * 900_000, "amount": amount, **more}


def _read(url, query):
    with storage._postgres_connect(url) as connection:
        return connection.execute(query).fetchall()


def test_a_heavy_batch_goes_in_several_statements_of_one_transaction(heavy_table, caplog):
    rows = [_heavy("a"), _heavy("b"), _heavy("c", note="secret"), _heavy("d"), _heavy("e")]

    with caplog.at_level("INFO"):
        written = _publish(heavy_table, rows, returning=("id", "note"))

    # Une ligne rendue par ligne envoyée, toutes tranches réunies ; les colonnes sont celles du lot entier.
    assert written == [{"id": name, "note": "secret" if name == "c" else None} for name in "abcde"]
    assert _read(heavy_table, "select count(*) from public.pipeline_test_heavy_log") == [(3,)]
    assert _read(heavy_table, "select count(distinct xmin::text), count(*) from public.pipeline_test_heavy") == [(1, 5)]
    # Le journal est public : des tailles et rien d'autre.
    [line] = [record.getMessage() for record in caplog.records if "Publication write" in record.getMessage()]
    heaviest = len(storage.json.dumps(rows[2]))
    sent = sum(len(storage.json.dumps(row)) for row in rows) + 2 * 5
    assert line == (
        f"Publication write table=pipeline_test_heavy rows=5 bytes={sent} heaviest_row_bytes={heaviest} statements=3"
    )


def test_a_refused_slice_cancels_the_ones_already_sent(heavy_table):
    with pytest.raises(storage.psycopg.errors.CheckViolation):
        _publish(heavy_table, [_heavy("a"), _heavy("b"), _heavy("c"), _heavy("d", amount=-1)])

    assert _read(heavy_table, "select count(*) from public.pipeline_test_heavy") == [(0,)]


def test_a_key_repeated_in_one_write_is_refused_whatever_the_weight(heavy_table):
    light = [{"id": "a", "body": "un", "amount": 1}, {"id": "a", "body": "deux", "amount": 1}]
    # L'octet nul est retiré avant l'envoi : la base reçoit deux fois « a ».
    nul = {**_heavy("a"), "id": "a\x00"}
    for rows in (light, [_heavy("a"), _heavy("b"), _heavy("a")], [_heavy("a"), _heavy("b"), nul]):
        with pytest.raises(storage.psycopg.errors.CardinalityViolation):
            _publish(heavy_table, rows)
    assert _read(heavy_table, "select count(*) from public.pipeline_test_heavy") == [(0,)]

    # Sans mise à jour, la base garde la première ligne dans les deux cas.
    _publish(heavy_table, [_heavy("a"), _heavy("b"), _heavy("a", amount=2)], ignore_conflicts=True)
    assert _read(heavy_table, "select id, amount from public.pipeline_test_heavy order by id") == [("a", 1), ("b", 1)]

"""Vente masquée sans date exploitable : à supprimer 30 jours après la dernière fois où une source l'affichait."""

from __future__ import annotations

import shutil
import subprocess
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from psycopg.types.json import Jsonb
from test_autonomy_postgres import migration
from test_sale_purge_dates_postgres import database  # noqa: F401 - la base jetable avec les règles précédentes

COUNT = Path(__file__).parents[3] / "supabase/repairs/20270104160100_count_undated_sales_no_longer_shown.sql"
UNREADABLE = {"sale_window": {"opens_at": "?", "closes_at": "?"}}


@pytest.fixture(scope="module")
def undated(database):  # noqa: F811
    database.execute(
        "alter table public.auction_sales add source_name text, add source_url text, add source_urls jsonb,"
        " add observations jsonb, add last_seen_at timestamptz, add visible boolean not null default false;"
        " create table app_private.auction_sale_source_presence(sale_id uuid, source_name text, state text,"
        " absent_inventories integer, absent_since timestamptz);"
        " create table public.auction_collection_items(source_name text, source_url text, discovered_at timestamptz);"
        " create function app_private.auction_sale_is_publicly_visible(p_id uuid) returns boolean language sql stable as"
        " 'select visible from public.auction_sales where id = p_id'"
    )
    listing = migration("20270104160000_undated_sales_no_longer_shown.sql")
    database.execute(listing.replace("begin;\n", "", 1).rsplit("commit;", 1)[0])
    return database


def _sale(db, *, absent: tuple = (("etat", 2, 31),), seen: int = 40, collected: int | None = None, **values) -> UUID:
    """``absent`` : (source, inventaires complets sans la vente, jours depuis le premier) ; 0 : encore affichée."""
    sale_id, url = uuid4(), f"https://etat.example/{uuid4()}"
    row = {
        "status": "unknown", "sale_date": None, "sale_procedure": {}, "raw_payload": {}, "visible": False,
        "observations": [{"source_name": name} for name, *_ in absent], **values,
    }
    db.execute(
        "insert into public.auction_sales(id, source_name, source_url, source_urls, last_seen_at, status, sale_date,"
        " sale_procedure, raw_payload, visible, observations, retention_deadline_materialized, catalogue_expiry_materialized)"
        " values (%s, 'etat', %s, %s, now() - make_interval(days => %s), %s, now() + make_interval(days => %s), %s, %s, %s,"
        " %s, true, true)",
        (sale_id, url, Jsonb([url]), seen, row["status"], row["sale_date"], Jsonb(row["sale_procedure"]),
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
            " (%s, %s, %s, %s, case when %s > 0 then now() - make_interval(days => %s) end)",
            (sale_id, name, "absent" if inventories else "present", inventories, inventories, days),
        )
    if collected is not None:
        db.execute(
            "insert into public.auction_collection_items values ('etat', %s, now() - make_interval(days => %s))",
            (url, collected),
        )
    return sale_id


@pytest.mark.parametrize(("facts", "due"), [
    ({}, True),
    ({"status": "withdrawn"}, True),
    ({"status": "postponed"}, True),
    ({"sale_date": -60, "sale_procedure": UNREADABLE}, True),
    ({"sale_date": -60, "raw_payload": {"source_conflicts": [{"field": "sale_date", "selected": "?"}]}}, True),
    ({"absent": (("etat", 2, 31), ("vench", 3, 45))}, True),
    ({"absent": (("etat", 2, 29),)}, False),
    ({"absent": (("etat", 1, 31),)}, False),
    ({"absent": (("etat", 0, 0),)}, False),
    ({"absent": ()}, False),
    ({"absent": (("etat", 2, 31), ("vench", 0, 0))}, False),
    ({"observations": [{"source_name": "etat"}, {"source_name": "agrasc"}]}, False),
    ({"visible": True}, False),
    ({"seen": 10}, False),
    ({"collected": 10}, False),
    ({"sale_date": 20, "sale_procedure": UNREADABLE}, False),
    ({"sale_date": -60, "status": "postponed"}, False),
    ({"sale_date": -1}, False),
], ids=[
    "undated", "withdrawn", "postponed without any date", "unreadable window", "unreadable date", "two sources",
    "too recent", "one inventory only", "still shown", "no inventory", "shown by another source",
    "a source never inventoried", "in the catalogue", "seen since", "met by a partial collection", "date to come",
    "postponed with a former date", "passed date",
])
def test_an_undated_sale_is_due_thirty_days_after_its_last_showing(undated, facts: dict, due: bool) -> None:
    sale_id = _sale(undated, **facts)

    found = undated.execute("select sale_id from app_private.undated_sales_without_deadline(now()) where due").fetchall()

    assert ((sale_id,) in found) is due


def test_the_count_reads_and_never_writes(undated) -> None:
    undated.execute("delete from public.auction_sales")
    undated.execute("create table if not exists public.user_favorites(sale_id uuid)")
    followed = _sale(undated)
    _sale(undated, absent=(("etat", 2, 5),))
    _sale(undated, absent=(("etat", 0, 0),))
    undated.execute("insert into public.user_favorites values (%s)", (followed,))
    text = COUNT.read_text(encoding="utf-8")
    assert "\nbegin read only;\n" in text and text.count("rollback;") == 1 and "commit" not in text

    query = text[text.index("with undated as"):text.index("rollback;")]
    total, *_ = undated.execute(query).fetchall()

    assert total[:6] == ("TOTAL", 1, 1, 0, 1, 1)


def test_the_count_asks_for_its_migration_first(tmp_path: Path) -> None:
    import os

    url = os.getenv("PIPELINE_TEST_DB_URL")
    if not url or not shutil.which("psql"):
        pytest.skip("Requires disposable PostgreSQL and psql")
    done = subprocess.run(["psql", "-X", "-d", url, "-f", str(COUNT)], capture_output=True, text=True, check=False)

    assert done.returncode != 0 and "20270104160000" in done.stderr

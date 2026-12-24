"""Rien n'est supprimé en base sans une paire approuvée et encore proposée à l'identique, et rien d'autre qu'elle."""

from __future__ import annotations

import json
import logging
import os
from contextlib import contextmanager

import httpx
import pytest
from sale_table_columns import add_model_columns

from src import catalogue_lock, dedupe_candidates, merge_guards
from src.catalogue_lock import CatalogueLockHandle, CatalogueLockLost
from src.dedupe_approval import keep_approved, parse_approved_pairs
from src.merge_guards import MergeGuardRefused
from src.models import AuctionSale
from src.normalize import normalize_sale
from src.reviewed_aliases import registry_from_rows
from src.storage import duplicate_sweep, supabase_client
from src.storage.duplicate_sweep import build_plan

URLS = {
    "licitor": "https://www.licitor.com/annonce/{}.html",
    "avoventes": "https://avoventes.fr/enchere/{}",
    "info_encheres": "https://www.info-encheres.com/vente-{}.html",
}


def _id(number: int) -> str:
    return f"00000000-0000-4000-8000-{number:012d}"


def _sale(source: str, number: int, street: str) -> AuctionSale:
    sale = normalize_sale({
        "source_name": source,
        "source_url": URLS[source].format(number),
        "city": "Montréal",
        "postal_code": "11990",
        "address": f"{street}, 11990 Montreal",
        "property_type": "house",
        "surface_m2": "80,50",
        "starting_price_eur": "70 000 €",
        "sale_date": "mardi 5 janvier 2027 à 14h",
    })
    sale.id = _id(number)
    sale.tribunal = "TJ Ville"
    return sale


def _catalogue() -> list[AuctionSale]:
    """Une paire (1, 2), puis un groupe de trois (3, 4, 5)."""
    return [
        _sale("avoventes", 1, "3 rue Haute"),
        _sale("licitor", 2, "3 rue Haute"),
        _sale("avoventes", 3, "8 rue Basse"),
        _sale("licitor", 4, "8 rue Basse"),
        _sale("info_encheres", 5, "8 rue Basse"),
    ]


def _plan(**options):
    return build_plan(_catalogue(), registry_from_rows([]), **options)


PAIR = (_id(1), _id(2))


def _group(plan) -> set[tuple[str, str]]:
    group = next(group for group in plan.groups if len(group.secondaries) == 2)
    return {(group.primary.id, row.id) for row in group.secondaries}


def test_only_the_approved_pairs_are_kept() -> None:
    kept = keep_approved(_plan(), frozenset({PAIR}), cap=100)

    assert [(group.primary.id, [row.id for row in group.secondaries]) for group in kept.groups] == [(PAIR[0], [PAIR[1]])]
    assert [sale.id for sale in kept.impacted_sales] == [PAIR[0]]


def test_the_whole_list_is_refused_when_one_pair_is_not_proposed_as_is() -> None:
    plan = _plan()
    for changed in ((PAIR[1], PAIR[0]), (_id(1), _id(9))):  # sens inversé, fiche disparue
        with pytest.raises(MergeGuardRefused, match="ne sont plus proposées"):
            keep_approved(plan, frozenset({*_group(plan), changed}), cap=100)
    half = sorted(_group(plan))[:1]
    with pytest.raises(MergeGuardRefused, match="s'approuve en entier"):
        keep_approved(plan, frozenset({PAIR, *half}), cap=100)
    with pytest.raises(MergeGuardRefused, match="plafond de 2"):
        keep_approved(plan, frozenset({PAIR, *_group(plan)}), cap=2)
    with pytest.raises(MergeGuardRefused, match="pas toutes été lues"):
        keep_approved(_plan(truncated=True), frozenset({PAIR}), cap=100)


def test_the_pairs_of_the_report_are_accepted_as_they_are_printed() -> None:
    plan = _plan()
    printed = [line.split("`")[1] for line in duplicate_sweep.markdown_summary(plan).splitlines() if line.startswith("| `")]

    assert parse_approved_pairs(",".join(printed)) == frozenset({PAIR, *_group(plan)})


# --- rapport -----------------------------------------------------------------------------------------------


@pytest.mark.parametrize("readable", [True, False])
def test_the_report_says_whether_an_account_has_data_without_saying_more(monkeypatch, tmp_path, caplog, readable) -> None:
    def fake_get(url, params, headers, timeout):
        request = httpx.Request("GET", url)
        rows = [{"sale_id": _id(2)}] * 7 if url.endswith("/user_sale_unlocks") else []
        return httpx.Response(200 if readable else 403, json=rows, request=request)

    monkeypatch.setattr(httpx, "get", fake_get)
    monkeypatch.setattr(dedupe_candidates, "load_settings", lambda: {
        "supabase_url": "https://supabase.test", "supabase_service_role_key": "secret"
    })
    monkeypatch.setattr(dedupe_candidates, "plan_duplicate_reconciliation", _plan)
    summary, output = tmp_path / "summary.md", tmp_path / "report.json"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))

    with caplog.at_level(logging.INFO):
        dedupe_candidates.report_duplicate_candidates(output=output)

    rows = {line.split("`")[1]: line for line in summary.read_text(encoding="utf-8").splitlines() if line.startswith("| `")}
    assert len(rows) == 3
    for pair, row in rows.items():
        expected = "non lu" if not readable else "oui" if pair == ":".join(PAIR) else "non"
        assert f"| {expected} |" in row
        assert "Montréal (11)" in row and "TJ Ville" in row and "80.50 m²" in row
    published = summary.read_text(encoding="utf-8") + output.read_text(encoding="utf-8") + caplog.text
    assert f"| {duplicate_sweep.ACCOUNT_DATA_READ} |" in published and duplicate_sweep.ACCOUNT_DATA_NOT_READ in published
    assert "Données de compte" not in published
    assert "rue Haute" not in published and "user_sale_unlocks" not in published


# --- écriture ----------------------------------------------------------------------------------------------


@pytest.fixture
def db(monkeypatch):
    url = os.getenv("PIPELINE_TEST_DB_URL")
    if not url:
        pytest.skip("Requires disposable PostgreSQL")
    monkeypatch.setattr(supabase_client, "load_settings", lambda: {"supabase_db_url": url})
    monkeypatch.setattr(merge_guards, "merge_trigger_deployed", lambda _url: True)
    monkeypatch.setattr(supabase_client, "load_reviewed_aliases", lambda _connection: registry_from_rows([]))
    monkeypatch.setattr(supabase_client, "_sync_normalized_sale_tables", lambda *_a, **_k: None)
    monkeypatch.setattr(supabase_client, "_upsert_asset_tables", lambda *_a, **_k: None)
    with supabase_client._postgres_connect(url) as connection:

        @contextmanager
        def shared(*_args, **_kwargs):
            with connection.transaction():
                yield connection

        monkeypatch.setattr(supabase_client, "_postgres_connect", shared)
        connection.execute("create table public.auction_sales(source_url text primary key)")
        add_model_columns(connection, "public.auction_sales")
        connection.execute("create table public.auction_observations(source_url text)")
        connection.execute("create table public.moved(sale_id uuid, kept_id uuid)")
        # Le choix de la fiche conservée est celui des déclencheurs de report des migrations.
        connection.execute("""create function public.carry() returns trigger language plpgsql as $$ begin
            insert into public.moved select old.id, (select merged.id from public.auction_sales merged
              where merged.id <> old.id and merged.source_urls ? old.source_url
              order by merged.updated_at desc nulls last, merged.id limit 1);
            return old; end $$""")
        connection.execute(
            "create trigger carry before delete on public.auction_sales for each row execute function public.carry()"
        )
        yield connection
        connection.rollback()


def _store(db, monkeypatch, sales: list[AuctionSale], *, unread: tuple[int, ...] = ()) -> None:
    """Range les ventes en base ; ``unread`` : celles que le rapport ne lit pas (quarantaine)."""
    for sale in sales:
        db.execute(
            "insert into public.auction_sales(id, source_url, source_urls, status) values (%s, %s, %s::jsonb, %s)",
            (sale.id, sale.source_url, json.dumps(sale.source_urls or [sale.source_url]),
             "quarantined" if sale.id in map(_id, unread) else "upcoming"),
        )
    read = [sale for sale in sales if sale.id not in map(_id, unread)]
    monkeypatch.setattr(
        supabase_client,
        "plan_duplicate_reconciliation",
        lambda **_kwargs: build_plan([sale.model_copy(deep=True) for sale in read], registry_from_rows([])),
    )


def _left(db) -> set[str]:
    return {str(row[0]) for row in db.execute("select id from public.auction_sales").fetchall()}


def _moved(db) -> set[tuple[str, str]]:
    return {(str(kept), str(removed)) for removed, kept in db.execute("select sale_id, kept_id from public.moved").fetchall()}


def _catalogue_with_an_old_wrong_merge() -> list[AuctionSale]:
    """La fiche 1 liste depuis longtemps une autre rue (3) et une fiche en quarantaine (4) ; seule la 2 est son double."""
    sales = [
        _sale("avoventes", 1, "3 rue Haute"),
        _sale("licitor", 2, "3 rue Haute"),
        _sale("info_encheres", 3, "21 rue Basse"),
        _sale("licitor", 4, "9 rue Neuve"),
    ]
    sales[0].source_urls = [sales[0].source_url, sales[2].source_url, sales[3].source_url]
    return sales


def test_only_the_approved_row_is_deleted_whatever_the_kept_row_lists(db, monkeypatch, caplog) -> None:
    _store(db, monkeypatch, _catalogue_with_an_old_wrong_merge(), unread=(4,))

    with caplog.at_level(logging.INFO):
        assert supabase_client.reconcile_duplicate_sales_in_supabase(approved_pairs=frozenset({PAIR})) == 1

    assert _left(db) == {_id(1), _id(3), _id(4)}
    assert _moved(db) == {PAIR}
    assert [record.getMessage() for record in caplog.records if "DUPLICATE_DELETED" in record.getMessage()] == [
        f"DUPLICATE_DELETED SUPPRIMEE {_id(2)} | {URLS['licitor'].format(2)} -> CONSERVEE {_id(1)}"
    ]


def _delete_nothing(db, _monkeypatch) -> None:
    db.execute("create function public.keep() returns trigger language plpgsql as $$ begin return null; end $$")
    db.execute("create trigger a_keep before delete on public.auction_sales for each row execute function public.keep()")


def _send_the_data_elsewhere(db, _monkeypatch) -> None:
    db.execute(
        "update public.auction_sales set source_urls = %s::jsonb, updated_at = now() + interval '1 day' where id = %s",
        (json.dumps([URLS["licitor"].format(2)]), _id(3)),
    )


def _protect_the_row(_db, monkeypatch) -> None:
    registry = type("Registry", (), {"protected_sale_ids": lambda self: frozenset({_id(2)})})()
    monkeypatch.setattr(supabase_client, "load_reviewed_aliases", lambda _connection: registry)


def _remove_the_row(db, _monkeypatch) -> None:
    db.execute("delete from public.auction_sales where id = %s", (_id(2),))
    db.execute("delete from public.moved")


def _lose_the_lock(_db, monkeypatch) -> None:
    lock = CatalogueLockHandle("test")
    lock.mark_lost()
    monkeypatch.setattr(catalogue_lock, "_HELD", {lock})


@pytest.mark.parametrize(
    ("change", "error"),
    [
        (_delete_nothing, MergeGuardRefused),
        (_send_the_data_elsewhere, MergeGuardRefused),
        (_protect_the_row, MergeGuardRefused),
        (_remove_the_row, MergeGuardRefused),
        (_lose_the_lock, CatalogueLockLost),
    ],
)
def test_everything_is_cancelled_when_the_deletion_is_not_exactly_the_approved_one(db, monkeypatch, change, error) -> None:
    _store(db, monkeypatch, _catalogue_with_an_old_wrong_merge(), unread=(4,))
    change(db, monkeypatch)
    rows = "select id, source_urls, updated_at from public.auction_sales order by id"
    before = db.execute(rows).fetchall()

    with pytest.raises(error):
        supabase_client.reconcile_duplicate_sales_in_supabase(approved_pairs=frozenset({PAIR}))

    assert db.execute(rows).fetchall() == before  # la fiche conservée non plus n'a pas été réécrite
    assert _moved(db) == set()

"""Les paires approuvées, de la liste à la base : ce qui s'écrit, ce qui est refusé, et ce que la collecte suivante en fait."""

from __future__ import annotations

import re
import uuid
from decimal import Decimal
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from merged_sale_rounds import hearing
from psycopg.types.json import Jsonb
from test_base_echo_postgres import base as base
from test_run_twins import AVOVENTES, LAWYER, LICITOR, STREET, SURFACE, VENCH, page
from test_run_twins_postgres import _finish, _rows
from test_run_twins_postgres import new_run as new_run

from src import catalogue_lock, dedupe_apply, dedupe_approval, merge_guards
from src.catalogue_lock import CatalogueLockHandle, CatalogueLockLost
from src.dedupe_apply import apply_duplicate_sweep
from src.merge_guards import MERGE_TRIGGERS, MergeGuardRefused, merge_triggers_deployed
from src.outcome_ingestion import catalogue_bridge
from src.storage import supabase_client as storage

MIGRATIONS = Path(__file__).parents[3] / "supabase" / "migrations"
# Aucune règle ne réunirait ces trois annonces : lots, rues, surfaces, avocats et types différents.
PAGES = {
    LICITOR: page(LICITOR, **STREET, **SURFACE, **LAWYER, description="Premier lot : un appartement"),
    AVOVENTES: page(AVOVENTES, address="4 place du Marché, 40100 Dax", surface_m2="61", lawyer_name="Maître Paul Martin",
                    property_type="house", title="Maison", description="Deuxième lot : une maison", rooms_count=4),
    VENCH: page(VENCH, description="Troisième lot", surface_m2="75"),
}


@pytest.fixture
def online(base, new_run, monkeypatch) -> dict[str, str]:
    """Trois fiches en ligne : l'identifiant de chacune par l'adresse de sa page."""
    monkeypatch.setattr(merge_guards, "merge_triggers_deployed", lambda _url: True)
    for table, columns in ACCOUNT_TABLES.items():
        base.other_writer.execute(
            f"create table public.{table}(id uuid primary key default gen_random_uuid(), user_id uuid, {_sale_column(table)} uuid"
            f" references public.auction_sales(id) on delete {'set null' if table in DETACHED else 'cascade'}{columns and ', '}{columns})"
        )
    base.other_writer.execute(AGENT_CASES)
    base.other_writer.execute("create table public.auction_observations(source_url text)")
    # Le choix de la fiche conservée est celui des déclencheurs de report des migrations.
    base.other_writer.execute("create table public.moved(sale_id uuid, kept_id uuid)")
    base.other_writer.execute("""create function public.carry() returns trigger language plpgsql as $$ begin
        insert into public.moved select old.id, (select merged.id from public.auction_sales merged
          where merged.id <> old.id and merged.source_urls ? old.source_url
          order by merged.updated_at desc nulls last, merged.id limit 1);
        return old; end $$""")
    base.other_writer.execute(
        "create trigger carry before delete on public.auction_sales for each row execute function public.carry()"
    )
    _finish(new_run(*PAGES.values()))
    rows = _rows(base)
    assert set(rows) == set(PAGES)
    return {url: row["id"] for url, row in rows.items()}


def _apply(*pairs: tuple[str, str]) -> int:
    return storage.reconcile_duplicate_sales_in_supabase(approved_pairs=pairs)


def _change(base, url: str, assignment: str, *values: Any) -> None:
    base.other_writer.execute(f"update public.auction_sales set {assignment} where source_url = %s", (*values, url))


@pytest.mark.parametrize("kept", list(PAGES))
def test_the_owner_decides_which_sale_is_kept_and_a_group_of_three_becomes_one(base, new_run, online, kept) -> None:
    before = _rows(base)[kept]
    pairs = [(online[kept], online[url]) for url in PAGES if url != kept]
    assert storage.approved_pairs_verdict(pairs) == {}
    assert len(_rows(base)) == 3  # le verdict n'écrit rien

    assert _apply(*pairs) == 2

    # La fiche conservée garde ce qu'elle disait ; il ne lui manquait au plus qu'une voie.
    [row] = _rows(base).values()
    facts = ("title", "property_type", "app_surface_m2", *(["address", "lawyer_name"] if kept != VENCH else []))
    assert {name: row[name] for name in facts} == {name: before[name] for name in facts}
    for _ in range(3):
        [row] = _rows(base).values()
        assert (row["id"], row["source_url"], row["source_name"]) == (online[kept], kept, before["source_name"])
        assert (set(row["source_urls"]), row["status"]) == (set(PAGES), "upcoming")
        assert row["address"] != "Dax"
        _finish(new_run(*PAGES.values()))  # la collecte suivante relit les trois pages
    assert {(str(kept_id), str(removed)) for removed, kept_id in base.other_writer.execute("select * from public.moved")} == set(pairs)


def test_the_kept_sale_takes_the_partial_rights_of_the_other_and_not_its_copy_flag(base, new_run, online) -> None:
    _finish(new_run({**PAGES[AVOVENTES], "title": "La moitié indivise d'une maison"}))
    base.other_writer.execute("""update public.auction_sales set quality_flags = '["probable_duplicate"]'""")
    _apply((online[LICITOR], online[AVOVENTES]))
    row = _rows(base)[LICITOR]
    assert row["raw_payload"]["property_rights"]["kinds"] == ["undivided_share"]
    assert "probable_duplicate" not in row["quality_flags"]


def test_each_site_still_updates_the_sale_that_joins_them(base, new_run, online) -> None:
    _apply((online[LICITOR], online[AVOVENTES]))
    for url in (LICITOR, AVOVENTES):
        price = "45000" if url == LICITOR else "40000"
        _finish(new_run({**PAGES[url], "starting_price_eur": price}))
        rows = _rows(base)
        assert set(rows) == {LICITOR, VENCH}
        assert (float(rows[LICITOR]["starting_price_eur"]), rows[LICITOR]["status"]) == (float(price), "upcoming")


def _second_page(base, new_run) -> str:
    second = LICITOR.replace("1001", "1002")
    _finish(new_run(page(LICITOR, source_url=second, address="9 rue Neuve, 40100 Dax")))
    return second


def test_two_pages_of_one_site_can_be_approved(base, new_run, online) -> None:
    second = _second_page(base, new_run)
    assert _apply((online[LICITOR], _rows(base)[second]["id"])) == 1
    _finish(new_run(PAGES[LICITOR], page(LICITOR, source_url=second, address="9 rue Neuve, 40100 Dax")))
    assert set(_rows(base)) == set(PAGES)


MASK = "raw_payload = raw_payload || %s"
REFUSED: dict[str, tuple[str, tuple[Any, ...], str]] = {
    "autre jour": ("sale_date = sale_date + interval '1 day'", (), "jour d'audience"),
    "jour inconnu": ("sale_date = null", (), "jour d'audience"),
    "autre prix": ("starting_price_eur = 61000", (), "mise à prix"),
    "prix inconnu": ("starting_price_eur = null", (), "mise à prix"),
    "autre département": ("department = '33', postal_code = '33000', city = 'Bordeaux', address = 'Bordeaux'", (), "département"),
    "annulée": ("status = 'cancelled'", (), "masquée, interrompue ou close"),
    "retirée": ("status = 'withdrawn'", (), "masquée, interrompue ou close"),
    "close": ("status = 'adjudicated'", (), "masquée, interrompue ou close"),
    "en quarantaine": ("status = 'quarantined'", (), "masquée, interrompue ou close"),
    "masquée par un marqueur": (MASK, (Jsonb({"publication_quarantine": "source_withdrawn"}),), "masquée, interrompue ou close"),
}
HELD_BACK = {
    "trace de rétention": ("insert into auction_sale_retention_tombstones values (%s, now() + interval '1 year')", "exclue"),
    "opposition": ("insert into document_reading_exclusions values (%s)", "exclue"),
    "page exclue": ("insert into source_detail_exclusions values (%s, true, null)", "exclue"),
}


def _assert_refused(base, online, reason: str) -> None:
    """La seconde paire est refusée : la première, sûre, n'est pas écrite non plus."""
    pairs = (online[LICITOR], online[VENCH]), (online[LICITOR], online[AVOVENTES])
    before = _rows(base)
    [(refused, found)] = storage.approved_pairs_verdict(pairs).items()
    assert refused == pairs[1] and reason in found
    with pytest.raises(MergeGuardRefused) as error:
        _apply(*pairs)
    message = str(error.value)
    assert f"Paire n° 2 : refusée, {found}" in message and "n° 1" not in message
    assert not any(word in message.lower() for word in ("dax", "pasteur", "marché", "martin", "durand", "http", online[AVOVENTES]))
    assert _rows(base) == before


@pytest.mark.parametrize(("assignment", "values", "reason"), REFUSED.values(), ids=REFUSED)
def test_one_unsafe_pair_cancels_the_whole_list(base, online, assignment, values, reason) -> None:
    _change(base, AVOVENTES, assignment, *values)
    _assert_refused(base, online, reason)


@pytest.mark.parametrize(("statement", "reason"), HELD_BACK.values(), ids=HELD_BACK)
def test_an_excluded_or_retired_page_cancels_the_whole_list(base, online, statement, reason) -> None:
    base.other_writer.execute(statement, (AVOVENTES,))
    _assert_refused(base, online, reason)


def test_a_withdrawn_site_cancels_the_whole_list(base, online) -> None:
    base.other_writer.execute("insert into auction_source_state values ('avoventes', true)")
    _assert_refused(base, online, "site retiré")


def test_a_missing_or_protected_sale_cancels_the_whole_list(base, online, monkeypatch) -> None:
    registry = type("Registry", (), {"protected_sale_ids": lambda self: frozenset({online[AVOVENTES]})})()
    with monkeypatch.context() as patch:
        patch.setattr("src.dedupe_approval.load_reviewed_aliases", lambda _connection: registry)
        _assert_refused(base, online, "protégée")
    base.other_writer.execute("delete from public.auction_sales where source_url = %s", (AVOVENTES,))
    _assert_refused(base, online, "n'existe plus")


def _delete_nothing(base, _online, _monkeypatch) -> None:
    base.other_writer.execute("create function public.keep() returns trigger language plpgsql as $$ begin return null; end $$")
    base.other_writer.execute("create trigger a_keep before delete on public.auction_sales for each row execute function public.keep()")


def _send_the_data_elsewhere(base, _online, _monkeypatch) -> None:
    _change(base, VENCH, "source_urls = %s, updated_at = now() + interval '1 day'", Jsonb([VENCH, AVOVENTES]))


def _lose_the_lock(_base, _online, monkeypatch) -> None:
    lock = CatalogueLockHandle("test")
    lock.mark_lost()
    monkeypatch.setattr(catalogue_lock, "_HELD", {lock})


@pytest.mark.parametrize(
    ("change", "error"),
    [(_delete_nothing, MergeGuardRefused), (_send_the_data_elsewhere, MergeGuardRefused), (_lose_the_lock, CatalogueLockLost)],
)
def test_everything_is_cancelled_when_the_deletion_is_not_exactly_the_approved_one(
    base, online, monkeypatch, change, error
) -> None:
    change(base, online, monkeypatch)
    before = _rows(base)
    with pytest.raises(error):
        _apply((online[LICITOR], online[AVOVENTES]))
    assert _rows(base) == before
    assert base.other_writer.execute("select count(*) from public.moved").fetchone()[0] == 0


def test_the_cap_counts_the_deleted_sales(online, monkeypatch) -> None:
    monkeypatch.setattr(merge_guards, "MAX_MERGES_PER_PASS", 1)
    with pytest.raises(MergeGuardRefused, match="plafond de 1"):
        _apply((online[LICITOR], online[AVOVENTES]), (online[LICITOR], online[VENCH]))


def test_the_child_tables_are_written_in_the_same_transaction(online, monkeypatch) -> None:
    written = []
    for name in ("_sync_normalized_sale_tables", "_upsert_asset_tables"):
        monkeypatch.setattr(storage, name, lambda sales, _now: written.append((storage._PUBLICATION_CONNECTION.get(), len(sales))))
    _apply((online[LICITOR], online[AVOVENTES]))
    assert len(written) == 2 and all(connection is not None and count == 1 for connection, count in written)


def test_the_read_only_launch_reads_the_same_verdict_from_the_database(base, online, monkeypatch, tmp_path) -> None:
    settings = {**storage.load_settings(), "dedupe_reconcile_enabled": False}
    monkeypatch.setattr("src.dedupe_apply.load_settings", lambda: settings)
    summary = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    before = _rows(base)
    assert apply_duplicate_sweep(approved_pairs=f"{online[LICITOR]}:{online[AVOVENTES]}") == 0
    _change(base, AVOVENTES, "status = 'cancelled'")
    assert apply_duplicate_sweep(approved_pairs=f"{online[LICITOR]}:{online[AVOVENTES]}") == 1
    assert "Acceptées : 0 sur 1" in summary.read_text(encoding="utf-8")
    assert set(_rows(base)) == set(before)


# --- Données des comptes, par les vrais déclencheurs -------------------------------------------------------

# Une table par donnée d'un compte, réduite aux colonnes que lisent les déclencheurs.
ACCOUNT_TABLES = {
    "user_favorites": "personal_status text, bid_ceiling_eur numeric, user_surface_m2 numeric,"
                      " preparation_steps jsonb default '{}', visit_checks jsonb default '{}'",
    "user_sale_unlocks": "",
    "sale_workspaces": "",
    "sale_workspace_annotations": "workspace_id uuid",
    "saved_property_reports": "report_kind text default 'fiche'",
    "user_alert_matches": "alert_id uuid",
    "user_alert_notifications": "match_id uuid",
    "user_sale_watch_snapshots": "watch_kind text, watch_id uuid",
    "user_sale_change_events": "event_kind text default 'prix', fingerprint text default 'a'",
    "user_sale_analysis_items": "analysis_set_id uuid",
    "data_refresh_requests": "source_url text, request_kind text, status text default 'done'",
    "sale_reminder_dispatches": "reminder_kind text default 'audience_j7', dedupe_key text default 'a'",
    "sale_completion_notices": "kind text",
}
FOLLOW_UP, EXCHANGE = (f"{what} est attaché à la fiche supprimée" for what in ("un suivi", "un échange avec un professionnel"))
# Les tables dont la ligne se détache de la fiche supprimée : colonne de la fiche, motif du refus.
DETACHED = {
    "lawyer_referral_requests": ("sale_id", FOLLOW_UP),
    "listing_publication_requests": ("published_sale_id", FOLLOW_UP),
    "sale_signal_feedback": ("sale_id", FOLLOW_UP),
    "information_agent_missions": ("sale_id", EXCHANGE),
}
ACCOUNT_TABLES |= dict.fromkeys(DETACHED, "")


def _sale_column(table: str) -> str:
    return DETACHED[table][0] if table in DETACHED else "sale_id"


# Un dossier de l'agent n'appartient pas à un compte et disparaît avec la fiche.
AGENT_CASES = """create table public.information_agent_cases(
    sale_id uuid not null references public.auction_sales(id) on delete cascade, sent_at timestamptz)"""

OTHER_TABLES = """
create schema app_private;
create table app_private.auction_sale_merges(
  old_sale_id uuid primary key, old_source_url text, canonical_sale_id uuid references public.auction_sales(id) on delete cascade,
  merged_at timestamptz default now());
create table app_private.sale_information_states(sale_id uuid, known jsonb, baseline_at timestamptz);
create table public.information_agent_fact_publications(sale_id uuid);
create table public.auction_fact_claim_decisions(sale_id uuid);
alter table public.auction_sales add column held_fields jsonb;
create function app_private.auction_sale_is_publicly_visible(uuid) returns boolean language sql as 'select true';
"""


def _latest_function(name: str) -> str:
    """La définition en vigueur d'une fonction : celle de la dernière migration qui l'écrit."""
    pattern = re.compile(rf"create or replace function app_private\.{name}\(.*?(\$\w*\$).*?\1;", re.S)
    return [match.group() for path in sorted(MIGRATIONS.glob("*.sql")) for match in pattern.finditer(path.read_text("utf-8"))][-1]


def _install_account_triggers(database) -> None:
    database.execute(OTHER_TABLES)
    for function in ("carry_sale_unlocks", "carry_sale_user_data", "carry_favorite_dossier"):
        database.execute(_latest_function(f"{function}_to_merged_sale"))
        database.execute(f"create trigger auction_sales_{function} before delete on public.auction_sales"
                         f" for each row execute function app_private.{function}_to_merged_sale()")
    database.execute(_latest_function("get_merged_sale_target"))


def test_the_data_of_the_accounts_and_the_old_address_follow_the_kept_sale(base, online) -> None:
    database, account = base.other_writer, uuid.uuid4()
    _install_account_triggers(database)
    kept, removed = online[LICITOR], online[AVOVENTES]
    rows = {table: uuid.uuid4() for table in ACCOUNT_TABLES if table not in DETACHED}
    for table, identifier in rows.items():
        database.execute(f"insert into public.{table}(id, user_id, sale_id) values (%s, %s, %s)", (identifier, account, removed))
    database.execute("update user_favorites set personal_status = 'interesse', bid_ceiling_eur = 70000")
    database.execute("update user_alert_notifications set match_id = %s", (rows["user_alert_matches"],))
    database.execute("update sale_workspace_annotations set workspace_id = %s", (rows["sale_workspaces"],))
    database.execute(
        "update user_sale_watch_snapshots set watch_kind = 'favorite', watch_id = %s", (rows["user_favorites"],)
    )

    assert _apply((kept, removed)) == 1

    for table, identifier in rows.items():
        assert database.execute(f"select id, user_id, sale_id::text from public.{table}").fetchall() == [
            (identifier, account, kept)
        ], table
    assert database.execute("select personal_status, bid_ceiling_eur from user_favorites").fetchone() == (
        "interesse", Decimal(70000)
    )
    assert database.execute("select app_private.get_merged_sale_target(%s)::text", (removed,)).fetchone()[0] == kept


def _give(base, table: str, *sales: str, account: uuid.UUID | None = None) -> None:
    """Une ligne par fiche, toutes au même compte."""
    account = account or uuid.uuid4()
    for sale in sales:
        base.other_writer.execute(f"insert into public.{table}(user_id, {_sale_column(table)}) values (%s, %s)", (account, sale))


@pytest.mark.parametrize(("table", "reason"), [
    ("user_sale_unlocks", "un même compte a ouvert les deux fiches"), ("sale_workspaces", "un même compte a des notes sur les deux fiches"),
])
def test_an_account_with_the_same_thing_on_both_sales_cancels_the_whole_list(base, online, table, reason) -> None:
    kept, removed, other = online[LICITOR], online[AVOVENTES], online[VENCH]
    _give(base, table, kept)
    _give(base, table, removed)  # deux comptes différents : rien ne se perd
    assert storage.approved_pairs_verdict([(kept, removed)]) == {}
    _give(base, table, removed, other)
    assert storage.approved_pairs_verdict([(kept, removed)]) == {}
    # Réunies à la même fiche, les deux supprimées lui apporteraient deux fois la même chose.
    assert storage.approved_pairs_verdict([(kept, removed), (kept, other)]) == {(kept, removed): reason, (kept, other): reason}
    base.other_writer.execute(f"delete from public.{table}")
    _give(base, table, kept, removed)
    _assert_refused(base, online, reason)


@pytest.mark.parametrize("table", DETACHED)
def test_a_request_attached_to_the_removed_sale_cancels_the_whole_list(base, online, table) -> None:
    _give(base, table, online[LICITOR])
    assert storage.approved_pairs_verdict([(online[LICITOR], online[AVOVENTES])]) == {}
    _give(base, table, online[AVOVENTES])
    _assert_refused(base, online, DETACHED[table][1])


def test_a_message_sent_to_a_professional_about_the_removed_sale_cancels_the_whole_list(base, online) -> None:
    kept, removed = online[LICITOR], online[AVOVENTES]
    add = "insert into public.information_agent_cases(sale_id, sent_at) values (%s, %s)"
    base.other_writer.execute(add, (kept, "2026-01-05"))
    base.other_writer.execute(add, (removed, None))  # un brouillon jamais envoyé
    assert storage.approved_pairs_verdict([(kept, removed)]) == {}
    base.other_writer.execute(add, (removed, "2026-01-05"))
    _assert_refused(base, online, EXCHANGE)


@pytest.mark.parametrize("table", ["information_agent_missions", "information_agent_cases"])
def test_the_exchanges_must_be_readable_too(table) -> None:
    connection = SimpleNamespace(execute=lambda _query, parameters: SimpleNamespace(fetchone=lambda: (table in parameters[0],)))
    with pytest.raises(MergeGuardRefused, match="ne lit pas toutes les données"):
        dedupe_approval._account_losses(connection, [])


def test_a_role_that_does_not_read_every_account_cannot_approve_anything(base, online) -> None:
    base.other_writer.execute("alter table public.user_sale_unlocks enable row level security")
    base.other_writer.execute("create role lecteur_limite")
    try:
        base.other_writer.execute("grant usage on schema public to lecteur_limite")
        base.other_writer.execute("grant select on all tables in schema public to lecteur_limite")
        base.other_writer.execute("set role lecteur_limite")
        with pytest.raises(MergeGuardRefused, match="ne lit pas toutes les données"):
            dedupe_approval._account_losses(base.other_writer, [(online[LICITOR], online[AVOVENTES])])
    finally:
        base.other_writer.execute("reset role")
        base.other_writer.execute("drop owned by lecteur_limite; drop role lecteur_limite")


def test_every_trigger_that_moves_account_data_must_be_there(base, online) -> None:
    url = storage.load_settings()["supabase_db_url"]
    assert not merge_triggers_deployed(url)
    _install_account_triggers(base.other_writer)
    assert merge_triggers_deployed(url)
    for trigger in MERGE_TRIGGERS:
        base.other_writer.execute(f"alter table public.auction_sales disable trigger {trigger}")
        assert not merge_triggers_deployed(url)
        base.other_writer.execute(f"alter table public.auction_sales enable trigger {trigger}")


def _refuse_the_kept_row(database) -> None:
    database.execute("alter table public.auction_sales add constraint une_seule check (jsonb_array_length(source_urls) < 2) not valid")


def _refuse_the_deletion(database) -> None:
    database.execute("""create function public.stop() returns trigger language plpgsql as
        $$ begin raise exception 'Failing row contains (%, %)', old.address, old.lawyer_name; end $$""")
    database.execute("create trigger z_stop before delete on public.auction_sales for each row execute function public.stop()")


def _break_a_row(database) -> None:
    database.execute("update public.auction_sales set raw_payload = '\"12 rue Pasteur\"' where source_url = %s", (AVOVENTES,))


@pytest.mark.parametrize("applied", [True, False])
@pytest.mark.parametrize("change", [None, _refuse_the_kept_row, _refuse_the_deletion, _break_a_row])
def test_the_public_log_never_shows_the_values_of_a_sale(base, online, monkeypatch, tmp_path, capsys, caplog, applied, change) -> None:
    settings = {**storage.load_settings(), "dedupe_reconcile_enabled": applied}
    for module in (dedupe_apply, catalogue_lock):
        monkeypatch.setattr(module, "load_settings", lambda: settings)
    monkeypatch.setattr(dedupe_apply, "merge_triggers_deployed", lambda _url: True)
    monkeypatch.setattr(catalogue_bridge, "bridge_auction_sales_before_cleanup",
                        lambda _settings: SimpleNamespace(scanned_count=3, created_count=0, reused_count=3))
    summary = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    if change:
        change(base.other_writer)
    before = _rows(base)
    caplog.clear()
    capsys.readouterr()

    code = apply_duplicate_sweep(approved_pairs=f"{online[LICITOR]}:{online[AVOVENTES]}")

    fails = change is _break_a_row or (applied and change is not None)
    assert code == int(fails)
    assert (_rows(base) == before) is (fails or not applied)
    printed = capsys.readouterr()
    shown = "\n".join([printed.out, printed.err, caplog.text, summary.read_text(encoding="utf-8")])
    assert ("arrêt sur une erreur" in shown) is fails
    assert ("code SQL" in shown) is (applied and change in (_refuse_the_kept_row, _refuse_the_deletion))
    assert not re.search(r"http|dax|pasteur|marché|durand|martin|@|traceback|failing row", shown, re.IGNORECASE)
    if applied and not fails:
        assert f"SUPPRIMEE {online[AVOVENTES]} -> CONSERVEE {online[LICITOR]}" in shown


def test_a_past_hearing_of_another_day_is_not_the_same_sale(base, new_run, online) -> None:
    second = LICITOR.replace("1001", "1003")
    _finish(new_run(page(LICITOR, source_url=second, address="9 rue Neuve, 40100 Dax", sale_date=hearing(60))))
    with pytest.raises(MergeGuardRefused, match="jour d'audience"):
        _apply((online[LICITOR], _rows(base)[second]["id"]))

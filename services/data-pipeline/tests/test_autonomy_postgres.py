import os
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from psycopg.types.json import Jsonb

from src.autonomous_runner import next_attempt
from src.storage.supabase_client import _postgres_connect

ROOT = Path(__file__).resolve().parents[3]


def migration(name):
    return (ROOT / 'supabase/migrations' / name).read_text().removeprefix('begin;').removesuffix('commit;\n')


def setup(db):
    db.execute('create schema if not exists app_private')
    for role in ('anon', 'authenticated', 'service_role'):
        db.execute(f"do $$ begin if not exists(select from pg_roles where rolname='{role}') then create role {role}; end if; end $$")
    db.execute("""create table auction_runs(id uuid primary key default gen_random_uuid(),source text,status text,
        use_llm boolean,summary jsonb default '{}',errors jsonb default '{}',created_at timestamptz default now(),
        updated_at timestamptz default now(),started_at timestamptz,finished_at timestamptz)""")
    db.execute("""create table auction_sales(source_url text primary key,status text default 'upcoming',
        updated_at timestamptz default now(),source_name text,sale_date timestamptz,sale_procedure jsonb default '{}',raw_payload jsonb default '{}',observations jsonb default '[]')""")
    original = migration('20260819105011_add_structured_surface_reasoning_queue.sql')
    db.execute(original[original.index('create table if not exists public.auction_enrichment_jobs'):original.index('create index if not exists auction_surface_measurements')])
    db.execute(migration('20260912110654_pipeline_autonomy_evidence.sql'))
    db.execute(migration('20260912112441_pipeline_scheduler_control.sql'))
    db.execute(migration('20260912113935_pipeline_queue_lifecycle.sql'))


SOURCE_PRESENCE_TABLE = '''create table app_private.auction_sale_source_presence(
    sale_id uuid not null, source_name text not null,
    availability text not null, state text, attempted_at timestamptz,
    checked_at timestamptz, run_id text,
    legacy_raw boolean not null default false,
    absent_inventories integer not null default 0, absent_since timestamptz, absent_run_id text,
    primary key (sale_id, source_name))'''


def create_source_presence(db):
    """The projection ``record_source_presence`` writes (migrations 20261008102630 and 20261028110100)."""
    db.execute('alter table auction_sales add column id uuid not null default gen_random_uuid() unique')
    db.execute("alter table auction_sales add column if not exists source_urls jsonb not null default '[]'::jsonb")
    db.execute(SOURCE_PRESENCE_TABLE)
    db.execute('''create view public.auction_sale_source_presence as
        select * from app_private.auction_sale_source_presence''')


def source_presence(db, source_url, source_name='licitor'):
    return db.execute('''select p.availability, p.state, p.absent_inventories
        from app_private.auction_sale_source_presence p join auction_sales s on s.id = p.sale_id
        where s.source_url = %s and p.source_name = %s''', (source_url, source_name)).fetchone()


def test_scheduler_is_disabled_by_default_and_reclaims_expired_execution():
    url = os.getenv('PIPELINE_TEST_DB_URL')
    if not url:
        pytest.skip('Requires disposable PostgreSQL')
    with _postgres_connect(url) as db:
        try:
            setup(db)
            assert db.execute('select claim_autonomous_pipeline_run()').fetchone()[0] is None
            db.execute('update auction_pipeline_control set enabled=true')
            db.execute("update auction_source_state set enabled=true where source_name='licitor'")
            first = db.execute('select claim_autonomous_pipeline_run()').fetchone()[0]
            assert first['source'] == 'licitor'
            assert db.execute('select claim_autonomous_pipeline_run()').fetchone()[0] is None
            db.execute("update auction_runs set created_at=now()-interval '2 hours' where id=%s", (first['id'],))
            second = db.execute('select claim_autonomous_pipeline_run()').fetchone()[0]
            assert second['source'] == 'licitor' and second['id'] != first['id']
            assert db.execute('select status from auction_runs where id=%s', (first['id'],)).fetchone()[0] == 'failed'
            assert db.execute("select has_function_privilege('anon','claim_autonomous_pipeline_run()','execute')").fetchone()[0] is False
        finally:
            db.rollback()


def test_obsolete_and_exhausted_leases_are_not_replayed_and_postponed_sales_survive():
    url = os.getenv('PIPELINE_TEST_DB_URL')
    if not url:
        pytest.skip('Requires disposable PostgreSQL')
    with _postgres_connect(url) as db:
        try:
            setup(db)
            db.execute("insert into auction_sales(source_url,sale_date,status) values ('postponed',now()-interval '5 days','postponed'),('expired',now()-interval '5 days','past'),('future',now()+interval '5 days','upcoming')")
            db.execute("insert into auction_enrichment_jobs(source_url,job_type,input_hash) values ('postponed','pdf','current'),('expired','pdf','current'),('future','pdf','new')")
            db.execute("insert into auction_enrichment_jobs(source_url,job_type,input_hash,status,attempt_count,locked_at,created_at) values ('future','pdf','old','running',1,now()-interval '40 minutes',now()-interval '2 days')")
            jobs = db.execute('select source_url,input_hash from claim_auction_enrichment_jobs(10)').fetchall()
            assert set(jobs) == {('postponed','current'),('future','new')}
            assert db.execute("select count(*) from auction_enrichment_jobs where status='cancelled'").fetchone()[0] == 2
            db.execute("update auction_enrichment_jobs set attempt_count=max_attempts,locked_at=now()-interval '40 minutes' where source_url='postponed'")
            db.execute('select * from claim_auction_enrichment_jobs(10)')
            assert db.execute("select status,locked_at from auction_enrichment_jobs where source_url='postponed'").fetchone() == ('failed',None)
            assert db.execute("select app_private.sale_retention_deadline(now()-interval '5 days','upcoming','{}','{\"status\":\"Vente reportée\"}')").fetchone()[0] is None
        finally:
            db.rollback()


def test_persistent_refusal_and_retry_after_delay_the_next_source_attempt():
    now = datetime(2026,9,12,tzinfo=UTC)
    assert next_attempt(failures=2,access_denied=True,retry_not_before=None,now=now) == now+timedelta(days=1)
    future = now+timedelta(days=2)
    assert next_attempt(failures=1,access_denied=False,retry_not_before=future.isoformat(),now=now) == future


def test_missed_alert_threshold_migration_patches_the_latest_observer_and_is_idempotent():
    url = os.getenv('PIPELINE_TEST_DB_URL')
    if not url:
        pytest.skip('Requires disposable PostgreSQL')
    patch = migration('20261020120019_pipeline_missed_alert_threshold_18h.sql')
    with _postgres_connect(url) as db:
        try:
            for role in ('anon', 'authenticated', 'service_role'):
                db.execute(f"do $$ begin if not exists(select from pg_roles where rolname='{role}') then create role {role}; end if; end $$")
            # The body is only resolved at run time: the function can be created without its tables.
            db.execute(migration('20260929234000_optimize_pipeline_health_observe.sql'))
            signature = 'public.observe_autonomous_pipeline(timestamptz)'
            before = db.execute(f"select pg_get_functiondef('{signature}'::regprocedure)").fetchone()[0]
            assert ") < p_now - interval '12 hours';" in before
            db.execute(patch)
            after = db.execute(f"select pg_get_functiondef('{signature}'::regprocedure)").fetchone()[0]
            assert ") < p_now - interval '18 hours';" in after
            assert "interval '12 hours'" not in after
            assert after.replace('18 hours', '12 hours') == before
            # A second application finds the 18-hour threshold already there: no-op, no error,
            # otherwise the whole migration run would fail on re-application.
            db.execute(patch)
            again = db.execute(f"select pg_get_functiondef('{signature}'::regprocedure)").fetchone()[0]
            assert again == after
            # Neither 12 nor 18 hours: it refuses instead of guessing.
            db.execute(after.replace("interval '18 hours'", "interval '24 hours'"))
            db.execute('savepoint unexpected')
            with pytest.raises(Exception, match='refusing 18-hour threshold patch'):
                db.execute(patch)
            db.execute('rollback to savepoint unexpected')
        finally:
            db.rollback()


def test_enrichment_stalled_patch_counts_exhausted_jobs_apart_and_is_idempotent():
    url = os.getenv('PIPELINE_TEST_DB_URL')
    if not url:
        pytest.skip('Requires disposable PostgreSQL')
    patch = migration('20261022100000_enrichment_stalled_excludes_exhausted.sql')
    signature = 'public.observe_autonomous_pipeline(timestamptz)'
    with _postgres_connect(url) as db:
        try:
            setup(db)
            # Latest observer: the 20260929 definition, then the in-place patches that touch its queue block
            # (only the observer half of the 20261001 migration; its claim half needs other tables).
            db.execute(migration('20260929234000_optimize_pipeline_health_observe.sql'))
            db.execute(migration('20260930002000_narrow_pipeline_health_baseline.sql'))
            scheduler = migration('20261001070853_scheduler_claimable_queue_metrics.sql')
            db.execute(scheduler[scheduler.index('do $patch$', scheduler.index('$patch$;')):])
            db.execute(migration('20261008121947_health_queue_due_revision_candidates.sql'))
            db.execute(migration('20261020120019_pipeline_missed_alert_threshold_18h.sql'))
            before = db.execute(f"select pg_get_functiondef('{signature}'::regprocedure)").fetchone()[0]
            assert "'exhausted'" not in before
            db.execute(patch)
            after = db.execute(f"select pg_get_functiondef('{signature}'::regprocedure)").fetchone()[0]
            assert "  exhausted integer;\n" in after
            assert "'exhausted', exhausted," in after
            assert "and not (status = 'failed' and attempt_count >= max_attempts)" in after
            # The earlier patches survive.
            assert 'claimable_due' in after and "interval '18 hours'" in after
            # A second application finds the exhausted counter already there: no-op, no error.
            db.execute(patch)
            assert db.execute(f"select pg_get_functiondef('{signature}'::regprocedure)").fetchone()[0] == after
            # The aggregate itself: exhausted failed jobs leave older_than_24h but stay in the backlog.
            block = after[after.index('  select count(*),\n         count(*) filter (\n'):after.index("  evidence := jsonb_build_object(\n    'backlog'")]
            for index, (status, attempts, age) in enumerate([
                ('failed', 4, '2 days'), ('failed', 6, '2 days'), ('failed', 1, '2 days'),
                ('queued', 0, '2 days'), ('running', 4, '2 days'), ('queued', 0, '1 hour'), ('completed', 4, '2 days'),
            ]):
                db.execute('insert into auction_sales(source_url) values (%s)', (f'u{index}',))
                db.execute("""insert into auction_enrichment_jobs(source_url,job_type,input_hash,status,attempt_count,max_attempts,created_at)
                    values (%s,'pdf',%s,%s,%s,4,now()-%s::interval)""", (f'u{index}', f'h{index}', status, attempts, age))
            db.execute('create temporary table stalled_result(backlog integer, delayed integer, exhausted integer) on commit drop')
            db.execute(f"""do $$ declare p_now timestamptz := now(); backlog integer; delayed integer; exhausted integer;
                begin {block}
                insert into stalled_result values (backlog, delayed, exhausted); end $$""")
            assert db.execute('select backlog, delayed, exhausted from stalled_result').fetchone() == (6, 3, 2)
            # An unexpected queue block is refused, never guessed at.
            db.execute(before.replace("'older_than_24h', delayed,", "'older_than_24h', delayed, 'x', 1,"))
            db.execute('savepoint unexpected')
            with pytest.raises(Exception, match='refusing exhausted-jobs patch'):
                db.execute(patch)
            db.execute('rollback to savepoint unexpected')
        finally:
            db.rollback()


def test_observation_emits_one_incident_and_one_recovery():
    url = os.getenv('PIPELINE_TEST_DB_URL')
    if not url:
        pytest.skip('Requires disposable PostgreSQL')
    with _postgres_connect(url) as db:
        try:
            setup(db)
            old = migration('20260714182305_phase_4_5_safety_net_and_operations.sql')
            db.execute(old[old.index('create table if not exists public.operational_alerts'):old.index('create or replace function public.evaluate_operational_health')])
            old = migration('20260727185139_phase_3_data_operations.sql')
            db.execute(old[old.index('alter table public.operational_alerts'):old.index('create or replace function app_private.sync_operational_alert')])
            db.execute(migration('20260912114957_pipeline_observation.sql'))
            db.execute("update auction_pipeline_control set enabled=true,observation_started_at=now()-interval '2 days'")
            db.execute("update auction_source_state set enabled=true where source_name='licitor'")
            db.execute('select observe_autonomous_pipeline()')
            key = 'pipeline.source.licitor.missed'
            assert db.execute('select status,notification_version from operational_alerts where alert_key=%s', (key,)).fetchone() == ('open',1)
            db.execute("update operational_alerts set notification_status='delivered',notified_at=now()-interval '1 day' where alert_key=%s", (key,))
            db.execute('select observe_autonomous_pipeline()')
            assert db.execute('select notification_status,notification_version from operational_alerts where alert_key=%s', (key,)).fetchone() == ('delivered',1)
            db.execute("update auction_source_state set last_inventory_complete_at=now() where source_name='licitor'")
            db.execute('select observe_autonomous_pipeline()')
            assert db.execute('select status,notification_event,notification_version from operational_alerts where alert_key=%s', (key,)).fetchone() == ('resolved','resolved',2)
        finally:
            db.rollback()


def test_interrupted_detail_collection_reuses_only_matching_checkpoint(monkeypatch):
    from src import source_checkpoint
    url = os.getenv('PIPELINE_TEST_DB_URL')
    if not url:
        pytest.skip('Requires disposable PostgreSQL')
    # All SQL remains in the disposable test transaction, including checkpoint writes.
    from contextlib import nullcontext

    from src.storage import supabase_client
    with _postgres_connect(url) as db:
        try:
            setup(db)
            old = str(db.execute("insert into auction_runs(source,status) values('licitor','running') returning id").fetchone()[0])
            monkeypatch.setenv('PIPELINE_AUTONOMOUS_RUN_ID',old)
            monkeypatch.setattr(source_checkpoint,'load_settings',lambda: {'supabase_db_url':url})
            monkeypatch.setattr(supabase_client,'_postgres_connect',lambda _, **_kwargs: nullcontext(db))
            source_checkpoint._context.cache_clear()
            listing = {'source_url':'https://example.test/1','source_name':'licitor','starting_price_eur':10000}
            raw = dict(listing)
            assert source_checkpoint.restore_detail(raw) is False
            raw['raw_text'] = 'Completed detail with source evidence'
            source_checkpoint.CheckpointSales().append(raw)
            checked_at = raw['_checkpoint_checked_at']
            db.execute("update auction_runs set status='failed' where id=%s",(old,))
            new = str(db.execute("insert into auction_runs(source,status) values('licitor','running') returning id").fetchone()[0])
            monkeypatch.setenv('PIPELINE_AUTONOMOUS_RUN_ID',new)
            source_checkpoint._context.cache_clear()
            resumed = dict(listing)
            assert source_checkpoint.restore_detail(resumed) is True
            assert resumed['raw_text'] == raw['raw_text']
            assert datetime.fromisoformat(resumed['_checkpoint_checked_at']) == datetime.fromisoformat(checked_at)
            changed = {**listing,'starting_price_eur':11000}
            assert source_checkpoint.restore_detail(changed) is False
        finally:
            source_checkpoint._context.cache_clear()
            db.rollback()


def test_interrupted_detail_collection_reuses_checkpoint_after_nine_hours_without_refreshing_freshness(monkeypatch):
    from contextlib import nullcontext

    from src import source_checkpoint
    from src.storage import supabase_client

    url = os.getenv('PIPELINE_TEST_DB_URL')
    if not url:
        pytest.skip('Requires disposable PostgreSQL')
    with _postgres_connect(url) as db:
        try:
            setup(db)
            old = str(db.execute("insert into auction_runs(source,status) values('petites_affiches','failed') returning id").fetchone()[0])
            listing = {'source_url': 'https://example.test/pa-1', 'source_name': 'petites_affiches', 'starting_price_eur': 10000}
            signature = source_checkpoint.hashlib.sha256(
                source_checkpoint.json.dumps(listing, sort_keys=True, default=str).encode()
            ).hexdigest()
            checked_at = datetime.now(UTC) - timedelta(hours=9)
            payload = {**listing, '_checkpoint_checked_at': checked_at.isoformat(), 'raw_text': 'durable detail'}
            db.execute("""insert into auction_collection_checkpoints
                (run_id,source_url,signature,payload,observed_at)
                values(%s,%s,%s,%s,now()-interval '9 hours')""",
                (old, listing['source_url'], signature, Jsonb(payload)))
            new = str(db.execute("insert into auction_runs(source,status) values('petites_affiches','running') returning id").fetchone()[0])
            monkeypatch.setenv('PIPELINE_AUTONOMOUS_RUN_ID', new)
            monkeypatch.setattr(source_checkpoint, 'load_settings', lambda: {'supabase_db_url': url})
            monkeypatch.setattr(supabase_client, '_postgres_connect', lambda _, **_kwargs: nullcontext(db))
            source_checkpoint._context.cache_clear()
            resumed = dict(listing)
            assert source_checkpoint.restore_detail(resumed) is True
            assert resumed['raw_text'] == 'durable detail'
            assert resumed['_checkpoint_checked_at'] == checked_at.isoformat()
        finally:
            source_checkpoint._context.cache_clear()
            db.rollback()


def test_paid_predictions_are_reserved_before_use_and_budget_deferral_preserves_retries(monkeypatch):
    from contextlib import nullcontext

    import psycopg

    from src import pipeline_usage
    from src.storage import supabase_client
    url = os.getenv('PIPELINE_TEST_DB_URL')
    if not url:
        pytest.skip('Requires disposable PostgreSQL')
    with _postgres_connect(url) as db:
        try:
            setup(db)
            db.execute(migration('20260912125514_pipeline_usage_budget.sql'))
            run = str(db.execute("insert into auction_runs(source,status,scheduler_owned) values('enrichment-queue','running',true) returning id").fetchone()[0])
            db.execute('update auction_pipeline_control set max_ai_predictions_per_run=1')
            first = db.execute('select reserve_pipeline_prediction(%s,%s)',(run,pipeline_usage.PINNED_MODEL)).fetchone()[0]
            with pytest.raises(psycopg.errors.RaiseException,match='budget exhausted'):
                with db.transaction():
                    db.execute('select reserve_pipeline_prediction(%s,%s)',(run,pipeline_usage.PINNED_MODEL))
            monkeypatch.setenv('PIPELINE_AUTONOMOUS_RUN_ID',run)
            monkeypatch.setattr(pipeline_usage,'load_settings',lambda: {'supabase_db_url':url})
            monkeypatch.setattr(supabase_client,'_postgres_connect',lambda _: nullcontext(db))
            monkeypatch.setattr(supabase_client,'shared_postgres_connection',lambda _: nullcontext(db))
            pipeline_usage.record_prediction({'id':'prediction-1','status':'starting'},reservation=str(first))
            assert db.execute('select prediction_id,status,estimated_usd from auction_pipeline_usage where id=%s',(first,)).fetchone() == ('prediction-1','starting',None)
            pending_summary = db.execute('select pipeline_usage_summary()').fetchone()[0]
            assert float(pending_summary['ai_reserved_usd']) == pytest.approx(0.2925)
            assert pending_summary['ai_unpriced_requests'] == 1
            pipeline_usage.record_prediction({'id':'prediction-1','status':'succeeded','metrics':{'predict_time':10,'input_token_count':123}})
            summary = db.execute('select pipeline_usage_summary()').fetchone()[0]
            assert float(summary['ai_estimated_usd']) == pytest.approx(0.00975)
            assert summary['ai_unpriced_requests'] == 0
            db.execute("insert into auction_sales(source_url,sale_date) values('future',now()+interval '5 days')")
            job = db.execute("insert into auction_enrichment_jobs(source_url,job_type,input_hash,status,attempt_count,locked_at) values('future','pdf','one','running',1,now()-interval '1 second') returning id,attempt_count,locked_at").fetchone()
            old_claim = {'id':str(job[0]),'attempt_count':job[1],'locked_at':job[2]}
            pipeline_usage.defer_budget_jobs([old_claim],pipeline_usage.PipelineBudgetExhausted('Daily AI budget exhausted'))
            assert db.execute('select status,attempt_count,locked_at from auction_enrichment_jobs where id=%s',(job[0],)).fetchone() == ('queued',0,None)
            db.execute("update auction_enrichment_jobs set status='running',attempt_count=1,locked_at=now() where id=%s",(job[0],))
            pipeline_usage.defer_budget_jobs([old_claim],pipeline_usage.PipelineBudgetExhausted('Daily AI budget exhausted'))
            assert db.execute('select status,attempt_count from auction_enrichment_jobs where id=%s',(job[0],)).fetchone() == ('running',1)
        finally:
            db.rollback()


def test_source_presence_writes_the_compact_projection_then_counts_absences():
    from src.autonomous_runner import record_source_presence

    calls = []

    class CompactDb:
        def execute(self, statement, params=None):
            calls.append((statement, params))

    record_source_presence(CompactDb(), "run-1", "licitor", "available", True)

    assert len(calls) == 2
    assert "insert into app_private.auction_sale_source_presence" in calls[0][0]
    assert "update public.auction_sales" not in calls[0][0]
    assert calls[0][1][0:3] == ("licitor", "available", True)
    assert "absent_inventories" in calls[1][0]


def test_source_presence_compact_insert_and_conflict_update_run_in_postgres():
    from src.autonomous_runner import record_source_presence

    url = os.getenv('PIPELINE_TEST_DB_URL')
    if not url:
        pytest.skip('Requires disposable PostgreSQL')
    with _postgres_connect(url) as db:
        try:
            db.execute('create schema if not exists app_private')
            db.execute('''create table public.auction_sales(
                id uuid primary key, source_url text not null, source_name text,
                source_urls jsonb not null default '[]'::jsonb, observations jsonb not null default '[]'::jsonb)''')
            db.execute('''create table public.auction_collection_items(
                run_id text, source_url text, canonical_source_url text)''')
            db.execute('''create table public.auction_runs(
                id uuid primary key, started_at timestamptz, finished_at timestamptz)''')
            db.execute(SOURCE_PRESENCE_TABLE)
            db.execute('''create view public.auction_sale_source_presence as
                select * from app_private.auction_sale_source_presence''')
            sale_id = '42200000-0000-4000-8000-000000000001'
            db.execute(
                'insert into public.auction_sales(id, source_url, source_name) values (%s, %s, %s)',
                (sale_id, 'https://example.test/compact', 'licitor'),
            )
            db.execute(
                '''insert into public.auction_collection_items(run_id, source_url)
                   values (%s, %s)''',
                ('run-1', 'https://example.test/compact'),
            )

            record_source_presence(db, 'run-1', 'licitor', 'available', True)
            assert db.execute(
                '''select availability, state, legacy_raw
                     from app_private.auction_sale_source_presence
                    where sale_id = %s and source_name = %s''',
                (sale_id, 'licitor'),
            ).fetchone() == ('available', 'present', False)

            record_source_presence(db, 'run-2', 'licitor', 'unavailable', False)
            assert db.execute(
                '''select availability, state, legacy_raw
                     from app_private.auction_sale_source_presence
                    where sale_id = %s and source_name = %s''',
                (sale_id, 'licitor'),
            ).fetchone() == ('unavailable', 'present', False)
        finally:
            db.rollback()


def test_source_presence_without_its_projection_fails_instead_of_writing_the_raw_payload():
    from src.autonomous_runner import record_source_presence

    calls = []

    class UndefinedTable(Exception):
        sqlstate = "42P01"

    class DbWithoutProjection:
        def execute(self, statement, params=None):
            calls.append((statement, params))
            raise UndefinedTable('relation "app_private.auction_sale_source_presence" does not exist')

    with pytest.raises(UndefinedTable):
        record_source_presence(DbWithoutProjection(), "run-1", "licitor", "unavailable", False)

    assert len(calls) == 1
    assert "insert into app_private.auction_sale_source_presence" in calls[0][0]
    assert "update public.auction_sales" not in calls[0][0]


def test_source_outage_never_establishes_absence_or_deletes_listing():
    from src.autonomous_runner import record_source_presence
    url = os.getenv('PIPELINE_TEST_DB_URL')
    if not url:
        pytest.skip('Requires disposable PostgreSQL')
    with _postgres_connect(url) as db:
        try:
            setup(db)
            create_source_presence(db)
            run_id = str(db.execute("insert into auction_runs(source,status) values ('licitor','succeeded') returning id").fetchone()[0])
            db.execute("insert into auction_sales(source_url,source_name) values ('kept','licitor')")
            record_source_presence(db,run_id,'licitor','unavailable',False)
            assert source_presence(db, 'kept') == ('unavailable', None, 0)
            record_source_presence(db,run_id,'licitor','available',True)
            assert source_presence(db, 'kept') == ('available', 'absent', 1)
            assert db.execute("select status from auction_sales where source_url='kept'").fetchone()[0] == 'upcoming'
            record_source_presence(db,run_id,'licitor','unavailable',False)
            assert source_presence(db, 'kept') == ('unavailable', 'absent', 1)
            assert db.execute("select raw_payload from auction_sales where source_url='kept'").fetchone()[0] == {}
        finally:
            db.rollback()


def test_freshness_counts_merged_aliases_but_not_another_sources_checks():
    from psycopg.types.json import Jsonb
    url = os.getenv('PIPELINE_TEST_DB_URL')
    if not url:
        pytest.skip('Requires disposable PostgreSQL')
    with _postgres_connect(url) as db:
        try:
            setup(db)
            db.execute(migration('20260912155824_pipeline_source_specific_freshness.sql'))
            db.execute(migration('20260912183031_pipeline_freshness_single_scan.sql'))
            db.execute("""insert into auction_sales(source_url,source_name,sale_date,observations,raw_payload)
                values ('canonical','avoventes','2026-09-15T12:00:00Z',%s,%s)""",
                (Jsonb([{'source_name':'licitor','source_url':'licitor-alias'}]),
                 Jsonb({'source_checks':{'canonical':{'checked_at':'2026-09-12T11:55:00Z'},
                       'licitor-alias':{'checked_at':'2026-09-11T12:00:00Z'}}})))
            assert db.execute("select * from auction_source_freshness('licitor','2026-09-12T12:00:00Z')").fetchone() == (1,0)
            assert db.execute("select * from auction_source_freshness('avoventes','2026-09-12T12:00:00Z')").fetchone() == (1,1)
            db.execute("""insert into auction_sales(source_url,source_name,sale_date,raw_payload)
                values ('licitor-direct','licitor','2026-10-01T12:00:00Z',%s)""",
                (Jsonb({'source_checks':{'licitor-direct':{'checked_at':'2026-09-12T08:00:00Z'},
                      'wrong-source':{'checked_at':'not-a-date'}}}),))
            assert db.execute("select * from auction_source_freshness('licitor','2026-09-12T12:00:00Z')").fetchone() == (2,1)
            run_id = str(db.execute("insert into auction_runs(source,status) values ('licitor','failed') returning id").fetchone()[0])
            from src.autonomous_runner import record_source_presence
            create_source_presence(db)
            record_source_presence(db,run_id,'licitor','unavailable',False)
            assert source_presence(db, 'canonical') == ('unavailable', None, 0)
        finally:
            db.rollback()


def test_unknown_listing_keeps_enrichment_but_expired_and_quarantined_do_not():
    url = os.getenv('PIPELINE_TEST_DB_URL')
    if not url:
        pytest.skip('Requires disposable PostgreSQL')
    with _postgres_connect(url) as db:
        try:
            setup(db)
            db.execute("insert into auction_sales(source_url,status,sale_date) values ('unknown','unknown',null),('expired','unknown',now()-interval '3 days'),('quarantined','quarantined',null)")
            db.execute("insert into auction_enrichment_jobs(source_url,job_type,input_hash) values ('unknown','pdf','v1'),('expired','pdf','v1'),('quarantined','pdf','v1')")
            assert db.execute('select source_url from claim_auction_enrichment_jobs(10)').fetchall() == []
            db.execute(migration('20260912194309_enrich_unknown_active_listings.sql'))
            assert db.execute('select source_url from claim_auction_enrichment_jobs(10)').fetchall() == [('unknown',)]
            assert db.execute("select count(*) from auction_enrichment_jobs where status='cancelled'").fetchone()[0] == 2
        finally:
            db.rollback()

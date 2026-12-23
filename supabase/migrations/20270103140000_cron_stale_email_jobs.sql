begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 20270103140000 : trois tâches quotidiennes d'email entrent dans la liste attendue de cron.stale :
-- trial-end-email, onboarding-email et replies-review-digest.
--
-- POURQUOI. Elles n'avaient que leur journal d'exécution (public.operational_job_runs). Un passage que Vercel ne
-- lance plus, ou qui échoue chaque jour (Resend refusé, file illisible), restait silencieux.
--
-- CE QUI CHANGE. app_private.evaluate_operational_health : redéfinition complète, le corps de 20261229100000
-- recopié tel quel, avec trois entrées ajoutées à la liste attendue, à 27 heures, le seuil des tâches quotidiennes
-- de Vercel. La liste compte dix-huit tâches ; aucune entrée existante n'est retirée, aucun seuil ne change.
--
-- TÂCHE VOLONTAIREMENT ARRÊTÉE. Avec TRIAL_END_EMAIL_MODE, ONBOARDING_EMAIL_MODE ou REPLIES_REVIEW_DIGEST_MODE à off
-- (le défaut), la route passe chaque jour, ne lit ni n'envoie rien, et runMonitoredJob enregistre un succès : aucune
-- alerte, comme pour sale-results et weekly-digest. La supervision ne porte alors que sur le déclenchement.
--
-- Rattrapage : trial-end-email (14:30 UTC) et onboarding-email (15:30) ont un second passage le même jour ;
-- replies-review-digest n'en a pas, donc un passage manqué ouvre l'alerte environ trois heures après l'heure prévue,
-- jusqu'au passage suivant ou à un appel de la route.
--
-- Nombre de notifications (20261216100000) : l'ensemble notifié de cron.stale ne dépasse pas les dix-huit tâches
-- attendues, donc au plus dix-sept « Incident aggravé » entre deux remplacements de cet ensemble.
--
-- Garde, avant toute écriture, par le md5 de pg_proc.prosrc : le corps en place doit être celui de 20261229100000 ou
-- celui de cette migration (seconde application). Sinon la migration refuse au lieu d'écraser une modification faite
-- hors migration.
--
-- ORDRE DE MISE EN PRODUCTION. Les trois routes passent déjà chaque jour : aucun code n'est à déployer avant. Dès
-- l'application, l'alerte cron.stale s'ouvre en CRITIQUE si le dernier succès de l'une d'elles a plus de 27 heures.
-- Avant d'appliquer, lire ces derniers succès :
--   select job_name, max(finished_at) from public.operational_job_runs
--    where job_name in ('trial-end-email', 'onboarding-email', 'replies-review-digest') and status = 'success'
--    group by job_name;
-- Une tâche absente du résultat ou trop ancienne : appeler sa route une fois avec Authorization: Bearer $CRON_SECRET
-- (docs/operations/planification.md, « Ajouter une tâche supervisée »).
--
-- Verrous : remplacement d'une fonction, aucune table verrouillée. Possible pendant un import.
--
-- Retour arrière : une nouvelle migration qui recrée le corps de 20261229100000, gardée par le md5 de celle-ci.

do $guard$
declare
  found_md5 text;
begin
  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid = 'app_private.evaluate_operational_health(timestamptz)'::regprocedure;
  -- (point de départ : 20261229100000 ; cette migration déjà appliquée)
  if found_md5 is distinct from '8ffa8f70215c31010ac70302da87c77b'
    and found_md5 is distinct from 'e88cb580945d149a5af091c86f264734' then
    raise exception using
      errcode = '55000',
      message = format(
        'Unexpected body for app_private.evaluate_operational_health(timestamptz) (md5 %s); migration refused.',
        found_md5
      );
  end if;
end;
$guard$;

-- Corps de 20261229100000 recopié tel quel ; trois entrées ajoutées à la liste attendue.
CREATE OR REPLACE FUNCTION app_private.evaluate_operational_health(p_now timestamp with time zone DEFAULT statement_timestamp())
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  stale_cron_jobs text[] := '{}'::text[];
  webhook_failure_count integer;
  webhook_stuck_count integer;
  import_failure_count integer;
  import_stuck_count integer;
  import_backlog_count integer;
  import_stale_backlog_count integer;
  oldest_import_age_seconds integer;
  refresh_backlog_count integer;
  oldest_refresh_age_seconds integer;
  dvf_batch_count bigint;
  dvf_transaction_count bigint;
  dvf_failed_since_last_success integer;
  dvf_stuck_count integer;
  dvf_last_completed_at timestamptz;
  retention_overdue_count integer;
  retention_oldest_overdue timestamptz;
  retention_passes_counted integer;
  retention_passes_remaining integer;
  invalidation_count integer;
  invalidation_oldest timestamptz;
  late_delivery_count integer;
  late_delivery_oldest timestamptz;
  snapshot_refreshed_at timestamptz;
  open_alert_count integer;
begin
  with expected(job_name, max_age) as (
    values
      ('operational-health', interval '65 minutes'),
      ('smart-alerts', interval '27 hours'),
      ('alert-notifications', interval '27 hours'),
      ('sale-change-monitor', interval '27 hours'),
      ('data-retention', interval '8 days'),
      ('sale-retention', interval '35 minutes'),
      ('information-agent-inbound', interval '25 minutes'),
      ('listing-completeness', interval '3 hours'), ('sale-pepites', interval '3 hours'), ('sale-flood-risk', interval '5 hours'),
      ('billing-reconciliation', interval '27 hours'),
      ('trial-end-email', interval '27 hours'), ('onboarding-email', interval '27 hours'),
      ('replies-review-digest', interval '27 hours'),
      ('sale-reminders', interval '27 hours'), ('sale-results', interval '27 hours'), ('weekly-digest', interval '8 days'), ('fact-registry-check', interval '27 hours')
  )
  select coalesce(array_agg(expected.job_name order by expected.job_name), '{}'::text[])
  into stale_cron_jobs
  from expected
  where not exists (
    select 1
    from public.operational_job_runs run
    where run.job_name = expected.job_name
      and (
        (
          run.status = 'success'
          and run.finished_at >= p_now - expected.max_age
        )
        or (
          expected.job_name = 'operational-health'
          and run.status = 'running'
          and run.started_at >= p_now - interval '10 minutes'
        )
      )
  );

  select count(*)::integer into webhook_failure_count
  from public.stripe_webhook_events
  where processing_status = 'failed'
    and updated_at >= p_now - interval '1 hour';

  select count(*)::integer into webhook_stuck_count
  from public.stripe_webhook_events
  where processing_status = 'processing'
    and updated_at < p_now - interval '15 minutes';

  select count(*)::integer into import_failure_count
  from public.auction_runs
  where status = 'failed'
    and coalesce(finished_at, updated_at, created_at) >= p_now - interval '1 hour';

  select count(*)::integer into import_stuck_count
  from public.auction_runs
  where status = 'running'
    and started_at < p_now - interval '3 hours';

  select
    count(*)::integer,
    coalesce(max(extract(epoch from (p_now - created_at)))::integer, 0)
  into import_backlog_count, oldest_import_age_seconds
  from public.auction_runs
  where status = 'queued';

  -- Une collecte reste en file pendant sa pré-attente du verrou du catalogue (25 min au plus, 20261203100000) :
  -- seule une exécution en file depuis plus de 30 minutes accompagne un échec pour ouvrir l'alerte.
  select count(*)::integer into import_stale_backlog_count
  from public.auction_runs
  where status = 'queued'
    and created_at < p_now - interval '30 minutes';

  select
    count(*)::integer,
    coalesce(max(extract(epoch from (p_now - created_at)))::integer, 0)
  into refresh_backlog_count, oldest_refresh_age_seconds
  from public.data_refresh_requests
  where status in ('queued', 'running');

  select
    count(*)::bigint,
    max(completed_at) filter (where status = 'completed'),
    count(*) filter (
      where status = 'running' and created_at < p_now - interval '6 hours'
    )::integer
  into dvf_batch_count, dvf_last_completed_at, dvf_stuck_count
  from public.dvf_import_batches;

  select count(*)::integer
  into dvf_failed_since_last_success
  from public.dvf_import_batches
  where status = 'failed'
    and updated_at >= p_now - interval '24 hours'
    and (dvf_last_completed_at is null or updated_at > dvf_last_completed_at);

  select
    case
      when exists (select 1 from public.dvf_transactions limit 1)
        then greatest(coalesce(dvf_table.reltuples::bigint, 0), 1)
      else 0
    end
  into dvf_transaction_count
  from pg_catalog.pg_class dvf_table
  join pg_catalog.pg_namespace dvf_schema on dvf_schema.oid = dvf_table.relnamespace
  where dvf_schema.nspname = 'public'
    and dvf_table.relname = 'dvf_transactions';

  -- Ventes échues pas encore purgées (index partiel auction_sales_catalogue_expiry_deadline_idx).
  -- La lecture s'arrête à 1 001 lignes : le nombre exact n'importe pas au-delà.
  select count(*)::integer, min(overdue.deadline)
  into retention_overdue_count, retention_oldest_overdue
  from (
    select sale.catalogue_expiry_deadline as deadline
    from public.auction_sales sale
    where sale.catalogue_expiry_materialized
      and sale.catalogue_expiry_deadline is not null
      and sale.catalogue_expiry_deadline <= p_now
    order by sale.catalogue_expiry_deadline
    limit 1001
  ) overdue;

  -- Les six derniers passages de la purge (toutes les 5 minutes) : tous réussis, tous avec des ventes
  -- restantes (`remaining` du résultat de /api/cron/sale-retention).
  select
    count(*)::integer,
    count(*) filter (
      where passes.status = 'success'
        and case
          when pg_catalog.jsonb_typeof(passes.summary->'remaining') = 'number'
            then (passes.summary->>'remaining')::numeric
          else 0
        end > 0
    )::integer
  into retention_passes_counted, retention_passes_remaining
  from (
    select run.status, run.summary
    from public.operational_job_runs run
    where run.job_name = 'sale-retention'
    order by run.started_at desc
    limit 6
  ) passes;

  -- Boîte d'invalidation du cache public (app_private.catalogue_invalidations, index sur `at`).
  select count(*)::integer, min(pending.at)
  into invalidation_count, invalidation_oldest
  from (
    select box.at
    from app_private.catalogue_invalidations box
    order by box.at
    limit 1001
  ) pending;

  -- Notifications d'alerte prévues depuis plus de 26 h et toujours en file (index delivery_status,
  -- scheduled_for). Les envois sont quotidiens : un retard normal reste sous 24 h.
  select count(*)::integer, min(late.scheduled_for)
  into late_delivery_count, late_delivery_oldest
  from (
    select notification.scheduled_for
    from public.user_alert_notifications notification
    where notification.delivery_status = 'queued'
      and notification.scheduled_for < p_now - interval '26 hours'
    order by notification.scheduled_for
    limit 1001
  ) late;

  -- Cliché des lots des scénarios d'enchères (ligne unique ; absente = jamais rempli).
  select state.refreshed_at into snapshot_refreshed_at
  from app_private.auction_scenario_snapshot_state state;

  perform app_private.sync_operational_alert(
    'cron.stale',
    'cron',
    'critical',
    jsonb_build_object(
      'stale_job_count', cardinality(stale_cron_jobs),
      'stale_jobs', to_jsonb(stale_cron_jobs)
    ),
    cardinality(stale_cron_jobs) > 0,
    p_now,
    stale_cron_jobs
  );

  perform app_private.sync_operational_alert(
    'stripe.webhook.unhealthy',
    'webhook',
    'critical',
    jsonb_build_object(
      'failed_last_hour', webhook_failure_count,
      'stuck_processing', webhook_stuck_count
    ),
    webhook_failure_count > 0 or webhook_stuck_count > 0,
    p_now
  );

  -- Un échec isolé avec une file vide se rattrape seul (le lanceur relance la source au passage
  -- suivant) : seuil à 3 échecs dans l'heure, ou dès un échec quand une file attend.
  perform app_private.sync_operational_alert(
    'pipeline.import.unhealthy',
    'import',
    case
      when import_stuck_count > 0 or oldest_import_age_seconds > 7200 then 'critical'
      else 'warning'
    end,
    jsonb_build_object(
      'failed_last_hour', import_failure_count,
      'stuck_running', import_stuck_count,
      'queued', import_backlog_count,
      'queued_over_30_minutes', import_stale_backlog_count,
      'oldest_queued_age_seconds', oldest_import_age_seconds,
      'failure_threshold', 3,
      'maximum_queued_age_seconds', 5400
    ),
    -- Âge de file : 5 400 s, soit 2 x la cadence de 30 min + un passage de ~29 min (20261201100000).
    import_failure_count >= 3
      or (import_failure_count > 0 and import_stale_backlog_count > 0)
      or import_stuck_count > 0
      or oldest_import_age_seconds > 5400,
    p_now
  );

  perform app_private.sync_operational_alert(
    'refresh_queue.stale',
    'refresh_queue',
    case when oldest_refresh_age_seconds > 7200 then 'critical' else 'warning' end,
    jsonb_build_object(
      'backlog', refresh_backlog_count,
      'oldest_age_seconds', oldest_refresh_age_seconds
    ),
    oldest_refresh_age_seconds > 1800,
    p_now
  );

  perform app_private.sync_operational_alert(
    'dvf.freshness',
    'dvf',
    case
      when dvf_transaction_count = 0
        or dvf_failed_since_last_success > 0
        or dvf_stuck_count > 0 then 'critical'
      else 'warning'
    end,
    jsonb_build_object(
      'transaction_count', dvf_transaction_count,
      'batch_count', dvf_batch_count,
      'last_completed_at', dvf_last_completed_at,
      'failed_since_last_success', dvf_failed_since_last_success,
      'stuck_running', dvf_stuck_count,
      'maximum_age_days', 220
    ),
    dvf_transaction_count = 0
      or dvf_last_completed_at is null
      or dvf_last_completed_at < p_now - interval '220 days'
      or dvf_failed_since_last_success > 0
      or dvf_stuck_count > 0,
    p_now
  );

  perform app_private.sync_operational_alert(
    'retention.sale.overdue',
    'cron',
    'critical',
    jsonb_build_object(
      'overdue_count', retention_overdue_count,
      'oldest_overdue_at', retention_oldest_overdue,
      'oldest_overdue_age_minutes',
        case
          when retention_oldest_overdue is null then null
          else (extract(epoch from (p_now - retention_oldest_overdue)) / 60)::integer
        end,
      'passes_checked', retention_passes_counted,
      'passes_with_remaining', retention_passes_remaining,
      'maximum_age_hours', 2,
      'passes_threshold', 6
    ),
    (
      retention_oldest_overdue is not null
      and retention_oldest_overdue < p_now - interval '2 hours'
    )
      or (retention_passes_counted = 6 and retention_passes_remaining = 6),
    p_now
  );

  perform app_private.sync_operational_alert(
    'catalogue.invalidation.backlog',
    'import',
    'warning',
    jsonb_build_object(
      'pending_count', invalidation_count,
      'oldest_at', invalidation_oldest,
      'oldest_age_minutes',
        case
          when invalidation_oldest is null then null
          else (extract(epoch from (p_now - invalidation_oldest)) / 60)::integer
        end,
      'maximum_age_hours', 2,
      'maximum_count', 1000
    ),
    (invalidation_oldest is not null and invalidation_oldest < p_now - interval '2 hours')
      or invalidation_count > 1000,
    p_now
  );

  perform app_private.sync_operational_alert(
    'alerts.delivery.late',
    'cron',
    'warning',
    jsonb_build_object(
      'late_count', late_delivery_count,
      'oldest_scheduled_for', late_delivery_oldest,
      'maximum_delay_hours', 26
    ),
    late_delivery_count > 0,
    p_now
  );

  perform app_private.sync_operational_alert(
    'auction_scenarios.snapshot.stale',
    'cron',
    'warning',
    jsonb_build_object(
      'refreshed_at', snapshot_refreshed_at,
      'age_hours',
        case
          when snapshot_refreshed_at is null then null
          else (extract(epoch from (p_now - snapshot_refreshed_at)) / 3600)::integer
        end,
      'maximum_age_days', 3
    ),
    snapshot_refreshed_at is null or snapshot_refreshed_at < p_now - interval '3 days',
    p_now
  );

  perform app_private.evaluate_flood_pepite_reference_health(p_now);
  perform app_private.evaluate_catalogue_duplicates_health(p_now);
  perform app_private.evaluate_catalogue_quality_health(p_now);

  select count(*)::integer into open_alert_count
  from public.operational_alerts
  where status = 'open';

  return jsonb_build_object(
    'ok', open_alert_count = 0,
    'open_alerts', open_alert_count,
    'stale_crons', cardinality(stale_cron_jobs),
    'stale_cron_jobs', to_jsonb(stale_cron_jobs),
    'webhook_failures', webhook_failure_count,
    'webhook_stuck', webhook_stuck_count,
    'import_failures', import_failure_count,
    'import_stuck', import_stuck_count,
    'import_backlog', import_backlog_count,
    'oldest_import_age_seconds', oldest_import_age_seconds,
    'refresh_backlog', refresh_backlog_count,
    'oldest_refresh_age_seconds', oldest_refresh_age_seconds,
    'dvf_transactions', dvf_transaction_count,
    'dvf_batches', dvf_batch_count,
    'dvf_last_completed_at', dvf_last_completed_at,
    'dvf_failed_since_last_success', dvf_failed_since_last_success,
    'dvf_stuck', dvf_stuck_count,
    'retention_overdue', retention_overdue_count,
    'catalogue_invalidations', invalidation_count,
    'late_alert_deliveries', late_delivery_count,
    'auction_scenario_snapshot_refreshed_at', snapshot_refreshed_at
  );
end;
$function$;

revoke all on function app_private.evaluate_operational_health(timestamptz) from public, anon, authenticated;
grant execute on function app_private.evaluate_operational_health(timestamptz) to service_role;

notify pgrst, 'reload schema';

commit;

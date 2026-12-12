begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 20261216100000 : une nouvelle tâche en retard dans un incident cron.stale déjà ouvert est notifiée
-- (audit général, point 31).
--
-- POURQUOI. app_private.sync_operational_alert (20261009184000) ne renotifie un incident ouvert qu'au changement de
-- gravité ou par le rappel de 24 heures. cron.stale est une seule alerte pour toutes les tâches attendues : si A est
-- en retard à 08:00 (« Incident ouvert ») puis B à 10:00, details est mis à jour sans aucun envoi, et le rappel du
-- lendemain (« updated ») ne fait pas échouer le workflow GitHub. Même silence quand A est réparée et que B prend le
-- relais pendant les deux heures d'hystérésis.
--
-- CE QUI CHANGE.
-- 1. public.operational_alerts.notification_members (text[], nul par défaut) : l'ensemble des membres (ici, les
--    tâches en retard) que porte la dernière notification ; nul pour une alerte qui ne suit pas d'ensemble.
-- 2. notification_event accepte 'escalated' (« Incident aggravé ») ; le workflow GitHub échoue sur cet événement
--    comme sur 'opened'. La contrainte, créée en ligne par 20260727185139, porte le nom que PostgreSQL lui a donné
--    (operational_alerts_notification_event_check) ; la garde ci-dessous le vérifie dans pg_catalog.pg_constraint.
-- 3. app_private.sync_operational_alert prend un 7e argument facultatif, p_members text[]. Quand il est fourni et
--    qu'un incident ouvert, dont la dernière notification est remise, voit apparaître un membre absent de
--    l'ensemble notifié, une notification 'escalated' part. L'ensemble notifié est l'UNION de tout ce qui a été
--    notifié depuis son dernier remplacement : un membre déjà notifié qui disparaît puis revient ne renotifie pas,
--    deux tâches qui alternent non plus, et un sous-ensemble ne renotifie pas. Il n'est remplacé par l'ensemble du
--    moment qu'à la réouverture d'un incident résolu, au rappel de 24 heures (inchangé) et au changement de gravité.
--    Tant qu'une notification attend son envoi ('pending', 'failed'), il s'étend à l'ensemble du moment : le message
--    lit details au moment de l'envoi. Une ligne qui n'a pas encore d'ensemble (alerte ouverte avant cette
--    migration) le reçoit au passage suivant, sans notifier. Les NULL de p_members sont ignorés. Sans p_members,
--    rien ne change : tous les autres appelants gardent leurs six arguments. L'ancienne signature à six arguments
--    est supprimée pour qu'un appel à six arguments ne soit pas ambigu.
--
--    Envoi en cours ('processing') : l'ensemble ne bouge pas, car le message part avec le details lu à la
--    réclamation. Un membre apparu pendant l'envoi est notifié ('escalated') au passage qui suit la remise. Si le
--    bail de la réclamation expire (10 minutes sans fin d'envoi), le nouvel essai relit details, qui contient déjà ce
--    membre : il est alors annoncé deux fois. Doublon accepté plutôt qu'un oubli dans le cas normal.
-- 4. app_private.evaluate_operational_health passe stale_cron_jobs (déjà trié) à l'appel cron.stale. Redéfinition
--    complète : le corps de 20261203100000 recopié tel quel, seul l'appel cron.stale change (les quatorze tâches
--    attendues et leurs seuils sont inchangés). Pas de remplacement de fragment par pg_get_functiondef : depuis le
--    lot R2b, une migration n'exécute pas de SQL dynamique (scripts/check-security-invariants-fact-registry.mjs).
--
-- Gardes, avant toute écriture (méthode de 20261203100000), par le md5 de pg_proc.prosrc vérifié en rejouant les
-- migrations sur une base jetable : le corps en place d'evaluate_operational_health doit être celui de
-- 20261203100000 ou celui de cette migration (seconde application) ; app_private.sync_operational_alert ne doit avoir
-- qu'une entrée, la version à six arguments de 20261009184000 ou celle à sept arguments de cette migration ;
-- notification_event doit porter une seule contrainte, au nom attendu. Sinon la migration refuse au lieu d'écraser
-- une modification faite hors migration.
--
-- Nombre de notifications : chaque 'escalated' ajoute au moins une tâche à l'ensemble notifié, qui ne décroît
-- qu'à un remplacement et ne dépasse pas les quatorze tâches attendues ; il en a au moins une au remplacement. Donc
-- au plus treize 'escalated' entre deux remplacements (rappel de 24 heures, réouverture, changement de gravité).
--
-- Aucune ligne n'est modifiée : la colonne est ajoutée vide, la contrainte est élargie.
--
-- ORDRE DE MISE EN PRODUCTION : le code (src/lib/operational-alerts.ts, qui connaît 'escalated') et le workflow
-- .github/workflows/operational-alert.yml sont sur main AVANT cette migration. Le code ne lit pas
-- notification_members ; il fonctionne avec ou sans la migration.
--
-- Verrous : ACCESS EXCLUSIVE bref sur public.operational_alerts (colonne sans valeur par défaut, contrainte sur une
-- petite table) ; si un passage d'operational-health le tient, lock_timeout fait échouer la migration sans effet.
--
-- Retour arrière : recréer le corps d'evaluate_operational_health de 20261203100000, supprimer la fonction à sept
-- arguments et recréer celle à six de 20261009184000, puis remettre la contrainte à ('opened', 'updated',
-- 'resolved'). Une ligne remise garde notification_event = 'escalated' jusqu'à son événement suivant : remettre
-- l'ancienne contrainte demande donc d'abord une réparation de données (supabase/repairs/), pas une migration. La
-- colonne peut rester. Le retour arrière supabase/maintenance/20261203100000_restore_pipeline_scheduler_before_lanes.sql
-- refuse désormais de s'appliquer (md5 d'evaluate_operational_health différent) : défaire d'abord celle-ci.

do $guard$
declare
  found_md5 text;
  constraint_names text[];
  sync_count integer;
  sync_expected integer;
begin
  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid = 'app_private.evaluate_operational_health(timestamptz)'::regprocedure;
  -- (point de départ : 20261203100000 ; cette migration déjà appliquée)
  if found_md5 is distinct from 'fe8e2c373948e17727c15898b6fbaca3'
    and found_md5 is distinct from '044eb5ff401d4a9904c1ab2994f8eaf9' then
    raise exception using
      errcode = '55000',
      message = format(
        'Unexpected body for app_private.evaluate_operational_health(timestamptz) (md5 %s); migration refused.',
        found_md5
      );
  end if;

  -- app_private.sync_operational_alert : une seule entrée, celle de 20261009184000 (six arguments) ou celle de cette
  -- migration (sept arguments, seconde application).
  select
    count(*)::integer,
    count(*) filter (
      where (
        procedure_row.oid = to_regprocedure(
          'app_private.sync_operational_alert(text,text,text,jsonb,boolean,timestamptz)'
        )
        and md5(procedure_row.prosrc) = 'feb08ce652a67b625f889f6b571208df'
      ) or (
        procedure_row.oid = to_regprocedure(
          'app_private.sync_operational_alert(text,text,text,jsonb,boolean,timestamptz,text[])'
        )
        and md5(procedure_row.prosrc) = '811891eaa2158bfd17ed028d52ef0df6'
      )
    )::integer
    into sync_count, sync_expected
    from pg_catalog.pg_proc procedure_row
    join pg_catalog.pg_namespace schema_row on schema_row.oid = procedure_row.pronamespace
   where schema_row.nspname = 'app_private'
     and procedure_row.proname = 'sync_operational_alert';
  if sync_count <> 1 or sync_expected <> 1 then
    raise exception using
      errcode = '55000',
      message = format(
        'Unexpected app_private.sync_operational_alert definitions (%s found, %s expected); migration refused.',
        sync_count,
        sync_expected
      );
  end if;

  select coalesce(array_agg(con.conname::text order by con.conname), '{}'::text[])
    into constraint_names
    from pg_catalog.pg_constraint con
   where con.conrelid = 'public.operational_alerts'::regclass
     and con.contype = 'c'
     and con.conkey = array[(
       select att.attnum
         from pg_catalog.pg_attribute att
        where att.attrelid = 'public.operational_alerts'::regclass
          and att.attname = 'notification_event'
     )]::smallint[];
  if constraint_names is distinct from array['operational_alerts_notification_event_check'] then
    raise exception using
      errcode = '55000',
      message = format(
        'Expected the single check constraint operational_alerts_notification_event_check on notification_event, found {%s}; migration refused.',
        array_to_string(constraint_names, ', ')
      );
  end if;
end;
$guard$;

alter table public.operational_alerts
  add column if not exists notification_members text[];

comment on column public.operational_alerts.notification_members is
  'Members (e.g. stale jobs of cron.stale) notified since the incident (re)opened or since the last 24-hour reminder or severity change; null when the alert tracks no set. A member outside this set queues an escalated notification.';

alter table public.operational_alerts
  drop constraint operational_alerts_notification_event_check,
  add constraint operational_alerts_notification_event_check check (
    notification_event in ('opened', 'updated', 'escalated', 'resolved')
  );

drop function if exists app_private.sync_operational_alert(
  text, text, text, jsonb, boolean, timestamptz
);

create or replace function app_private.sync_operational_alert(
  p_alert_key text,
  p_category text,
  p_severity text,
  p_details jsonb,
  p_active boolean,
  p_now timestamptz default statement_timestamp(),
  p_members text[] default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  current_alert public.operational_alerts%rowtype;
  grown boolean;
  should_notify boolean;
  next_event text;
begin
  -- Un NULL dans l'ensemble ne serait jamais contenu dans l'ensemble notifié : il renotifierait à chaque passage.
  p_members := array_remove(p_members, null);

  select * into current_alert
  from public.operational_alerts
  where alert_key = p_alert_key
  for update;

  if p_active then
    if not found then
      insert into public.operational_alerts (
        alert_key,
        category,
        severity,
        status,
        details,
        first_seen_at,
        last_seen_at,
        notification_event,
        notification_status,
        notification_next_attempt_at,
        notification_members
      ) values (
        p_alert_key,
        p_category,
        p_severity,
        'open',
        coalesce(p_details, '{}'::jsonb),
        p_now,
        p_now,
        'opened',
        'pending',
        p_now,
        p_members
      );
      return;
    end if;

    -- Aggravation : un membre absent de l'ensemble notifié, la dernière notification étant remise. Ensemble nul
    -- (ligne antérieure à 20261216100000) : il est initialisé plus bas, sans notifier.
    grown := p_members is not null
      and current_alert.status = 'open'
      and current_alert.notification_status = 'delivered'
      and current_alert.notification_members is not null
      and not (p_members <@ current_alert.notification_members);

    -- Notify on (re)opening, on a severity change, on an aggravation, and as a 24-hour reminder
    -- while the incident stays open and the previous notice was delivered.
    should_notify := current_alert.status = 'resolved'
      or current_alert.severity is distinct from p_severity
      or (
        current_alert.notification_status = 'delivered'
        and coalesce(current_alert.notified_at, '-infinity'::timestamptz) <= p_now - interval '24 hours'
      )
      or grown;
    next_event := case
      when current_alert.status = 'resolved' then 'opened'
      when grown then 'escalated'
      else 'updated'
    end;

    update public.operational_alerts
    set
      category = p_category,
      severity = p_severity,
      status = 'open',
      details = coalesce(p_details, '{}'::jsonb),
      occurrence_count = occurrence_count + 1,
      last_seen_at = p_now,
      resolved_at = null,
      inactive_since = null,
      reopened_at = case when current_alert.status = 'resolved' then p_now else reopened_at end,
      notification_event = case when should_notify then next_event else notification_event end,
      notification_status = case when should_notify then 'pending' else notification_status end,
      notification_version = case
        when should_notify then notification_version + 1
        else notification_version
      end,
      notification_attempt_count = case when should_notify then 0 else notification_attempt_count end,
      notification_next_attempt_at = case
        when should_notify then p_now
        else notification_next_attempt_at
      end,
      notification_claimed_at = case when should_notify then null else notification_claimed_at end,
      notification_error = case when should_notify then null else notification_error end,
      -- Ensemble notifié : remplacé par l'ensemble du moment à la réouverture, à l'initialisation, au rappel de
      -- 24 heures et au changement de gravité ; sinon l'union de tout ce qui a été notifié depuis, étendue à
      -- l'aggravation et tant qu'une notification attend son envoi ('pending', 'failed' : details est lu à
      -- l'envoi). Pendant un envoi en cours ('processing'), l'ensemble ne bouge pas : le message part avec le
      -- details lu à la réclamation.
      notification_members = case
        when p_members is null then notification_members
        when current_alert.status = 'resolved' or current_alert.notification_members is null then p_members
        when should_notify and not grown then p_members
        when grown or current_alert.notification_status in ('pending', 'failed') then (
          select coalesce(array_agg(distinct member order by member), '{}'::text[])
          from unnest(current_alert.notification_members || p_members) as member
        )
        else notification_members
      end
    where alert_key = p_alert_key;
    return;
  end if;

  if found and current_alert.status = 'open' then
    if current_alert.inactive_since is null then
      update public.operational_alerts
      set inactive_since = p_now
      where alert_key = p_alert_key;
    elsif current_alert.inactive_since <= p_now - interval '2 hours' then
      update public.operational_alerts
      set
        status = 'resolved',
        last_seen_at = p_now,
        resolved_at = p_now,
        inactive_since = null,
        notification_event = 'resolved',
        notification_status = 'pending',
        notification_version = notification_version + 1,
        notification_attempt_count = 0,
        notification_next_attempt_at = p_now,
        notification_claimed_at = null,
        notification_error = null
      where alert_key = p_alert_key;
    end if;
  end if;
end;
$function$;

revoke all on function app_private.sync_operational_alert(
  text, text, text, jsonb, boolean, timestamptz, text[]
) from public, anon, authenticated, service_role;

comment on function app_private.sync_operational_alert(
  text, text, text, jsonb, boolean, timestamptz, text[]
) is 'Synchronizes operational incidents: notifies on opening, severity change, a new member outside the notified set (escalated, when p_members is given), a 24-hour reminder and resolution, which only happens after two clear hours.';

-- Corps de 20261203100000 recopié tel quel ; seul l'appel cron.stale prend un 7e argument, stale_cron_jobs.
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

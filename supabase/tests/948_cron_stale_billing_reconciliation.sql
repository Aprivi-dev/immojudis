-- 20261229100000 : le rapprochement Stripe quotidien (billing-reconciliation) est une tâche attendue de cron.stale.
--   * seuil des tâches quotidiennes de Vercel : 27 heures ;
--   * une tâche en retard est nommée dans stale_cron_jobs et devient membre de l'alerte cron.stale, y compris
--     quand l'alerte est déjà ouverte pour une autre tâche (« Incident aggravé ») ;
--   * un passage frais la retire ; aucune des quatorze tâches précédentes n'a quitté la liste.
begin;

select plan(10);

delete from public.operational_alerts;
delete from public.operational_job_runs;

create temporary table pgtap_948_context (p_now timestamptz not null) on commit drop;
insert into pgtap_948_context values ('2026-12-29T10:00:00Z');

-- Une exécution réussie de chaque tâche attendue, terminée une minute avant p_at, sauf celles de `skipped`.
create function pg_temp.fresh_runs(p_at timestamptz, skipped text[] default '{}') returns void
language sql as $$
  delete from public.operational_job_runs;
  insert into public.operational_job_runs (job_name, status, started_at, finished_at)
  select job_name, 'success', p_at - interval '2 minutes', p_at - interval '1 minute'
  from unnest(array[
    'operational-health', 'smart-alerts', 'alert-notifications', 'sale-change-monitor',
    'data-retention', 'sale-retention', 'information-agent-inbound', 'listing-completeness',
    'sale-pepites', 'sale-flood-risk', 'sale-reminders', 'sale-results', 'weekly-digest',
    'fact-registry-check', 'billing-reconciliation'
  ]) as job_name
  where not (job_name = any (skipped));
$$;

-- Un succès de billing-reconciliation terminé il y a p_age, à la place de sa dernière exécution.
create function pg_temp.reconciliation_success_ago(p_at timestamptz, p_age interval) returns void
language sql as $$
  delete from public.operational_job_runs where job_name = 'billing-reconciliation';
  insert into public.operational_job_runs (job_name, status, started_at, finished_at)
  values ('billing-reconciliation', 'success', p_at - p_age - interval '1 minute', p_at - p_age);
$$;

create function pg_temp.stale(p_at timestamptz) returns jsonb
language sql as $$
  select public.evaluate_operational_health(p_at) -> 'stale_cron_jobs';
$$;

-- La liste -----------------------------------------------------------------------------------------------------

select is(
  (
    select md5(prosrc)
    from pg_proc
    where oid = 'app_private.evaluate_operational_health(timestamptz)'::regprocedure
  ),
  '8ffa8f70215c31010ac70302da87c77b',
  'le corps est celui que la garde de la migration reconnaît à une seconde application'
);

select is(
  (
    select count(*)::integer
    from regexp_matches(
      pg_get_functiondef('app_private.evaluate_operational_health(timestamptz)'::regprocedure),
      '\(''billing-reconciliation'', interval ''27 hours''\)',
      'g'
    )
  ),
  1,
  'billing-reconciliation est attendue une fois, avec le seuil de 27 heures des tâches quotidiennes'
);

select ok(
  (
    select bool_and(position('(''' || job_name || ''', interval ''' in pg_get_functiondef(
      'app_private.evaluate_operational_health(timestamptz)'::regprocedure
    )) > 0)
    from unnest(array[
      'operational-health', 'smart-alerts', 'alert-notifications', 'sale-change-monitor',
      'data-retention', 'sale-retention', 'information-agent-inbound', 'listing-completeness',
      'sale-pepites', 'sale-flood-risk', 'sale-reminders', 'sale-results', 'weekly-digest',
      'fact-registry-check'
    ]) as job_name
  ),
  'aucune des quatorze tâches précédentes n''a quitté la liste'
);

-- Le seuil -----------------------------------------------------------------------------------------------------

select pg_temp.fresh_runs((select p_now from pgtap_948_context));
select pg_temp.reconciliation_success_ago((select p_now from pgtap_948_context), interval '26 hours 59 minutes');
select is(
  pg_temp.stale((select p_now from pgtap_948_context)),
  '[]'::jsonb,
  'un succès du rapprochement il y a 26 h 59 n''est pas périmé'
);

select pg_temp.reconciliation_success_ago((select p_now from pgtap_948_context), interval '27 hours 1 minute');
select is(
  pg_temp.stale((select p_now from pgtap_948_context)),
  '["billing-reconciliation"]'::jsonb,
  'un succès du rapprochement il y a 27 h 01 est périmé et nommé'
);

select ok(
  (
    select status = 'open' and severity = 'critical'
      and details->'stale_jobs' = '["billing-reconciliation"]'::jsonb
      and notification_members = array['billing-reconciliation']
    from public.operational_alerts
    where alert_key = 'cron.stale'
  ),
  'cron.stale s''ouvre en critique, nomme le rapprochement et en fait un membre de l''alerte'
);

-- Un passage frais retire la tâche -----------------------------------------------------------------------------

select pg_temp.fresh_runs((select p_now from pgtap_948_context) + interval '30 minutes');
select is(
  pg_temp.stale((select p_now from pgtap_948_context) + interval '30 minutes'),
  '[]'::jsonb,
  'après un passage frais du rapprochement, aucune tâche n''est périmée'
);

select ok(
  (
    select status = 'open' and inactive_since is not null
    from public.operational_alerts
    where alert_key = 'cron.stale'
  ),
  'l''alerte devient inactive et se fermera deux heures plus tard'
);

-- Retard pendant une alerte déjà ouverte et notifiée pour une autre tâche : « Incident aggravé » -------------

delete from public.operational_alerts;
select pg_temp.fresh_runs((select p_now from pgtap_948_context), array['sale-change-monitor']);
select pg_temp.stale((select p_now from pgtap_948_context));
update public.operational_alerts
set notification_status = 'delivered', notified_at = (select p_now from pgtap_948_context)
where alert_key = 'cron.stale';

select pg_temp.fresh_runs(
  (select p_now from pgtap_948_context) + interval '30 minutes',
  array['sale-change-monitor', 'billing-reconciliation']
);
select pg_temp.stale((select p_now from pgtap_948_context) + interval '30 minutes');

select is(
  (
    select notification_event || ':' || notification_status
    from public.operational_alerts
    where alert_key = 'cron.stale'
  ),
  'escalated:pending',
  'le rapprochement en retard dans une alerte déjà notifiée envoie « Incident aggravé »'
);

select is(
  (select notification_members from public.operational_alerts where alert_key = 'cron.stale'),
  array['billing-reconciliation', 'sale-change-monitor'],
  'il rejoint l''ensemble notifié de l''alerte'
);

select * from finish();
rollback;

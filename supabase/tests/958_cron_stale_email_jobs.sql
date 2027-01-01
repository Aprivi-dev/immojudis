-- 20270103140000 : trial-end-email, onboarding-email et replies-review-digest sont des tâches attendues de cron.stale.
--   * seuil des tâches quotidiennes de Vercel : 27 heures ;
--   * une tâche en retard est nommée et devient membre de l'alerte cron.stale ;
--   * un passage à vide (interrupteur à off), enregistré comme un succès, n'ouvre rien ; un échec ne compte pas.
begin;

select plan(8);

delete from public.operational_alerts;
delete from public.operational_job_runs;

create temporary table pgtap_958_jobs (job_name text primary key) on commit drop;
insert into pgtap_958_jobs values ('trial-end-email'), ('onboarding-email'), ('replies-review-digest');

-- Les vingt tâches attendues, toutes réussies une minute avant p_at ; les trois nouvelles comme un passage à off.
create function pg_temp.fresh_runs(p_at timestamptz) returns void
language sql as $$
  delete from public.operational_job_runs;
  insert into public.operational_job_runs (job_name, status, started_at, finished_at, summary)
  select job_name, 'success', p_at - interval '2 minutes', p_at - interval '1 minute',
         case when job_name in (select job_name from pgtap_958_jobs) then '{"mode": "off", "sent": 0}'::jsonb
              else '{}'::jsonb end
  from unnest(array[
    'operational-health', 'smart-alerts', 'alert-notifications', 'sale-change-monitor',
    'data-retention', 'sale-retention', 'information-agent-inbound', 'listing-completeness',
    'sale-pepites', 'sale-flood-risk', 'sale-reminders', 'sale-results', 'weekly-digest',
    'fact-registry-check', 'billing-reconciliation', 'trial-end-email', 'onboarding-email',
    'replies-review-digest', 'sale-completions', 'sale-land-reports'
  ]) as job_name;
$$;

-- Le dernier succès des trois tâches, terminé il y a p_age.
create function pg_temp.last_success_ago(p_at timestamptz, p_age interval) returns void
language sql as $$
  delete from public.operational_job_runs where job_name in (select job_name from pgtap_958_jobs);
  insert into public.operational_job_runs (job_name, status, started_at, finished_at)
  select job_name, 'success', p_at - p_age - interval '1 minute', p_at - p_age from pgtap_958_jobs;
$$;

create function pg_temp.stale(p_at timestamptz) returns jsonb
language sql as $$
  select public.evaluate_operational_health(p_at) -> 'stale_cron_jobs';
$$;

select is(
  (
    select md5(prosrc)
    from pg_proc
    where oid = 'app_private.evaluate_operational_health(timestamptz)'::regprocedure
  ),
  'a03e0495409464f17fab0acc73f7c335',
  'le corps est celui que la garde de la dernière migration (20270106000300) reconnaît à une seconde application'
);

select ok(
  has_function_privilege('service_role', 'app_private.evaluate_operational_health(timestamptz)', 'execute')
  and not has_function_privilege('anon', 'app_private.evaluate_operational_health(timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'app_private.evaluate_operational_health(timestamptz)', 'execute'),
  'la redéfinition garde ses droits'
);

select pg_temp.fresh_runs('2027-01-03T18:00:00Z');
select is(
  pg_temp.stale('2027-01-03T18:00:00Z'),
  '[]'::jsonb,
  'interrupteurs à off : le passage sans effet compte comme un succès, aucune tâche en retard'
);
select is(
  (select count(*)::integer from public.operational_alerts where alert_key = 'cron.stale' and status = 'open'),
  0,
  'interrupteurs à off : aucune alerte'
);

select pg_temp.last_success_ago('2027-01-03T18:00:00Z', interval '26 hours 59 minutes');
select is(
  pg_temp.stale('2027-01-03T18:00:00Z'),
  '[]'::jsonb,
  'un succès de moins de 27 heures suffit'
);

select pg_temp.last_success_ago('2027-01-03T18:00:00Z', interval '27 hours 1 minute');
insert into public.operational_job_runs (job_name, status, started_at, finished_at)
select job_name, 'failed', '2027-01-03T17:00:00Z'::timestamptz, '2027-01-03T17:01:00Z'::timestamptz
from pgtap_958_jobs;
select is(
  pg_temp.stale('2027-01-03T18:00:00Z'),
  '["onboarding-email", "replies-review-digest", "trial-end-email"]'::jsonb,
  'au-delà de 27 heures sans succès, les trois tâches sont en retard, même si leur dernier passage a échoué depuis'
);
select results_eq(
  $$select status, severity, notification_members from public.operational_alerts where alert_key = 'cron.stale'$$,
  $$values ('open'::text, 'critical'::text,
            array['onboarding-email', 'replies-review-digest', 'trial-end-email']::text[])$$,
  'l''alerte cron.stale s''ouvre et nomme les trois tâches'
);

select pg_temp.fresh_runs('2027-01-03T18:30:00Z');
select is(
  pg_temp.stale('2027-01-03T18:30:00Z'),
  '[]'::jsonb,
  'un passage réussi les retire'
);

select * from finish();
rollback;

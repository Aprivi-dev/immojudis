-- 20261216100000 (audit général, point 31) : une nouvelle tâche en retard dans un incident cron.stale déjà ouvert
-- envoie « Incident aggravé » (notification_event = 'escalated').
--   * app_private.sync_operational_alert prend p_members (7e argument facultatif) et garde dans
--     notification_members l'union de tout ce qui a été notifié depuis la réouverture, le dernier rappel de
--     24 heures ou le dernier changement de gravité (les seuls moments où l'ensemble est remplacé) ;
--   * un membre hors de cet ensemble renotifie (escalated) ; un membre déjà notifié qui revient, ou deux tâches qui
--     alternent, ne renotifient pas : au plus treize escalated entre deux remplacements ;
--   * le rappel de 24 heures est inchangé ; sans p_members, rien ne change.
begin;

select plan(44);

delete from public.operational_alerts;
delete from public.operational_job_runs;

-- Les tâches attendues de cron.stale (20261117100600, et billing-reconciliation depuis 20261229100000) : toutes
-- réussies une minute avant p_at, sauf `stale`, sans aucun succès enregistré ; puis une évaluation à p_at.
create function pg_temp.evaluate_with_stale(p_at timestamptz, stale text[]) returns void
language sql as $$
  delete from public.operational_job_runs;
  insert into public.operational_job_runs (job_name, status, started_at, finished_at)
  select job_name, 'success', p_at - interval '2 minutes', p_at - interval '1 minute'
  from unnest(array[
    'operational-health', 'smart-alerts', 'alert-notifications', 'sale-change-monitor',
    'data-retention', 'sale-retention', 'information-agent-inbound', 'listing-completeness',
    'sale-pepites', 'sale-flood-risk', 'sale-reminders', 'sale-results', 'weekly-digest',
    'fact-registry-check', 'billing-reconciliation', 'trial-end-email', 'onboarding-email',
    'replies-review-digest', 'sale-completions', 'sale-land-reports'
  ]) as job_name
  where not (job_name = any (stale));
  select public.evaluate_operational_health(p_at);
$$;

-- Remise d'une notification en attente (comme complete_operational_alert_notification réussi).
create function pg_temp.deliver(p_key text, p_at timestamptz) returns void
language sql as $$
  update public.operational_alerts
  set notification_status = 'delivered', notified_at = p_at, notification_claimed_at = null
  where alert_key = p_key;
$$;

create function pg_temp.state(p_key text) returns text
language sql as $$
  select status || ':' || notification_event || ':' || notification_status || ':v' || notification_version
  from public.operational_alerts
  where alert_key = p_key;
$$;

create function pg_temp.members(p_key text) returns text[]
language sql as $$
  select notification_members from public.operational_alerts where alert_key = p_key;
$$;

-- ---------------------------------------------------------------------------------------------
-- 1. Ouverture : l'ensemble notifié est celui de l'ouverture.
-- ---------------------------------------------------------------------------------------------
select pg_temp.evaluate_with_stale('2026-12-20T08:00:00Z', array['sale-change-monitor']);

select is(
  pg_temp.state('cron.stale'),
  'open:opened:pending:v1',
  'cron.stale s''ouvre pour sale-change-monitor'
);
select is(
  pg_temp.members('cron.stale'),
  array['sale-change-monitor'],
  'l''ouverture garde l''ensemble notifié'
);

select is(
  (
    select event_type
    from public.claim_operational_alert_notifications(20, '2026-12-20T08:01:00Z')
    where alert_key = 'cron.stale'
  ),
  'opened',
  'l''ouverture part comme opened'
);
select public.complete_operational_alert_notification(
  'cron.stale', 1, true, null, '2026-12-20T08:02:00Z'
);

-- ---------------------------------------------------------------------------------------------
-- 2. Deux heures plus tard, sale-reminders passe en retard à son tour : « Incident aggravé ».
-- ---------------------------------------------------------------------------------------------
select pg_temp.evaluate_with_stale(
  '2026-12-20T10:00:00Z', array['sale-change-monitor', 'sale-reminders']
);

select is(
  pg_temp.state('cron.stale'),
  'open:escalated:pending:v2',
  'une nouvelle tâche en retard dans l''incident ouvert est notifiée (escalated, version + 1)'
);
select is(
  pg_temp.members('cron.stale'),
  array['sale-change-monitor', 'sale-reminders'],
  'l''ensemble notifié devient celui de l''aggravation'
);
select is(
  (select details->'stale_jobs' from public.operational_alerts where alert_key = 'cron.stale'),
  '["sale-change-monitor", "sale-reminders"]'::jsonb,
  'le diagnostic nomme les deux tâches'
);
select is(
  (
    select event_type
    from public.claim_operational_alert_notifications(20, '2026-12-20T10:01:00Z')
    where alert_key = 'cron.stale'
  ),
  'escalated',
  'l''envoi porte escalated'
);
select public.complete_operational_alert_notification(
  'cron.stale', 2, true, null, '2026-12-20T10:02:00Z'
);

-- ---------------------------------------------------------------------------------------------
-- 3. Même ensemble au passage suivant : pas de doublon.
-- ---------------------------------------------------------------------------------------------
select pg_temp.evaluate_with_stale(
  '2026-12-20T10:30:00Z', array['sale-change-monitor', 'sale-reminders']
);

select is(
  pg_temp.state('cron.stale'),
  'open:escalated:delivered:v2',
  'le même ensemble en retard ne renotifie pas'
);

-- ---------------------------------------------------------------------------------------------
-- 4. Un sous-ensemble (sale-reminders a réussi) : rien.
-- ---------------------------------------------------------------------------------------------
select pg_temp.evaluate_with_stale('2026-12-20T10:45:00Z', array['sale-change-monitor']);

select is(
  pg_temp.state('cron.stale'),
  'open:escalated:delivered:v2',
  'une tâche qui se rétablit ne renotifie pas'
);
select is(
  pg_temp.members('cron.stale'),
  array['sale-change-monitor', 'sale-reminders'],
  'l''ensemble notifié garde la tâche rétablie'
);

-- ---------------------------------------------------------------------------------------------
-- 5. sale-reminders instable : de nouveau en retard, mais déjà notifiée : rien.
-- ---------------------------------------------------------------------------------------------
select pg_temp.evaluate_with_stale(
  '2026-12-20T11:00:00Z', array['sale-change-monitor', 'sale-reminders']
);

select is(
  pg_temp.state('cron.stale'),
  'open:escalated:delivered:v2',
  'une tâche déjà notifiée qui revient en retard ne renotifie pas'
);

-- ---------------------------------------------------------------------------------------------
-- 6. Toutes les tâches réussissent (hystérésis), puis sale-results passe en retard dans les deux heures.
-- ---------------------------------------------------------------------------------------------
select pg_temp.evaluate_with_stale('2026-12-20T11:15:00Z', array[]::text[]);

select ok(
  (
    select status = 'open' and inactive_since is not null and notification_version = 2
    from public.operational_alerts
    where alert_key = 'cron.stale'
  ),
  'sans tâche en retard, l''incident devient inactif sans notification'
);

select pg_temp.evaluate_with_stale('2026-12-20T12:00:00Z', array['sale-results']);

select is(
  pg_temp.state('cron.stale'),
  'open:escalated:pending:v3',
  'une autre tâche en retard pendant l''hystérésis est notifiée (escalated)'
);
select ok(
  (
    select inactive_since is null
      and notification_members = array['sale-change-monitor', 'sale-reminders', 'sale-results']
    from public.operational_alerts
    where alert_key = 'cron.stale'
  ),
  'l''incident redevient actif et l''ensemble notifié s''étend à la nouvelle tâche'
);

-- ---------------------------------------------------------------------------------------------
-- 7. Union : {a} -> {a,b} aggravé -> a se rétablit {b} -> {b,c} aggravé -> a revient {a,b,c} : rien.
-- ---------------------------------------------------------------------------------------------
select app_private.sync_operational_alert(
  'pgtap.937.union', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T08:00:00Z', array['a']
);
select pg_temp.deliver('pgtap.937.union', '2026-12-20T08:01:00Z');
select app_private.sync_operational_alert(
  'pgtap.937.union', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T08:30:00Z', array['a', 'b']
);
select pg_temp.deliver('pgtap.937.union', '2026-12-20T08:31:00Z');
select app_private.sync_operational_alert(
  'pgtap.937.union', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T09:00:00Z', array['b']
);
select app_private.sync_operational_alert(
  'pgtap.937.union', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T09:30:00Z', array['b', 'c']
);
select is(
  pg_temp.state('pgtap.937.union') || ' ' || array_to_string(pg_temp.members('pgtap.937.union'), ','),
  'open:escalated:pending:v3 a,b,c',
  'une tâche nouvelle est notifiée, et l''ensemble notifié garde la tâche rétablie'
);
select pg_temp.deliver('pgtap.937.union', '2026-12-20T09:31:00Z');
select app_private.sync_operational_alert(
  'pgtap.937.union', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T10:00:00Z', array['a', 'b', 'c']
);
select is(
  pg_temp.state('pgtap.937.union'),
  'open:escalated:delivered:v3',
  'la tâche rétablie qui revient en retard ne renotifie pas'
);

-- ---------------------------------------------------------------------------------------------
-- 8. Deux tâches qui alternent ({x,a} / {x,b}) : une seule aggravation.
-- ---------------------------------------------------------------------------------------------
select app_private.sync_operational_alert(
  'pgtap.937.alternate', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T08:00:00Z', array['a', 'x']
);
select pg_temp.deliver('pgtap.937.alternate', '2026-12-20T08:01:00Z');
select app_private.sync_operational_alert(
  'pgtap.937.alternate', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T08:30:00Z', array['b', 'x']
);
select is(
  pg_temp.state('pgtap.937.alternate'),
  'open:escalated:pending:v2',
  'la première apparition de b est une aggravation'
);
select pg_temp.deliver('pgtap.937.alternate', '2026-12-20T08:31:00Z');
select app_private.sync_operational_alert(
  'pgtap.937.alternate', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T09:00:00Z', array['a', 'x']
);
select app_private.sync_operational_alert(
  'pgtap.937.alternate', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T09:30:00Z', array['b', 'x']
);
select app_private.sync_operational_alert(
  'pgtap.937.alternate', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T10:00:00Z', array['a', 'x']
);
select is(
  pg_temp.state('pgtap.937.alternate'),
  'open:escalated:delivered:v2',
  'l''alternance suivante entre a et b ne renotifie pas'
);

-- ---------------------------------------------------------------------------------------------
-- 9. Rappel de 24 heures : updated, et l'ensemble notifié est remplacé.
-- ---------------------------------------------------------------------------------------------
select app_private.sync_operational_alert(
  'pgtap.937.reminder', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T08:00:00Z', array['a', 'b']
);
select pg_temp.deliver('pgtap.937.reminder', '2026-12-20T08:00:00Z');

select app_private.sync_operational_alert(
  'pgtap.937.reminder', 'cron', 'critical', '{}'::jsonb, true, '2026-12-21T09:00:00Z', array['a', 'b']
);
select is(
  pg_temp.state('pgtap.937.reminder'),
  'open:updated:pending:v2',
  'un ensemble inchangé après 24 heures part comme rappel (updated)'
);
select pg_temp.deliver('pgtap.937.reminder', '2026-12-21T09:00:00Z');

select app_private.sync_operational_alert(
  'pgtap.937.reminder', 'cron', 'critical', '{}'::jsonb, true, '2026-12-22T10:00:00Z', array['a']
);
select is(
  pg_temp.state('pgtap.937.reminder') || ' ' || array_to_string(pg_temp.members('pgtap.937.reminder'), ','),
  'open:updated:pending:v3 a',
  'le rappel suivant remplace l''ensemble notifié par l''ensemble du moment'
);
select pg_temp.deliver('pgtap.937.reminder', '2026-12-22T10:00:00Z');

select app_private.sync_operational_alert(
  'pgtap.937.reminder', 'cron', 'critical', '{}'::jsonb, true, '2026-12-22T11:00:00Z', array['a', 'b']
);
select is(
  pg_temp.state('pgtap.937.reminder'),
  'open:escalated:pending:v4',
  'un membre absent du dernier rappel est de nouveau une aggravation'
);

-- ---------------------------------------------------------------------------------------------
-- 10. Incident résolu qui rouvre : opened (pas escalated), ensemble remplacé.
-- ---------------------------------------------------------------------------------------------
select app_private.sync_operational_alert(
  'pgtap.937.reopen', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T08:00:00Z', array['a', 'b']
);
select pg_temp.deliver('pgtap.937.reopen', '2026-12-20T08:01:00Z');
select app_private.sync_operational_alert(
  'pgtap.937.reopen', 'cron', 'critical', '{}'::jsonb, false, '2026-12-20T09:00:00Z', '{}'::text[]
);
select app_private.sync_operational_alert(
  'pgtap.937.reopen', 'cron', 'critical', '{}'::jsonb, false, '2026-12-20T11:00:00Z', '{}'::text[]
);
select pg_temp.deliver('pgtap.937.reopen', '2026-12-20T11:01:00Z');
select app_private.sync_operational_alert(
  'pgtap.937.reopen', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T12:00:00Z', array['c']
);
select is(
  pg_temp.state('pgtap.937.reopen') || ' ' || array_to_string(pg_temp.members('pgtap.937.reopen'), ','),
  'open:opened:pending:v3 c',
  'la réouverture part comme opened et remplace l''ensemble notifié'
);

-- ---------------------------------------------------------------------------------------------
-- 11. Ligne antérieure à la migration (ensemble nul) : initialisée sans notifier.
-- ---------------------------------------------------------------------------------------------
insert into public.operational_alerts (
  alert_key, category, severity, status, details, first_seen_at, last_seen_at,
  notification_event, notification_status, notification_version, notified_at
) values (
  'pgtap.937.legacy', 'cron', 'critical', 'open', '{}'::jsonb, '2026-12-20T07:00:00Z',
  '2026-12-20T07:00:00Z', 'opened', 'delivered', 1, '2026-12-20T07:01:00Z'
);

select app_private.sync_operational_alert(
  'pgtap.937.legacy', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T08:00:00Z', array['x', 'y']
);
select is(
  pg_temp.state('pgtap.937.legacy'),
  'open:opened:delivered:v1',
  'une ligne sans ensemble notifié ne notifie pas au premier passage'
);
select is(
  pg_temp.members('pgtap.937.legacy'),
  array['x', 'y'],
  'et reçoit l''ensemble du moment'
);

select app_private.sync_operational_alert(
  'pgtap.937.legacy', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T08:30:00Z', array['x', 'y', 'z']
);
select is(
  pg_temp.state('pgtap.937.legacy'),
  'open:escalated:pending:v2',
  'la croissance suivante est notifiée'
);

-- ---------------------------------------------------------------------------------------------
-- 12. Ensemble vide sur une alerte active : rien ; la croissance qui suit est notifiée.
-- ---------------------------------------------------------------------------------------------
select app_private.sync_operational_alert(
  'pgtap.937.empty', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T08:00:00Z', '{}'::text[]
);
select pg_temp.deliver('pgtap.937.empty', '2026-12-20T08:01:00Z');
select app_private.sync_operational_alert(
  'pgtap.937.empty', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T08:30:00Z', '{}'::text[]
);
select is(
  pg_temp.state('pgtap.937.empty'),
  'open:opened:delivered:v1',
  'un ensemble vide ne notifie pas'
);
select app_private.sync_operational_alert(
  'pgtap.937.empty', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T09:00:00Z', array['b']
);
select is(
  pg_temp.state('pgtap.937.empty') || ' ' || array_to_string(pg_temp.members('pgtap.937.empty'), ','),
  'open:escalated:pending:v2 b',
  'un membre qui apparaît ensuite est une aggravation'
);

-- ---------------------------------------------------------------------------------------------
-- 13. Un NULL dans p_members est ignoré : il ne renotifie pas à chaque passage.
-- ---------------------------------------------------------------------------------------------
select app_private.sync_operational_alert(
  'pgtap.937.nulls', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T08:00:00Z', array['a', null]
);
select pg_temp.deliver('pgtap.937.nulls', '2026-12-20T08:01:00Z');
select app_private.sync_operational_alert(
  'pgtap.937.nulls', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T08:30:00Z', array['a', null]
);
select is(
  pg_temp.state('pgtap.937.nulls') || ' ' || array_to_string(pg_temp.members('pgtap.937.nulls'), ',', '<null>'),
  'open:opened:delivered:v1 a',
  'un NULL dans l''ensemble n''est ni gardé ni notifié'
);

-- ---------------------------------------------------------------------------------------------
-- 14. Croissance pendant qu'une notification attend (pending, failed) : pas de version, ensemble étendu ;
--    pendant un envoi en cours (processing) : rien, l'aggravation part au passage qui suit la remise (en-tête de
--    la migration : doublon possible si le bail de la réclamation expire).
-- ---------------------------------------------------------------------------------------------
select app_private.sync_operational_alert(
  'pgtap.937.pending', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T08:00:00Z', array['a']
);
select app_private.sync_operational_alert(
  'pgtap.937.pending', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T08:10:00Z', array['a', 'b']
);
select is(
  pg_temp.state('pgtap.937.pending') || ' ' || array_to_string(pg_temp.members('pgtap.937.pending'), ','),
  'open:opened:pending:v1 a,b',
  'pendant l''attente, l''ensemble s''étend au diagnostic sans nouvelle version'
);

update public.operational_alerts
set notification_status = 'failed'
where alert_key = 'pgtap.937.pending';
select app_private.sync_operational_alert(
  'pgtap.937.pending', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T08:20:00Z', array['a', 'b', 'c']
);
select is(
  pg_temp.state('pgtap.937.pending') || ' ' || array_to_string(pg_temp.members('pgtap.937.pending'), ','),
  'open:opened:failed:v1 a,b,c',
  'après un échec d''envoi, l''ensemble s''étend aussi, sans nouvelle version'
);

update public.operational_alerts
set notification_status = 'processing'
where alert_key = 'pgtap.937.pending';
select app_private.sync_operational_alert(
  'pgtap.937.pending', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T08:30:00Z', array['a', 'b', 'c', 'd']
);
select is(
  pg_temp.state('pgtap.937.pending') || ' ' || array_to_string(pg_temp.members('pgtap.937.pending'), ','),
  'open:opened:processing:v1 a,b,c',
  'pendant un envoi en cours, rien ne change'
);

select pg_temp.deliver('pgtap.937.pending', '2026-12-20T08:31:00Z');
select app_private.sync_operational_alert(
  'pgtap.937.pending', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T08:40:00Z', array['a', 'b', 'c', 'd']
);
select is(
  pg_temp.state('pgtap.937.pending'),
  'open:escalated:pending:v2',
  'le membre arrivé pendant l''envoi est notifié une fois l''envoi remis'
);

-- ---------------------------------------------------------------------------------------------
-- 15. Sans p_members (les autres alertes) : comportement inchangé.
-- ---------------------------------------------------------------------------------------------
select app_private.sync_operational_alert(
  'pgtap.937.plain', 'cron', 'warning', '{"n": 1}'::jsonb, true, '2026-12-20T08:00:00Z'
);
select pg_temp.deliver('pgtap.937.plain', '2026-12-20T08:01:00Z');
select app_private.sync_operational_alert(
  'pgtap.937.plain', 'cron', 'warning', '{"n": 2}'::jsonb, true, '2026-12-20T09:00:00Z'
);
select is(
  pg_temp.state('pgtap.937.plain'),
  'open:opened:delivered:v1',
  'sans p_members, un diagnostic qui change ne notifie pas'
);
select ok(
  pg_temp.members('pgtap.937.plain') is null,
  'sans p_members, notification_members reste nul'
);
select app_private.sync_operational_alert(
  'pgtap.937.plain', 'cron', 'warning', '{"n": 3}'::jsonb, true, '2026-12-21T08:30:00Z'
);
select is(
  pg_temp.state('pgtap.937.plain'),
  'open:updated:pending:v2',
  'sans p_members, le rappel de 24 heures est inchangé'
);
select app_private.sync_operational_alert(
  'pgtap.937.plain', 'cron', 'critical', '{"n": 4}'::jsonb, true, '2026-12-21T08:40:00Z'
);
select is(
  pg_temp.state('pgtap.937.plain'),
  'open:updated:pending:v3',
  'sans p_members, un changement de gravité notifie toujours (updated)'
);

-- ---------------------------------------------------------------------------------------------
-- 16. Deux appels au même instant : une seule hausse de version.
-- ---------------------------------------------------------------------------------------------
select app_private.sync_operational_alert(
  'pgtap.937.twice', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T08:00:00Z', array['a']
);
select pg_temp.deliver('pgtap.937.twice', '2026-12-20T08:01:00Z');
select app_private.sync_operational_alert(
  'pgtap.937.twice', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T09:00:00Z', array['a', 'b']
);
select app_private.sync_operational_alert(
  'pgtap.937.twice', 'cron', 'critical', '{}'::jsonb, true, '2026-12-20T09:00:00Z', array['a', 'b']
);
select is(
  pg_temp.state('pgtap.937.twice'),
  'open:escalated:pending:v2',
  'deux appels identiques n''augmentent la version qu''une fois'
);

-- ---------------------------------------------------------------------------------------------
-- 17. Droits, signature, contrainte.
-- ---------------------------------------------------------------------------------------------
select ok(
  to_regprocedure('app_private.sync_operational_alert(text,text,text,jsonb,boolean,timestamptz)') is null,
  'l''ancienne signature à six arguments n''existe plus (pas d''appel ambigu)'
);
select ok(
  (
    select procedure_row.prosecdef
      and procedure_row.proconfig @> array['search_path=""']::text[]
    from pg_proc procedure_row
    where procedure_row.oid =
      'app_private.sync_operational_alert(text,text,text,jsonb,boolean,timestamptz,text[])'::regprocedure
  ),
  'la fonction reste SECURITY DEFINER à search_path vide'
);
select ok(
  not has_function_privilege(
    'anon', 'app_private.sync_operational_alert(text,text,text,jsonb,boolean,timestamptz,text[])', 'execute'
  )
  and not has_function_privilege(
    'authenticated',
    'app_private.sync_operational_alert(text,text,text,jsonb,boolean,timestamptz,text[])',
    'execute'
  )
  and not has_function_privilege(
    'service_role',
    'app_private.sync_operational_alert(text,text,text,jsonb,boolean,timestamptz,text[])',
    'execute'
  ),
  'la fonction reste fermée à anon, authenticated et service_role'
);
select is(
  (
    select array_agg(conname::text)
    from pg_constraint
    where conrelid = 'public.operational_alerts'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%notification_event%'
  ),
  array['operational_alerts_notification_event_check'],
  'une seule contrainte sur notification_event'
);
select lives_ok(
  $$update public.operational_alerts set notification_event = 'escalated'
    where alert_key = 'pgtap.937.plain'$$,
  'notification_event accepte escalated'
);
select throws_ok(
  $$update public.operational_alerts set notification_event = 'bogus'
    where alert_key = 'pgtap.937.plain'$$,
  '23514',
  null,
  'notification_event refuse une valeur inconnue'
);
select ok(
  (
    select procedure_row.prosecdef
      and has_function_privilege(
        'service_role', 'app_private.evaluate_operational_health(timestamptz)', 'execute'
      )
      and not has_function_privilege(
        'anon', 'app_private.evaluate_operational_health(timestamptz)', 'execute'
      )
    from pg_proc procedure_row
    where procedure_row.oid = 'app_private.evaluate_operational_health(timestamptz)'::regprocedure
  ),
  'l''évaluation garde ses droits après sa redéfinition'
);

select * from finish();

rollback;

-- 20261231100000 : les identifiants d'une alerte d'exploitation sont effacés quand elle se referme, et son détail
-- 90 jours plus tard.
--   * à la résolution, app_private.sync_operational_alert retire de details la clé réservée aux identifiants
--     (« sample ») et remet notification_members à NULL ; le reste du détail est gardé ;
--   * une réouverture après la résolution notifie normalement (opened) et repose un ensemble de membres ;
--   * app_private.purge_expired_operational_data vide détail et membres des alertes résolues depuis plus de
--     90 jours (dernier passage quand la date de résolution manque), garde la ligne (clé, statut, dates) et ne
--     touche pas une alerte plus récente ;
--   * elle retire aussi la clé réservée et les membres de toute alerte, ouverte comprise, sans passage depuis plus
--     de 90 jours ; le passage actif suivant réinitialise l'ensemble sans aggravation.
-- Le « skip locked » de la purge (une ligne verrouillée par une autre transaction est laissée) demande deux
-- sessions : il ne se teste pas ici.
begin;

select plan(30);

delete from public.operational_alerts;

create function pg_temp.state(p_key text) returns text
language sql as $$
  select status || ':' || notification_event || ':' || notification_status || ':v' || notification_version
  from public.operational_alerts
  where alert_key = p_key;
$$;

create function pg_temp.details(p_key text) returns jsonb
language sql as $$
  select details from public.operational_alerts where alert_key = p_key;
$$;

create function pg_temp.members(p_key text) returns text[]
language sql as $$
  select notification_members from public.operational_alerts where alert_key = p_key;
$$;

-- Remise d'une notification en attente (comme complete_operational_alert_notification réussi).
create function pg_temp.deliver(p_key text, p_at timestamptz) returns void
language sql as $$
  update public.operational_alerts
  set notification_status = 'delivered', notified_at = p_at, notification_claimed_at = null
  where alert_key = p_key;
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Résolution : la clé réservée disparaît, les membres sont remis à NULL, le reste du détail est gardé.
-- ---------------------------------------------------------------------------------------------------------------
select app_private.sync_operational_alert(
  'pgtap.minimisation.billing', 'webhook', 'critical',
  '{"discrepancy_count": 2, "kinds": {"stripe_access_database_closed": 2},
    "sample": [{"kind": "stripe_access_database_closed", "subscription": "sub_1", "user": "user-1"}]}'::jsonb,
  true, '2026-12-20T05:20:00Z', array['stripe_access_database_closed:aaaaaaaaaaaa']
);
select pg_temp.deliver('pgtap.minimisation.billing', '2026-12-20T05:30:00Z');

-- Premier passage sans écart : l'incident devient inactif, il est encore ouvert.
select app_private.sync_operational_alert(
  'pgtap.minimisation.billing', 'webhook', 'critical', '{"discrepancy_count": 0, "sample": []}'::jsonb, false,
  '2026-12-21T05:20:00Z', '{}'::text[]
);
select ok(
  pg_temp.details('pgtap.minimisation.billing') ? 'sample'
    and pg_temp.members('pgtap.minimisation.billing') = array['stripe_access_database_closed:aaaaaaaaaaaa'],
  'tant que l''alerte est ouverte, l''échantillon et les membres se lisent en base'
);

-- Deuxième passage sans écart, deux heures plus tard au moins : résolution.
select app_private.sync_operational_alert(
  'pgtap.minimisation.billing', 'webhook', 'critical', '{"discrepancy_count": 0, "sample": []}'::jsonb, false,
  '2026-12-22T05:20:00Z', '{}'::text[]
);
select is(
  pg_temp.state('pgtap.minimisation.billing'),
  'resolved:resolved:pending:v2',
  'l''alerte se referme et met en file « Incident résolu »'
);
select ok(
  not (pg_temp.details('pgtap.minimisation.billing') ? 'sample'),
  'à la résolution, la clé réservée aux identifiants disparaît du détail'
);
select is(
  pg_temp.details('pgtap.minimisation.billing'),
  '{"discrepancy_count": 2, "kinds": {"stripe_access_database_closed": 2}}'::jsonb,
  'le reste du détail (nombres, types) est gardé tel quel'
);
select ok(
  pg_temp.members('pgtap.minimisation.billing') is null,
  'à la résolution, l''ensemble notifié est remis à NULL'
);
select is(
  (
    select details
    from public.claim_operational_alert_notifications(20, '2026-12-22T05:21:00Z')
    where alert_key = 'pgtap.minimisation.billing'
  ),
  '{"discrepancy_count": 2, "kinds": {"stripe_access_database_closed": 2}}'::jsonb,
  '« Incident résolu » part sans la clé réservée'
);
select public.complete_operational_alert_notification(
  'pgtap.minimisation.billing', 2, true, null, '2026-12-22T05:22:00Z'
);

-- Une alerte sans clé réservée ni membres garde tout son détail à la résolution.
select app_private.sync_operational_alert(
  'pgtap.minimisation.plain', 'cron', 'warning', '{"late_count": 3}'::jsonb, true, '2026-12-20T08:00:00Z'
);
select app_private.sync_operational_alert(
  'pgtap.minimisation.plain', 'cron', 'warning', '{"late_count": 0}'::jsonb, false, '2026-12-20T09:00:00Z'
);
select app_private.sync_operational_alert(
  'pgtap.minimisation.plain', 'cron', 'warning', '{"late_count": 0}'::jsonb, false, '2026-12-20T11:00:00Z'
);
select is(
  pg_temp.state('pgtap.minimisation.plain') || ' ' || pg_temp.details('pgtap.minimisation.plain')::text,
  'resolved:resolved:pending:v2 {"late_count": 3}',
  'sans clé réservée, la résolution ne touche pas le détail'
);

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Réouverture après la résolution (ensemble nul) : notification normale, nouvel ensemble.
-- ---------------------------------------------------------------------------------------------------------------
select app_private.sync_operational_alert(
  'pgtap.minimisation.billing', 'webhook', 'critical',
  '{"discrepancy_count": 1, "sample": [{"kind": "unknown_price", "subscription": "sub_2", "user": "user-2"}]}'::jsonb,
  true, '2026-12-23T05:20:00Z', array['unknown_price:bbbbbbbbbbbb']
);
select is(
  pg_temp.state('pgtap.minimisation.billing'),
  'open:opened:pending:v3',
  'la réouverture part comme opened, version + 1'
);
select is(
  pg_temp.members('pgtap.minimisation.billing'),
  array['unknown_price:bbbbbbbbbbbb'],
  'la réouverture repose l''ensemble du moment'
);
select ok(
  pg_temp.details('pgtap.minimisation.billing') -> 'sample' -> 0 ->> 'subscription' = 'sub_2',
  'la réouverture repose l''échantillon du moment'
);

select pg_temp.deliver('pgtap.minimisation.billing', '2026-12-23T05:30:00Z');
select app_private.sync_operational_alert(
  'pgtap.minimisation.billing', 'webhook', 'critical', '{"discrepancy_count": 2}'::jsonb, true,
  '2026-12-23T06:00:00Z', array['unknown_price:bbbbbbbbbbbb', 'unknown_price:cccccccccccc']
);
select is(
  pg_temp.state('pgtap.minimisation.billing') || ' '
    || array_to_string(pg_temp.members('pgtap.minimisation.billing'), ','),
  'open:escalated:pending:v4 unknown_price:bbbbbbbbbbbb,unknown_price:cccccccccccc',
  'après la réouverture, un nouvel écart est une aggravation, comme avant la résolution'
);

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Purge à 90 jours (app_private.purge_expired_operational_data, partie de run_data_retention), le 22/12/2026.
-- ---------------------------------------------------------------------------------------------------------------
delete from public.operational_alerts;

-- Alertes refermées par sync_operational_alert : last_seen_at = resolved_at.
insert into public.operational_alerts (
  alert_key, category, severity, status, details, first_seen_at, last_seen_at, resolved_at,
  notification_event, notification_status, notification_members
) values
  ('pgtap.minimisation.resolved_old', 'webhook', 'critical', 'resolved',
   '{"discrepancy_count": 2, "sample": [{"subscription": "sub_3"}]}'::jsonb, '2026-09-01T05:20:00Z',
   '2026-12-22T00:00:00Z'::timestamptz - interval '91 days',
   '2026-12-22T00:00:00Z'::timestamptz - interval '91 days', 'resolved', 'delivered', array['x:aaaaaaaaaaaa']),
  ('pgtap.minimisation.resolved_old_members', 'cron', 'warning', 'resolved', '{}'::jsonb, '2026-09-01T05:20:00Z',
   '2026-12-22T00:00:00Z'::timestamptz - interval '91 days',
   '2026-12-22T00:00:00Z'::timestamptz - interval '91 days', 'resolved', 'delivered', array['sale-results']),
  ('pgtap.minimisation.resolved_recent', 'webhook', 'critical', 'resolved',
   '{"discrepancy_count": 2, "sample": [{"subscription": "sub_4"}]}'::jsonb, '2026-09-01T05:20:00Z',
   '2026-12-22T00:00:00Z'::timestamptz - interval '89 days',
   '2026-12-22T00:00:00Z'::timestamptz - interval '89 days', 'resolved', 'delivered', array['x:aaaaaaaaaaaa']),
  ('pgtap.minimisation.resolved_empty', 'cron', 'warning', 'resolved', '{}'::jsonb,
   '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z', 'resolved', 'delivered', null);

-- Alertes refermées à la main (update … set status = 'resolved') : sans date de résolution, puis avec une date
-- récente mais un dernier passage ancien.
insert into public.operational_alerts (
  alert_key, category, severity, status, details, first_seen_at, last_seen_at, resolved_at,
  notification_event, notification_status, notification_members
) values
  ('pgtap.minimisation.manual_old', 'cron', 'warning', 'resolved',
   '{"late_count": 3, "sample": ["case-1"]}'::jsonb, '2026-09-01T05:20:00Z',
   '2026-12-22T00:00:00Z'::timestamptz - interval '91 days', null, 'opened', 'delivered', array['sale-results']),
  ('pgtap.minimisation.manual_recent', 'cron', 'warning', 'resolved',
   '{"late_count": 3, "sample": ["case-2"]}'::jsonb, '2026-09-01T05:20:00Z',
   '2026-12-22T00:00:00Z'::timestamptz - interval '89 days', null, 'opened', 'delivered', array['sale-results']),
  ('pgtap.minimisation.manual_dated', 'cron', 'warning', 'resolved',
   '{"late_count": 3, "sample": ["case-3"]}'::jsonb, '2026-09-01T05:20:00Z',
   '2026-12-22T00:00:00Z'::timestamptz - interval '100 days',
   '2026-12-22T00:00:00Z'::timestamptz - interval '10 days', 'opened', 'delivered', array['sale-results']);

-- Alertes restées ouvertes que plus rien n'évalue (aucun passage, actif ou non, depuis last_seen_at).
insert into public.operational_alerts (
  alert_key, category, severity, status, details, first_seen_at, last_seen_at, resolved_at,
  notification_event, notification_status, notified_at, notification_members
) values
  ('pgtap.minimisation.open_stale', 'webhook', 'critical', 'open',
   '{"discrepancy_count": 1, "kinds": {"unknown_price": 1}, "sample": [{"subscription": "sub_5"}]}'::jsonb,
   '2026-09-01T05:20:00Z', '2026-12-22T00:00:00Z'::timestamptz - interval '91 days', null, 'opened', 'delivered',
   '2026-12-22T00:00:00Z'::timestamptz - interval '91 days', array['unknown_price:dddddddddddd']),
  ('pgtap.minimisation.open_quiet', 'webhook', 'critical', 'open',
   '{"discrepancy_count": 1, "sample": [{"subscription": "sub_6"}]}'::jsonb,
   '2026-09-01T05:20:00Z', '2026-12-22T00:00:00Z'::timestamptz - interval '89 days', null, 'opened', 'delivered',
   '2026-12-22T00:00:00Z'::timestamptz - interval '89 days', array['unknown_price:dddddddddddd']);

-- Une alerte résolue il y a 120 jours puis rouverte : ouverte, elle n'a plus de date de résolution.
insert into public.operational_alerts (
  alert_key, category, severity, status, details, first_seen_at, last_seen_at, resolved_at,
  notification_event, notification_status
) values (
  'pgtap.minimisation.reopened', 'cron', 'critical', 'resolved', '{}'::jsonb, '2026-06-01T00:00:00Z',
  '2026-08-24T00:00:00Z', '2026-08-24T00:00:00Z', 'resolved', 'delivered'
);
select app_private.sync_operational_alert(
  'pgtap.minimisation.reopened', 'cron', 'critical', '{"stale_job_count": 1, "stale_jobs": ["sale-results"]}'::jsonb,
  true, '2026-12-21T08:00:00Z', array['sale-results']
);

create temporary table purge_report on commit drop as
select app_private.purge_expired_operational_data('2026-12-22T00:00:00Z') as report;

select is(
  (select report -> 'operational_alert_details' from purge_report),
  '3'::jsonb,
  'détail vidé : les trois alertes résolues depuis plus de 90 jours dont le détail ou les membres restaient'
);
select is(
  (select report -> 'operational_alert_identifiers' from purge_report),
  '2'::jsonb,
  'identifiants retirés : alertes sans passage depuis plus de 90 jours et non vidées (ligne vidée non recomptée)'
);
select ok(
  (
    select details = '{}'::jsonb and notification_members is null
    from public.operational_alerts
    where alert_key = 'pgtap.minimisation.resolved_old'
  ),
  'résolue depuis 91 jours : détail vidé, membres remis à NULL'
);
select ok(
  (
    select status = 'resolved'
      and category = 'webhook'
      and severity = 'critical'
      and first_seen_at = '2026-09-01T05:20:00Z'
      and last_seen_at = '2026-12-22T00:00:00Z'::timestamptz - interval '91 days'
      and resolved_at = '2026-12-22T00:00:00Z'::timestamptz - interval '91 days'
    from public.operational_alerts
    where alert_key = 'pgtap.minimisation.resolved_old'
  ),
  'résolue depuis 91 jours : la ligne garde sa clé, son statut et ses dates'
);
select ok(
  (
    select details = '{}'::jsonb and notification_members is null
    from public.operational_alerts
    where alert_key = 'pgtap.minimisation.resolved_old_members'
  ),
  'résolue depuis 91 jours avec un détail déjà vide : les membres sont remis à NULL'
);
select ok(
  (
    select details = '{"discrepancy_count": 2, "sample": [{"subscription": "sub_4"}]}'::jsonb
      and notification_members = array['x:aaaaaaaaaaaa']
    from public.operational_alerts
    where alert_key = 'pgtap.minimisation.resolved_recent'
  ),
  'résolue depuis 89 jours : rien ne change'
);
select ok(
  (
    select details = '{}'::jsonb and notification_members is null and status = 'resolved' and resolved_at is null
    from public.operational_alerts
    where alert_key = 'pgtap.minimisation.manual_old'
  ),
  'refermée à la main sans date de résolution, dernier passage il y a 91 jours : détail vidé, membres remis à NULL'
);
select ok(
  (
    select details = '{"late_count": 3, "sample": ["case-2"]}'::jsonb
      and notification_members = array['sale-results']
    from public.operational_alerts
    where alert_key = 'pgtap.minimisation.manual_recent'
  ),
  'refermée à la main sans date de résolution, dernier passage il y a 89 jours : rien ne change'
);
select ok(
  (
    select details = '{"late_count": 3}'::jsonb and notification_members is null
    from public.operational_alerts
    where alert_key = 'pgtap.minimisation.manual_dated'
  ),
  'refermée à la main il y a 10 jours, dernier passage il y a 100 jours : seuls clé réservée et membres partent'
);
select ok(
  (
    select status = 'open'
      and details = '{"stale_job_count": 1, "stale_jobs": ["sale-results"]}'::jsonb
      and notification_members = array['sale-results']
    from public.operational_alerts
    where alert_key = 'pgtap.minimisation.reopened'
  ),
  'une alerte ouverte vue récemment n''est pas touchée, même résolue plus de 90 jours avant sa réouverture'
);
select ok(
  (
    select status = 'open'
      and details = '{"discrepancy_count": 1, "kinds": {"unknown_price": 1}}'::jsonb
      and notification_members is null
      and notification_status = 'delivered'
    from public.operational_alerts
    where alert_key = 'pgtap.minimisation.open_stale'
  ),
  'ouverte sans passage depuis 91 jours : clé réservée et membres retirés, reste du détail et statut gardés'
);
select ok(
  (
    select details = '{"discrepancy_count": 1, "sample": [{"subscription": "sub_6"}]}'::jsonb
      and notification_members = array['unknown_price:dddddddddddd']
    from public.operational_alerts
    where alert_key = 'pgtap.minimisation.open_quiet'
  ),
  'ouverte sans passage depuis 89 jours : rien ne change'
);
select is(
  (
    select jsonb_build_array(report -> 'operational_alert_details', report -> 'operational_alert_identifiers')
    from (select app_private.purge_expired_operational_data('2026-12-22T00:00:00Z') as report) as second_pass
  ),
  '[0, 0]'::jsonb,
  'un second passage ne réécrit rien'
);

-- L'alerte ouverte est de nouveau évaluée active, avec un écart de plus : l'ensemble nul est initialisé, sans
-- aggravation. La notification qui part est le rappel de 24 heures, dû de toute façon (dernière remise il y a
-- 91 jours).
select app_private.sync_operational_alert(
  'pgtap.minimisation.open_stale', 'webhook', 'critical',
  '{"discrepancy_count": 2, "sample": [{"subscription": "sub_5"}, {"subscription": "sub_7"}]}'::jsonb,
  true, '2026-12-22T01:00:00Z', array['unknown_price:dddddddddddd', 'unknown_price:eeeeeeeeeeee']
);
select is(
  pg_temp.state('pgtap.minimisation.open_stale'),
  'open:updated:pending:v2',
  'passage actif après la remise à NULL : rappel (updated), pas d''aggravation (escalated)'
);
select ok(
  pg_temp.members('pgtap.minimisation.open_stale')
    = array['unknown_price:dddddddddddd', 'unknown_price:eeeeeeeeeeee']
    and pg_temp.details('pgtap.minimisation.open_stale') -> 'sample' -> 1 ->> 'subscription' = 'sub_7',
  'passage actif après la remise à NULL : l''ensemble et l''échantillon du moment sont reposés'
);

-- ---------------------------------------------------------------------------------------------------------------
-- 4. Corps reconnus par la garde de la migration, droits inchangés.
-- ---------------------------------------------------------------------------------------------------------------
select is(
  (
    select md5(prosrc)
    from pg_proc
    where oid = 'app_private.sync_operational_alert(text,text,text,jsonb,boolean,timestamptz,text[])'::regprocedure
  ),
  '440653bc186a557a4af13622c6d2246c',
  'le corps de sync_operational_alert est celui que la garde reconnaît à une seconde application'
);
select is(
  (
    select md5(prosrc)
    from pg_proc
    where oid = 'app_private.purge_expired_operational_data(timestamptz)'::regprocedure
  ),
  '095348b2861b238e8ec04e2b4651e0f4',
  'le corps de purge_expired_operational_data est celui que la garde reconnaît à une seconde application'
);
select ok(
  (
    select bool_and(
      procedure_row.prosecdef and procedure_row.proconfig = array['search_path=""']
    )
    from pg_proc procedure_row
    where procedure_row.oid in (
      'app_private.sync_operational_alert(text,text,text,jsonb,boolean,timestamptz,text[])'::regprocedure,
      'app_private.purge_expired_operational_data(timestamptz)'::regprocedure
    )
  ),
  'les deux fonctions restent SECURITY DEFINER à search_path vide'
);
select ok(
  not has_function_privilege(
    'anon', 'app_private.sync_operational_alert(text,text,text,jsonb,boolean,timestamptz,text[])', 'execute'
  )
  and not has_function_privilege(
    'service_role',
    'app_private.sync_operational_alert(text,text,text,jsonb,boolean,timestamptz,text[])',
    'execute'
  )
  and has_function_privilege(
    'service_role', 'app_private.purge_expired_operational_data(timestamptz)', 'execute'
  )
  and not has_function_privilege(
    'anon', 'app_private.purge_expired_operational_data(timestamptz)', 'execute'
  )
  and not has_function_privilege(
    'authenticated', 'app_private.purge_expired_operational_data(timestamptz)', 'execute'
  ),
  'droits inchangés : sync fermée à tous les rôles de l''API, purge au seul service_role'
);

select * from finish();

rollback;

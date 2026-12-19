-- 20261231100000 : les identifiants d'une alerte d'exploitation sont effacés quand elle se referme, et son détail
-- 90 jours plus tard.
--   * à la résolution, app_private.sync_operational_alert retire de details la clé réservée aux identifiants
--     (« sample ») et remet notification_members à NULL ; le reste du détail est gardé ;
--   * une réouverture après la résolution notifie normalement (opened) et repose un ensemble de membres ;
--   * app_private.purge_expired_operational_data vide détail et membres des alertes résolues depuis plus de
--     90 jours, garde la ligne (clé, statut, dates) et ne touche ni une alerte ouverte ni une alerte plus récente.
begin;

select plan(21);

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
  'pgtap.951.billing', 'webhook', 'critical',
  '{"discrepancy_count": 2, "kinds": {"stripe_access_database_closed": 2},
    "sample": [{"kind": "stripe_access_database_closed", "subscription": "sub_1", "user": "user-1"}]}'::jsonb,
  true, '2026-12-20T05:20:00Z', array['stripe_access_database_closed:aaaaaaaaaaaa']
);
select pg_temp.deliver('pgtap.951.billing', '2026-12-20T05:30:00Z');

-- Premier passage sans écart : l'incident devient inactif, il est encore ouvert.
select app_private.sync_operational_alert(
  'pgtap.951.billing', 'webhook', 'critical', '{"discrepancy_count": 0, "sample": []}'::jsonb, false,
  '2026-12-21T05:20:00Z', '{}'::text[]
);
select ok(
  pg_temp.details('pgtap.951.billing') ? 'sample'
    and pg_temp.members('pgtap.951.billing') = array['stripe_access_database_closed:aaaaaaaaaaaa'],
  'tant que l''alerte est ouverte, l''échantillon et les membres se lisent en base'
);

-- Deuxième passage sans écart, deux heures plus tard au moins : résolution.
select app_private.sync_operational_alert(
  'pgtap.951.billing', 'webhook', 'critical', '{"discrepancy_count": 0, "sample": []}'::jsonb, false,
  '2026-12-22T05:20:00Z', '{}'::text[]
);
select is(
  pg_temp.state('pgtap.951.billing'),
  'resolved:resolved:pending:v2',
  'l''alerte se referme et met en file « Incident résolu »'
);
select ok(
  not (pg_temp.details('pgtap.951.billing') ? 'sample'),
  'à la résolution, la clé réservée aux identifiants disparaît du détail'
);
select is(
  pg_temp.details('pgtap.951.billing'),
  '{"discrepancy_count": 2, "kinds": {"stripe_access_database_closed": 2}}'::jsonb,
  'le reste du détail (nombres, types) est gardé tel quel'
);
select ok(
  pg_temp.members('pgtap.951.billing') is null,
  'à la résolution, l''ensemble notifié est remis à NULL'
);
select is(
  (
    select details
    from public.claim_operational_alert_notifications(20, '2026-12-22T05:21:00Z')
    where alert_key = 'pgtap.951.billing'
  ),
  '{"discrepancy_count": 2, "kinds": {"stripe_access_database_closed": 2}}'::jsonb,
  '« Incident résolu » part sans la clé réservée'
);
select public.complete_operational_alert_notification(
  'pgtap.951.billing', 2, true, null, '2026-12-22T05:22:00Z'
);

-- Une alerte sans clé réservée ni membres garde tout son détail à la résolution.
select app_private.sync_operational_alert(
  'pgtap.951.plain', 'cron', 'warning', '{"late_count": 3}'::jsonb, true, '2026-12-20T08:00:00Z'
);
select app_private.sync_operational_alert(
  'pgtap.951.plain', 'cron', 'warning', '{"late_count": 0}'::jsonb, false, '2026-12-20T09:00:00Z'
);
select app_private.sync_operational_alert(
  'pgtap.951.plain', 'cron', 'warning', '{"late_count": 0}'::jsonb, false, '2026-12-20T11:00:00Z'
);
select is(
  pg_temp.state('pgtap.951.plain') || ' ' || pg_temp.details('pgtap.951.plain')::text,
  'resolved:resolved:pending:v2 {"late_count": 3}',
  'sans clé réservée, la résolution ne touche pas le détail'
);

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Réouverture après la résolution (ensemble nul) : notification normale, nouvel ensemble.
-- ---------------------------------------------------------------------------------------------------------------
select app_private.sync_operational_alert(
  'pgtap.951.billing', 'webhook', 'critical',
  '{"discrepancy_count": 1, "sample": [{"kind": "unknown_price", "subscription": "sub_2", "user": "user-2"}]}'::jsonb,
  true, '2026-12-23T05:20:00Z', array['unknown_price:bbbbbbbbbbbb']
);
select is(
  pg_temp.state('pgtap.951.billing'),
  'open:opened:pending:v3',
  'la réouverture part comme opened, version + 1'
);
select is(
  pg_temp.members('pgtap.951.billing'),
  array['unknown_price:bbbbbbbbbbbb'],
  'la réouverture repose l''ensemble du moment'
);
select ok(
  pg_temp.details('pgtap.951.billing') -> 'sample' -> 0 ->> 'subscription' = 'sub_2',
  'la réouverture repose l''échantillon du moment'
);

select pg_temp.deliver('pgtap.951.billing', '2026-12-23T05:30:00Z');
select app_private.sync_operational_alert(
  'pgtap.951.billing', 'webhook', 'critical', '{"discrepancy_count": 2}'::jsonb, true,
  '2026-12-23T06:00:00Z', array['unknown_price:bbbbbbbbbbbb', 'unknown_price:cccccccccccc']
);
select is(
  pg_temp.state('pgtap.951.billing') || ' ' || array_to_string(pg_temp.members('pgtap.951.billing'), ','),
  'open:escalated:pending:v4 unknown_price:bbbbbbbbbbbb,unknown_price:cccccccccccc',
  'après la réouverture, un nouvel écart est une aggravation, comme avant la résolution'
);

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Purge à 90 jours (app_private.purge_expired_operational_data, partie de run_data_retention).
-- ---------------------------------------------------------------------------------------------------------------
delete from public.operational_alerts;

insert into public.operational_alerts (
  alert_key, category, severity, status, details, first_seen_at, last_seen_at, resolved_at,
  notification_event, notification_status, notification_members
) values
  ('pgtap.951.resolved_91d', 'webhook', 'critical', 'resolved', '{"discrepancy_count": 2}'::jsonb,
   '2026-09-01T05:20:00Z', '2026-09-20T05:20:00Z', '2026-12-22T00:00:00Z'::timestamptz - interval '91 days',
   'resolved', 'delivered', array['x:aaaaaaaaaaaa']),
  ('pgtap.951.resolved_89d', 'webhook', 'critical', 'resolved', '{"discrepancy_count": 2}'::jsonb,
   '2026-09-01T05:20:00Z', '2026-09-22T05:20:00Z', '2026-12-22T00:00:00Z'::timestamptz - interval '89 days',
   'resolved', 'delivered', array['x:aaaaaaaaaaaa']),
  ('pgtap.951.resolved_empty', 'cron', 'warning', 'resolved', '{}'::jsonb,
   '2026-01-01T00:00:00Z', '2026-01-02T00:00:00Z', '2026-01-02T00:00:00Z', 'resolved', 'delivered', null);

-- Une alerte résolue il y a 120 jours puis rouverte : ouverte, elle n'a plus de date de résolution.
insert into public.operational_alerts (
  alert_key, category, severity, status, details, first_seen_at, last_seen_at, resolved_at,
  notification_event, notification_status
) values (
  'pgtap.951.open', 'cron', 'critical', 'resolved', '{}'::jsonb, '2026-06-01T00:00:00Z',
  '2026-08-24T00:00:00Z', '2026-08-24T00:00:00Z', 'resolved', 'delivered'
);
select app_private.sync_operational_alert(
  'pgtap.951.open', 'cron', 'critical', '{"stale_job_count": 1, "stale_jobs": ["sale-results"]}'::jsonb,
  true, '2026-12-21T08:00:00Z', array['sale-results']
);

select is(
  app_private.purge_expired_operational_data('2026-12-22T00:00:00Z') -> 'operational_alert_details',
  '1'::jsonb,
  'la purge vide une seule alerte : celle résolue depuis plus de 90 jours dont le détail n''est pas déjà vide'
);
select ok(
  (
    select details = '{}'::jsonb and notification_members is null
    from public.operational_alerts
    where alert_key = 'pgtap.951.resolved_91d'
  ),
  'résolue depuis 91 jours : détail vidé, membres remis à NULL'
);
select ok(
  (
    select status = 'resolved'
      and category = 'webhook'
      and severity = 'critical'
      and first_seen_at = '2026-09-01T05:20:00Z'
      and last_seen_at = '2026-09-20T05:20:00Z'
      and resolved_at = '2026-12-22T00:00:00Z'::timestamptz - interval '91 days'
    from public.operational_alerts
    where alert_key = 'pgtap.951.resolved_91d'
  ),
  'résolue depuis 91 jours : la ligne garde sa clé, son statut et ses dates'
);
select ok(
  (
    select details = '{"discrepancy_count": 2}'::jsonb and notification_members = array['x:aaaaaaaaaaaa']
    from public.operational_alerts
    where alert_key = 'pgtap.951.resolved_89d'
  ),
  'résolue depuis 89 jours : rien ne change'
);
select ok(
  (
    select status = 'open'
      and details = '{"stale_job_count": 1, "stale_jobs": ["sale-results"]}'::jsonb
      and notification_members = array['sale-results']
    from public.operational_alerts
    where alert_key = 'pgtap.951.open'
  ),
  'une alerte ouverte n''est pas touchée, même résolue il y a plus de 90 jours avant sa réouverture'
);
select is(
  app_private.purge_expired_operational_data('2026-12-22T00:00:00Z') -> 'operational_alert_details',
  '0'::jsonb,
  'un second passage ne réécrit rien'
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
  '2fae1cb4cd9eed208a35f6f0b4e5641d',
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

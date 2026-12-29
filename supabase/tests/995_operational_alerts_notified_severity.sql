-- 20270105000800 : notified_severity garde la gravité de la dernière notification remise, ce qui distingue un
-- avertissement devenu critique (à envoyer tout de suite) du rappel de 24 heures d'une critique.
begin;

select plan(13);

delete from public.operational_alerts;

create function pg_temp.pass(p_severity text, p_active boolean, p_now timestamptz) returns void
language sql as $$
  select app_private.sync_operational_alert('test.alert', 'cron', p_severity, '{}'::jsonb, p_active, p_now);
$$;

create function pg_temp.deliver(p_success boolean, p_now timestamptz) returns void
language sql as $$
  select public.complete_operational_alert_notification(
    claimed.alert_key, claimed.notification_version, p_success, 'panne', p_now)
  from public.claim_operational_alert_notifications(10, p_now) as claimed;
$$;

create function pg_temp.state() returns text
language sql as $$
  select severity || ':' || notification_event || ':' || notification_status || ':'
    || coalesce(notified_severity, 'aucune')
  from public.operational_alerts where alert_key = 'test.alert';
$$;

select pg_temp.pass('warning', true, '2027-01-05T10:00:00Z');
select is(pg_temp.state(), 'warning:opened:pending:aucune', 'rien n''est annoncé avant la remise');

select pg_temp.deliver(false, '2027-01-05T10:01:00Z');
select is(pg_temp.state(), 'warning:opened:failed:aucune', 'une remise en échec n''annonce rien');

select pg_temp.deliver(true, '2027-01-05T10:15:00Z');
select is(pg_temp.state(), 'warning:opened:delivered:warning', 'la gravité remise est gardée');

select pg_temp.pass('critical', true, '2027-01-05T10:30:00Z');
select is(pg_temp.state(), 'critical:updated:pending:warning', 'devenue critique : annoncée comme avertissement seulement');

select pg_temp.deliver(true, '2027-01-05T10:31:00Z');
select pg_temp.pass('critical', true, '2027-01-06T10:45:00Z');
select is(pg_temp.state(), 'critical:updated:pending:critical', 'rappel de 24 heures : déjà annoncée comme critique');

select pg_temp.deliver(true, '2027-01-06T10:46:00Z');
select pg_temp.pass('warning', true, '2027-01-06T11:00:00Z');
select pg_temp.deliver(true, '2027-01-06T11:01:00Z');
select pg_temp.pass('critical', true, '2027-01-06T11:15:00Z');
select is(pg_temp.state(), 'critical:updated:pending:warning', 'redescendue puis remontée : de nouveau à annoncer');

-- La gravité change entre la réservation et la confirmation : la confirmation tardive ne vaut pas pour elle.
create temporary table claimed as
  select * from public.claim_operational_alert_notifications(10, '2027-01-06T11:16:00Z');
select pg_temp.pass('warning', true, '2027-01-06T11:17:00Z');
select pg_temp.pass('critical', true, '2027-01-06T11:18:00Z');
select public.complete_operational_alert_notification(
  alert_key, notification_version, true, null, '2027-01-06T11:19:00Z') from claimed;
select is(pg_temp.state(), 'critical:updated:pending:warning',
  'gravité changée après la réservation : la confirmation tardive n''annonce rien');

-- Refermée puis rouverte : la gravité annoncée reste celle de l'incident précédent, notified_at le dit.
select pg_temp.deliver(true, '2027-01-06T11:20:00Z');
select pg_temp.pass('critical', false, '2027-01-06T12:00:00Z');
select pg_temp.pass('critical', false, '2027-01-06T14:30:00Z');
select pg_temp.deliver(true, '2027-01-06T14:31:00Z');
select is(pg_temp.state(), 'critical:resolved:delivered:critical', 'la fermeture est remise');
select pg_temp.pass('critical', true, '2027-01-07T09:00:00Z');
select is(pg_temp.state(), 'critical:opened:pending:critical', 'rouverte : une ouverture, pas un rappel');
select is(
  (select notified_at < reopened_at from public.operational_alerts where alert_key = 'test.alert'),
  true, 'la dernière remise précède la réouverture : pas encore annoncée pour cet incident');

select is(
  has_function_privilege('service_role',
    'public.complete_operational_alert_notification(text,bigint,boolean,text,timestamptz)', 'execute'),
  true, 'service_role garde la fonction');
select is(
  has_function_privilege('authenticated',
    'public.complete_operational_alert_notification(text,bigint,boolean,text,timestamptz)', 'execute'),
  false, 'un compte ne l''a pas');
select is(
  has_function_privilege('anon',
    'public.complete_operational_alert_notification(text,bigint,boolean,text,timestamptz)', 'execute'),
  false, 'un visiteur ne l''a pas');

select * from finish();
rollback;

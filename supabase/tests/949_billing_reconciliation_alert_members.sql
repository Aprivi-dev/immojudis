-- 20261229100100 : public.sync_billing_reconciliation_alert passe un ensemble de membres (un par écart non attendu)
-- à app_private.sync_operational_alert. Un nouvel écart sur une alerte ouverte et déjà notifiée envoie « Incident
-- aggravé » ; le même ensemble ne renotifie pas ; l'appel à deux arguments nommés de l'ancien code reste accepté ;
-- 500 membres au plus par appel, dans l'ordre binaire ; serveur seul.
begin;

select plan(20);

delete from public.operational_alerts where alert_key = 'billing.reconciliation.mismatch';

create function pg_temp.state() returns text
language sql as $$
  select status || ':' || notification_event || ':' || notification_status || ':v' || notification_version
  from public.operational_alerts
  where alert_key = 'billing.reconciliation.mismatch';
$$;

create function pg_temp.members() returns text[]
language sql as $$
  select notification_members from public.operational_alerts
  where alert_key = 'billing.reconciliation.mismatch';
$$;

-- Remise de la notification en attente (comme complete_operational_alert_notification réussi).
create function pg_temp.deliver() returns void
language sql as $$
  update public.operational_alerts
  set notification_status = 'delivered', notified_at = statement_timestamp(), notification_claimed_at = null
  where alert_key = 'billing.reconciliation.mismatch';
$$;

-- Signature, droits, réglages ------------------------------------------------------------------------------------

select is(
  (
    select md5(prosrc)
    from pg_proc
    where oid = 'public.sync_billing_reconciliation_alert(boolean,jsonb,text[])'::regprocedure
  ),
  '60dda9c134fd0bbfe0148b64821b8226',
  'le corps est celui que la garde de la migration reconnaît à une seconde application'
);

select ok(
  to_regprocedure('public.sync_billing_reconciliation_alert(boolean,jsonb,text[])') is not null
    and to_regprocedure('public.sync_billing_reconciliation_alert(boolean,jsonb)') is null,
  'la fonction prend p_members ; l''ancienne signature à deux arguments est supprimée'
);

select ok(
  (
    select prosecdef and proconfig = array['search_path=""']
    from pg_proc
    where oid = 'public.sync_billing_reconciliation_alert(boolean,jsonb,text[])'::regprocedure
  ),
  'security definer, search_path vide'
);

select ok(
  has_function_privilege(
    'service_role', 'public.sync_billing_reconciliation_alert(boolean,jsonb,text[])', 'execute'
  )
    and not has_function_privilege(
      'anon', 'public.sync_billing_reconciliation_alert(boolean,jsonb,text[])', 'execute'
    )
    and not has_function_privilege(
      'authenticated', 'public.sync_billing_reconciliation_alert(boolean,jsonb,text[])', 'execute'
    ),
  'service_role seul exécute la fonction'
);

set local role anon;
select throws_ok(
  $$select public.sync_billing_reconciliation_alert(true, '{}'::jsonb, array['unknown_price:000000000000'])$$,
  '42501',
  null,
  'un visiteur ne peut pas ouvrir l''alerte'
);
reset role;

set local role authenticated;
select throws_ok(
  $$select public.sync_billing_reconciliation_alert(true, '{}'::jsonb, array['unknown_price:000000000000'])$$,
  '42501',
  null,
  'un compte connecté ne peut pas ouvrir l''alerte'
);
reset role;

-- Ouverture, aggravation, même ensemble -------------------------------------------------------------------------

select public.sync_billing_reconciliation_alert(
  true,
  '{"discrepancy_count": 1}'::jsonb,
  array['stripe_access_database_closed:aaaaaaaaaaaa']
);
select is(
  pg_temp.state() || ' ' || pg_temp.members()::text,
  'open:opened:pending:v1 {stripe_access_database_closed:aaaaaaaaaaaa}',
  'le premier écart ouvre l''alerte avec son membre'
);

select pg_temp.deliver();
select public.sync_billing_reconciliation_alert(
  true,
  '{"discrepancy_count": 2}'::jsonb,
  array['unknown_price:bbbbbbbbbbbb', 'stripe_access_database_closed:aaaaaaaaaaaa']
);
select is(
  pg_temp.state(),
  'open:escalated:pending:v2',
  'un nouvel écart sur une alerte ouverte et déjà notifiée envoie « Incident aggravé »'
);
select is(
  pg_temp.members(),
  array['stripe_access_database_closed:aaaaaaaaaaaa', 'unknown_price:bbbbbbbbbbbb'],
  'le nouvel écart rejoint l''ensemble notifié'
);

select pg_temp.deliver();
select public.sync_billing_reconciliation_alert(
  true,
  '{"discrepancy_count": 2}'::jsonb,
  array['stripe_access_database_closed:aaaaaaaaaaaa', 'unknown_price:bbbbbbbbbbbb']
);
select is(
  pg_temp.state(),
  'open:escalated:delivered:v2',
  'le même ensemble ne renotifie pas'
);

-- L'appel de l'ancien code : deux arguments nommés ----------------------------------------------------------------

select lives_ok(
  $$select public.sync_billing_reconciliation_alert(
      p_active => true,
      p_details => '{"discrepancy_count": 3}'::jsonb
    )$$,
  'un appel à deux arguments nommés est encore accepté'
);
select is(
  pg_temp.state() || ' ' || pg_temp.members()::text,
  'open:escalated:delivered:v2 {stripe_access_database_closed:aaaaaaaaaaaa,unknown_price:bbbbbbbbbbbb}',
  'sans p_members, rien ne part et l''ensemble notifié ne bouge pas'
);
select is(
  (select details ->> 'discrepancy_count' from public.operational_alerts
   where alert_key = 'billing.reconciliation.mismatch'),
  '3',
  'le détail est tout de même mis à jour'
);

-- Borne : 500 membres au plus, les premiers dans l'ordre binaire, sans NULL ni doublon --------------------------

delete from public.operational_alerts where alert_key = 'billing.reconciliation.mismatch';
select public.sync_billing_reconciliation_alert(
  true,
  '{"discrepancy_count": 601}'::jsonb,
  array_cat(
    array['unknown_price:000000000000', null, 'unknown_price:000000000000'],
    array(select 'user_mismatch:' || lpad(n::text, 12, '0') from generate_series(600, 1, -1) as n)
  )
);
select is(
  cardinality(pg_temp.members()),
  500,
  'au-delà de 500 membres, seuls 500 sont gardés'
);
select is(
  pg_temp.members(),
  array_prepend(
    'unknown_price:000000000000',
    array(select 'user_mismatch:' || lpad(n::text, 12, '0') from generate_series(1, 499) as n)
  ),
  'ce sont les 500 premiers dans l''ordre binaire, sans NULL ni doublon'
);

delete from public.operational_alerts where alert_key = 'billing.reconciliation.mismatch';
select public.sync_billing_reconciliation_alert(
  true,
  '{"discrepancy_count": 2}'::jsonb,
  array['unknown_price:bbbbbbbbbbbb', null, 'unknown_price:aaaaaaaaaaaa', 'unknown_price:aaaaaaaaaaaa']
);
select is(
  pg_temp.members(),
  array['unknown_price:aaaaaaaaaaaa', 'unknown_price:bbbbbbbbbbbb'],
  'sous la borne, le NULL et le doublon sont retirés : deux membres exactement'
);

delete from public.operational_alerts where alert_key = 'billing.reconciliation.mismatch';
select public.sync_billing_reconciliation_alert(
  true,
  '{"discrepancy_count": 500}'::jsonb,
  array_append(
    array(select 'user_mismatch:' || lpad(n::text, 12, '0') from generate_series(1, 500) as n),
    null
  )
);
select is(
  cardinality(pg_temp.members()),
  500,
  'un NULL ne prend aucune des 500 places'
);

-- Ordre binaire, quelle que soit la collation de la base : « Z » passe avant « m » (l'ordre linguistique les
-- inverse et garderait le 500e « m » à la place de « Z »).
delete from public.operational_alerts where alert_key = 'billing.reconciliation.mismatch';
select public.sync_billing_reconciliation_alert(
  true,
  '{"discrepancy_count": 501}'::jsonb,
  array_append(
    array(select 'm:' || lpad(n::text, 12, '0') from generate_series(1, 500) as n),
    'Z:000000000000'
  )
);
select ok(
  'Z:000000000000' = any (pg_temp.members()) and not ('m:000000000500' = any (pg_temp.members())),
  'les 500 premiers le sont dans l''ordre binaire, pas dans l''ordre linguistique'
);

-- Inchangé : troncature du détail, état obligatoire -------------------------------------------------------------

select public.sync_billing_reconciliation_alert(
  true,
  jsonb_build_object('discrepancy_count', 7, 'sample', repeat('x', 20000)),
  array['unknown_price:000000000000']
);
select is(
  (select details from public.operational_alerts where alert_key = 'billing.reconciliation.mismatch'),
  '{"truncated_details": true, "discrepancy_count": 7}'::jsonb,
  'un détail de plus de 16 Ko est tronqué au nombre d''écarts'
);

select throws_ok(
  $$select public.sync_billing_reconciliation_alert(null, '{}'::jsonb, array['unknown_price:000000000000'])$$,
  '22023',
  null,
  'l''état de l''alerte est obligatoire'
);

select * from finish();
rollback;

-- Paiements et accès payants (20261221100000) pour la page « Pilotage » : service_role seul, jeu de clés
-- exact, des entiers seulement, aucun identifiant ni adresse dans la réponse, administrateurs exclus de
-- chaque compteur, achat remboursé jamais compté comme payé, accès accordé à la main compté à part, bornes
-- des fenêtres, date illisible ignorée, p_now nul. Les chiffres sont des écarts entre des relevés pris
-- entre les étapes des données de test, pour ne pas dépendre de ce que la base contient.
begin;

select plan(17);

-- Structure et droits ------------------------------------------------------------------------------
select ok(
  not has_function_privilege('anon', 'public.admin_pilotage_billing(timestamptz)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.admin_pilotage_billing(timestamptz)', 'EXECUTE')
  and not has_function_privilege('public', 'public.admin_pilotage_billing(timestamptz)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.admin_pilotage_billing(timestamptz)', 'EXECUTE'),
  'the billing indicators are for the server (service role) only'
);
select is(
  (select p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=""']
     from pg_proc p
    where p.oid = 'public.admin_pilotage_billing(timestamptz)'::regprocedure),
  true,
  'the billing indicators are stable, security definer and have an empty search_path'
);
set local role authenticated;
set local "request.jwt.claims" = '{"sub":"c9420000-0000-4000-8000-000000000001","role":"authenticated"}';
select throws_ok(
  $$select public.admin_pilotage_billing()$$, '42501', null,
  'a signed-in account cannot read the billing indicators'
);
reset role;
set local "request.jwt.claims" = '';

-- Relevés ---------------------------------------------------------------------------------------------
-- before   : avant les données de test ;
-- paid     : après deux achats payés ;
-- reversed : après trois achats payés puis remboursé, contesté et au litige perdu ;
-- others   : après les achats non payés, les déblocages et les abonnements ;
-- admins   : après les mêmes données pour deux administrateurs ;
-- outside  : après des données hors des fenêtres, sans accès ou à la date illisible ;
-- edges    : après des achats payés exactement aux bornes des fenêtres.
-- p_now = 10/11/2026 12:00 UTC : 7 jours depuis le 03/11 12:00, 30 jours depuis le 11/10 12:00.
create temporary table pgtap_942_billing (label text, billing jsonb) on commit drop;
grant all on table pgtap_942_billing to public;

create function pg_temp.snapshot(p_label text)
returns void
language sql
as $$
  insert into pgtap_942_billing
  select p_label, public.admin_pilotage_billing('2026-11-10T12:00:00Z'::timestamptz);
$$;

-- Les compteurs qui ont changé entre deux relevés : « 7.clé » et « 30.clé » pour les fenêtres,
-- « now.clé » pour les abonnements à l'instant. Rien n'a changé : objet vide.
create function pg_temp.deltas(p_from text, p_to text)
returns jsonb
language sql
as $$
  with flat as (
    select t.label, (w ->> 'days') || '.' || e.key as key, e.value::bigint as value
    from pgtap_942_billing t,
      jsonb_array_elements(t.billing -> 'windows') w,
      jsonb_each_text(w - 'days') e
    union all
    select t.label, 'now.' || e.key, e.value::bigint
    from pgtap_942_billing t, jsonb_each_text(t.billing -> 'subscriptions') e
  )
  select coalesce(jsonb_object_agg(t_to.key, t_to.value - t_from.value), '{}'::jsonb)
  from flat t_from
  join flat t_to on t_to.key = t_from.key
  where t_from.label = p_from and t_to.label = p_to and t_to.value <> t_from.value;
$$;

select pg_temp.snapshot('before');

-- Comptes : 1 à 3 achètent ; 4 à 11 ont un abonnement Analyse (11 sans abonnement Stripe, accès accordé à
-- la main) ; 12 a un abonnement dont la période est finie ; 13 et 14 sont administrateurs ; 15 a un
-- abonnement Stripe sur l'offre Découverte ; 16 a des dates illisibles ; 17 achète aux bornes.
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
)
select format('c9420000-0000-4000-8000-%s', lpad(n::text, 12, '0'))::uuid,
  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
  format('billing-%s@example.test', n), '', '2026-01-05T08:00:00Z',
  '2026-01-05T08:00:00Z', now(), '{}'::jsonb, '{}'::jsonb
from generate_series(1, 17) as n;

update public.user_profiles set user_role = 'admin'
where user_id in ('c9420000-0000-4000-8000-000000000013', 'c9420000-0000-4000-8000-000000000014');

insert into public.auction_sales (id, source_name, source_url, title, status, sale_date)
select format('c9420000-1000-4000-8000-%s', lpad(n::text, 12, '0'))::uuid, 'billing-942',
  'https://example.test/s942/' || n, 'Billing sale ' || n, 'upcoming', '2099-01-01 12:00:00Z'
from generate_series(1, 6) as n;

-- Payés : 1 en vente débloquée le 08/11 (7 et 30 jours), 1 en crédit le 20/10 (30 jours).
insert into public.sale_unlock_purchases (
  id, user_id, sale_id, payment_intent_id, amount_cents, currency, state, outcome, paid_at, created_at
) values
  ('c9420000-3000-4000-8000-000000000011', 'c9420000-0000-4000-8000-000000000001',
   'c9420000-1000-4000-8000-000000000001', 'pi_942_11', 1900, 'eur', 'paid', 'unlocked',
   '2026-11-08T10:00:00Z', '2026-11-08T09:55:00Z'),
  ('c9420000-3000-4000-8000-000000000012', 'c9420000-0000-4000-8000-000000000001',
   'c9420000-1000-4000-8000-000000000002', 'pi_942_12', 1900, 'eur', 'paid', 'credit',
   '2026-10-20T10:00:00Z', '2026-10-20T09:55:00Z');

select pg_temp.snapshot('paid');

-- Payés puis remboursé (09/11), contesté (25/10) et au litige perdu (05/11).
insert into public.sale_unlock_purchases (
  user_id, sale_id, payment_intent_id, amount_cents, currency, state, outcome, paid_at, created_at
) values
  ('c9420000-0000-4000-8000-000000000002', 'c9420000-1000-4000-8000-000000000001', 'pi_942_21',
   1900, 'eur', 'refunded', 'unlocked', '2026-11-09T10:00:00Z', '2026-11-09T09:55:00Z'),
  ('c9420000-0000-4000-8000-000000000002', 'c9420000-1000-4000-8000-000000000002', 'pi_942_22',
   1900, 'eur', 'disputed', 'unlocked', '2026-10-25T10:00:00Z', '2026-10-25T09:55:00Z'),
  ('c9420000-0000-4000-8000-000000000002', 'c9420000-1000-4000-8000-000000000003', 'pi_942_23',
   1900, 'eur', 'dispute_lost', 'credit', '2026-11-05T10:00:00Z', '2026-11-05T09:55:00Z');

select pg_temp.snapshot('reversed');

-- Paiements démarrés non payés : en attente (09/11), expiré (15/10).
insert into public.sale_unlock_purchases (
  user_id, sale_id, payment_intent_id, amount_cents, currency, state, outcome, paid_at, created_at
) values
  ('c9420000-0000-4000-8000-000000000003', 'c9420000-1000-4000-8000-000000000001', null,
   1900, 'eur', 'pending', null, null, '2026-11-09T09:55:00Z'),
  ('c9420000-0000-4000-8000-000000000003', 'c9420000-1000-4000-8000-000000000002', null,
   1900, 'eur', 'expired', null, null, '2026-10-15T09:55:00Z');

-- Déblocages : gratuit le 09/11, acheté le 08/11, par crédit le 21/10.
insert into public.user_sale_unlocks (user_id, sale_id, unlocked_at, source, purchase_id)
values
  ('c9420000-0000-4000-8000-000000000001', 'c9420000-1000-4000-8000-000000000003',
   '2026-11-09T10:00:00Z', 'free', null),
  ('c9420000-0000-4000-8000-000000000001', 'c9420000-1000-4000-8000-000000000001',
   '2026-11-08T10:00:00Z', 'purchase', 'c9420000-3000-4000-8000-000000000011'),
  ('c9420000-0000-4000-8000-000000000001', 'c9420000-1000-4000-8000-000000000004',
   '2026-10-21T10:00:00Z', 'credit', 'c9420000-3000-4000-8000-000000000012');

-- Abonnements Analyse : 4 actif (créé chez Stripe le 08/11), 5 actif à résiliation programmée (créé le
-- 01/10), 6 impayé dans son délai de grâce (créé le 15/10), 7 suspendu, 8 en essai (créé le 06/11),
-- 9 résilié (demande du 09/11), 10 expiré (créé le 07/11, premier paiement jamais abouti, demande du
-- 20/10), 11 accès accordé à la main.
insert into public.user_subscriptions (
  user_id, plan_code, status, stripe_subscription_id, current_period_end, metadata
) values
  ('c9420000-0000-4000-8000-000000000004', 'analyse', 'active', 'sub_942_4', now() + interval '20 days',
   '{"stripe_subscription_created_at": "2026-11-08T10:00:00.000Z", "cancel_at_period_end": false, "canceled_at": null}'),
  ('c9420000-0000-4000-8000-000000000005', 'analyse', 'active', 'sub_942_5', now() + interval '20 days',
   '{"stripe_subscription_created_at": "2026-10-01T10:00:00.000Z", "cancel_at_period_end": true, "canceled_at": "2026-11-09T10:00:00.000Z"}'),
  ('c9420000-0000-4000-8000-000000000006', 'analyse', 'past_due', 'sub_942_6', now() - interval '2 days',
   '{"stripe_subscription_created_at": "2026-10-15T10:00:00.000Z", "cancel_at_period_end": false}'),
  ('c9420000-0000-4000-8000-000000000007', 'analyse', 'paused', 'sub_942_7', now() + interval '20 days',
   '{"stripe_subscription_created_at": "2026-09-01T10:00:00.000Z"}'),
  ('c9420000-0000-4000-8000-000000000008', 'analyse', 'trialing', 'sub_942_8', now() + interval '5 days',
   '{"stripe_subscription_created_at": "2026-11-06T10:00:00.000Z"}'),
  ('c9420000-0000-4000-8000-000000000009', 'analyse', 'cancelled', 'sub_942_9', now() - interval '1 day',
   '{"stripe_subscription_created_at": "2026-09-01T10:00:00.000Z", "canceled_at": "2026-11-09T10:00:00.000Z"}'),
  ('c9420000-0000-4000-8000-000000000010', 'analyse', 'expired', 'sub_942_10', now() - interval '1 day',
   '{"stripe_subscription_created_at": "2026-11-07T10:00:00.000Z", "canceled_at": "2026-10-20T10:00:00.000Z"}'),
  ('c9420000-0000-4000-8000-000000000011', 'analyse', 'active', null, now() + interval '30 days',
   '{"manual_grant": {"source": "admin"}}');

select pg_temp.snapshot('others');

-- Les mêmes données pour les administrateurs 13 et 14 : comptées nulle part.
insert into public.sale_unlock_purchases (
  user_id, sale_id, payment_intent_id, amount_cents, currency, state, outcome, paid_at, created_at
) values
  ('c9420000-0000-4000-8000-000000000013', 'c9420000-1000-4000-8000-000000000001', 'pi_942_131',
   1900, 'eur', 'paid', 'unlocked', '2026-11-08T10:00:00Z', '2026-11-08T09:55:00Z'),
  ('c9420000-0000-4000-8000-000000000013', 'c9420000-1000-4000-8000-000000000002', 'pi_942_132',
   1900, 'eur', 'paid', 'credit', '2026-11-08T10:00:00Z', '2026-11-08T09:55:00Z'),
  ('c9420000-0000-4000-8000-000000000013', 'c9420000-1000-4000-8000-000000000003', 'pi_942_133',
   1900, 'eur', 'refunded', 'unlocked', '2026-11-08T10:00:00Z', '2026-11-08T09:55:00Z'),
  ('c9420000-0000-4000-8000-000000000013', 'c9420000-1000-4000-8000-000000000004', 'pi_942_134',
   1900, 'eur', 'disputed', 'unlocked', '2026-11-08T10:00:00Z', '2026-11-08T09:55:00Z'),
  ('c9420000-0000-4000-8000-000000000013', 'c9420000-1000-4000-8000-000000000005', 'pi_942_135',
   1900, 'eur', 'dispute_lost', 'credit', '2026-11-08T10:00:00Z', '2026-11-08T09:55:00Z'),
  ('c9420000-0000-4000-8000-000000000013', 'c9420000-1000-4000-8000-000000000006', null,
   1900, 'eur', 'pending', null, null, '2026-11-08T09:55:00Z');

insert into public.user_sale_unlocks (user_id, sale_id, unlocked_at, source, purchase_id)
values
  ('c9420000-0000-4000-8000-000000000013', 'c9420000-1000-4000-8000-000000000001',
   '2026-11-08T10:00:00Z', 'purchase', null),
  ('c9420000-0000-4000-8000-000000000013', 'c9420000-1000-4000-8000-000000000003',
   '2026-11-09T10:00:00Z', 'free', null),
  ('c9420000-0000-4000-8000-000000000013', 'c9420000-1000-4000-8000-000000000004',
   '2026-11-09T10:00:00Z', 'credit', null);

insert into public.user_subscriptions (
  user_id, plan_code, status, stripe_subscription_id, current_period_end, metadata
) values
  ('c9420000-0000-4000-8000-000000000013', 'analyse', 'trialing', 'sub_942_13', now() + interval '5 days',
   '{"stripe_subscription_created_at": "2026-11-08T10:00:00.000Z", "cancel_at_period_end": true}'),
  ('c9420000-0000-4000-8000-000000000014', 'analyse', 'active', null, now() + interval '30 days',
   '{"manual_grant": {"source": "admin"}}');

select pg_temp.snapshot('admins');

-- Hors fenêtres ou sans accès : achat payé après p_now, achat payé avant les 30 jours, déblocage gratuit
-- avant les 30 jours, abonnement actif dont la période est finie (12), abonnement Stripe sur l'offre
-- Découverte, créé et résiliation demandée dans les fenêtres (15), dates illisibles (16).
insert into public.sale_unlock_purchases (
  user_id, sale_id, payment_intent_id, amount_cents, currency, state, outcome, paid_at, created_at
) values
  ('c9420000-0000-4000-8000-000000000003', 'c9420000-1000-4000-8000-000000000003', 'pi_942_31',
   1900, 'eur', 'paid', 'unlocked', '2026-11-11T10:00:00Z', '2026-11-11T09:55:00Z'),
  ('c9420000-0000-4000-8000-000000000003', 'c9420000-1000-4000-8000-000000000004', 'pi_942_32',
   1900, 'eur', 'paid', 'credit', '2026-10-01T10:00:00Z', '2026-10-01T09:55:00Z');

insert into public.user_sale_unlocks (user_id, sale_id, unlocked_at, source)
values ('c9420000-0000-4000-8000-000000000002', 'c9420000-1000-4000-8000-000000000005',
        '2026-10-01T10:00:00Z', 'free');

insert into public.user_subscriptions (
  user_id, plan_code, status, stripe_subscription_id, current_period_end, metadata
) values
  ('c9420000-0000-4000-8000-000000000012', 'analyse', 'active', 'sub_942_12', now() - interval '1 day',
   '{"stripe_subscription_created_at": "2026-09-01T10:00:00.000Z"}'),
  ('c9420000-0000-4000-8000-000000000015', 'decouverte', 'active', 'sub_942_15',
   now() + interval '20 days',
   '{"stripe_subscription_created_at": "2026-11-08T10:00:00.000Z", "cancel_at_period_end": true, "canceled_at": "2026-11-09T10:00:00.000Z"}'),
  ('c9420000-0000-4000-8000-000000000016', 'analyse', 'cancelled', 'sub_942_16', now() - interval '1 day',
   '{"stripe_subscription_created_at": "pas une date", "canceled_at": "n/a"}');

select lives_ok(
  $$select public.admin_pilotage_billing('2026-11-10T12:00:00Z'::timestamptz)$$,
  'an unreadable date in a subscription does not break the indicators'
);
select pg_temp.snapshot('outside');

-- Bornes : payés exactement à p_now - 7 jours (dans les 30 jours seulement), à p_now (dans les deux) et à
-- p_now - 30 jours (dans aucune) ; un dernier il y a une heure, après p_now, pour le test de p_now nul.
insert into public.sale_unlock_purchases (
  user_id, sale_id, payment_intent_id, amount_cents, currency, state, outcome, paid_at, created_at
) values
  ('c9420000-0000-4000-8000-000000000017', 'c9420000-1000-4000-8000-000000000001', 'pi_942_41',
   1900, 'eur', 'paid', 'unlocked', '2026-11-03T12:00:00Z', '2026-11-03T12:00:00Z'),
  ('c9420000-0000-4000-8000-000000000017', 'c9420000-1000-4000-8000-000000000002', 'pi_942_42',
   1900, 'eur', 'paid', 'credit', '2026-11-10T12:00:00Z', '2026-11-10T12:00:00Z'),
  ('c9420000-0000-4000-8000-000000000017', 'c9420000-1000-4000-8000-000000000003', 'pi_942_43',
   1900, 'eur', 'paid', 'unlocked', '2026-10-11T12:00:00Z', '2026-10-11T12:00:00Z'),
  ('c9420000-0000-4000-8000-000000000017', 'c9420000-1000-4000-8000-000000000004', 'pi_942_44',
   1900, 'eur', 'paid', 'credit', now() - interval '1 hour', now() - interval '1 hour');

select pg_temp.snapshot('edges');

-- La réponse -------------------------------------------------------------------------------------------
select is(
  (select array[
     (select string_agg(k, ',' order by k collate "C") from jsonb_object_keys(t.billing) k),
     (select string_agg(k, ',' order by k collate "C") from jsonb_object_keys(t.billing -> 'windows' -> 0) k),
     (select string_agg(k, ',' order by k collate "C") from jsonb_object_keys(t.billing -> 'windows' -> 1) k),
     (select string_agg(k, ',' order by k collate "C") from jsonb_object_keys(t.billing -> 'subscriptions') k),
     (select string_agg(w ->> 'days', ',') from jsonb_array_elements(t.billing -> 'windows') w)
   ] from pgtap_942_billing t where t.label = 'edges'),
  array[
    'subscriptions,windows',
    'cancellations_requested,days,purchases_dispute_lost,purchases_disputed,purchases_paid,purchases_paid_credit,purchases_paid_unlocked,purchases_refunded,purchases_started,subscriptions_started,unlocks_credit,unlocks_free',
    'cancellations_requested,days,purchases_dispute_lost,purchases_disputed,purchases_paid,purchases_paid_credit,purchases_paid_unlocked,purchases_refunded,purchases_started,subscriptions_started,unlocks_credit,unlocks_free',
    'active,cancel_scheduled,manual_grants,past_due,paused,trialing',
    '7,30'
  ],
  'the answer has a closed set of keys: the 7 and 30 day windows, then the subscriptions now'
);
select is(
  (select bool_and(jsonb_typeof(v) = 'number' and (v #>> '{}')::numeric = trunc((v #>> '{}')::numeric)
                   and (v #>> '{}')::numeric >= 0)
     from pgtap_942_billing t,
       lateral (
         select e.value as v
         from jsonb_array_elements(t.billing -> 'windows') w, jsonb_each(w) e
         union all
         select e.value from jsonb_each(t.billing -> 'subscriptions') e
       ) leaves),
  true,
  'every value is a non-negative integer'
);
select is(
  (select bool_or(billing::text ~* '([0-9a-f]{8}-[0-9a-f]{4}-|@|example|billing-|pi_942|sub_942)')
     from pgtap_942_billing),
  false,
  'no account, email address, sale, payment or subscription identifier in the answer'
);

-- Les chiffres -----------------------------------------------------------------------------------------
select is(
  pg_temp.deltas('before', 'paid'),
  '{"7.purchases_started": 1, "7.purchases_paid": 1, "7.purchases_paid_unlocked": 1,
    "30.purchases_started": 2, "30.purchases_paid": 2, "30.purchases_paid_unlocked": 1,
    "30.purchases_paid_credit": 1}'::jsonb,
  'paid purchases: dated by payment, split between the sale unlocked and the credit'
);
select is(
  pg_temp.deltas('paid', 'reversed'),
  '{"7.purchases_started": 2, "7.purchases_refunded": 1, "7.purchases_dispute_lost": 1,
    "30.purchases_started": 3, "30.purchases_refunded": 1, "30.purchases_disputed": 1,
    "30.purchases_dispute_lost": 1}'::jsonb,
  'a refunded, disputed or lost purchase is counted apart, never as paid'
);
select is(
  pg_temp.deltas('reversed', 'others') - array[
    'now.active', 'now.cancel_scheduled', 'now.past_due', 'now.paused', 'now.trialing',
    'now.manual_grants', '7.subscriptions_started', '7.cancellations_requested',
    '30.subscriptions_started', '30.cancellations_requested'
  ],
  '{"7.purchases_started": 1, "30.purchases_started": 2,
    "7.unlocks_free": 1, "30.unlocks_free": 1, "30.unlocks_credit": 1}'::jsonb,
  'started payments count every state; free and credit unlocks are counted, bought ones are not returned'
);
select is(
  (select jsonb_object_agg(e.key, e.value) from jsonb_each(pg_temp.deltas('reversed', 'others')) e
    where e.key like 'now.%'),
  '{"now.active": 4, "now.cancel_scheduled": 1, "now.past_due": 1, "now.paused": 1,
    "now.trialing": 1, "now.manual_grants": 1}'::jsonb,
  'Stripe subscriptions now: access open (past due in its grace and trial included), scheduled cancellation, past due, paused, trial'
);
select is(
  (select jsonb_object_agg(e.key, e.value) from jsonb_each(pg_temp.deltas('reversed', 'others')) e
    where e.key like '%.subscriptions_started' or e.key like '%.cancellations_requested'),
  '{"7.subscriptions_started": 2, "7.cancellations_requested": 2,
    "30.subscriptions_started": 3, "30.cancellations_requested": 3}'::jsonb,
  'subscription flows: created at Stripe in the window (a never paid expired one apart), cancellation requested in the window whatever the status'
);
select is(
  pg_temp.deltas('others', 'admins'),
  '{}'::jsonb,
  'administrators are counted nowhere: purchases, unlocks, Stripe subscriptions or manual grants'
);
select is(
  pg_temp.deltas('admins', 'outside'),
  '{}'::jsonb,
  'a purchase paid after p_now or before the 30 days, an old unlock, an ended period, a Découverte subscription and unreadable dates are not counted'
);
select is(
  pg_temp.deltas('outside', 'edges'),
  '{"7.purchases_started": 1, "7.purchases_paid": 1, "7.purchases_paid_credit": 1,
    "30.purchases_started": 2, "30.purchases_paid": 2, "30.purchases_paid_unlocked": 1,
    "30.purchases_paid_credit": 1}'::jsonb,
  'windows are (p_now - days, p_now]: p_now - 7 days counts in the 30 days only, p_now in both, p_now - 30 days in none'
);
select is(
  (select array[(w ->> 'days')::int, (w ->> 'purchases_paid')::int]
     from jsonb_array_elements(public.admin_pilotage_billing(null) -> 'windows') w
    where (w ->> 'days')::int = 7)
    = (select array[(w ->> 'days')::int, (w ->> 'purchases_paid')::int]
         from jsonb_array_elements(public.admin_pilotage_billing() -> 'windows') w
        where (w ->> 'days')::int = 7)
  and (public.admin_pilotage_billing(null) -> 'windows' -> 0 ->> 'purchases_paid')::int >= 1,
  true,
  'a null p_now is the time of the request: the purchase paid an hour ago is counted'
);
select is(
  (select (billing -> 'subscriptions' ->> 'manual_grants')::bigint from pgtap_942_billing where label = 'others')
    - (select (billing -> 'subscriptions' ->> 'manual_grants')::bigint from pgtap_942_billing where label = 'reversed'),
  1::bigint,
  'an access granted by hand is counted apart from the Stripe subscriptions'
);

select * from finish();
rollback;

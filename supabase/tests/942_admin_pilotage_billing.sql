-- Paiements et accès payants (20261221100000, fenêtre de 20261224100000) pour la page « Pilotage » :
-- service_role seul, jeu de clés exact, des entiers seulement, aucun identifiant ni adresse dans la réponse,
-- administrateurs exclus de chaque compteur, achat remboursé jamais compté comme payé, accès accordé à la
-- main compté à part, fenêtre de 30 jours civils complets de Paris hors aujourd'hui (bornes, minuit à Paris
-- en heure d'été et d'hiver), date illisible ignorée, p_now nul. Les chiffres sont des écarts entre des
-- relevés pris entre les étapes des données de test, pour ne pas dépendre de ce que la base contient.
begin;

select plan(20);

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
-- outside  : après des données hors des fenêtres, sans accès ou à la date illisible.
-- p_now = 10/11/2026 12:00 UTC (13 h à Paris) : la fenêtre va du 11/10 au 09/11 compris, en jours civils
-- de Paris.
create temporary table pgtap_942_billing (label text, billing jsonb) on commit drop;
grant all on table pgtap_942_billing to public;

create function pg_temp.snapshot(p_label text)
returns void
language sql
as $$
  insert into pgtap_942_billing
  select p_label, public.admin_pilotage_billing('2026-11-10T12:00:00Z'::timestamptz);
$$;

-- Les compteurs qui ont changé entre deux relevés : « 30.clé » pour les 30 derniers jours,
-- « now.clé » pour les abonnements à l'instant. Rien n'a changé : objet vide.
create function pg_temp.deltas(p_from text, p_to text)
returns jsonb
language sql
as $$
  with flat as (
    select t.label, '30.' || e.key as key, e.value::bigint as value
    from pgtap_942_billing t, jsonb_each_text(t.billing -> 'last_30_days') e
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
-- abonnement Stripe sur l'offre Découverte ; 16 a des dates illisibles ; 17 a payé il y a deux jours ; 18
-- sert aux sondes des bornes de la fenêtre.
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
)
select format('c9420000-0000-4000-8000-%s', lpad(n::text, 12, '0'))::uuid,
  '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
  format('billing-%s@example.test', n), '', '2026-01-05T08:00:00Z',
  '2026-01-05T08:00:00Z', now(), '{}'::jsonb, '{}'::jsonb
from generate_series(1, 18) as n;

update public.user_profiles set user_role = 'admin'
where user_id in ('c9420000-0000-4000-8000-000000000013', 'c9420000-0000-4000-8000-000000000014');

insert into public.auction_sales (id, source_name, source_url, title, status, sale_date)
select format('c9420000-1000-4000-8000-%s', lpad(n::text, 12, '0'))::uuid, 'billing-942',
  'https://example.test/s942/' || n, 'Billing sale ' || n, 'upcoming', '2099-01-01 12:00:00Z'
from generate_series(1, 6) as n;

-- Payés : 1 en vente débloquée le 08/11, 1 en crédit le 20/10.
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
-- 01/10), 6 impayé dans son délai de grâce (créé le 15/10), 7 suspendu, 8 en essai (créé le 06/11, résiliation
-- programmée par sa seule date),
-- 9 résilié (demande du 09/11), 10 expiré (créé le 07/11, premier paiement jamais abouti, demande du
-- 20/10), 11 accès accordé à la main.
insert into public.user_subscriptions (
  user_id, plan_code, status, stripe_subscription_id, current_period_end, metadata
) values
  ('c9420000-0000-4000-8000-000000000004', 'analyse', 'active', 'sub_942_4', now() + interval '20 days',
   '{"stripe_subscription_created_at": "2026-11-08T10:00:00.000Z", "cancel_at_period_end": false, "cancel_at": null, "canceled_at": null}'),
  ('c9420000-0000-4000-8000-000000000005', 'analyse', 'active', 'sub_942_5', now() + interval '20 days',
   '{"stripe_subscription_created_at": "2026-10-01T10:00:00.000Z", "cancel_at_period_end": true, "canceled_at": "2026-11-09T10:00:00.000Z"}'),
  ('c9420000-0000-4000-8000-000000000006', 'analyse', 'past_due', 'sub_942_6', now() - interval '2 days',
   '{"stripe_subscription_created_at": "2026-10-15T10:00:00.000Z", "cancel_at_period_end": false}'),
  ('c9420000-0000-4000-8000-000000000007', 'analyse', 'paused', 'sub_942_7', now() + interval '20 days',
   '{"stripe_subscription_created_at": "2026-09-01T10:00:00.000Z"}'),
  ('c9420000-0000-4000-8000-000000000008', 'analyse', 'trialing', 'sub_942_8', now() + interval '5 days',
   '{"stripe_subscription_created_at": "2026-11-06T10:00:00.000Z", "cancel_at_period_end": false, "cancel_at": "2026-11-20T10:00:00.000Z"}'),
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

-- Payé il y a deux jours, après p_now, pour le test de p_now nul : toujours avant aujourd'hui à Paris.
insert into public.sale_unlock_purchases (
  user_id, sale_id, payment_intent_id, amount_cents, currency, state, outcome, paid_at, created_at
) values
  ('c9420000-0000-4000-8000-000000000017', 'c9420000-1000-4000-8000-000000000004', 'pi_942_44',
   1900, 'eur', 'paid', 'credit', now() - interval '2 days', now() - interval '2 days');

-- Sonde des bornes : le compte 18 fait, à l'instant p_at, un événement pour chacun des 11 compteurs (achats
-- payés en vente débloquée et en crédit, remboursé, contesté, au litige perdu, déblocages gratuit et par
-- crédit, abonnement créé chez Stripe et résiliation demandée), lus à p_now, puis effacés. « all » : les 11
-- compteurs ont bougé ensemble ; « none » : aucun ; sinon, les écarts eux-mêmes.
create function pg_temp.probe(p_at timestamptz, p_now timestamptz)
returns text
language plpgsql
as $$
declare
  before jsonb := public.admin_pilotage_billing(p_now) -> 'last_30_days';
  after jsonb;
  deltas jsonb;
begin
  insert into public.sale_unlock_purchases (
    user_id, sale_id, payment_intent_id, amount_cents, currency, state, outcome, paid_at, created_at
  )
  select 'c9420000-0000-4000-8000-000000000018',
    format('c9420000-1000-4000-8000-%s', lpad(n::text, 12, '0'))::uuid, 'pi_942_probe_' || n, 1900,
    'eur', state, outcome, p_at, p_at
  from (values (1, 'paid', 'unlocked'), (2, 'paid', 'credit'), (3, 'refunded', 'unlocked'),
               (4, 'disputed', 'unlocked'), (5, 'dispute_lost', 'credit')) as p(n, state, outcome);
  insert into public.user_sale_unlocks (user_id, sale_id, unlocked_at, source)
  values ('c9420000-0000-4000-8000-000000000018', 'c9420000-1000-4000-8000-000000000001', p_at, 'free'),
         ('c9420000-0000-4000-8000-000000000018', 'c9420000-1000-4000-8000-000000000002', p_at, 'credit');
  insert into public.user_subscriptions (
    user_id, plan_code, status, stripe_subscription_id, current_period_end, metadata
  ) values (
    'c9420000-0000-4000-8000-000000000018', 'analyse', 'cancelled', 'sub_942_probe', p_at,
    jsonb_build_object('stripe_subscription_created_at', p_at, 'canceled_at', p_at)
  );

  after := public.admin_pilotage_billing(p_now) -> 'last_30_days';

  delete from public.sale_unlock_purchases where user_id = 'c9420000-0000-4000-8000-000000000018';
  delete from public.user_sale_unlocks where user_id = 'c9420000-0000-4000-8000-000000000018';
  delete from public.user_subscriptions where user_id = 'c9420000-0000-4000-8000-000000000018';

  select coalesce(jsonb_object_agg(a.key, a.value::bigint - b.value::bigint), '{}'::jsonb)
  into deltas
  from jsonb_each_text(after) a
  join jsonb_each_text(before) b on b.key = a.key
  where a.value <> b.value;

  return case
    when deltas = '{}'::jsonb then 'none'
    when deltas = '{"purchases_started": 5, "purchases_paid": 2, "purchases_paid_unlocked": 1,
                    "purchases_paid_credit": 1, "purchases_refunded": 1, "purchases_disputed": 1,
                    "purchases_dispute_lost": 1, "unlocks_free": 1, "unlocks_credit": 1,
                    "subscriptions_started": 1, "cancellations_requested": 1}'::jsonb then 'all'
    else deltas::text
  end;
end;
$$;

-- La réponse -------------------------------------------------------------------------------------------
select is(
  (select array[
     (select string_agg(k, ',' order by k collate "C") from jsonb_object_keys(t.billing) k),
     (select string_agg(k, ',' order by k collate "C") from jsonb_object_keys(t.billing -> 'last_30_days') k),
     (select string_agg(k, ',' order by k collate "C") from jsonb_object_keys(t.billing -> 'subscriptions') k)
   ] from pgtap_942_billing t where t.label = 'outside'),
  array[
    'last_30_days,subscriptions',
    'cancellations_requested,purchases_dispute_lost,purchases_disputed,purchases_paid,purchases_paid_credit,purchases_paid_unlocked,purchases_refunded,purchases_started,subscriptions_started,unlocks_credit,unlocks_free',
    'active,cancel_scheduled,manual_grants,past_due,paused,trialing'
  ],
  'the answer has a closed set of keys: one window, the last 30 days, then the subscriptions now'
);
select is(
  (select bool_and(jsonb_typeof(v) = 'number' and (v #>> '{}')::numeric = trunc((v #>> '{}')::numeric)
                   and (v #>> '{}')::numeric >= 0)
     from pgtap_942_billing t,
       lateral (
         select e.value as v
         from jsonb_each(t.billing -> 'last_30_days') e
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
  '{"30.purchases_started": 2, "30.purchases_paid": 2, "30.purchases_paid_unlocked": 1,
    "30.purchases_paid_credit": 1}'::jsonb,
  'paid purchases: dated by payment, split between the sale unlocked and the credit'
);
select is(
  pg_temp.deltas('paid', 'reversed'),
  '{"30.purchases_started": 3, "30.purchases_refunded": 1, "30.purchases_disputed": 1,
    "30.purchases_dispute_lost": 1}'::jsonb,
  'a refunded, disputed or lost purchase is counted apart, never as paid'
);
select is(
  pg_temp.deltas('reversed', 'others') - array[
    'now.active', 'now.cancel_scheduled', 'now.past_due', 'now.paused', 'now.trialing',
    'now.manual_grants', '30.subscriptions_started', '30.cancellations_requested'
  ],
  '{"30.purchases_started": 2,
    "30.unlocks_free": 1, "30.unlocks_credit": 1}'::jsonb,
  'started payments count every state; free and credit unlocks are counted, bought ones are not returned'
);
select is(
  (select jsonb_object_agg(e.key, e.value) from jsonb_each(pg_temp.deltas('reversed', 'others')) e
    where e.key like 'now.%'),
  '{"now.active": 4, "now.cancel_scheduled": 2, "now.past_due": 1, "now.paused": 1,
    "now.trialing": 1, "now.manual_grants": 1}'::jsonb,
  'Stripe subscriptions now: access open (past due in its grace and trial included), scheduled cancellation (at period end or at a date), past due, paused, trial'
);
select is(
  (select jsonb_object_agg(e.key, e.value) from jsonb_each(pg_temp.deltas('reversed', 'others')) e
    where e.key like '%.subscriptions_started' or e.key like '%.cancellations_requested'),
  '{"30.subscriptions_started": 3, "30.cancellations_requested": 3}'::jsonb,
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
  public.admin_pilotage_billing(null) = public.admin_pilotage_billing()
  and (public.admin_pilotage_billing(null) -> 'last_30_days' ->> 'purchases_paid')::int >= 1,
  true,
  'a null p_now is the time of the request: the purchase paid two days ago is counted'
);

-- La fenêtre : 30 jours civils complets de Paris, hors aujourd'hui ----------------------------------------
-- Les instants sont écrits à l'heure de Paris, avec son décalage (+01 en hiver, +02 en été).
-- p_now = 10/11/2026 13 h à Paris : aujourd'hui est le 10/11, la fenêtre va du 11/10 (encore à l'heure
-- d'été) au 09/11 compris.
select is(
  array[
    pg_temp.probe('2026-11-10 13:00:00+01', '2026-11-10 13:00:00+01'),
    pg_temp.probe('2026-11-10 00:00:00+01', '2026-11-10 13:00:00+01'),
    pg_temp.probe('2026-11-09 23:59:59+01', '2026-11-10 13:00:00+01'),
    pg_temp.probe('2026-10-11 00:00:00+02', '2026-11-10 13:00:00+01'),
    pg_temp.probe('2026-10-10 23:59:59+02', '2026-11-10 13:00:00+01')
  ],
  array['none', 'none', 'all', 'all', 'none'],
  'today in Paris is not counted, even before p_now; yesterday 23:59 and day -30 at midnight are; day -31 23:59 is not'
);
-- Juste après minuit à Paris (00 h 30), le jour UTC est encore la veille.
select is(
  array[
    pg_temp.probe('2026-07-15 00:00:00+02', '2026-07-15 00:30:00+02'),
    pg_temp.probe('2026-07-14 23:59:59+02', '2026-07-15 00:30:00+02'),
    pg_temp.probe('2026-06-15 00:00:00+02', '2026-07-15 00:30:00+02'),
    pg_temp.probe('2026-06-14 23:59:59+02', '2026-07-15 00:30:00+02')
  ],
  array['none', 'all', 'all', 'none'],
  'at 00:30 in Paris in summer time, the window is the 30 Paris days before: Paris midnights, not UTC ones'
);
select is(
  array[
    pg_temp.probe('2026-01-15 00:00:00+01', '2026-01-15 00:30:00+01'),
    pg_temp.probe('2026-01-14 23:59:59+01', '2026-01-15 00:30:00+01'),
    pg_temp.probe('2025-12-16 00:00:00+01', '2026-01-15 00:30:00+01'),
    pg_temp.probe('2025-12-15 23:59:59+01', '2026-01-15 00:30:00+01')
  ],
  array['none', 'all', 'all', 'none'],
  'at 00:30 in Paris in winter time, the window is the 30 Paris days before: Paris midnights, not UTC ones'
);
set local timezone = 'Pacific/Auckland';
select is(
  array[
    pg_temp.probe('2026-07-15 00:00:00+02', '2026-07-15 00:30:00+02'),
    pg_temp.probe('2026-07-14 23:59:59+02', '2026-07-15 00:30:00+02'),
    pg_temp.probe('2026-06-15 00:00:00+02', '2026-07-15 00:30:00+02'),
    pg_temp.probe('2026-06-14 23:59:59+02', '2026-07-15 00:30:00+02')
  ],
  array['none', 'all', 'all', 'none'],
  'the window does not depend on the time zone of the session'
);
reset timezone;
select is(
  (select (billing -> 'subscriptions' ->> 'manual_grants')::bigint from pgtap_942_billing where label = 'others')
    - (select (billing -> 'subscriptions' ->> 'manual_grants')::bigint from pgtap_942_billing where label = 'reversed'),
  1::bigint,
  'an access granted by hand is counted apart from the Stripe subscriptions'
);

select * from finish();
rollback;

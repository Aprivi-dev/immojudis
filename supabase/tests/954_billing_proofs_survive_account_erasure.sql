-- Preuves d'achat gardées, détachées, à la suppression du compte (20270103100000) : acceptations, achats à
-- l'unité, paiements et accès payés ; immuabilité de l'acceptation ; paiement, abonnement, remboursement et litige
-- reçus après coup ; purge.
begin;

select plan(54);

-- Fixtures -------------------------------------------------------------------------------------------------
-- 01 client supprimé ; 02 client gardé.
insert into auth.users (id, email)
values
  ('c9540000-0000-4000-8000-000000000001', 'proof-1@proof954.example.test'),
  ('c9540000-0000-4000-8000-000000000002', 'proof-2@proof954.example.test');

insert into public.auction_sales (id, source_name, source_url, title, status, sale_date)
values (
  'c9540000-1000-4000-8000-000000000001', 'billing-proof-test', 'https://example.test/billing-proof/1',
  'Billing proof title', 'upcoming', '2099-01-01 12:00:00Z'
);

insert into public.user_subscriptions (user_id, plan_code, status, current_period_end)
values ('c9540000-0000-4000-8000-000000000001', 'analyse', 'active', now() + interval '30 days');

insert into public.commercial_acceptances (
  id, user_id, purpose, terms_version, terms_sha256, privacy_version, privacy_sha256, offer_code,
  amount_cents, currency, terms_accepted, payment_obligation_acknowledged,
  immediate_performance_requested, withdrawal_information_acknowledged
)
select
  ('c9540000-2000-4000-8000-00000000000' || i)::uuid,
  ('c9540000-0000-4000-8000-00000000000' || i)::uuid,
  'sale_unlock_purchase', 'test', repeat('a', 64), 'test', repeat('b', 64), 'sale_unlock_unit',
  1900, 'eur', true, true, true, true
from generate_series(1, 2) i;

insert into public.commercial_confirmation_deliveries (acceptance_id, checkout_session_id, paid_at)
values ('c9540000-2000-4000-8000-000000000001', 'cs_954_1', now());

-- Achats du compte 01 : payé, remboursé, en litige, payé (litige à venir) ; en attente depuis 34 jours, expiré
-- depuis 36 jours, en attente (payé après la suppression). Compte 02 : en attente depuis 36 jours, en attente.
insert into public.sale_unlock_purchases (
  id, user_id, sale_id, checkout_session_id, payment_intent_id, amount_cents, currency, state, outcome,
  paid_at, last_event_created, created_at, updated_at
)
select
  ('c9540000-3000-4000-8000-00000000000' || n)::uuid,
  ('c9540000-0000-4000-8000-00000000000' || account)::uuid,
  case when n in (1, 8) then 'c9540000-1000-4000-8000-000000000001'::uuid end,
  'cs_954_' || n,
  case when paid then 'pi_954_' || n end,
  1900, 'eur', state,
  case when paid then 'unlocked' end,
  case when paid then now() - interval '1 day' end,
  case when paid then 100 end,
  now() - make_interval(days => age),
  now() - make_interval(days => age)
from (values
  (1, 1, 'paid', true, 40),
  (2, 1, 'refunded', true, 40),
  (3, 1, 'disputed', true, 40),
  (4, 1, 'paid', true, 40),
  (5, 1, 'pending', false, 34),
  (6, 1, 'expired', false, 36),
  (7, 2, 'pending', false, 36),
  (8, 1, 'pending', false, 0),
  (9, 2, 'pending', false, 0)
) as fixture(n, account, state, paid, age);

insert into public.user_sale_unlocks (user_id, sale_id, source, purchase_id)
values (
  'c9540000-0000-4000-8000-000000000001', 'c9540000-1000-4000-8000-000000000001', 'purchase',
  'c9540000-3000-4000-8000-000000000001'
);

-- Ancien accès de 30 jours payé en une fois : les deux lignes que son paiement enregistre.
insert into public.stripe_payment_lifecycle (
  payment_intent_id, user_id, checkout_session_id, state, last_event_id, last_event_type, last_event_created
)
values (
  'pi_954_access', 'c9540000-0000-4000-8000-000000000001', 'cs_954_access', 'paid', 'evt_954_access',
  'checkout.session.completed', 100
);

insert into public.stripe_checkout_access_grants (
  checkout_session_id, user_id, stripe_customer_id, amount_total, currency, paid_at, access_start, access_end
)
values (
  'cs_954_access', 'c9540000-0000-4000-8000-000000000001', 'cus_954', 2900, 'eur',
  now() - interval '1 day', now() - interval '1 day', now() + interval '29 days'
);

insert into public.data_subject_requests (user_id, requester_email, request_type)
values ('c9540000-0000-4000-8000-000000000001', 'proof-1@proof954.example.test', 'erasure');

-- Toutes les colonnes des preuves, sauf le compte (et la date de modification des paiements), avant et après.
create function pg_temp.proofs()
returns jsonb
language sql
as $$
  select jsonb_build_object(
    'acceptances', (
      select jsonb_agg(to_jsonb(a) - 'user_id' order by a.id) from public.commercial_acceptances a
      where a.id::text like 'c9540000-%'
    ),
    'purchases', (
      select jsonb_agg(to_jsonb(p) - 'user_id' order by p.id)
      from public.sale_unlock_purchases p where p.id::text like 'c9540000-%'
    ),
    'payments', (
      select jsonb_agg(to_jsonb(l) - 'user_id' - 'updated_at') from public.stripe_payment_lifecycle l
      where l.payment_intent_id = 'pi_954_access'
    ),
    'grants', (
      select jsonb_agg(to_jsonb(g) - 'user_id') from public.stripe_checkout_access_grants g
      where g.checkout_session_id = 'cs_954_access'
    )
  );
$$;
create temp table proofs_before as select pg_temp.proofs() as proofs;

-- Structure et droits --------------------------------------------------------------------------------------
select is(
  (
    select count(*)::integer from pg_constraint
    where contype = 'f' and confrelid = 'auth.users'::regclass and confdeltype = 'n'
      and conrelid in (
        'public.commercial_acceptances'::regclass, 'public.sale_unlock_purchases'::regclass,
        'public.stripe_payment_lifecycle'::regclass, 'public.stripe_checkout_access_grants'::regclass
      )
  ),
  4,
  'the four proof tables are detached from a deleted account'
);
select ok(
  not has_function_privilege('anon', 'public.purge_expired_billing_proofs(timestamptz)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.purge_expired_billing_proofs(timestamptz)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.purge_expired_billing_proofs(timestamptz)', 'EXECUTE'),
  'the purge is closed to the browser roles'
);
select ok(
  not has_function_privilege('anon', 'public.record_sale_unlock_payment_state(text, text, text, bigint)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.record_sale_unlock_payment_state(text, text, text, bigint)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.record_sale_unlock_payment_state(text, text, text, bigint)', 'EXECUTE'),
  'the payment states stay closed to the browser roles'
);
select is(
  (
    select count(*)::integer from pg_proc p
    where p.oid in (
        'public.purge_expired_billing_proofs(timestamptz)'::regprocedure,
        'public.record_sale_unlock_payment_state(text, text, text, bigint)'::regprocedure,
        'public.apply_stripe_subscription_state(uuid, text, text, text, text, timestamptz, bigint, jsonb)'::regprocedure,
        'public.grant_purchased_sale_unlock(uuid, uuid, uuid, text, text, integer, text, text, timestamptz)'::regprocedure
      )
      and p.prosecdef
      and p.proconfig @> array['search_path=""']::text[]
      and has_function_privilege('service_role', p.oid, 'EXECUTE')
      and not has_function_privilege('anon', p.oid, 'EXECUTE')
      and not has_function_privilege('authenticated', p.oid, 'EXECUTE')
  ),
  4,
  'the four functions are security definer with an empty search_path, for the service role only'
);

select ok(
  (
    select bool_and(
      reader.rolsuper or reader.rolbypassrls or not accounts.relrowsecurity
      or (pg_has_role(reader.oid, accounts.relowner, 'USAGE') and not accounts.relforcerowsecurity)
    )
    from pg_roles reader
    join pg_class accounts on accounts.oid = 'auth.users'::regclass
    where reader.oid in (
      (select proowner from pg_proc where oid = 'public.apply_stripe_subscription_state(uuid, text, text, text, text, timestamptz, bigint, jsonb)'::regprocedure),
      (select relowner from pg_class where oid = 'public.commercial_acceptances'::regclass)
    )
  ),
  'row security hides no account from the roles that look for a deleted one'
);

-- Immuabilité de l'acceptation -----------------------------------------------------------------------------
select throws_ok(
  $$update public.commercial_acceptances set user_id = null
    where id = 'c9540000-2000-4000-8000-000000000001'$$,
  '55000', null,
  'an acceptance cannot be detached by a direct update'
);

-- Un déclencheur imbriqué, comme celui de la clé étrangère, ne peut rien faire d'autre que vider user_id.
create temp table nested_update (statement text);
create function pg_temp.run_nested_update()
returns trigger
language plpgsql
as $$
begin
  execute new.statement;
  return new;
end;
$$;
create trigger run_nested_update after insert on nested_update
for each row execute function pg_temp.run_nested_update();

select throws_ok(
  $$insert into nested_update values ($sql$update public.commercial_acceptances
    set user_id = null, amount_cents = 1 where id = 'c9540000-2000-4000-8000-000000000001'$sql$)$$,
  '55000', null,
  'an acceptance cannot be detached while another column changes'
);
select throws_ok(
  $$insert into nested_update values ($sql$update public.commercial_acceptances
    set user_id = 'c9540000-0000-4000-8000-000000000002'
    where id = 'c9540000-2000-4000-8000-000000000001'$sql$)$$,
  '55000', null,
  'an acceptance cannot move to another account'
);
select throws_ok(
  $$insert into nested_update values ($sql$update public.commercial_acceptances
    set amount_cents = 1 where id = 'c9540000-2000-4000-8000-000000000001'$sql$)$$,
  '55000', null,
  'the amount of an acceptance cannot change'
);

select throws_ok(
  $$insert into nested_update values ($sql$update public.commercial_acceptances
    set user_id = null where id = 'c9540000-2000-4000-8000-000000000001'$sql$)$$,
  '55000', null,
  'an acceptance cannot be detached while its account exists, even by a nested update'
);

-- La clé étrangère vide user_id et rien d'autre : une autre écriture dans la même mise à jour arrête la suppression.
create function pg_temp.tamper()
returns trigger
language plpgsql
as $$
begin
  if current_setting('proof954.tamper') = 'amount' then
    new.amount_cents := 1;
  else
    new.user_id := 'c9540000-0000-4000-8000-000000000002';
  end if;
  return new;
end;
$$;
create trigger aaa_tamper before update on public.commercial_acceptances
for each row execute function pg_temp.tamper();
set local proof954.tamper = 'amount';
select throws_ok(
  $$delete from auth.users where id = 'c9540000-0000-4000-8000-000000000001'$$,
  '55000', null,
  'the deletion cannot change the amount of an acceptance'
);
set local proof954.tamper = 'account';
select throws_ok(
  $$delete from auth.users where id = 'c9540000-0000-4000-8000-000000000001'$$,
  '55000', null,
  'the deletion cannot move an acceptance to another account'
);
drop trigger aaa_tamper on public.commercial_acceptances;

-- Suppression du compte, par le rôle du service d'authentification -------------------------------------------
-- Une base locale nue ne lui donne pas ses droits : posés ici. Sans le droit de prendre ce rôle, la suppression
-- se fait avec le rôle du test.
do $$
begin
  if current_setting('is_superuser') = 'on' then
    grant usage on schema auth to supabase_auth_admin;
    grant select, delete on auth.users to supabase_auth_admin;
  end if;
  set local role supabase_auth_admin;
exception when insufficient_privilege then
  raise notice 'supabase_auth_admin is not available to %', current_user;
end;
$$;
delete from auth.users where id = 'c9540000-0000-4000-8000-000000000001';
reset role;
select is(
  (select count(*)::integer from auth.users where id = 'c9540000-0000-4000-8000-000000000001'),
  0,
  'an account with an acceptance, purchases, payments and a subscription can be deleted'
);
select is(pg_temp.proofs(), (select proofs from proofs_before), 'every proof is kept, unchanged');
select is(
  (
    select count(*)::integer from (
      select user_id from public.commercial_acceptances where id = 'c9540000-2000-4000-8000-000000000001'
      union all
      select user_id from public.sale_unlock_purchases
      where id::text like 'c9540000-%'
        and id not in ('c9540000-3000-4000-8000-000000000007', 'c9540000-3000-4000-8000-000000000009')
      union all
      select user_id from public.stripe_payment_lifecycle where payment_intent_id = 'pi_954_access'
      union all
      select user_id from public.stripe_checkout_access_grants where checkout_session_id = 'cs_954_access'
    ) proof
    where user_id is null
  ),
  10,
  'every proof of the deleted account is detached'
);
select is(
  (select count(*)::integer from public.commercial_confirmation_deliveries
    where acceptance_id = 'c9540000-2000-4000-8000-000000000001'),
  1,
  'the confirmation follows its acceptance'
);
select is(
  (select count(*)::integer from public.data_subject_requests
    where requester_email = 'proof-1@proof954.example.test' and user_id is null),
  1,
  'the erasure request is kept, detached'
);
select is(
  (select count(*)::integer from public.user_subscriptions
    where user_id = 'c9540000-0000-4000-8000-000000000001'),
  0,
  'the subscription is deleted with the account'
);
select is(
  (select count(*)::integer from public.user_sale_unlocks
    where user_id = 'c9540000-0000-4000-8000-000000000001'
      or purchase_id = 'c9540000-3000-4000-8000-000000000001'),
  0,
  'the unlock is deleted with the account'
);
select ok(
  (select user_id = 'c9540000-0000-4000-8000-000000000002' from public.commercial_acceptances
    where id = 'c9540000-2000-4000-8000-000000000002')
  and (select user_id = 'c9540000-0000-4000-8000-000000000002' from public.sale_unlock_purchases
    where id = 'c9540000-3000-4000-8000-000000000007'),
  'the proofs of another account stay attached'
);
select throws_ok(
  $$update public.commercial_acceptances set amount_cents = 1
    where id = 'c9540000-2000-4000-8000-000000000001'$$,
  '55000', null,
  'a detached acceptance stays immutable'
);
select throws_ok(
  $$delete from public.commercial_acceptances where id = 'c9540000-2000-4000-8000-000000000001'$$,
  '55000', null,
  'a detached acceptance cannot be deleted before the end of its retention period'
);

-- Événements Stripe reçus après la suppression ---------------------------------------------------------------
select results_eq(
  $$select applied, reason from public.apply_stripe_subscription_state(
    'c9540000-0000-4000-8000-000000000001', 'analyse', 'cancelled', 'cus_954', 'sub_954', now(), 200, '{}'
  )$$,
  $$values (false, 'account_deleted')$$,
  'the subscription of a deleted account is not stored'
);
select results_eq(
  $$select applied, reason from public.apply_stripe_subscription_state(
    'c9540000-0000-4000-8000-000000000002', 'analyse', 'active', 'cus_954_2', 'sub_954_2',
    now() + interval '1 day', 200, '{}'
  )$$,
  $$values (true, 'applied')$$,
  'the subscription of a live account is stored'
);

select ok(
  app_private.sale_is_unlockable('c9540000-1000-4000-8000-000000000001'),
  'the sale paid after the deletion could be unlocked by an account'
);
create function pg_temp.pay(
  p_purchase integer, p_account integer, p_session text, p_amount integer, p_currency text
)
returns table (granted boolean, outcome text)
language sql
as $$
  select * from public.grant_purchased_sale_unlock(
    ('c9540000-3000-4000-8000-00000000000' || p_purchase)::uuid,
    ('c9540000-0000-4000-8000-00000000000' || p_account)::uuid,
    'c9540000-1000-4000-8000-000000000001', p_session, 'pi_954_' || p_purchase, p_amount, p_currency,
    'evt_954_pay_' || p_purchase, now()
  );
$$;
select throws_ok(
  $$select * from pg_temp.pay(8, 1, 'cs_954_other', 1900, 'eur')$$,
  '23514', 'Sale unlock purchase session mismatch.',
  'a detached purchase still checks its session'
);
select throws_ok(
  $$select * from pg_temp.pay(8, 1, 'cs_954_8', 100, 'eur')$$,
  '23514', 'Sale unlock purchase amount or currency mismatch.',
  'a detached purchase still checks its amount'
);
select throws_ok(
  $$select * from pg_temp.pay(8, 1, 'cs_954_8', 1900, 'usd')$$,
  '23514', 'Sale unlock purchase amount or currency mismatch.',
  'a detached purchase still checks its currency'
);
select throws_ok(
  $$select * from public.grant_purchased_sale_unlock(
    'c9540000-3000-4000-8000-0000000000ff', 'c9540000-0000-4000-8000-000000000001',
    'c9540000-1000-4000-8000-000000000001', 'cs_954_none', 'pi_954_none', 1900, 'eur', 'evt_954_none', now()
  )$$,
  'P0002', null,
  'an unknown purchase is still refused'
);
select throws_ok(
  $$select * from pg_temp.pay(9, 1, 'cs_954_9', 1900, 'eur')$$,
  '23514', 'Sale unlock purchase user mismatch.',
  'the purchase of a live account still checks its buyer'
);
select results_eq(
  $$select * from pg_temp.pay(8, 1, 'cs_954_8', 1900, 'eur')$$,
  $$values (true, 'credit')$$,
  'a payment confirmed after the deletion is recorded'
);
select results_eq(
  $$select * from pg_temp.pay(8, 1, 'cs_954_8', 1900, 'eur')$$,
  $$values (true, 'credit')$$,
  'the same payment replayed gives the same answer'
);
select results_eq(
  $$select state, outcome, payment_intent_id, paid_after_detachment, user_id
    from public.sale_unlock_purchases where id = 'c9540000-3000-4000-8000-000000000008'$$,
  $$values ('paid', 'credit', 'pi_954_8', true, null::uuid)$$,
  'it is kept as a payment to refund, still detached'
);
select results_eq(
  $$select * from pg_temp.pay(9, 2, 'cs_954_9', 1900, 'eur')$$,
  $$values (true, 'credit')$$,
  'the payment of a live account that reads every sale is an ordinary credit'
);
select is(
  (select array_agg(right(id::text, 1) order by id) from public.sale_unlock_purchases
    where id::text like 'c9540000-%' and paid_after_detachment),
  array['8'],
  'only the payment confirmed after the deletion is flagged'
);
select is(
  (select count(*)::integer from public.user_sale_unlocks
    where purchase_id in ('c9540000-3000-4000-8000-000000000008', 'c9540000-3000-4000-8000-000000000009')),
  0,
  'neither payment unlocks a sale'
);
select ok(
  public.record_sale_unlock_payment_state('pi_954_1', 'refunded', 'evt_954_refund', 200),
  'a refund applies to a detached purchase'
);
select is(
  (select state from public.sale_unlock_purchases where payment_intent_id = 'pi_954_1'),
  'refunded',
  'the detached purchase is refunded'
);
select ok(
  (select updated_at >= now() from public.sale_unlock_purchases where payment_intent_id = 'pi_954_1'),
  'a payment event dates the detached purchase'
);
select ok(
  public.record_sale_unlock_payment_state('pi_954_4', 'disputed', 'evt_954_dispute', 200),
  'a dispute applies to a detached purchase'
);
select is(
  (select state from public.sale_unlock_purchases where payment_intent_id = 'pi_954_4'),
  'disputed',
  'the detached purchase is disputed'
);
select ok(
  not public.record_sale_unlock_payment_state('pi_954_unknown', 'refunded', 'evt_954_unknown', 200),
  'an unknown payment is still ignored'
);
select is(
  (select effective_state from public.record_stripe_payment_state(
    'pi_954_access', 'c9540000-0000-4000-8000-000000000001', 'disputed', 'evt_954_access_dispute',
    'charge.dispute.created', 200, 'paused', false
  )),
  'disputed',
  'a dispute applies to the detached payment of a one-time access'
);

-- Purge ----------------------------------------------------------------------------------------------------
-- Autour des 10 ans, détachés (31, 32) et rattachés (33, 34) : un jour avant le terme, un jour après.
insert into public.sale_unlock_purchases (
  id, user_id, payment_intent_id, amount_cents, currency, state, outcome, paid_at
)
select
  ('c9540000-3000-4000-8000-0000000000' || n)::uuid,
  case when n > 32 then 'c9540000-0000-4000-8000-000000000002'::uuid end,
  'pi_954_' || n, 1900, 'eur', 'paid', 'credit',
  now() - interval '10 years' + case when n % 2 = 1 then interval '1 day' else interval '-1 day' end
from generate_series(31, 34) n;

insert into public.stripe_payment_lifecycle (
  payment_intent_id, state, last_event_id, last_event_type, last_event_created, created_at
)
values
  ('pi_954_31', 'refunded', 'evt_954_31', 'charge.refunded', 1, now() - interval '10 years' + interval '1 day'),
  ('pi_954_32', 'refunded', 'evt_954_32', 'charge.refunded', 1, now() - interval '10 years' - interval '1 day');

insert into public.stripe_checkout_access_grants (checkout_session_id, paid_at, access_start, access_end)
values
  ('cs_954_31', now() - interval '10 years' + interval '1 day', now() - interval '10 years', now()),
  ('cs_954_32', now() - interval '10 years' - interval '1 day', now() - interval '10 years', now());

create temp table purge_report as
select public.purge_expired_billing_proofs(now() + interval '20 years') as report;

select is(
  (select array_agg(right(id::text, 2) order by id) from public.sale_unlock_purchases
    where id::text like 'c9540000-3000-%' and paid_at < now() - interval '9 years'),
  array['31', '33'],
  'a purchase is kept until 10 years after its payment, then deleted, even when the date given is in the future'
);
select is(
  (select array_agg(payment_intent_id order by payment_intent_id) from public.stripe_payment_lifecycle
    where payment_intent_id like 'pi_954_%'),
  array['pi_954_31', 'pi_954_access'],
  'a payment is kept 10 years, then deleted'
);
select is(
  (select array_agg(checkout_session_id order by checkout_session_id) from public.stripe_checkout_access_grants
    where checkout_session_id like 'cs_954_%'),
  array['cs_954_31', 'cs_954_access'],
  'a paid access is kept 10 years, then deleted'
);
select is(
  (select array_agg(right(id::text, 1) order by id) from public.sale_unlock_purchases
    where id in ('c9540000-3000-4000-8000-000000000005', 'c9540000-3000-4000-8000-000000000006')),
  array['5'],
  'a never-paid purchase of a deleted account is deleted 35 days after its creation, not before'
);
select is(
  (select state from public.sale_unlock_purchases where id = 'c9540000-3000-4000-8000-000000000007'),
  'pending',
  'an old never-paid purchase of a live account is kept'
);
select is(
  (select count(*)::integer from public.sale_unlock_purchases
    where payment_intent_id in ('pi_954_1', 'pi_954_2', 'pi_954_3', 'pi_954_4') and user_id is null),
  4,
  'the recent detached purchases are kept, whatever became of the payment'
);
select ok(
  (select (report ->> 'sale_unlock_purchases')::integer >= 2
      and (report ->> 'sale_unlock_purchases_never_paid')::integer >= 1
      and (report ->> 'stripe_payment_lifecycle')::integer >= 1
      and (report ->> 'stripe_checkout_access_grants')::integer >= 1
    from purge_report),
  'the purge reports what it deleted'
);
select is(
  public.purge_expired_billing_proofs(),
  '{"sale_unlock_purchases": 0, "sale_unlock_purchases_never_paid": 0, "stripe_payment_lifecycle": 0, "stripe_checkout_access_grants": 0}'::jsonb,
  'a second purge deletes nothing'
);

-- Accès direct ---------------------------------------------------------------------------------------------
set local role service_role;
select throws_ok(
  $$update public.commercial_acceptances set user_id = null
    where id = 'c9540000-2000-4000-8000-000000000002'$$,
  '55000', null,
  'the service role cannot detach the acceptance of a live account'
);
select lives_ok(
  $$update public.commercial_acceptances
    set checkout_session_id = 'cs_954_attach', checkout_created_at = now()
    where id = 'c9540000-2000-4000-8000-000000000002'$$,
  'the service role still attaches the payment of an acceptance'
);
set local role authenticated;
select throws_ok(
  $$select public.purge_expired_billing_proofs()$$,
  '42501', null,
  'an account cannot run the purge'
);
reset role;

select * from finish();
rollback;

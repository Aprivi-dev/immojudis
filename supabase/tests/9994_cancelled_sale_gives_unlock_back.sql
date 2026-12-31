-- Une vente annulée rend son déblocage, comme une vente retirée (20270105002400) : déblocage gratuit et achat à
-- l'unité, un seul crédit même annulée puis retirée, aucun après remboursement ; reportée ou adjugée : rien.
begin;

select plan(15);

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data, email_confirmed_at, created_at, updated_at)
select ('c9994000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 'cancelled-' || i || '@example.test', '{}', '{}',
  now(), now(), now()
from generate_series(1, 4) i;
insert into public.auction_sales (id, source_name, source_url, title, status, sale_date)
select ('c9994000-1000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 'cancelled-sale-test',
  'https://example.test/cancelled/' || i, 'Vente ' || i, 'upcoming', '2099-01-01 12:00:00Z'
from generate_series(1, 6) i;
-- 01 : déblocage gratuit sur la vente 1. 02 : achat de la vente 2. 03 : achat de la vente 3. 04 : déblocage gratuit
-- sur la vente 5 et achat de la vente 6.
insert into public.sale_unlock_purchases (
  id, user_id, sale_id, amount_cents, currency, state, outcome, paid_at, checkout_session_id, payment_intent_id
)
select ('c9994000-2000-4000-8000-' || lpad(account::text, 12, '0'))::uuid,
  ('c9994000-0000-4000-8000-' || lpad(account::text, 12, '0'))::uuid,
  ('c9994000-1000-4000-8000-' || lpad(sale::text, 12, '0'))::uuid,
  900, 'eur', 'paid', 'unlocked', now(), 'cs_9994_' || account, 'pi_9994_' || account
from (values (2, 2), (3, 3), (4, 6)) bought(account, sale);
insert into public.user_sale_unlocks (user_id, sale_id, source, purchase_id) values
  ('c9994000-0000-4000-8000-000000000001', 'c9994000-1000-4000-8000-000000000001', 'free', null),
  ('c9994000-0000-4000-8000-000000000002', 'c9994000-1000-4000-8000-000000000002', 'purchase', 'c9994000-2000-4000-8000-000000000002'),
  ('c9994000-0000-4000-8000-000000000003', 'c9994000-1000-4000-8000-000000000003', 'purchase', 'c9994000-2000-4000-8000-000000000003'),
  ('c9994000-0000-4000-8000-000000000004', 'c9994000-1000-4000-8000-000000000005', 'free', null),
  ('c9994000-0000-4000-8000-000000000004', 'c9994000-1000-4000-8000-000000000006', 'purchase', 'c9994000-2000-4000-8000-000000000004');

create function pg_temp.set_status(p_sale integer, p_status text) returns void language sql as $$
  update public.auction_sales set status = p_status
  where id = ('c9994000-1000-4000-8000-' || lpad(p_sale::text, 12, '0'))::uuid;
$$;
create function pg_temp.credits(p_account integer) returns integer language sql as $$
  select app_private.sale_unlock_credits_available(('c9994000-0000-4000-8000-' || lpad(p_account::text, 12, '0'))::uuid);
$$;
create function pg_temp.used(p_account integer) returns integer language sql as $$
  select app_private.sale_unlocks_used(('c9994000-0000-4000-8000-' || lpad(p_account::text, 12, '0'))::uuid);
$$;

select ok(
  has_function_privilege('authenticated', 'app_private.sale_is_withdrawn(uuid)', 'EXECUTE')
  and has_function_privilege('service_role', 'app_private.sale_is_withdrawn(uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'app_private.sale_is_withdrawn(uuid)', 'EXECUTE')
  and not has_function_privilege('anon', 'app_private.release_unlocks_of_withdrawn_sale()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'app_private.release_unlocks_of_withdrawn_sale()', 'EXECUTE'),
  'the replaced functions keep their rights'
);
select is(
  array[pg_temp.used(1), pg_temp.credits(2)], array[1, 0],
  'before the cancellation, the free unlock is used and the purchase is not a credit'
);

-- Reportée ou adjugée : la règle ne change pas ---------------------------------------------------------------
select pg_temp.set_status(5, status), pg_temp.set_status(6, status) from (values ('postponed')) s(status);
select is(array[pg_temp.used(4), pg_temp.credits(4)], array[1, 0], 'a postponed sale gives nothing back');
select pg_temp.set_status(5, status), pg_temp.set_status(6, status) from (values ('adjudicated')) s(status);
select is(array[pg_temp.used(4), pg_temp.credits(4)], array[1, 0], 'an adjudicated sale gives nothing back');

-- Déblocage gratuit --------------------------------------------------------------------------------------------
select pg_temp.set_status(1, 'cancelled');
select is(pg_temp.used(1), 0, 'a cancelled sale gives the free unlock back');
select set_config('request.jwt.claims', '{"sub":"c9994000-0000-4000-8000-000000000001","role":"authenticated"}', true);
select is(
  (public.unlock_sale('c9994000-1000-4000-8000-000000000004') ->> 'consumed')::boolean, true,
  'that free unlock opens another sale'
);
select throws_ok(
  $$select public.unlock_sale('c9994000-1000-4000-8000-000000000002')$$, 'P0001', null,
  'and only one: a further sale is refused'
);

-- Achat à l'unité : annulée, puis retirée ----------------------------------------------------------------------
select pg_temp.set_status(2, 'cancelled');
select is(pg_temp.credits(2), 1, 'the purchase of a cancelled sale becomes a credit');
select pg_temp.set_status(2, 'withdrawn');
select is(pg_temp.credits(2), 1, 'cancelled then withdrawn, the sale still gives one credit');
select set_config('request.jwt.claims', '{"sub":"c9994000-0000-4000-8000-000000000002","role":"authenticated"}', true);
select is(
  public.redeem_sale_unlock_credit('c9994000-1000-4000-8000-000000000004') ->> 'credits', '0',
  'the credit opens another sale and is used'
);
select pg_temp.set_status(2, 'cancelled');
select is(pg_temp.credits(2), 0, 'once used, a new change of the first sale gives no second credit');

-- Remboursement ------------------------------------------------------------------------------------------------
select pg_temp.set_status(3, 'cancelled');
select is(pg_temp.credits(3), 1, 'the third purchase is a credit before its refund');
select public.record_sale_unlock_payment_state('pi_9994_3', 'refunded', 'evt_9994_3', 1000);
select pg_temp.set_status(3, 'withdrawn');
select is(pg_temp.credits(3), 0, 'a refunded purchase gives no credit, whatever happens to its sale');

-- Suppression d'une vente annulée --------------------------------------------------------------------------------
select pg_temp.set_status(5, 'cancelled'), pg_temp.set_status(6, 'cancelled');
select count(*) from public.bridge_auction_sales_to_outcome_graph();
delete from public.auction_sales
where id in ('c9994000-1000-4000-8000-000000000005', 'c9994000-1000-4000-8000-000000000006');
select is(array[pg_temp.used(4), pg_temp.credits(4)], array[0, 1], 'a cancelled sale then deleted stays given back');
select is(
  (select count(*) from public.user_sale_unlocks where user_id = 'c9994000-0000-4000-8000-000000000004'),
  0::bigint,
  'its unlock rows are gone, none is left detached'
);

select * from finish();
rollback;

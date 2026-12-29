-- The state of a payment concerns the subscription it paid (20270105001400): it closes the access and
-- refuses the renewals of that subscription only. Without a known subscription, it concerns the account.
begin;

select plan(19);

select ok(
  (
    select count(*) = 1 and bool_and(
      procedure_row.prosecdef
      and procedure_row.proconfig @> array['search_path=""']::text[]
      and has_function_privilege('service_role', procedure_row.oid, 'execute')
      and not has_function_privilege('anon', procedure_row.oid, 'execute')
      and not has_function_privilege('authenticated', procedure_row.oid, 'execute')
    )
    from pg_proc procedure_row
    where procedure_row.pronamespace = 'public'::regnamespace
      and procedure_row.proname = 'record_stripe_payment_state'
  ),
  'record_stripe_payment_state has one signature, reserved to the service role'
);
select ok(
  (
    select has_function_privilege('service_role', procedure_row.oid, 'execute')
      and not has_function_privilege('anon', procedure_row.oid, 'execute')
      and not has_function_privilege('authenticated', procedure_row.oid, 'execute')
    from pg_proc procedure_row
    where procedure_row.oid = 'public.apply_stripe_subscription_state(uuid, text, text, text, text, timestamptz, bigint, jsonb)'::regprocedure
  ),
  'apply_stripe_subscription_state stays reserved to the service role'
);
select col_is_null('public', 'stripe_payment_lifecycle', 'stripe_subscription_id', 'the subscription is optional');

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
)
select
  ('99910000-0000-4000-8000-00000000000' || n)::uuid, '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'pgtap-9991-' || n || '@example.test', '', now(), now(), now(),
  '{}'::jsonb, '{}'::jsonb
from generate_series(1, 3) as n;

create function pg_temp.account(n integer) returns uuid language sql immutable
as $$ select ('99910000-0000-4000-8000-00000000000' || n)::uuid $$;
create function pg_temp.sync(n integer, p_subscription text, p_status text, p_created bigint) returns text
language sql as $$
  select reason from public.apply_stripe_subscription_state(
    pg_temp.account(n), 'analyse', p_status, 'cus_9991_' || n, p_subscription, now() + interval '30 days', p_created)
$$;
create function pg_temp.pay(
  n integer, p_payment text, p_state text, p_created bigint, p_status text, p_subscription text
) returns text language sql as $$
  select effective_state || ':' || entitlement_updated from public.record_stripe_payment_state(
    p_payment, pg_temp.account(n), p_state, 'evt_' || p_payment || '_' || p_created, 'charge.dispute', p_created,
    p_status, p_status = 'cancelled', p_subscription)
$$;
create function pg_temp.access(n integer) returns text language sql as $$
  select stripe_subscription_id || ':' || status || ':' || app_private.subscription_grants_access(status, current_period_end)
  from public.user_subscriptions where user_id = pg_temp.account(n)
$$;

-- 1. The row carries the current subscription; the dispute concerns the previous one.
select is(pg_temp.sync(1, 'sub_new', 'active', 1000), 'applied', 'the current subscription grants access');
select is(
  pg_temp.pay(1, 'pi_9991_old', 'disputed', 2000, 'paused', 'sub_old'), 'disputed:false',
  'a dispute opened on the previous subscription is recorded without touching the row'
);
select is(pg_temp.access(1), 'sub_new:active:true', 'the current access stays open during the dispute');
select is(
  pg_temp.pay(1, 'pi_9991_old', 'dispute_lost', 3000, 'cancelled', 'sub_old'), 'dispute_lost:false',
  'its loss is recorded without touching the row'
);
select is(pg_temp.access(1), 'sub_new:active:true', 'the current access survives the lost dispute');
select is(pg_temp.sync(1, 'sub_new', 'active', 2500), 'applied', 'an event older than the loss is applied');
select is(pg_temp.sync(1, 'sub_new', 'active', 4000), 'applied', 'the renewal of the current subscription is applied');
select is(
  pg_temp.pay(1, 'pi_9991_old', 'cleared', 5000, 'paused', null), 'cleared:false',
  'the payment keeps its subscription: a later win does not pause the current one'
);

-- 2. The loss reaches the account before the events of the new subscription.
select is(pg_temp.sync(2, 'sub_old_2', 'active', 1000), 'applied', 'the previous subscription is still on the row');
select is(
  pg_temp.pay(2, 'pi_9991_late', 'dispute_lost', 3000, 'cancelled', 'sub_old_2'), 'dispute_lost:true',
  'the loss closes the row of the subscription it paid'
);
select is(pg_temp.sync(2, 'sub_old_2', 'active', 3000), 'payment_reversed', 'its access does not reopen');
select is(pg_temp.sync(2, 'sub_new_2', 'active', 2000), 'applied', 'the new subscription opens the access');
select is(pg_temp.sync(2, 'sub_new_2', 'active', 2100), 'applied', 'its next events are applied');

-- 3. Unknown subscription: the state concerns the whole account.
select is(pg_temp.sync(3, 'sub_any', 'active', 1000), 'applied', 'a subscription grants access');
select is(
  pg_temp.pay(3, 'pi_9991_unknown', 'dispute_lost', 3000, 'cancelled', null), 'dispute_lost:true',
  'a loss without a known subscription closes the row'
);
select is(pg_temp.sync(3, 'sub_any', 'active', 3000), 'payment_reversed', 'and refuses its renewals');

select * from finish();
rollback;

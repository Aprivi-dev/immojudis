-- Prices (20270105001500): one sale costs 9 €, a month of Analyse 18 €. Two purchases cover the first month exactly.
begin;

select plan(8);

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values (
  'c9992000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'prices@prices9992.example.test', '',
  now(), now(), now(), '{}'::jsonb, '{}'::jsonb
);

select is(app_private.sale_unlock_purchase_amount_cents(), 900, 'one sale unlock costs 9 euros');
select is(app_private.unit_purchase_deduction_cap_cents(), 1800, 'a month of Analyse costs 18 euros');
select ok(
  (
    select bool_and(
      has_function_privilege('service_role', procedure_row.oid, 'execute')
      and not has_function_privilege('anon', procedure_row.oid, 'execute')
      and not has_function_privilege('authenticated', procedure_row.oid, 'execute')
    )
    from pg_proc procedure_row
    where procedure_row.oid in (
      'app_private.sale_unlock_purchase_amount_cents()'::regprocedure,
      'app_private.unit_purchase_deduction_cap_cents()'::regprocedure
    )
  ),
  'both prices stay out of reach of the browser roles'
);

-- A reservation without a payment session takes the current price; one with a session keeps the price it announced.
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values (
  'c9992000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'reserved@prices9992.example.test', '',
  now(), now(), now(), '{}'::jsonb, '{}'::jsonb
);
insert into public.auction_sales (id, source_name, source_url, title, status, sale_date)
select
  ('c9992000-1000-4000-8000-00000000000' || n)::uuid, 'prices-test', 'https://example.test/prices/' || n,
  'Prices title ' || n, 'upcoming', '2099-01-01 12:00:00Z'::timestamptz
from generate_series(0, 2) n;
insert into public.user_sale_unlocks (user_id, sale_id)
values ('c9992000-0000-4000-8000-000000000002', 'c9992000-1000-4000-8000-000000000000');
insert into public.sale_unlock_purchases (id, user_id, sale_id, amount_cents, currency, state, checkout_session_id)
values
  ('c9992000-2000-4000-8000-000000000001', 'c9992000-0000-4000-8000-000000000002',
   'c9992000-1000-4000-8000-000000000001', 1900, 'eur', 'pending', null),
  ('c9992000-2000-4000-8000-000000000002', 'c9992000-0000-4000-8000-000000000002',
   'c9992000-1000-4000-8000-000000000002', 1900, 'eur', 'pending', 'cs_9992_open');

select results_eq(
  $$select purchase_id, existing_session_id
    from generate_series(1, 2) n
    cross join lateral public.reserve_sale_unlock_purchase(
      'c9992000-0000-4000-8000-000000000002', ('c9992000-1000-4000-8000-00000000000' || n)::uuid
    )
    order by n$$,
  $$values
    ('c9992000-2000-4000-8000-000000000001'::uuid, null::text),
    ('c9992000-2000-4000-8000-000000000002'::uuid, 'cs_9992_open'::text)$$,
  'a pending reservation is taken back, not duplicated'
);
select is(
  (select amount_cents from public.sale_unlock_purchases where id = 'c9992000-2000-4000-8000-000000000001'),
  900,
  'without a payment session, it takes the current price'
);
select is(
  (select amount_cents from public.sale_unlock_purchases where id = 'c9992000-2000-4000-8000-000000000002'),
  1900,
  'with a payment session, it keeps the price this session charges'
);

insert into public.sale_unlock_purchases (
  user_id, payment_intent_id, amount_cents, currency, state, outcome, paid_at
)
select
  'c9992000-0000-4000-8000-000000000001', 'pi_9992_' || n, app_private.sale_unlock_purchase_amount_cents(),
  'eur', 'paid', 'credit', now() - n * interval '1 day'
from generate_series(1, 3) n;

select is(
  public.reserve_unit_purchase_deduction('c9992000-0000-4000-8000-000000000001', 'token-9992-aaaaaaaa', now()),
  1800,
  'the purchases of the last 30 days take off the price of the first month, no more'
);
select is(
  (select count(*)::integer from public.sale_unlock_purchases where deduction_reserved_token = 'token-9992-aaaaaaaa'),
  2,
  'two purchases are enough: the third one stays available'
);

select * from finish();
rollback;

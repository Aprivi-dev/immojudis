-- Nouvelle date d'une vente reportée (migration 20270104234500) :
--   * postponed_new_date ne vaut sale_date que si la vente est reportée et que sa date est dite nouvelle
--     (sale_date_role = 'new_hearing') ; elle est vide sinon, même si sale_date est à venir ;
--   * les cinq vues du catalogue la servent, avec leurs options et leurs droits d'avant ;
--   * un visiteur sans compte ne lit aucune de ces vues, et ne peut pas appeler la fonction.
begin;

select plan(9);

insert into public.auction_sales (
  id, source_name, source_url, title, city, department, property_type, starting_price_eur,
  sale_date, app_surface_m2, app_surface_kind, status, latitude, longitude,
  sale_venue_type, sale_verification_status, raw_payload
)
select
  ('c9800000-2000-4000-8000-' || lpad(f.n::text, 12, '0'))::uuid,
  'postponed-new-date-test', 'https://example.test/c980/' || f.n, 'Vente ' || f.n, 'Reportville', '33',
  'apartment', 60000, date_trunc('day', now()) + interval '30 days', 50, 'habitable', f.status,
  44.837812, -0.579234, 'tribunal', 'pending', f.payload::jsonb
from (
  values
    (1, 'postponed', '{"sale_date_role":"new_hearing"}'),
    (2, 'postponed', '{}'),
    (3, 'postponed', '{"sale_date_role":"old_hearing","postponed_to":"2099-01-01"}'),
    (4, 'upcoming', '{"sale_date_role":"new_hearing"}')
) as f(n, status, payload);

insert into auth.users (id, email, raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
values ('c9800000-0000-4000-8000-000000000001', 'postponed-date@example.test', '{}'::jsonb, '{}'::jsonb, now(), now());
insert into public.user_sale_unlocks (user_id, sale_id)
select 'c9800000-0000-4000-8000-000000000001', s.id
  from public.auction_sales s where s.source_name = 'postponed-new-date-test' and s.id::text like '%1';

create function pg_temp.new_dates(p_view regclass) returns boolean[] language plpgsql as $$
declare v_result boolean[];
begin
  execute format(
    'select array_agg(postponed_new_date is not distinct from sale_date order by id)
       from %s where city = ''Reportville''', p_view) into v_result;
  return v_result;
end $$;

select is(pg_temp.new_dates('public.v_auction_sales_app'), array[true, false, false, false],
  'the catalogue view gives the date of a new hearing only');
select is(pg_temp.new_dates('public.v_auction_sales_app_search'), array[true, false, false, false],
  'the search view gives the same dates');
select is(pg_temp.new_dates('public.v_auction_sales_discovery'), array[true, false, false, false],
  'the Discovery view gives the same dates');
select is(pg_temp.new_dates('public.v_auction_sales_discovery_search'), array[true, false, false, false],
  'the Discovery search view gives the same dates');
select is(
  (select count(postponed_new_date)::integer from public.v_auction_sales_app
    where city = 'Reportville'),
  1,
  'the column is empty, not another date, for the other sales'
);

select set_config('request.jwt.claims',
  '{"sub":"c9800000-0000-4000-8000-000000000001","role":"authenticated"}', true);
set local role authenticated;
select is(
  (select array_agg(postponed_new_date = sale_date) from public.v_auction_sales_unlocked),
  array[true],
  'a signed-in account reads the date of the sale it unlocked'
);
reset role;

select is(
  (select array_agg(c.relname || ' ' || array_to_string(c.reloptions, ',') order by c.relname collate "C")
     from pg_class c
    where c.relnamespace = 'public'::regnamespace
      and c.relname in ('v_auction_sales_app', 'v_auction_sales_app_search', 'v_auction_sales_discovery',
        'v_auction_sales_discovery_search', 'v_auction_sales_unlocked')
      and has_table_privilege('authenticated', c.oid, 'select')
      and not has_table_privilege('anon', c.oid, 'select')),
  array[
    'v_auction_sales_app security_invoker=false,security_barrier=true',
    'v_auction_sales_app_search security_invoker=true',
    'v_auction_sales_discovery security_invoker=false,security_barrier=true',
    'v_auction_sales_discovery_search security_invoker=false,security_barrier=true',
    'v_auction_sales_unlocked security_invoker=false,security_barrier=true'
  ],
  'the views keep their options, and stay closed to a visitor'
);
select ok(
  not has_function_privilege('anon', 'app_private.postponed_new_date(text, timestamptz, jsonb)', 'execute'),
  'a visitor cannot call the function'
);
select is(
  app_private.postponed_new_date('postponed', now(), null),
  null,
  'a sale without a payload has no new date'
);

select * from finish();
rollback;

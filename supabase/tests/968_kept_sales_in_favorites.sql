-- Une vente gardée après sa date garde son nom dans les favoris et n'occupe aucune des dix places du compte gratuit.
begin;

select plan(11);

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values
  ('c9680000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'kept-free@example.test', '', now(), now(), now(), '{}'::jsonb, '{}'::jsonb);
insert into public.user_subscriptions (user_id, plan_code, status)
values ('c9680000-0000-4000-8000-000000000001', 'decouverte', 'active');
update app_private.launch_offer set active = false where singleton;

create function pg_temp.sale(i integer) returns uuid language sql immutable as
$$select ('c9680000-1000-4000-8000-' || lpad(i::text, 12, '0'))::uuid$$;
grant execute on function pg_temp.sale(integer) to authenticated;

insert into public.auction_sales (id, source_name, source_url, title, city, status, sale_date, raw_payload, adjudication_price_eur)
select pg_temp.sale(i), 'kept-favorites-test', 'https://example.test/kept/' || i, 'Vente ' || i, 'Villeneuve',
       status, now() + make_interval(days => days), raw, price
from (values
  (1, 'upcoming', -3, '{"sale_date_role": "opening"}'::jsonb, null::numeric),
  (2, 'postponed', -3, '{}', null),
  (3, 'cancelled', -3, '{}', null),
  (4, 'withdrawn', -3, '{}', null),
  (5, 'quarantined', -3, '{}', null),
  (6, 'upcoming', 20, '{}', null),
  (7, 'postponed', 20, '{}', null),
  (8, 'upcoming', -3, jsonb_build_object('source_sale_schedule', jsonb_build_object(
     'opens_at', to_char(now() - interval '3 days', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
     'closes_at', to_char(now() + interval '3 days', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))), null),
  (9, 'upcoming', -3, '{"source_conflicts": [{"field": "sale_date"}]}', 250000)
) sale(i, status, days, raw, price);
insert into public.auction_sales (id, source_name, source_url, title, status)
select pg_temp.sale(i), 'kept-favorites-test', 'https://example.test/kept/' || i, 'Vente ' || i, 'upcoming'
from generate_series(10, 14) i;

insert into public.user_favorites (user_id, sale_id)
select 'c9680000-0000-4000-8000-000000000001', pg_temp.sale(i) from generate_series(1, 9) i;

select results_eq(
  $$select sale_id, postponed, city from public.list_kept_favorite_sales('c9680000-0000-4000-8000-000000000001') order by sale_id$$,
  $$values (pg_temp.sale(1), false, 'Villeneuve'), (pg_temp.sale(2), true, 'Villeneuve'), (pg_temp.sale(9), false, 'Villeneuve')$$,
  'only the sales kept after their date are listed, with what names them'
);
select is(
  (select count(*) from public.list_kept_favorite_sales('c9680000-0000-4000-8000-000000000002')),
  0::bigint, 'another account sees none of them'
);
select ok(
  not exists (
    select 1 from pg_proc where oid = 'public.list_kept_favorite_sales(uuid)'::regprocedure
      and proargnames && array['adjudication_price_eur', 'title', 'address']
  ),
  'neither the adjudication price nor the stored title is returned'
);
select ok(
  has_function_privilege('service_role', 'public.list_kept_favorite_sales(uuid)', 'execute')
  and not has_function_privilege('authenticated', 'public.list_kept_favorite_sales(uuid)', 'execute')
  and not has_function_privilege('anon', 'public.list_kept_favorite_sales(uuid)', 'execute'),
  'only the server reads the list'
);
select ok(
  not has_function_privilege('authenticated', 'app_private.kept_favorite_sale_ids(uuid)', 'execute'),
  'the criterion is closed to accounts'
);

-- Neuf favoris dont trois ventes gardées : six places prises, quatre libres.
set local role authenticated;
set local "request.jwt.claims" = '{"sub":"c9680000-0000-4000-8000-000000000001","role":"authenticated"}';
select lives_ok(
  $$insert into public.user_favorites (user_id, sale_id)
    select 'c9680000-0000-4000-8000-000000000001', pg_temp.sale(i) from generate_series(10, 13) i$$,
  'the kept sales leave their places free'
);
select throws_ok(
  $$insert into public.user_favorites (user_id, sale_id)
    values ('c9680000-0000-4000-8000-000000000001', pg_temp.sale(14))$$,
  'P0001', 'Quota de 10 favoris gratuits atteint. Retirez un favori pour en ajouter un autre.',
  'cancelled, withdrawn, quarantined and visible sales still count'
);

-- La vente reportée retrouve une date : elle revient au catalogue et reprend sa place, sans rien retirer.
reset role;
update public.auction_sales set status = 'upcoming', sale_date = now() + interval '40 days' where id = pg_temp.sale(2);
select is(
  (select count(*) from public.list_kept_favorite_sales('c9680000-0000-4000-8000-000000000001')),
  2::bigint, 'a sale with a new date is no longer a kept one'
);
select is(
  (select count(*) from public.user_favorites where user_id = 'c9680000-0000-4000-8000-000000000001'),
  13::bigint, 'the account loses no favourite'
);
delete from public.user_favorites where sale_id = pg_temp.sale(3);
set local role authenticated;
set local "request.jwt.claims" = '{"sub":"c9680000-0000-4000-8000-000000000001","role":"authenticated"}';
select throws_ok(
  $$insert into public.user_favorites (user_id, sale_id)
    values ('c9680000-0000-4000-8000-000000000001', pg_temp.sale(14))$$,
  'P0001', null, 'the sale that came back counts again'
);
reset role;
delete from public.user_favorites where sale_id = pg_temp.sale(4);
select lives_ok(
  $$insert into public.user_favorites (user_id, sale_id)
    values ('c9680000-0000-4000-8000-000000000001', pg_temp.sale(14))$$,
  'the place freed below the limit can be reused'
);

select * from finish();
rollback;

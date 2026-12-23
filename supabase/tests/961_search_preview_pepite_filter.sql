-- 20270103180000 : « Pépites seulement » dans search_auction_sales_preview_v4. Lignes annulées en fin de test.
begin;

select plan(9);

select is(
  (select count(*)::int from pg_proc where proname = 'search_auction_sales_preview_v4'), 2,
  'une seule fonction publique et une seule interne : un appel sans p_pepite_only n''est pas ambigu'
);
select ok(
  (select bool_and(
      proconfig @> array['search_path=""']
      and prosecdef = (pronamespace = 'app_private'::regnamespace)
      and has_function_privilege('anon', oid, 'execute')
      and has_function_privilege('authenticated', oid, 'execute')
      and has_function_privilege('service_role', oid, 'execute')
      -- Aucun droit de PUBLIC, qui atteindrait les autres rôles.
      and not exists (select 1 from aclexplode(proacl) acl where acl.grantee = 0)
    ) from pg_proc where proname = 'search_auction_sales_preview_v4'),
  'search_path vide, interne SECURITY DEFINER, publique SECURITY INVOKER, droits nommés'
);

update app_private.sale_pepite_settings set mode = 'on' where singleton;

-- Cinq ventes à la même ville ; 2, 4 et 5 sont des pépites, 5 a changé de prix depuis son évaluation.
insert into public.auction_sales (
  id, source_name, source_url, title, city, status, sale_date, starting_price_eur, sale_venue_type
)
select ('c9610000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 'pepite-filter-test',
  'https://example.test/961/' || i, 'Pepite filter ' || i, 'FiltrePepiteC961', 'upcoming',
  '2099-01-01 12:00:00Z'::timestamptz + i * interval '1 day', 100000, 'tribunal'
from generate_series(1, 5) i;

update public.auction_sale_market_estimates
   set status = 'ready', estimate = '{}'::jsonb, value_p10_eur = 150000, value_p50_eur = 200000,
       value_p90_eur = 260000, actionable = true, comparable_count = 12, confidence_score = 70,
       engine_kind = 'comparable_ensemble', model_version = 'pgtap-961-v1',
       computed_at = '2026-11-01 08:00:00Z'
 where auction_sale_id::text like 'c9610000-%';

insert into public.auction_sale_pepites (
  sale_id, rule_version, engine_version, regime_version, status, is_pepite, favorable_streak,
  reason_codes, details, input_starting_price_eur, input_estimate_computed_at, evaluated_at
)
select ('c9610000-0000-4000-8000-' || lpad(i::text, 12, '0'))::uuid, 'pepite-v1', 'pgtap', 'pgtap',
  'pepite', true, 2, array['pass:test_c_cost'], '{}'::jsonb, 100000, '2026-11-01 08:00:00Z', now()
from unnest(array[2, 4, 5]) i;
update public.auction_sales set starting_price_eur = 95000
 where id = 'c9610000-0000-4000-8000-000000000005';

set local role anon;
select results_eq(
  $$ select right(id::text, 1)::int, total_count from public.search_auction_sales_preview_v4(
       p_city => 'FiltrePepiteC961', p_sort => 'date_desc', p_pepite_only => true) $$,
  $$ values (4, 2::bigint), (2, 2::bigint) $$,
  'seules les pépites publiables sont rendues et comptées, dans l''ordre demandé'
);
select results_eq(
  $$ select right(id::text, 1)::int, total_count from public.search_auction_sales_preview_v4(
       p_city => 'FiltrePepiteC961', p_sort => 'date_asc', p_limit => 1, p_offset => 1, p_pepite_only => true) $$,
  $$ values (4, 2::bigint) $$,
  'la pagination porte sur le résultat filtré'
);
select results_eq(
  $$ select right(id::text, 1)::int from public.search_auction_sales_preview_v4(
       p_city => 'FiltrePepiteC961', p_max_sale_date => '2099-01-03', p_pepite_only => true) $$,
  $$ values (2) $$,
  'le filtre se combine avec les dates'
);
select is(
  (select count(*)::int from public.search_auction_sales_preview_v4(p_city => 'FiltrePepiteC961')), 5,
  'sans p_pepite_only (code en ligne avant la migration), toutes les ventes sont rendues'
);
select is(
  (select count(*)::int from public.search_auction_sales_preview_v4(
     p_city => 'FiltrePepiteC961', p_pepite_only => null)), 5,
  'une valeur nulle ne filtre pas'
);
select throws_ok(
  $$ select * from public.search_auction_sales_preview_v4(p_min_score => 1, p_pepite_only => true) $$,
  '42501', 'Protected filters are not available in the public preview.',
  'les filtres réservés restent refusés'
);
reset role;

update app_private.sale_pepite_settings set mode = 'shadow' where singleton;
set local role anon;
select is_empty(
  $$ select * from public.search_auction_sales_preview_v4(
       p_city => 'FiltrePepiteC961', p_pepite_only => true) $$,
  'hors du mode « on », aucune pépite, jamais toutes les ventes'
);
reset role;

select * from finish();
rollback;

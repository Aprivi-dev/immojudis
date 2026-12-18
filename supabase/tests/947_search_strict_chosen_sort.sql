-- Recherche publique : un tri choisi range les ventes selon ce seul critère (migration 20261228100000).
--   * date, prix, surface : le critère, valeurs absentes en dernier, puis l'identifiant ; la position sur la
--     carte n'y compte pas ;
--   * tri par défaut (completeness_desc, score_desc, tri inconnu, p_sort nul) : ventes localisées d'abord,
--     palier de complétude décroissant, date de vente croissante, identifiant ;
--   * pagination par décalage sans saut ni répétition, y compris entre deux prix égaux ;
--   * mode, search_path, droits et prédicats de visibilité inchangés.
-- Une vente sans date n'est pas visible au catalogue (hors cessions de l'État) : « sans date en dernier » est
-- couvert par le test Vitest de queries.ts.
begin;

select plan(33);

-- Six ventes en ligne, identifiants dans l'ordre de i (départage), insérées dans l'ordre inverse : sans
-- départage par identifiant, s5 sortirait avant s4 (même prix).
--   i  position  prix     surface  date        palier
--   1  connue    150 000  60       2099-03-01  1
--   2  inconnue   90 000  120      2099-01-01  1
--   3  connue    absent   40       2099-02-01  non évaluée
--   4  connue    120 000  absente  2099-04-01  1
--   5  connue    120 000  80       2099-05-01  0
--   6  inconnue  200 000  30       2099-06-01  non évaluée
insert into public.auction_sales (
  id, source_name, source_url, title, address, city, department, property_type,
  starting_price_eur, sale_date, app_surface_m2, app_surface_kind,
  rooms_count, bedrooms_count, bathrooms_count, status, latitude, longitude,
  sale_venue_type, sale_verification_status, raw_payload
)
select
  ('c9470000-1000-4000-8000-' || lpad(i::text, 12, '0'))::uuid,
  'search-strict-chosen-sort-test', 'https://example.test/strict-sort/' || i,
  'Strict sort title ' || i, 'Strict sort address ' || i, 'TriStrictC947', '33', 'apartment',
  (array[150000, 90000, null, 120000, 120000, 200000])[i],
  (array[
    '2099-03-01 10:00:00Z', '2099-01-01 10:00:00Z', '2099-02-01 10:00:00Z',
    '2099-04-01 10:00:00Z', '2099-05-01 10:00:00Z', '2099-06-01 10:00:00Z'
  ]::timestamptz[])[i],
  (array[60, 120, 40, null, 80, 30])[i],
  case when i = 4 then null else 'habitable' end,
  2, 1, 1, 'upcoming',
  case when i in (2, 6) then null else 44.837812 end, -0.579234,
  'tribunal', 'pending', '{}'::jsonb
from generate_series(1, 6) i
order by i desc;

insert into public.auction_sale_listing_completeness
  (sale_id, score, tier, policy_version, input_fingerprint)
values
  ('c9470000-1000-4000-8000-000000000001', 80.0, 1, 'completeness-tier-v1', 'fp-1'),
  ('c9470000-1000-4000-8000-000000000002', 85.0, 1, 'completeness-tier-v1', 'fp-2'),
  ('c9470000-1000-4000-8000-000000000004', 75.0, 1, 'completeness-tier-v1', 'fp-4'),
  ('c9470000-1000-4000-8000-000000000005', 30.0, 0, 'completeness-tier-v1', 'fp-5');

set local role anon;

-- Ordre complet de chaque tri, v3 ------------------------------------------------------------------
select is(
  (
    select array_agg(right(result.id::text, 1)::int order by result.ordinality)
    from public.search_auction_sales_preview_v3(
      p_city => 'TriStrictC947', p_sort => expected.sort, p_limit => 20
    ) with ordinality result
  ),
  expected.ids,
  'v3 ' || coalesce(expected.sort, 'null') || ' : ' || expected.label
)
from (values
  ('price_asc'::text, array[2, 4, 5, 1, 6, 3],
    'une vente sans position moins chère sort en premier, le prix absent en dernier'),
  ('price_desc', array[6, 1, 4, 5, 2, 3],
    'prix seul, le prix absent en dernier aussi, deux prix égaux départagés par identifiant'),
  ('date_asc', array[2, 3, 1, 4, 5, 6], 'date seule, la vente sans position la plus proche d''abord'),
  ('date_desc', array[6, 5, 4, 1, 3, 2], 'date seule, la vente sans position la plus tardive d''abord'),
  ('surface_desc', array[2, 5, 1, 3, 6, 4], 'surface seule, la surface absente en dernier'),
  ('completeness_desc', array[1, 4, 3, 5, 2, 6],
    'ordre par défaut : localisées, palier, date, identifiant'),
  ('score_desc', array[1, 4, 3, 5, 2, 6], 'le score d''investissement donne l''ordre par défaut'),
  ('inconnu', array[1, 4, 3, 5, 2, 6], 'un tri inconnu donne l''ordre par défaut'),
  (null, array[1, 4, 3, 5, 2, 6], 'un tri nul donne l''ordre par défaut complet')
) as expected(sort, ids, label);

-- Mêmes ordres en v4 (filtre de dates qui garde les six ventes) ------------------------------------
select is(
  (
    select array_agg(right(result.id::text, 1)::int order by result.ordinality)
    from public.search_auction_sales_preview_v4(
      p_city => 'TriStrictC947', p_sort => expected.sort, p_min_sale_date => '2099-01-01',
      p_max_sale_date => '2099-12-31', p_limit => 20
    ) with ordinality result
  ),
  expected.ids,
  'v4 ' || coalesce(expected.sort, 'null') || ' : ' || expected.label
)
from (values
  ('price_asc'::text, array[2, 4, 5, 1, 6, 3],
    'une vente sans position moins chère sort en premier, le prix absent en dernier'),
  ('price_desc', array[6, 1, 4, 5, 2, 3],
    'prix seul, le prix absent en dernier aussi, deux prix égaux départagés par identifiant'),
  ('date_asc', array[2, 3, 1, 4, 5, 6], 'date seule, la vente sans position la plus proche d''abord'),
  ('date_desc', array[6, 5, 4, 1, 3, 2], 'date seule, la vente sans position la plus tardive d''abord'),
  ('surface_desc', array[2, 5, 1, 3, 6, 4], 'surface seule, la surface absente en dernier'),
  ('completeness_desc', array[1, 4, 3, 5, 2, 6],
    'ordre par défaut : localisées, palier, date, identifiant'),
  ('score_desc', array[1, 4, 3, 5, 2, 6], 'le score d''investissement donne l''ordre par défaut'),
  ('inconnu', array[1, 4, 3, 5, 2, 6], 'un tri inconnu donne l''ordre par défaut'),
  (null, array[1, 4, 3, 5, 2, 6], 'un tri nul donne l''ordre par défaut complet')
) as expected(sort, ids, label);

-- Pagination : trois pages de deux, mises bout à bout, donnent la liste complète -------------------
select is(
  (
    select array_agg(right(result.id::text, 1)::int order by page.start, result.ordinality)
    from (values (0), (2), (4)) as page(start)
    cross join lateral public.search_auction_sales_preview_v3(
      p_city => 'TriStrictC947', p_sort => sort_key.sort, p_limit => 2, p_offset => page.start
    ) with ordinality result
  ),
  (
    select array_agg(right(result.id::text, 1)::int order by result.ordinality)
    from public.search_auction_sales_preview_v3(
      p_city => 'TriStrictC947', p_sort => sort_key.sort, p_limit => 20
    ) with ordinality result
  ),
  'v3 ' || sort_key.sort || ' : les pages se suivent sans saut ni répétition'
)
from (values
  ('price_asc'), ('price_desc'), ('date_asc'), ('date_desc'), ('surface_desc'), ('completeness_desc')
) as sort_key(sort);

select is(
  (
    select array_agg(right(result.id::text, 1)::int order by page.start, result.ordinality)
    from (values (0), (2), (4)) as page(start)
    cross join lateral public.search_auction_sales_preview_v4(
      p_city => 'TriStrictC947', p_sort => sort_key.sort, p_min_sale_date => '2099-01-01',
      p_max_sale_date => '2099-12-31', p_limit => 2, p_offset => page.start
    ) with ordinality result
  ),
  (
    select array_agg(right(result.id::text, 1)::int order by result.ordinality)
    from public.search_auction_sales_preview_v4(
      p_city => 'TriStrictC947', p_sort => sort_key.sort, p_min_sale_date => '2099-01-01',
      p_max_sale_date => '2099-12-31', p_limit => 20
    ) with ordinality result
  ),
  'v4 ' || sort_key.sort || ' : les pages se suivent sans saut ni répétition'
)
from (values
  ('price_asc'), ('price_desc'), ('date_asc'), ('date_desc'), ('surface_desc'), ('completeness_desc')
) as sort_key(sort);

reset role;

-- Mode, réglages, droits, visibilité --------------------------------------------------------------
select ok(
  (
    select bool_and(procedure_row.prosecdef and procedure_row.proconfig = array['search_path=""'])
      and count(*) = 2
    from pg_catalog.pg_proc procedure_row
    where procedure_row.oid in (
      'app_private.search_auction_sales_preview_v3(text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer, text, numeric, text[], double precision, double precision, double precision, double precision, text, integer, integer, text)'::regprocedure,
      'app_private.search_auction_sales_preview_v4(text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer, text, numeric, text[], double precision, double precision, double precision, double precision, text, integer, integer, text, date, date)'::regprocedure
    )
  ),
  'v3 and v4 stay SECURITY DEFINER with an empty search_path'
);

select ok(
  (
    select bool_and(
        has_function_privilege('anon', procedure_row.oid, 'EXECUTE')
        and has_function_privilege('authenticated', procedure_row.oid, 'EXECUTE')
        and has_function_privilege('service_role', procedure_row.oid, 'EXECUTE')
        and not exists (
          select 1 from pg_catalog.aclexplode(procedure_row.proacl) acl where acl.grantee = 0
        )
      )
      and count(*) = 2
    from pg_catalog.pg_proc procedure_row
    where procedure_row.oid in (
      'app_private.search_auction_sales_preview_v3(text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer, text, numeric, text[], double precision, double precision, double precision, double precision, text, integer, integer, text)'::regprocedure,
      'app_private.search_auction_sales_preview_v4(text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer, text, numeric, text[], double precision, double precision, double precision, double precision, text, integer, integer, text, date, date)'::regprocedure
    )
  ),
  'v3 and v4 stay executable by anon, authenticated and service_role, never by PUBLIC'
);

select ok(
  (
    select bool_and(
        position('app_private.sale_catalogue_projection_is_live(' in definition) > 0
        and position('not s.catalogue_quarantined' in definition) > 0
        and position('sale_catalogue_entry_is_live_materialized' in definition) = 0
      )
      and count(*) = 2
    from (
      select pg_catalog.pg_get_functiondef(procedure_row.oid) as definition
      from pg_catalog.pg_proc procedure_row
      where procedure_row.oid in (
        'app_private.search_auction_sales_preview_v3(text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer, text, numeric, text[], double precision, double precision, double precision, double precision, text, integer, integer, text)'::regprocedure,
        'app_private.search_auction_sales_preview_v4(text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer, text, numeric, text[], double precision, double precision, double precision, double precision, text, integer, integer, text, date, date)'::regprocedure
      )
    ) definitions
  ),
  'v3 and v4 keep the visibility fallback and the quarantine predicate'
);

select * from finish();
rollback;

-- Fiche publique : pas de bande quand l'annonce mentionne un droit partiel (migration 20270103110000).
--   * 'partial_rights' quand l'estimation a été refusée pour ce motif (PARTIAL_RIGHTS), quelle que soit
--     l'occupation ;
--   * 'partial_rights' à la place de la bande d'un bien libre dont l'ancienne estimation est encore prête, pour
--     chacun des trois codes ;
--   * une liste vide, un code inconnu, une forme inattendue ou une clé absente ne change rien ;
--   * ces ventes sortent du filtre « sous la fourchette » ;
--   * la réponse est un mot : jamais un extrait de l'annonce.
begin;

select plan(12);

-- Fixtures -------------------------------------------------------------------------------------
-- Estimation fiable, fourchette 100 000 à 140 000 (comme le test 705), sauf les lignes « refusées ».
insert into public.auction_sales (
  id, source_name, source_url, title, address, city, department, property_type,
  starting_price_eur, sale_date, app_surface_m2, app_surface_kind,
  rooms_count, bedrooms_count, bathrooms_count, status, latitude, longitude,
  sale_venue_type, sale_verification_status, occupancy_status, raw_payload
)
select
  ('c9550000-1000-4000-8000-' || lpad(f.n::text, 12, '0'))::uuid,
  'public-market-gap-band-partial-rights-test', 'https://example.test/c955/' || f.n,
  'Partial rights title ' || f.n, 'Adresse privée ' || f.n, 'Partielville' || f.n, '33', 'apartment',
  f.price, now() + interval '30 days', 50, 'habitable', 2, 1, 1, 'upcoming', 44.837812, -0.579234,
  'tribunal', 'pending', f.occupancy, f.payload::jsonb
from (
  values
    -- Chacun des trois codes, sous, dans et au-dessus de la fourchette, puis deux codes ensemble.
    (1, 60000, 'vacant'::text,
      '{"property_rights":{"kinds":["bare_ownership"],"evidence":[{"kind":"bare_ownership","field":"title","quote":"SECRET-QUOTE"}]}}'),
    (2, 115000, 'vacant', '{"property_rights":{"kinds":["usufruct"]}}'),
    (3, 150000, 'vacant', '{"property_rights":{"kinds":["undivided_share"]}}'),
    (4, 60000, 'vacant', '{"property_rights":{"kinds":["bare_ownership","usufruct"]}}'),
    -- Rien de lisible : la bande ne change pas.
    (5, 60000, 'vacant', '{}'),
    (6, 60000, 'vacant', '{"property_rights":{"kinds":[]}}'),
    (7, 60000, 'vacant', '{"property_rights":{"kinds":["full_ownership"]}}'),
    (8, 60000, 'vacant', '{"property_rights":{"kinds":"bare_ownership"}}'),
    (9, 60000, 'vacant', '{"property_rights":{"kinds":{"usufruct":true}}}'),
    (10, 60000, 'vacant', '{"property_rights":["usufruct"]}'),
    (11, 60000, 'vacant', '{"property_rights":null}'),
    -- Estimation refusée pour ce motif, selon l'occupation.
    (12, 60000, 'vacant', '{"property_rights":{"kinds":["bare_ownership"]}}'),
    (13, 60000, 'occupied', '{"property_rights":{"kinds":["bare_ownership"]}}'),
    (14, 60000, 'unknown', '{"property_rights":{"kinds":["bare_ownership"]}}'),
    -- Estimation prête : l'occupation garde sa raison, un écart aberrant reste sans bande.
    (15, 60000, 'occupied', '{"property_rights":{"kinds":["bare_ownership"]}}'),
    (16, 60000, 'unknown', '{"property_rights":{"kinds":["bare_ownership"]}}'),
    (17, 20000, 'vacant', '{"property_rights":{"kinds":["bare_ownership"]}}'),
    -- Les autres raisons d'insuffisance restent les leurs.
    (18, 60000, 'vacant', '{}'),
    (19, 60000, 'vacant', '{}'),
    (20, 60000, 'vacant', '{}')
) as f(n, price, occupancy, payload);

create function pg_temp.sale(n integer) returns uuid language sql immutable as
  $$ select ('c9550000-1000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.bands(variadic p_sales integer[]) returns text[] language sql stable as
  $$ select array_agg(public.get_public_sale_market_gap_band(pg_temp.sale(n)) order by ord)
       from unnest(p_sales) with ordinality as t(n, ord) $$;

-- Le déclencheur d'ajout d'une vente a créé une ligne « pending » par vente à venir.
update public.auction_sale_market_estimates e
set status = 'ready',
    actionable = true,
    comparable_count = 8,
    value_p10_eur = 100000,
    value_p50_eur = 120000,
    value_p90_eur = 140000,
    engine_kind = 'comparable_ensemble',
    segment = 'apartment',
    estimate = jsonb_build_object(
      'effectiveSampleSize', 5.0,
      'radiusM', 300,
      'areaKind', 'urban',
      'predictionInterval', jsonb_build_object('method', 'segment_fallback')
    ),
    computed_at = now()
where e.auction_sale_id::text like 'c9550000-1000-4000-8000-%';

update public.auction_sale_market_estimates e
set status = 'insufficient_data',
    last_error_code = f.code,
    actionable = false,
    comparable_count = 0,
    value_p10_eur = null,
    value_p50_eur = null,
    value_p90_eur = null,
    estimate = null
from (
  values (12, 'PARTIAL_RIGHTS'), (13, 'PARTIAL_RIGHTS'), (14, 'PARTIAL_RIGHTS'),
    (18, 'MISSING_SURFACE'), (19, 'UNSUPPORTED_SEGMENT'), (20, 'NO_COMPARABLES')
) as f(n, code)
where e.auction_sale_id = pg_temp.sale(f.n);

-- Le comportement ------------------------------------------------------------------------------
select is(
  pg_temp.bands(1, 2, 3, 4),
  array['partial_rights', 'partial_rights', 'partial_rights', 'partial_rights'],
  'each of the three rights replaces the band of a vacant property whose old estimate is still ready'
);
select is(
  pg_temp.bands(5, 6, 7, 8, 9, 10, 11),
  array['under', 'under', 'under', 'under', 'under', 'under', 'under'],
  'an absent, empty, unknown or malformed list leaves the band unchanged'
);
select is(
  pg_temp.bands(12, 13, 14),
  array['partial_rights', 'partial_rights', 'partial_rights'],
  'an estimate refused for partial rights says so, whatever the occupancy'
);
select is(
  pg_temp.bands(15, 16, 17),
  array['occupied', 'occupancy_unknown', null],
  'with a ready estimate, the occupancy reason and the implausible gap keep their answer'
);
select is(
  pg_temp.bands(18, 19, 20),
  array['insufficient_surface', 'insufficient_type', 'insufficient'],
  'the other reasons of an insufficient estimate are unchanged'
);

-- Le filtre « sous la fourchette » -------------------------------------------------------------
select is(
  (select array_agg(id order by id)
     from public.list_public_sale_ids_under_market_range() as id
    where id::text like 'c9550000-1000-4000-8000-%'),
  array[pg_temp.sale(5), pg_temp.sale(6), pg_temp.sale(7), pg_temp.sale(8), pg_temp.sale(9),
    pg_temp.sale(10), pg_temp.sale(11)],
  'the under-range list leaves out the partial rights'
);

-- Le contrat -----------------------------------------------------------------------------------
select ok(
  (select bool_and(public.get_public_sale_market_gap_band(pg_temp.sale(n)) ~ '^[a-z_]+$')
     from generate_series(1, 16) as n),
  'the answer is a single word, never an excerpt of the listing'
);
select is(
  pg_get_function_result('app_private.get_public_sale_market_gap_band(uuid)'::regprocedure),
  'text',
  'the contract is still a single text'
);
select ok(
  (select p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=""']::text[]
     from pg_proc p
    where p.oid = 'app_private.get_public_sale_market_gap_band(uuid)'::regprocedure),
  'the read is still a stable security definer function with an empty search_path'
);
select is(
  (select p.proowner from pg_proc p
    where p.oid = 'app_private.get_public_sale_market_gap_band(uuid)'::regprocedure),
  (select p.proowner from pg_proc p
    where p.oid = 'app_private.public_market_gap_band_max_radius_m(text,text)'::regprocedure),
  'the owner is the one of the other band functions'
);
select is(
  (select array_agg(coalesce(r.rolname::text, 'PUBLIC') order by coalesce(r.rolname::text, 'PUBLIC'))
     from pg_proc p
     cross join lateral aclexplode(p.proacl) a
     left join pg_roles r on r.oid = a.grantee
    where p.oid = 'app_private.get_public_sale_market_gap_band(uuid)'::regprocedure
      and a.privilege_type = 'EXECUTE'
      and a.grantee <> p.proowner),
  array['anon', 'authenticated', 'service_role'],
  'the callers are unchanged: anon, authenticated and service_role'
);

set local role anon;
select is(
  (select public.get_public_sale_market_gap_band('c9550000-1000-4000-8000-000000000001')),
  'partial_rights',
  'a signed-out visitor reads the partial_rights answer'
);
reset role;

select * from finish();
rollback;

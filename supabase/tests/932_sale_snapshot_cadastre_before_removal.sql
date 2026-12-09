-- Parcelles et surface d'une vente gardées dans son instantané d'estimation juste avant sa suppression
-- (migration 20261213100000), pour retrouver plus tard son prix dans DVF. Structure et droits, format des
-- identifiants de parcelle, complément à la suppression directe et par la purge de rétention, fusion de doublons,
-- opposition (à l'inscription et à la suppression), effacement par URL et par parcelle, effacement des parcelles
-- après rapprochement et 24 mois après l'audience, conservation du reste jusqu'à 36 mois.
begin;

select plan(45);

insert into public.tribunals (code, canonical_name, department, city, aliases)
values ('pgtap_932_tj', 'TJ pgTAP 932', '33', 'Bordeaux', '[]'::jsonb);

-- Ventes de tribunal, audience passée, estimation mise en file à l'insertion puis rendue « ready » plus bas.
--   a : sortie de statut puis suppression, quatre parcelles (deux identiques, une repérée par son seul centre)
--   b : purge de rétention alors qu'elle est encore « upcoming » (seule vente du 2000-01-02)
--   c : doublon fusionné
--   d : opposition inscrite après la sortie de statut
--   e : opposition inscrite sur son URL secondaire, vente encore « upcoming » à la suppression
--   f : sans parcelle
--   g : estimation restée « pending » (aucun instantané)
--   h : fiche conservée de la fusion, effacée par son URL
insert into public.auction_sales (
  id, source_name, source_url, source_urls, title, status, sale_date, starting_price_eur, tribunal_code,
  department, property_type, sale_venue_type, surface_m2
) values
  ('c9320000-1000-4000-8000-00000000000a', 'pgtap-932', 'https://example.test/932/a', '[]'::jsonb, 'Maison A',
   'upcoming', '2000-01-03 12:00:00Z', 100000, 'pgtap_932_tj', '33', 'house', 'tribunal', 85),
  ('c9320000-1000-4000-8000-00000000000b', 'pgtap-932', 'https://example.test/932/b', '[]'::jsonb, 'Maison B',
   'upcoming', '2000-01-02 12:00:00Z', 50000, 'pgtap_932_tj', '33', 'house', 'tribunal', 60),
  ('c9320000-1000-4000-8000-00000000000c', 'pgtap-932', 'https://example.test/932/c', '[]'::jsonb, 'Maison C',
   'upcoming', '2000-01-03 12:00:00Z', 60000, 'pgtap_932_tj', '33', 'house', 'tribunal', 70),
  ('c9320000-1000-4000-8000-00000000000d', 'pgtap-932', 'https://example.test/932/d', '[]'::jsonb, 'Maison D',
   'upcoming', '2000-01-03 12:00:00Z', 70000, 'pgtap_932_tj', '33', 'house', 'tribunal', 75),
  ('c9320000-1000-4000-8000-00000000000e', 'pgtap-932', 'https://example.test/932/e',
   '["https://example.test/932/e", "https://example.test/932/e-bis"]'::jsonb, 'Maison E',
   'upcoming', '2000-01-03 12:00:00Z', 80000, 'pgtap_932_tj', '33', 'house', 'tribunal', 90),
  ('c9320000-1000-4000-8000-00000000000f', 'pgtap-932', 'https://example.test/932/f', '[]'::jsonb, 'Terrain F',
   'upcoming', '2000-01-03 12:00:00Z', 20000, 'pgtap_932_tj', '33', 'land', 'tribunal', null),
  ('c9320000-1000-4000-8000-000000000010', 'pgtap-932', 'https://example.test/932/g', '[]'::jsonb, 'Maison G',
   'upcoming', '2000-01-03 12:00:00Z', 30000, 'pgtap_932_tj', '33', 'house', 'tribunal', 65),
  ('c9320000-1000-4000-8000-000000000011', 'pgtap-932', 'https://example.test/932/h', '[]'::jsonb, 'Maison H',
   'upcoming', '2000-01-03 12:00:00Z', 40000, 'pgtap_932_tj', '33', 'house', 'tribunal', 55);

update public.auction_sale_market_estimates
   set status = 'ready',
       estimate = '{}'::jsonb,
       value_p10_eur = 150000,
       value_p50_eur = 200000,
       value_p90_eur = 260000,
       actionable = true,
       comparable_count = 12,
       model_version = 'pgtap-932-v1'
 where auction_sale_id::text like 'c9320000-%'
   and auction_sale_id <> 'c9320000-1000-4000-8000-000000000010';

insert into public.auction_cadastre_parcels (
  source_url, parcel_key, parcel_id, code_insee, section, parcel_number, raw_payload
) values
  ('https://example.test/932/a', '33063000ab0012', '33063-000-ab-0012', '33063', 'AB', '12', '{}'::jsonb),
  ('https://example.test/932/a', '33063-C-7', null, '33063', 'C', '7',
   '{"feature": {"properties": {"com_abs": "012"}}}'::jsonb),
  ('https://example.test/932/a', 'centroid--0.5800000-44.8400000', null, null, null, null, '{}'::jsonb),
  ('https://example.test/932/a', '33063000AB0012-bis', '33063000AB0012', '33063', 'AB', '0012', '{}'::jsonb),
  ('https://example.test/932/b', '2A004-ZC-145', null, '2A004', 'ZC', '145', '{}'::jsonb),
  ('https://example.test/932/d', '33063000AD0001', '33063000AD0001', '33063', 'AD', '1', '{}'::jsonb),
  ('https://example.test/932/e', '33063000AE0001', '33063000AE0001', '33063', 'AE', '1', '{}'::jsonb),
  ('https://example.test/932/g', '33063000AG0001', '33063000AG0001', '33063', 'AG', '1', '{}'::jsonb);

-- Pont Outcome Graph exigé avant toute suppression d'une vente (garde de 20260730163756), comme les autres tests.
select count(*) from public.bridge_auction_sales_to_outcome_graph();

-- Structure et droits --------------------------------------------------------------------------------------
select is(
  (select count(*) from information_schema.columns
    where table_schema = 'app_private' and table_name = 'sale_market_estimate_snapshots'
      and column_name in ('cadastre_parcel_ids', 'surface_m2', 'listing_removed_at', 'parcels_released_at')),
  4::bigint,
  'the snapshot gains the parcels, the surface, the removal date and the release date'
);
select is(
  (select count(*) from information_schema.columns
    where table_schema = 'app_private' and table_name = 'sale_market_estimate_snapshots'
      and column_name in (
        'sale_id', 'auction_sale_id', 'source_url', 'address', 'city', 'postal_code', 'latitude', 'longitude',
        'centroid_lat', 'centroid_lng', 'geometry_geojson', 'raw_payload', 'lawyer_name', 'title', 'description'
      )),
  0::bigint,
  'still no sale identifier, URL, address, position, geometry, payload, lawyer or free text'
);
select ok(
  has_table_privilege('service_role', 'app_private.sale_market_estimate_snapshots', 'SELECT')
  and not has_table_privilege('service_role', 'app_private.sale_market_estimate_snapshots', 'UPDATE')
  and not has_table_privilege('service_role', 'app_private.sale_market_estimate_snapshots', 'DELETE')
  and not has_table_privilege('anon', 'app_private.sale_market_estimate_snapshots', 'SELECT')
  and not has_table_privilege('authenticated', 'app_private.sale_market_estimate_snapshots', 'SELECT'),
  'access unchanged: service_role reads, nobody else; the definer functions write'
);
select ok(
  (select bool_and(procedure_row.prosecdef and procedure_row.proconfig @> array['search_path=""']::text[])
     from pg_proc procedure_row
    where procedure_row.oid in (
      'app_private.snapshot_parcels_before_sale_delete()'::regprocedure,
      'app_private.erase_sale_market_estimate_snapshots(text,text)'::regprocedure,
      'app_private.erase_sale_snapshot_on_opposition()'::regprocedure,
      'app_private.release_sale_market_estimate_snapshot_parcels(text[],timestamptz)'::regprocedure,
      'app_private.purge_market_estimate_snapshots(timestamptz)'::regprocedure
    )),
  'the writing, erasing and purge functions are security definer with an empty search_path'
);
select ok(
  not has_function_privilege('anon', 'app_private.erase_sale_market_estimate_snapshots(text,text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'app_private.erase_sale_market_estimate_snapshots(text,text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'app_private.release_sale_market_estimate_snapshot_parcels(text[],timestamptz)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'app_private.snapshot_parcels_before_sale_delete()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'app_private.sale_market_estimate_snapshot_key(uuid)', 'EXECUTE')
  and has_function_privilege('service_role', 'app_private.erase_sale_market_estimate_snapshots(text,text)', 'EXECUTE')
  and has_function_privilege('service_role', 'app_private.release_sale_market_estimate_snapshot_parcels(text[],timestamptz)', 'EXECUTE')
  and has_function_privilege('service_role', 'app_private.purge_market_estimate_snapshots(timestamptz)', 'EXECUTE'),
  'only the server erases, releases and purges'
);
select is(
  app_private.market_estimate_snapshot_parcel_retention(),
  interval '24 months',
  'parcels and surface are kept 24 months after the hearing at most'
);
select is(
  app_private.market_estimate_snapshot_retention(),
  interval '36 months',
  'the rest of the snapshot keeps its 36 months'
);

-- Déclencheurs ----------------------------------------------------------------------------------------------
select ok(
  exists (
    select 1 from pg_trigger
    where tgrelid = 'public.auction_sales'::regclass
      and tgname = 'auction_sales_snapshot_parcels'
      and tgfoid = 'app_private.snapshot_parcels_before_sale_delete()'::regprocedure
      and tgtype & 1 = 1          -- row
      and tgtype & 2 = 2          -- before
      and tgtype & 8 = 8          -- delete
      and tgenabled = 'O'
  ),
  'a row-level before delete trigger on auction_sales completes the snapshot'
);
select ok(
  'auction_sales_snapshot_parcels' collate "C" > 'auction_sales_snapshot_market_estimate'
  and 'auction_sales_snapshot_parcels' collate "C" > all (
    select tgname::text collate "C" from pg_trigger
    where tgrelid = 'public.auction_sales'::regclass and tgname like 'auction_sales_carry_%'
  ),
  'it fires after the merge carriers and after the estimate snapshot (alphabetical order)'
);
select ok(
  exists (
    select 1 from pg_trigger
    where tgrelid = 'public.document_reading_exclusions'::regclass
      and tgname = 'document_reading_exclusions_erase_sale_snapshot'
      and tgfoid = 'app_private.erase_sale_snapshot_on_opposition()'::regprocedure
  ),
  'an opposition registered for a sale erases its snapshot'
);

-- Format des identifiants de parcelle -------------------------------------------------------------------------
select throws_ok(
  $$insert into app_private.sale_market_estimate_snapshots (
      snapshot_key, court_code, starting_price_eur, sale_date, value_p50_eur, actionable, comparable_count,
      cadastre_parcel_ids
    ) values (repeat('c', 64), 'pgtap_932_tj', 10000, '2000-01-02', 12000, true, 5, array['12 rue des Lilas'])$$,
  '23514',
  null,
  'a parcel reference that is not a 14-character DGFiP identifier is refused'
);
select throws_ok(
  $$insert into app_private.sale_market_estimate_snapshots (
      snapshot_key, court_code, starting_price_eur, sale_date, value_p50_eur, actionable, comparable_count,
      cadastre_parcel_ids
    ) values (repeat('c', 64), 'pgtap_932_tj', 10000, '2000-01-02', 12000, true, 5, '{}'::text[])$$,
  '23514',
  null,
  'an empty parcel list is refused (null when there is none)'
);

-- Suppression d'une vente sortie de statut -------------------------------------------------------------------
update public.auction_sales set status = 'adjudicated'
 where id in (
   'c9320000-1000-4000-8000-00000000000a', 'c9320000-1000-4000-8000-00000000000c',
   'c9320000-1000-4000-8000-00000000000d', 'c9320000-1000-4000-8000-00000000000f',
   'c9320000-1000-4000-8000-000000000011'
 );
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where snapshot_key in (
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000a'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000c'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000d'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000f'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000011')
    )),
  5::bigint,
  'the key function finds the five snapshots written at the status exit (same formula)'
);
select ok(
  (select bool_and(cadastre_parcel_ids is null and surface_m2 is null and listing_removed_at is null)
     from app_private.sale_market_estimate_snapshots),
  'nothing of the parcels while the sales are alive'
);
select lives_ok(
  $$delete from public.auction_sales where id = 'c9320000-1000-4000-8000-00000000000a'$$,
  'the sale a is deleted'
);
select is(
  (select cadastre_parcel_ids from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000a')),
  array['33063000AB0012', '330630120C0007']::text[],
  'its snapshot keeps the DGFiP identifiers, normalised, sorted, once each, with the section prefix; the centroid-only parcel is left out'
);
select ok(
  (select surface_m2 = 85 and listing_removed_at is not null and parcels_released_at is null
          and value_p50_eur = 200000 and model_version = 'pgtap-932-v1'
     from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000a')),
  'and the surface and the removal date, next to the estimate kept before'
);
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where to_jsonb(sale_market_estimate_snapshots)::text like '%c9320000-%'
       or to_jsonb(sale_market_estimate_snapshots)::text like '%example.test%'
       or to_jsonb(sale_market_estimate_snapshots)::text like '%centroid%'),
  0::bigint,
  'neither the sale identifier, nor its URL, nor a position appear in any row'
);

-- Purge de rétention d'une vente encore « upcoming » ----------------------------------------------------------
select pg_advisory_xact_lock(hashtextextended('immojudis:outcome_catalogue_bridge:v1', 0));
lock table public.auction_sales in share row exclusive mode;
set local role service_role;
select is(
  (public.purge_expired_auction_sales('2000-01-02 12:00Z', 25)->>'deleted')::integer,
  1,
  'the retention purges the sale b'
);
reset role;
select ok(
  (select cadastre_parcel_ids = array['2A004000ZC0145']::text[] and surface_m2 = 60
          and listing_removed_at is not null and value_p50_eur = 200000
     from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000b')),
  'its snapshot, written at the deletion, carries its parcel (Corsican INSEE code, default prefix) and surface'
);

-- Fusion de doublons -------------------------------------------------------------------------------------------
insert into app_private.auction_sale_merges (old_sale_id, old_source_url, canonical_sale_id)
values ('c9320000-1000-4000-8000-00000000000c', 'https://example.test/932/c', 'c9320000-1000-4000-8000-000000000011');
select lives_ok(
  $$delete from public.auction_sales where id = 'c9320000-1000-4000-8000-00000000000c'$$,
  'the merged duplicate c is deleted'
);
select ok(
  (select listing_removed_at is null and cadastre_parcel_ids is null
     from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000c')),
  'a merge completes nothing: the kept sale carries the parcels'
);

-- Sans parcelle, estimation non prête ------------------------------------------------------------------------
select lives_ok(
  $$delete from public.auction_sales
     where id in ('c9320000-1000-4000-8000-00000000000f', 'c9320000-1000-4000-8000-000000000010')$$,
  'the sales f and g are deleted'
);
select ok(
  (select cadastre_parcel_ids is null and surface_m2 is null and listing_removed_at is not null
     from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000f')),
  'a sale without parcel or surface only gets its removal date'
);
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000010')),
  0::bigint,
  'a sale without a ready estimate leaves nothing: the parcels never create a snapshot'
);

-- Opposition ----------------------------------------------------------------------------------------------------
insert into public.document_reading_exclusions (source_url, reason)
values ('https://example.test/932/d', 'opposition');
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000d')),
  0::bigint,
  'an opposition registered for a live sale erases its snapshot at once'
);
select lives_ok(
  $$delete from public.auction_sales where id = 'c9320000-1000-4000-8000-00000000000d'$$,
  'the opposed sale d is deleted'
);
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000d')),
  0::bigint,
  'and leaves nothing'
);
insert into public.document_reading_exclusions (source_url, reason)
values ('https://example.test/932/e-bis', 'opposition');
select lives_ok(
  $$delete from public.auction_sales where id = 'c9320000-1000-4000-8000-00000000000e'$$,
  'the sale e, opposed under its secondary URL, is deleted while still upcoming'
);
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000e')
       or cadastre_parcel_ids @> array['33063000AE0001']),
  0::bigint,
  'the snapshot written at its deletion is removed at once: an opposed sale leaves nothing'
);
insert into public.document_reading_exclusions (source_url, reason)
values ('https://example.test/932/correction', 'correction');
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where listing_removed_at is not null),
  3::bigint,
  'an exclusion for another reason erases nothing (a, b and f remain)'
);

-- Effacement à la demande ---------------------------------------------------------------------------------------
select throws_ok(
  $$select app_private.erase_sale_market_estimate_snapshots(null, null)$$,
  '22023',
  null,
  'erasing needs a URL or a parcel'
);
select throws_ok(
  $$select app_private.erase_sale_market_estimate_snapshots(null, '33063 AB 12')$$,
  '22023',
  null,
  'a parcel must be given by its full DGFiP identifier'
);
select is(
  app_private.erase_sale_market_estimate_snapshots('https://example.test/932/a', null),
  0,
  'once the sale is deleted, its URL no longer finds its snapshot'
);
select is(
  app_private.erase_sale_market_estimate_snapshots(null, '33063-000-ab-0012'),
  1,
  'its parcel reference does, whatever its spacing or case'
);
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000a')),
  0::bigint,
  'and the snapshot of a is gone'
);
select is(
  app_private.erase_sale_market_estimate_snapshots('https://example.test/932/h', null),
  1,
  'a live sale is found by the URL of its listing'
);
select is(
  app_private.erase_sale_market_estimate_snapshots('https://example.test/932/c', null),
  1,
  'the former URL of a merged duplicate finds its own snapshot'
);

-- Effacement des parcelles ------------------------------------------------------------------------------------
select is(
  app_private.release_sale_market_estimate_snapshot_parcels(
    array[app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000b')],
    '2001-06-01 00:00Z'
  ),
  1,
  'the DVF matching done, the parcels of b are released'
);
select ok(
  (select cadastre_parcel_ids is null and surface_m2 is null
          and parcels_released_at = '2001-06-01 00:00Z'::timestamptz and value_p50_eur = 200000
     from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000b')),
  'parcels and surface are gone, the estimate stays'
);
select is(
  app_private.release_sale_market_estimate_snapshot_parcels(
    array[app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000b')]
  ),
  0,
  'releasing again changes nothing'
);

-- Conservation en deux temps -------------------------------------------------------------------------------------
delete from app_private.sale_market_estimate_snapshots;
insert into app_private.sale_market_estimate_snapshots (
  snapshot_key, court_code, starting_price_eur, sale_date, value_p50_eur, actionable, comparable_count,
  cadastre_parcel_ids, surface_m2, listing_removed_at
) values
  (repeat('d', 64), 'pgtap_932_tj', 10000, '2000-01-02', 12000, true, 5,
   array['33063000AB0012'], 80, '2000-01-03 12:00Z'),
  (repeat('e', 64), 'pgtap_932_tj', 10000, '2001-06-02', 12000, true, 5,
   array['33063000AB0013'], 80, '2001-06-03 12:00Z');
select is(
  app_private.purge_market_estimate_snapshots('2001-12-31T00:00:00Z'::timestamptz),
  '{"sale_market_estimate_snapshots": 0, "sale_market_estimate_snapshot_parcels": 0}'::jsonb,
  'within 24 months of the hearing, nothing is released or purged'
);
select is(
  app_private.purge_market_estimate_snapshots('2002-01-04T00:00:00Z'::timestamptz),
  '{"sale_market_estimate_snapshots": 0, "sale_market_estimate_snapshot_parcels": 1}'::jsonb,
  'after 24 months, the parcels and the surface of the older snapshot are released'
);
select ok(
  (select cadastre_parcel_ids is null and surface_m2 is null and parcels_released_at is not null
          and value_p50_eur = 12000
     from app_private.sale_market_estimate_snapshots where snapshot_key = repeat('d', 64))
  and (select cadastre_parcel_ids is not null from app_private.sale_market_estimate_snapshots
        where snapshot_key = repeat('e', 64)),
  'the older snapshot keeps its estimate, the younger one its parcels'
);
select is(
  (public.run_data_retention('2003-01-04T00:00:00Z'::timestamptz) ->> 'sale_market_estimate_snapshots')::integer,
  1,
  'after 36 months, the weekly retention purges the older snapshot'
);

select * from finish();
rollback;

-- Parcelles et surface d'une vente gardées dans son instantané d'estimation juste avant sa suppression
-- (migration 20261213100000), pour retrouver plus tard son prix dans DVF. Structure et droits, format des
-- identifiants de parcelle, complément à la suppression directe et par la purge de rétention, fusion de doublons
-- produite par le déclencheur réel, panne du complément, opposition (avant la sortie de statut, à la suppression,
-- après la suppression, passage d'une exclusion existante au motif opposition), effacement par URL et par parcelle,
-- effacement des parcelles après rapprochement et 24 mois après l'audience, conservation du reste jusqu'à 36 mois,
-- balayage hebdomadaire des oppositions, limite de l'URL reprise par une autre vente.
begin;

select plan(74);

insert into public.tribunals (code, canonical_name, department, city, aliases)
values ('pgtap_932_tj', 'TJ pgTAP 932', '33', 'Bordeaux', '[]'::jsonb);

-- Ventes de tribunal, audience passée, estimation mise en file à l'insertion puis rendue « ready » plus bas.
--   a : sortie de statut puis suppression, quatre parcelles (deux identiques, une repérée par son seul centre),
--       retrouvée ensuite par son URL grâce au pont
--   b : purge de rétention alors qu'elle est encore « upcoming » (seule vente du 2000-01-02)
--   c : doublon de h, fusionné par le déclencheur réel à sa suppression
--   d : opposition inscrite après la suppression de la vente
--   e : opposition inscrite sur son URL secondaire avant la sortie de statut
--   f : sans parcelle
--   g : estimation restée « pending » (aucun instantané)
--   h : fiche conservée de la fusion, effacée par son URL
--   i : effacée par un identifiant de parcelle
--   k : opposition inscrite avant la sortie de statut
--   m : opposition présente à la suppression sans effacement préalable
--   n : exclusion pour correction, passée ensuite au motif opposition
--   p : panne forcée du complément des parcelles
--   q : panne forcée du contrôle d'opposition du complément, puis de l'effacement de son instantané
--   r : panne forcée du contrôle d'opposition à la sortie de statut
--   t : opposition inscrite sans effacement (déclencheur coupé), rattrapée par la purge hebdomadaire
--   u : première vente de l'URL « reused » ; v : vente qui reprend la même URL après la suppression de u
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
   'upcoming', '2000-01-03 12:00:00Z', 40000, 'pgtap_932_tj', '33', 'house', 'tribunal', 55),
  ('c9320000-1000-4000-8000-000000000012', 'pgtap-932', 'https://example.test/932/i', '[]'::jsonb, 'Maison I',
   'upcoming', '2000-01-03 12:00:00Z', 45000, 'pgtap_932_tj', '33', 'house', 'tribunal', 50),
  ('c9320000-1000-4000-8000-000000000013', 'pgtap-932', 'https://example.test/932/k', '[]'::jsonb, 'Maison K',
   'upcoming', '2000-01-03 12:00:00Z', 46000, 'pgtap_932_tj', '33', 'house', 'tribunal', 51),
  ('c9320000-1000-4000-8000-000000000014', 'pgtap-932', 'https://example.test/932/m', '[]'::jsonb, 'Maison M',
   'upcoming', '2000-01-03 12:00:00Z', 47000, 'pgtap_932_tj', '33', 'house', 'tribunal', 52),
  ('c9320000-1000-4000-8000-000000000015', 'pgtap-932', 'https://example.test/932/n', '[]'::jsonb, 'Maison N',
   'upcoming', '2000-01-03 12:00:00Z', 48000, 'pgtap_932_tj', '33', 'house', 'tribunal', 53),
  ('c9320000-1000-4000-8000-000000000016', 'pgtap-932', 'https://example.test/932/p', '[]'::jsonb, 'Maison P',
   'upcoming', '2000-01-03 12:00:00Z', 49000, 'pgtap_932_tj', '33', 'house', 'tribunal', 54),
  ('c9320000-1000-4000-8000-000000000017', 'pgtap-932', 'https://example.test/932/q', '[]'::jsonb, 'Maison Q',
   'upcoming', '2000-01-03 12:00:00Z', 51000, 'pgtap_932_tj', '33', 'house', 'tribunal', 56),
  ('c9320000-1000-4000-8000-000000000018', 'pgtap-932', 'https://example.test/932/r', '[]'::jsonb, 'Maison R',
   'upcoming', '2000-01-03 12:00:00Z', 52000, 'pgtap_932_tj', '33', 'house', 'tribunal', 57),
  ('c9320000-1000-4000-8000-000000000019', 'pgtap-932', 'https://example.test/932/t', '[]'::jsonb, 'Maison T',
   'upcoming', '2000-01-03 12:00:00Z', 53000, 'pgtap_932_tj', '33', 'house', 'tribunal', 58),
  ('c9320000-1000-4000-8000-00000000001a', 'pgtap-932', 'https://example.test/932/reused', '[]'::jsonb, 'Maison U',
   'upcoming', '2000-01-03 12:00:00Z', 54000, 'pgtap_932_tj', '33', 'house', 'tribunal', 59);

insert into public.data_subject_requests (id, requester_email, request_type) values
  ('c9320000-2000-4000-8000-000000000001', 'pgtap-932-a@example.test', 'objection'),
  ('c9320000-2000-4000-8000-000000000002', 'pgtap-932-b@example.test', 'objection');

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
  ('https://example.test/932/g', '33063000AG0001', '33063000AG0001', '33063', 'AG', '1', '{}'::jsonb),
  ('https://example.test/932/i', '33063000AI0001', '33063000AI0001', '33063', 'AI', '1', '{}'::jsonb),
  ('https://example.test/932/m', '33063000AM0001', '33063000AM0001', '33063', 'AM', '1', '{}'::jsonb),
  ('https://example.test/932/p', '33063000AP0001', '33063000AP0001', '33063', 'AP', '1', '{}'::jsonb),
  ('https://example.test/932/reused', '33063000AU0001', '33063000AU0001', '33063', 'AU', '1', '{}'::jsonb);

-- Pont Outcome Graph exigé avant toute suppression d'une vente (garde de 20260730163756), comme les autres tests.
-- Il garde l'URL et l'identifiant de chaque vente après sa suppression.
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
      'app_private.sale_has_opposition(public.auction_sales)'::regprocedure,
      'app_private.erase_sale_market_estimate_snapshots(text,text)'::regprocedure,
      'app_private.erase_sale_snapshot_on_opposition()'::regprocedure,
      'app_private.record_document_reading_opposition(text,uuid)'::regprocedure,
      'app_private.snapshot_sale_market_estimate(public.auction_sales)'::regprocedure,
      'app_private.complete_sale_snapshot_before_removal(public.auction_sales)'::regprocedure,
      'app_private.snapshot_market_estimate_before_delete()'::regprocedure,
      'app_private.release_sale_market_estimate_snapshot_parcels(text[],timestamptz)'::regprocedure,
      'app_private.purge_market_estimate_snapshots(timestamptz)'::regprocedure
    )),
  'the writing, erasing and purge functions are security definer with an empty search_path'
);
select ok(
  not has_function_privilege('anon', 'app_private.erase_sale_market_estimate_snapshots(text,text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'app_private.erase_sale_market_estimate_snapshots(text,text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'app_private.record_document_reading_opposition(text,uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'app_private.release_sale_market_estimate_snapshot_parcels(text[],timestamptz)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'app_private.complete_sale_snapshot_before_removal(public.auction_sales)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'app_private.sale_has_opposition(public.auction_sales)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'app_private.sale_market_estimate_snapshot_key(uuid)', 'EXECUTE')
  and not has_function_privilege('service_role', 'app_private.complete_sale_snapshot_before_removal(public.auction_sales)', 'EXECUTE')
  and not has_function_privilege('service_role', 'app_private.is_dgfip_parcel_id(text)', 'EXECUTE')
  and not has_function_privilege('service_role', 'app_private.are_dgfip_parcel_ids(text[])', 'EXECUTE')
  and not has_function_privilege('service_role', 'app_private.sale_market_estimate_snapshot_key(uuid)', 'EXECUTE')
  and has_function_privilege('service_role', 'app_private.erase_sale_market_estimate_snapshots(text,text)', 'EXECUTE')
  and has_function_privilege('service_role', 'app_private.record_document_reading_opposition(text,uuid)', 'EXECUTE')
  and has_function_privilege('service_role', 'app_private.release_sale_market_estimate_snapshot_parcels(text[],timestamptz)', 'EXECUTE')
  and has_function_privilege('service_role', 'app_private.purge_market_estimate_snapshots(timestamptz)', 'EXECUTE'),
  'only the server erases, records an opposition, releases and purges; the completion and the helpers are internal'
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

-- Points d'écriture ---------------------------------------------------------------------------------------------
select ok(
  not exists (
    select 1 from pg_trigger
    where tgrelid = 'public.auction_sales'::regclass
      and tgfoid = 'app_private.complete_sale_snapshot_before_removal(public.auction_sales)'::regprocedure
  )
  and not exists (
    select 1 from pg_trigger
    where tgrelid = 'public.auction_sales'::regclass and tgname = 'auction_sales_snapshot_parcels'
  ),
  'no trigger is added on auction_sales'
);
select ok(
  (select position('app_private.snapshot_sale_market_estimate(old)' in prosrc) > 0
          and position('app_private.snapshot_sale_market_estimate(old)' in prosrc)
            < position('app_private.complete_sale_snapshot_before_removal(old)' in prosrc)
     from pg_proc
    where oid = 'app_private.snapshot_market_estimate_before_delete()'::regprocedure)
  and exists (
    select 1 from pg_trigger
    where tgrelid = 'public.auction_sales'::regclass
      and tgname = 'auction_sales_snapshot_market_estimate'
      and tgfoid = 'app_private.snapshot_market_estimate_before_delete()'::regprocedure
      and tgenabled = 'O'
  ),
  'the existing before delete trigger completes the snapshot right after writing it'
);
select ok(
  exists (
    select 1 from pg_trigger
    where tgrelid = 'public.document_reading_exclusions'::regclass
      and tgname = 'document_reading_exclusions_erase_sale_snapshot'
      and tgfoid = 'app_private.erase_sale_snapshot_on_opposition()'::regprocedure
      and tgtype & 1 = 1          -- row
      and tgtype & 2 = 0          -- after
      and tgtype & 4 = 4          -- insert
      and tgtype & 16 = 16        -- update
      and tgtype & 8 = 0          -- not delete
      and tgattr::text = (
        select attnum::text from pg_attribute
        where attrelid = 'public.document_reading_exclusions'::regclass and attname = 'reason'
      )
      and tgenabled = 'O'
  ),
  'an opposition registered, or an exclusion whose reason becomes opposition, erases the snapshot'
);

-- Format des identifiants de parcelle -------------------------------------------------------------------------
select ok(
  app_private.is_dgfip_parcel_id('2A004000ZC0145')
  and app_private.is_dgfip_parcel_id('330630120C0007')
  and not app_private.is_dgfip_parcel_id('33063 AB 12')
  and not app_private.is_dgfip_parcel_id('33063000ab0012'),
  'one function holds the DGFiP format'
);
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

-- Opposition avant la sortie de statut : rien n'est écrit ---------------------------------------------------
-- k par son URL principale, e par son URL secondaire.
insert into public.document_reading_exclusions (source_url, reason)
values ('https://example.test/932/k', 'opposition'), ('https://example.test/932/e-bis', 'opposition');

-- Suppression d'une vente sortie de statut -------------------------------------------------------------------
update public.auction_sales set status = 'adjudicated'
 where id in (
   'c9320000-1000-4000-8000-00000000000a', 'c9320000-1000-4000-8000-00000000000c',
   'c9320000-1000-4000-8000-00000000000d', 'c9320000-1000-4000-8000-00000000000f',
   'c9320000-1000-4000-8000-000000000011', 'c9320000-1000-4000-8000-000000000012',
   'c9320000-1000-4000-8000-000000000013', 'c9320000-1000-4000-8000-000000000014',
   'c9320000-1000-4000-8000-000000000015', 'c9320000-1000-4000-8000-000000000016',
   'c9320000-1000-4000-8000-000000000017', 'c9320000-1000-4000-8000-00000000000e',
   'c9320000-1000-4000-8000-000000000019', 'c9320000-1000-4000-8000-00000000001a'
 );
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where snapshot_key in (
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000a'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000c'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000d'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000f'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000011'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000012'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000014'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000015'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000016'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000017'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000019'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000001a')
    )),
  12::bigint,
  'the key function finds the twelve snapshots written at the status exit (same formula)'
);
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000013')),
  0::bigint,
  'a sale already under opposition gets no snapshot at its status exit'
);
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000e')),
  0::bigint,
  'nor a sale opposed under an URL it took over (source_urls)'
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

-- Fusion de doublons, par le déclencheur réel ----------------------------------------------------------------------
update public.auction_sales
   set source_urls = '["https://example.test/932/h", "https://example.test/932/c"]'::jsonb
 where id = 'c9320000-1000-4000-8000-000000000011';
select lives_ok(
  $$delete from public.auction_sales where id = 'c9320000-1000-4000-8000-00000000000c'$$,
  'the duplicate c, whose URL the sale h has taken over, is deleted'
);
select is(
  (select canonical_sale_id from app_private.auction_sale_merges
    where old_sale_id = 'c9320000-1000-4000-8000-00000000000c' and old_source_url = 'https://example.test/932/c'),
  'c9320000-1000-4000-8000-000000000011'::uuid,
  'the merge is recorded by auction_sales_carry_sale_user_data, before the snapshot trigger'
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

-- Panne du complément : la suppression n'est pas bloquée ------------------------------------------------------
create or replace function app_private.is_dgfip_parcel_id(p_parcel_id text)
returns boolean
language plpgsql
immutable
strict
set search_path = ''
as $$
begin
  raise exception 'pgtap forced failure of the parcel format';
end;
$$;
select lives_ok(
  $$delete from public.auction_sales where id = 'c9320000-1000-4000-8000-000000000016'$$,
  'a failure of the parcel completion never blocks the deletion of the sale p'
);
select ok(
  (select listing_removed_at is null and cadastre_parcel_ids is null and value_p50_eur = 200000
     from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000016'))
  and not exists (select 1 from public.auction_sales where id = 'c9320000-1000-4000-8000-000000000016'),
  'the sale is gone, its snapshot stays as written, without parcels'
);
create or replace function app_private.is_dgfip_parcel_id(p_parcel_id text)
returns boolean
language sql
immutable
strict
parallel safe
security invoker
set search_path = ''
as $$
  select p_parcel_id ~ '^[0-9][0-9AB][0-9]{6}[0-9A-Z]{2}[0-9]{4}$';
$$;

-- Panne du contrôle d'opposition : la sortie de statut et la suppression échouent -----------------------------
-- q passe d'abord à « withdrawn » : la garde de l'instantané s'arrête alors avant le contrôle d'opposition, et
-- seul le contrôle propre au complément est éprouvé à la suppression.
update public.auction_sales set status = 'withdrawn' where id = 'c9320000-1000-4000-8000-000000000017';
create or replace function app_private.sale_has_opposition(p_sale public.auction_sales)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  raise exception 'pgtap forced failure of the opposition check';
end;
$$;
select throws_ok(
  $$update public.auction_sales set status = 'adjudicated' where id = 'c9320000-1000-4000-8000-000000000018'$$,
  'P0001',
  'pgtap forced failure of the opposition check',
  'when the opposition cannot be checked, the status exit of the sale fails (new dependency)'
);
select throws_ok(
  $$delete from public.auction_sales where id = 'c9320000-1000-4000-8000-000000000017'$$,
  'P0001',
  'pgtap forced failure of the opposition check',
  'the completion checks the opposition itself, outside its protected block: the deletion fails'
);
select ok(
  (select status = 'upcoming' from public.auction_sales where id = 'c9320000-1000-4000-8000-000000000018')
  and exists (select 1 from public.auction_sales where id = 'c9320000-1000-4000-8000-000000000017')
  and exists (
    select 1 from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000017')
  ),
  'the sale r keeps its status, the sale q and its snapshot are still there'
);
create or replace function app_private.sale_has_opposition(p_sale public.auction_sales)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.document_reading_exclusions exclusion
    where exclusion.reason = 'opposition'
      and exclusion.source_url = any(
        array[p_sale.source_url]
        || array(
          select pg_catalog.jsonb_array_elements_text(
            case when pg_catalog.jsonb_typeof(p_sale.source_urls) = 'array'
              then p_sale.source_urls else '[]'::jsonb end
          )
        )
      )
  );
$$;

-- Opposition à la suppression ------------------------------------------------------------------------------------
-- m, q et t : l'opposition est présente sans que son inscription ait effacé quoi que ce soit (déclencheur
-- d'inscription coupé le temps de l'insertion : opposition antérieure à la migration, ou inscrite pendant
-- l'écriture de l'instantané par une autre transaction).
alter table public.document_reading_exclusions disable trigger document_reading_exclusions_erase_sale_snapshot;
insert into public.document_reading_exclusions (source_url, reason)
values
  ('https://example.test/932/m', 'opposition'),
  ('https://example.test/932/q', 'opposition'),
  ('https://example.test/932/t', 'opposition');
alter table public.document_reading_exclusions enable trigger document_reading_exclusions_erase_sale_snapshot;
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where snapshot_key in (
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000014'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000017'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000019')
    )),
  3::bigint,
  'the snapshots of m, q and t are still there'
);
-- q : l'effacement de l'instantané échoue ; la suppression de la vente doit échouer avec lui.
create function app_private.pgtap_932_refuse_snapshot_delete()
returns trigger
language plpgsql
as $$
begin
  raise exception 'pgtap forced failure of the snapshot erasure';
end;
$$;
create trigger pgtap_932_refuse_snapshot_delete
  before delete on app_private.sale_market_estimate_snapshots
  for each row execute function app_private.pgtap_932_refuse_snapshot_delete();
select throws_ok(
  $$delete from public.auction_sales where id = 'c9320000-1000-4000-8000-000000000017'$$,
  'P0001',
  'pgtap forced failure of the snapshot erasure',
  'when the snapshot of an opposed sale cannot be erased, the deletion of the sale fails'
);
drop trigger pgtap_932_refuse_snapshot_delete on app_private.sale_market_estimate_snapshots;
select ok(
  exists (select 1 from public.auction_sales where id = 'c9320000-1000-4000-8000-000000000017')
  and exists (
    select 1 from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000017')
  ),
  'the sale q and its snapshot are both still there'
);
select lives_ok(
  $$delete from public.auction_sales where id = 'c9320000-1000-4000-8000-000000000014'$$,
  'the opposed sale m is deleted'
);
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000014')
       or cadastre_parcel_ids @> array['33063000AM0001']),
  0::bigint,
  'the deletion of an opposed sale removes its snapshot (primary URL)'
);
select lives_ok(
  $$delete from public.auction_sales where id = 'c9320000-1000-4000-8000-00000000000e'$$,
  'the sale e, opposed under its secondary URL, is deleted'
);
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000e')
       or cadastre_parcel_ids @> array['33063000AE0001']),
  0::bigint,
  'no snapshot is written at the deletion of an opposed sale'
);

-- Opposition après la suppression : le pont retrouve l'instantané -----------------------------------------------
select lives_ok(
  $$delete from public.auction_sales where id = 'c9320000-1000-4000-8000-00000000000d'$$,
  'the sale d is deleted'
);
select ok(
  (select listing_removed_at is not null and cadastre_parcel_ids = array['33063000AD0001']::text[]
     from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000d')),
  'its snapshot is completed'
);
insert into public.document_reading_exclusions (source_url, reason)
values ('https://example.test/932/d', 'opposition');
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000d')),
  0::bigint,
  'an opposition registered after the deletion of the sale erases its snapshot (found through the bridge)'
);

-- Exclusion existante passée au motif opposition ----------------------------------------------------------------
insert into public.document_reading_exclusions (source_url, reason)
values ('https://example.test/932/n', 'correction');
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000015')),
  1::bigint,
  'an exclusion for another reason erases nothing'
);
set local role service_role;
select is(
  app_private.record_document_reading_opposition(
    'https://example.test/932/n', 'c9320000-2000-4000-8000-000000000001'
  ),
  1,
  'recording the opposition on the existing exclusion erases the snapshot and counts it'
);
select is(
  app_private.record_document_reading_opposition(
    'https://example.test/932/n', 'c9320000-2000-4000-8000-000000000002'
  ),
  0,
  'recording it again erases nothing more'
);
select throws_ok(
  $$select app_private.record_document_reading_opposition('https://example.test/932/unknown')$$,
  'P0002',
  null,
  'an URL that is not excluded is refused (the operator inserts the exclusion instead)'
);
reset role;
select ok(
  (select reason = 'opposition'
          and data_subject_request_id = 'c9320000-2000-4000-8000-000000000001'::uuid
     from public.document_reading_exclusions
    where source_url = 'https://example.test/932/n')
  and not exists (
    select 1 from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000015')
  ),
  'the exclusion now carries the opposition reason and the first request (never replaced); the snapshot is gone'
);
select lives_ok(
  $$delete from public.auction_sales where id = 'c9320000-1000-4000-8000-000000000015'$$,
  'the sale n is deleted'
);
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000015')),
  0::bigint,
  'and leaves nothing'
);

-- Balayage hebdomadaire des oppositions ---------------------------------------------------------------------------
select is(
  app_private.purge_market_estimate_snapshots('2001-01-01T00:00:00Z'::timestamptz),
  '{"sale_market_estimate_snapshots": 0, "sale_market_estimate_snapshot_parcels": 0,
    "sale_market_estimate_snapshots_erased_on_opposition": 2}'::jsonb,
  'the weekly purge replays the erasure for every opposition and reports it under its own key'
);
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where snapshot_key in (
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000017'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000019')
    )),
  0::bigint,
  'the snapshots of q and t, left in place by their registration, are erased'
);

-- URL reprise par une autre vente : limite de la recherche par le pont -------------------------------------------
-- Comportement réel, documenté : le pont est unique par URL et garde l'identifiant de la première vente.
select lives_ok(
  $$delete from public.auction_sales where id = 'c9320000-1000-4000-8000-00000000001a'$$,
  'the first sale u of the URL is deleted'
);
insert into public.auction_sales (
  id, source_name, source_url, source_urls, title, status, sale_date, starting_price_eur, tribunal_code,
  department, property_type, sale_venue_type, surface_m2
) values
  ('c9320000-1000-4000-8000-00000000001b', 'pgtap-932', 'https://example.test/932/reused', '[]'::jsonb, 'Maison V',
   'upcoming', '2000-02-03 12:00:00Z', 55000, 'pgtap_932_tj', '33', 'house', 'tribunal', 61);
update public.auction_sale_market_estimates
   set status = 'ready', estimate = '{}'::jsonb, value_p50_eur = 210000, actionable = true, comparable_count = 9
 where auction_sale_id = 'c9320000-1000-4000-8000-00000000001b';
insert into public.auction_cadastre_parcels (
  source_url, parcel_key, parcel_id, code_insee, section, parcel_number, raw_payload
) values
  ('https://example.test/932/reused', '33063000AV0001', '33063000AV0001', '33063', 'AV', '1', '{}'::jsonb);
select count(*) from public.bridge_auction_sales_to_outcome_graph();
update public.auction_sales set status = 'adjudicated' where id = 'c9320000-1000-4000-8000-00000000001b';
select lives_ok(
  $$delete from public.auction_sales where id = 'c9320000-1000-4000-8000-00000000001b'$$,
  'the later sale v, which took over the same URL, is deleted in turn'
);
select ok(
  (select source_snapshot ->> 'auction_sale_id_at_bridge' = 'c9320000-1000-4000-8000-00000000001a'
     from public.auction_sale_outcome_bridges
    where source_url_snapshot = 'https://example.test/932/reused')
  and (select cadastre_parcel_ids = array['33063000AU0001']::text[]
         from app_private.sale_market_estimate_snapshots
        where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000001a'))
  and (select cadastre_parcel_ids = array['33063000AV0001']::text[]
         from app_private.sale_market_estimate_snapshots
        where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000001b')),
  'the bridge of the URL still names the first sale; both snapshots exist, each with its parcels'
);
insert into public.document_reading_exclusions (source_url, reason)
values ('https://example.test/932/reused', 'opposition');
select ok(
  not exists (
    select 1 from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000001a')
  )
  and exists (
    select 1 from app_private.sale_market_estimate_snapshots
    where snapshot_key = app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000001b')
  ),
  'LIMIT: an opposition registered after both deletions erases by the URL only the snapshot of the first sale'
);
select is(
  (app_private.purge_market_estimate_snapshots('2001-01-01T00:00:00Z'::timestamptz)
    ->> 'sale_market_estimate_snapshots_erased_on_opposition')::integer,
  0,
  'the weekly purge does not find it either'
);
select is(
  app_private.erase_sale_market_estimate_snapshots(null, '33063000AV0001'),
  1,
  'the recourse: the parcel identifier erases the snapshot of the later sale'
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
  1,
  'once the sale is deleted, its URL still finds its snapshot through the bridge'
);
select lives_ok(
  $$delete from public.auction_sales where id = 'c9320000-1000-4000-8000-000000000012'$$,
  'the sale i is deleted'
);
select is(
  app_private.erase_sale_market_estimate_snapshots(null, '33063-000-ai-0001'),
  1,
  'its parcel reference finds its snapshot, whatever its spacing or case'
);
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where snapshot_key in (
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-00000000000a'),
      app_private.sale_market_estimate_snapshot_key('c9320000-1000-4000-8000-000000000012')
    )),
  0::bigint,
  'and the snapshots of a and i are gone'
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
select is(
  (select count(*) from app_private.sale_market_estimate_snapshots
    where to_jsonb(sale_market_estimate_snapshots)::text like '%c9320000-%'
       or to_jsonb(sale_market_estimate_snapshots)::text like '%example.test%'
       or to_jsonb(sale_market_estimate_snapshots)::text like '%centroid%'),
  0::bigint,
  'neither the sale identifier, nor its URL, nor a position appear in any row'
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
  '{"sale_market_estimate_snapshots": 0, "sale_market_estimate_snapshot_parcels": 0,
    "sale_market_estimate_snapshots_erased_on_opposition": 0}'::jsonb,
  'within 24 months of the hearing, nothing is released or purged'
);
select is(
  app_private.purge_market_estimate_snapshots('2002-01-04T00:00:00Z'::timestamptz),
  '{"sale_market_estimate_snapshots": 0, "sale_market_estimate_snapshot_parcels": 1,
    "sale_market_estimate_snapshots_erased_on_opposition": 0}'::jsonb,
  'after 24 months, the parcels and the surface of the older snapshot are released'
);
select ok(
  (select cadastre_parcel_ids is null and surface_m2 is null
          and parcels_released_at = '2002-01-04T00:00:00Z'::timestamptz and value_p50_eur = 12000
     from app_private.sale_market_estimate_snapshots where snapshot_key = repeat('d', 64))
  and (select cadastre_parcel_ids is not null from app_private.sale_market_estimate_snapshots
        where snapshot_key = repeat('e', 64)),
  'the older snapshot keeps its estimate (released through the release function), the younger one its parcels'
);
select is(
  (public.run_data_retention('2003-01-04T00:00:00Z'::timestamptz) ->> 'sale_market_estimate_snapshots')::integer,
  1,
  'after 36 months, the weekly retention purges the older snapshot'
);

select * from finish();
rollback;

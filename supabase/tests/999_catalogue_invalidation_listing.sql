begin;

select plan(7);

-- 20270105001300 : la boîte d'envoi garde le tribunal et le département qu'avait la vente retirée. Lignes inventées,
-- annulées en fin de test.

select col_is_null('app_private', 'catalogue_invalidations', 'listed_on', 'un lieu inconnu reste possible');
select ok(
  not has_table_privilege('anon', 'app_private.catalogue_invalidations', 'select')
  and not has_table_privilege('authenticated', 'app_private.catalogue_invalidations', 'select')
  and has_table_privilege('service_role', 'app_private.catalogue_invalidations', 'select'),
  'la boîte reste fermée au navigateur'
);

insert into public.tribunals (code, canonical_name, department, city)
values
  ('essai_999_a', 'TJ Essai A', '98', 'Essai A'),
  ('essai_999_b', 'TJ Essai B', '99', 'Essai B');

insert into public.auction_sales (
  id, source_name, source_url, status, sale_date, department, tribunal_code, sale_venue_type, raw_payload
)
values
  ('d9990000-0000-4000-8000-000000000001', 'licitor', 'https://example.test/999/01', 'upcoming',
    current_timestamp + interval '10 days', '33', 'essai_999_a', 'tribunal', '{}'),
  ('d9990000-0000-4000-8000-000000000002', 'licitor', 'https://example.test/999/02', 'upcoming',
    current_timestamp + interval '10 days', '33', 'essai_999_a', 'notary', '{}'),
  ('d9990000-0000-4000-8000-000000000003', 'licitor', 'https://example.test/999/03', 'upcoming',
    current_timestamp + interval '10 days', null, 'essai_999_a', 'tribunal', '{}'),
  ('d9990000-0000-4000-8000-000000000004', 'licitor', 'https://example.test/999/04', 'upcoming',
    current_timestamp + interval '10 days', ' ', null, 'notary', '{}');

create function pg_temp.listed_on(p_sale uuid) returns jsonb language sql as $$
  select listed_on from app_private.catalogue_invalidations where sale_id = p_sale;
$$;

update public.auction_sales set status = 'cancelled', department = '40', tribunal_code = 'essai_999_b'
  where id = 'd9990000-0000-4000-8000-000000000001';
select is(
  pg_temp.listed_on('d9990000-0000-4000-8000-000000000001'),
  '{"tribunal": "essai_999_a", "department": "33"}'::jsonb,
  'le lieu gardé est celui d''avant, où la vente était encore listée'
);

update public.auction_sales set status = 'cancelled' where id = 'd9990000-0000-4000-8000-000000000002';
select is(
  pg_temp.listed_on('d9990000-0000-4000-8000-000000000002'),
  '{"tribunal": null, "department": "33"}'::jsonb,
  'hors vente au tribunal, aucune page de tribunal ne la listait'
);

update public.auction_sales set status = 'cancelled' where id = 'd9990000-0000-4000-8000-000000000004';
select is(
  pg_temp.listed_on('d9990000-0000-4000-8000-000000000004'),
  '{"tribunal": null, "department": null}'::jsonb,
  'un département vide vaut une absence de département'
);

select count(*) from public.bridge_auction_sales_to_outcome_graph();
delete from public.auction_sales where id = 'd9990000-0000-4000-8000-000000000003';
select is(
  pg_temp.listed_on('d9990000-0000-4000-8000-000000000003'),
  '{"tribunal": "essai_999_a", "department": null}'::jsonb,
  'une vente supprimée laisse aussi son lieu'
);

update public.auction_sales set department = '64' where id = 'd9990000-0000-4000-8000-000000000001';
select is(
  (select count(*) from app_private.catalogue_invalidations where sale_id = 'd9990000-0000-4000-8000-000000000001'),
  1::bigint,
  'une vente déjà retirée n''est pas annoncée de nouveau'
);

select * from finish();
rollback;

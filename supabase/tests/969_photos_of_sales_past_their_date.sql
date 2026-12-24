-- Les photos copiées d'une vente que le catalogue ne montre plus, sa date passée, partent au passage suivant de la tâche.
begin;

select plan(17);

create function pg_temp.sale(i integer) returns uuid language sql immutable as
$$select ('c9690000-1000-4000-8000-' || lpad(i::text, 12, '0'))::uuid$$;

insert into public.auction_sales (id, source_name, source_url, title, status, sale_date, raw_payload)
select pg_temp.sale(i), 'past-photos-test', 'https://example.test/past-photos/' || i, 'Vente ' || i,
       status, now() + make_interval(days => days), raw
from (values
  (1, 'postponed', -3, '{}'::jsonb),
  (2, 'upcoming', -3, '{"sale_date_role": "opening"}'),
  (3, 'upcoming', -3, '{"source_conflicts": [{"field": "sale_date"}], "publication_quarantine": "test"}'),
  (4, 'postponed', null, '{}'),
  (5, 'upcoming', 20, '{}'),
  (6, 'postponed', 20, '{}'),
  (7, 'upcoming', 20, '{"publication_quarantine": "test"}'),
  (8, 'withdrawn', 20, '{}'),
  (9, 'upcoming', -3, jsonb_build_object('source_sale_schedule', jsonb_build_object(
     'opens_at', to_char(now() - interval '3 days', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
     'closes_at', to_char(now() + interval '3 days', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))),
  (10, 'upcoming', null, '{}'),
  (13, 'upcoming', -3, '{"sale_date_role": "opening"}'),
  (14, 'upcoming', -3, '{"sale_date_role": "opening"}')
) sale(i, status, days, raw);

-- 11 : vente du jour, heure inconnue. 12 : fiche de l'État sans date, revue aujourd'hui.
insert into public.auction_sales (id, source_name, source_url, title, status, sale_date, raw_payload)
values
  (pg_temp.sale(11), 'past-photos-test', 'https://example.test/past-photos/11', 'Vente 11', 'upcoming',
   (now() at time zone 'Europe/Paris')::date::timestamp at time zone 'Europe/Paris',
   jsonb_build_object('sale_date', to_char(now() at time zone 'Europe/Paris', 'YYYY-MM-DD'), 'date_precision', 'day')),
  (pg_temp.sale(12), 'cessions_etat', 'https://example.test/past-photos/12', 'Vente 12', 'upcoming', null,
   jsonb_build_object('source_name', 'cessions_etat', 'state_listing', jsonb_build_object(
     'active', true, 'observed_at', to_char(now() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))));

insert into public.sale_photos (sale_id, source_url, source_host, sha256, path_640, path_1600, status)
select pg_temp.sale(i), 'https://photos.example.test/' || i || '.jpg', 'photos.example.test', repeat('a', 64),
       pg_temp.sale(i) || '/aaaaaaaaaaaaaaaa-640.webp', pg_temp.sale(i) || '/aaaaaaaaaaaaaaaa-1600.webp', 'stored'
from generate_series(1, 10) i;
insert into public.sale_photos (sale_id, source_url, source_host, sha256, status)
values (pg_temp.sale(1), 'https://photos.example.test/withdrawn.jpg', 'photos.example.test', repeat('b', 64), 'withdrawn');

-- Ventes 1, 2 et 5 : une photo tirée d'une pièce. Vente 2 : une autre pièce a été retirée à la main.
insert into public.sale_document_photos
  (sale_id, document_url, image_sha256, page_number, position, width, height, path_640, path_1600, public_url)
select pg_temp.sale(i), 'https://example.test/past-photos/' || i || '/pv.pdf', repeat('c', 64), 1, 1, 1000, 700,
       'documents/' || pg_temp.sale(i) || '/cccccccccccccccc-640.webp',
       'documents/' || pg_temp.sale(i) || '/cccccccccccccccc-1600.webp',
       'https://project.supabase.co/storage/v1/object/public/sale-photos/documents/' || pg_temp.sale(i)
         || '/cccccccccccccccc-1600.webp'
from unnest(array[1, 2, 5]) i;
-- Vente 13 : examen écrit après le départ de ses photos. Vente 14 : pareil, mais une photo y a été retirée à la main.
insert into public.sale_document_photo_scans (sale_id, document_url, status, attempts, photos_stored)
select pg_temp.sale(i), 'https://example.test/past-photos/' || i || '/pv.pdf', 'done', 1, 1
from unnest(array[1, 2, 5, 13, 14]) i;
insert into public.sale_document_photos
  (sale_id, document_url, image_sha256, page_number, position, width, height, path_640, path_1600, public_url, status)
values (
  pg_temp.sale(14), 'https://example.test/past-photos/14/autre.pdf', repeat('d', 64), 1, 1, 1000, 700,
  'documents/' || pg_temp.sale(14) || '/dddddddddddddddd-640.webp',
  'documents/' || pg_temp.sale(14) || '/dddddddddddddddd-1600.webp',
  'https://project.supabase.co/storage/v1/object/public/sale-photos/documents/' || pg_temp.sale(14)
    || '/dddddddddddddddd-1600.webp', 'withdrawn'
);
insert into public.sale_document_photo_scans (sale_id, document_url, status, attempts)
values
  (pg_temp.sale(1), 'https://example.test/past-photos/1/sans-photo.pdf', 'done', 1),
  (pg_temp.sale(2), 'https://example.test/past-photos/2/retire.pdf', 'withdrawn', 1);

create function pg_temp.with_main_photo() returns integer[] language sql as $$
  select array_agg(i order by i) from generate_series(1, 10) i
   where exists (select 1 from public.sale_photos where sale_id = pg_temp.sale(i) and status = 'stored')
$$;
grant execute on function pg_temp.sale(integer), pg_temp.with_main_photo() to service_role;

-- Droits -----------------------------------------------------------------------------------------
select ok(
  has_function_privilege('service_role', 'public.retire_photos_of_past_sales(integer)', 'execute')
  and not has_function_privilege('authenticated', 'public.retire_photos_of_past_sales(integer)', 'execute')
  and not has_function_privilege('anon', 'public.retire_photos_of_past_sales(integer)', 'execute')
  and not has_function_privilege('authenticated', 'app_private.sales_past_their_catalogue_date()', 'execute')
  and not has_function_privilege('anon', 'app_private.sales_past_their_catalogue_date()', 'execute'),
  'only the server retires photos'
);

select is(
  (select array_agg(i order by i) from generate_series(1, 14) i
    where app_private.auction_sale_is_publicly_visible(pg_temp.sale(i))),
  array[5, 6, 9, 11, 12], 'the dated today and undated State sales are among the visible ones'
);
select is(
  (select array_agg(i order by i) from generate_series(1, 14) i
    where app_private.auction_sale_is_publicly_visible(pg_temp.sale(i))
      and pg_temp.sale(i) in (select app_private.sales_past_their_catalogue_date())),
  null, 'no publicly visible sale is selected'
);

set local role service_role;

-- Plafond ----------------------------------------------------------------------------------------
select throws_ok('select public.retire_photos_of_past_sales(0)', '22023');
select is(public.retire_photos_of_past_sales(4), 2, 'four files at most: two photos');
select is((select count(*) from public.sale_retention_storage_queue), 4::bigint, 'their files are queued');
select is(public.retire_photos_of_past_sales(4), 0, 'a full queue takes no more photos');
delete from public.sale_retention_storage_queue;

-- Le reste ---------------------------------------------------------------------------------------
select is(public.retire_photos_of_past_sales(100), 4, 'the next pass retires the others');
select is(
  pg_temp.with_main_photo(), array[5, 6, 7, 8, 9, 10],
  'a sale still shown, or hidden before its date, keeps its photo'
);
select is(
  (select count(*) from public.sale_photos where sale_id = pg_temp.sale(1) and status = 'withdrawn'),
  1::bigint, 'a withdrawn photo keeps the row that prevents a new copy'
);
select results_eq(
  $$select distinct sale_id from public.sale_document_photos where sale_id in (pg_temp.sale(1), pg_temp.sale(2), pg_temp.sale(5))$$,
  $$values (pg_temp.sale(5))$$,
  'document photos follow the same rule'
);
select ok(
  exists (
    select 1 from public.sale_retention_storage_queue
     where bucket = 'sale-photos' and object_path = 'documents/' || pg_temp.sale(1) || '/cccccccccccccccc-1600.webp'
  ),
  'the files of document photos are queued too'
);

-- Retour au catalogue ----------------------------------------------------------------------------
select is(
  (select array_agg(document_url) from public.sale_document_photo_scans where sale_id = pg_temp.sale(1)),
  array['https://example.test/past-photos/1/sans-photo.pdf'],
  'the document that gave the photos will be read again, one without photo will not'
);
select is(
  (select count(*) from public.sale_document_photo_scans where sale_id = pg_temp.sale(2)),
  2::bigint, 'after a withdrawal, no document of the sale is read again'
);
select is(
  (select array_agg(i) from unnest(array[13, 14]) i
    where exists (select 1 from public.sale_document_photo_scans where sale_id = pg_temp.sale(i))),
  array[14], 'a reading recorded after its photos left is forgotten, unless a photo of the sale was withdrawn'
);
select is(
  (select count(*) from public.sale_document_photo_scans where sale_id = pg_temp.sale(5)),
  1::bigint, 'the reading of a sale still shown is kept'
);
select is(public.retire_photos_of_past_sales(100), 0, 'nothing is left to retire');

select * from finish();
rollback;

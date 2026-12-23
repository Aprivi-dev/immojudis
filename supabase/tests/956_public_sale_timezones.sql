-- 20270103120000 : le fuseau des ventes d'outre-mer pour les pages publiques. Lignes annulées en fin de test.
begin;

select plan(9);

select ok(
  (select prosecdef and proconfig @> array['search_path=""']
     from pg_proc where oid = 'app_private.get_public_sale_timezones(uuid[])'::regprocedure)
  and not (select prosecdef from pg_proc where oid = 'public.get_public_sale_timezones(uuid[])'::regprocedure),
  'fonction privée SECURITY DEFINER à search_path vide, enveloppe publique SECURITY INVOKER'
);
select ok(
  has_function_privilege('anon', 'public.get_public_sale_timezones(uuid[])', 'execute')
  and has_function_privilege('authenticated', 'public.get_public_sale_timezones(uuid[])', 'execute')
  and has_function_privilege('service_role', 'public.get_public_sale_timezones(uuid[])', 'execute'),
  'les visiteurs, les comptes et le serveur appellent la fonction'
);

insert into public.auction_sales (
  id, source_name, source_url, status, sale_date, city, property_type, starting_price_eur,
  raw_payload, sale_procedure, sale_venue_type
)
values
  ('c9560000-0000-4000-8000-000000000001', 'licitor', 'https://example.test/956/01', 'upcoming',
    current_timestamp + interval '20 days', 'Alphaville', 'apartment', 90000, '{}'::jsonb,
    '{"sale_timezone": "America/Cayenne"}'::jsonb, 'tribunal'),
  ('c9560000-0000-4000-8000-000000000002', 'licitor', 'https://example.test/956/02', 'upcoming',
    current_timestamp + interval '20 days', 'Betaville', 'apartment', 90000, '{}'::jsonb,
    '{}'::jsonb, 'tribunal'),
  ('c9560000-0000-4000-8000-000000000003', 'licitor', 'https://example.test/956/03', 'upcoming',
    current_timestamp + interval '20 days', 'Gammaville', 'apartment', 90000,
    '{"publication_quarantine": "operator_hold"}'::jsonb,
    '{"sale_timezone": "America/Cayenne"}'::jsonb, 'tribunal'),
  ('c9560000-0000-4000-8000-000000000004', 'licitor', 'https://example.test/956/04', 'cancelled',
    current_timestamp + interval '20 days', 'Deltaville', 'apartment', 90000, '{}'::jsonb,
    '{"sale_timezone": "America/Cayenne"}'::jsonb, 'tribunal'),
  ('c9560000-0000-4000-8000-000000000005', 'licitor', 'https://example.test/956/05', 'upcoming',
    current_timestamp - interval '60 days', 'Epsilonville', 'apartment', 90000, '{}'::jsonb,
    '{"sale_timezone": "America/Cayenne"}'::jsonb, 'tribunal'),
  ('c9560000-0000-4000-8000-000000000006', 'licitor', 'https://example.test/956/06', 'withdrawn',
    current_timestamp + interval '20 days', 'Zetaville', 'apartment', 90000, '{}'::jsonb,
    '{"sale_timezone": "America/Cayenne"}'::jsonb, 'tribunal'),
  ('c9560000-0000-4000-8000-000000000007', 'licitor', 'https://example.test/956/07', 'adjudicated',
    current_timestamp + interval '20 days', 'Etaville', 'apartment', 90000, '{}'::jsonb,
    '{"sale_timezone": "America/Cayenne"}'::jsonb, 'tribunal'),
  ('c9560000-0000-4000-8000-000000000008', 'licitor', 'https://example.test/956/08', 'postponed',
    current_timestamp + interval '20 days', 'Thetaville', 'apartment', 90000, '{}'::jsonb,
    '{"sale_timezone": "Indian/Reunion"}'::jsonb, 'tribunal');

create temporary table requested_sales as
  select id, sale_procedure ? 'sale_timezone' as has_timezone
  from public.auction_sales where id::text like 'c9560000-%';
grant select on requested_sales to anon;

set local role anon;
select results_eq(
  $$ select sale_id, sale_timezone from public.get_public_sale_timezones(array[
       'c9560000-0000-4000-8000-000000000001', 'c9560000-0000-4000-8000-000000000002',
       'c9560000-0000-4000-8000-000000000003', 'c9560000-0000-4000-8000-000000000004']::uuid[]) $$,
  $$ values ('c9560000-0000-4000-8000-000000000001'::uuid, 'America/Cayenne'::text) $$,
  'seule la vente visible qui porte un fuseau est rendue'
);
select is_empty(
  $$ select * from public.get_public_sale_timezones(array[
       'c9560000-0000-4000-8000-000000000005', 'c9560000-0000-4000-8000-000000000006',
       'c9560000-0000-4000-8000-000000000007']::uuid[]) $$,
  'une vente expirée, retirée ou adjugée ne rend rien'
);
select set_eq(
  $$ select sale_id
     from public.get_public_sale_timezones((select array_agg(id) from requested_sales)) $$,
  $$ select summary.id from requested_sales requested
     cross join lateral public.get_public_sale_summary(requested.id) summary
     where requested.has_timezone $$,
  'les ventes rendues sont celles que montre get_public_sale_summary'
);
select is_empty(
  $$ select * from public.get_public_sale_timezones(null) $$,
  'sans identifiant, aucune ligne'
);
select is_empty(
  $$ select * from public.get_public_sale_timezones(array[]::uuid[]) $$,
  'une liste vide ne rend rien'
);
select is_empty(
  $$ select * from public.get_public_sale_timezones(
       array_fill('c9560000-0000-4000-8000-000000000002'::uuid, array[100])
         || 'c9560000-0000-4000-8000-000000000001'::uuid) $$,
  'au plus cent identifiants sont lus par appel'
);
select is_empty(
  $$ select * from public.get_public_sale_timezones(
       array[array_fill('c9560000-0000-4000-8000-000000000002'::uuid, array[100])
         || 'c9560000-0000-4000-8000-000000000001'::uuid]) $$,
  'un tableau à deux dimensions ne dépasse pas cette limite'
);
reset role;

select * from finish();
rollback;

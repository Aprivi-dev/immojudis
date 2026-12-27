-- Ouverture et clôture sur la fiche publique (migration 20270104234800) :
--   * le visiteur lit opens_at et closes_at des offres et de la séance, et rien d'autre de la procédure ;
--   * une vente sans calendrier, ou au calendrier illisible, n'en a pas ;
--   * les ventes servies et les droits des deux fonctions ne changent pas.
-- Les colonnes rendues sont vérifiées par 601.
begin;

select plan(4);

insert into public.auction_sales (
  id, source_name, source_url, title, city, department, property_type, starting_price_eur,
  sale_date, status, sale_venue_type, sale_verification_status, raw_payload, sale_procedure
)
select
  ('c9840000-2000-4000-8000-' || lpad(f.n::text, 12, '0'))::uuid,
  'public-summary-schedule-test', 'https://example.test/c984/' || f.n, 'Vente ' || f.n, 'Offreville', '33',
  'apartment', 60000, now() - interval '1 day', 'upcoming', 'notary', 'pending', f.payload::jsonb, f.procedure
from (
  values
    (1, '{}', jsonb_build_object(
      'organizer_contact', 'secret-984',
      'sale_window', jsonb_build_object(
        'opens_at', to_char(now() at time zone 'UTC' - interval '1 day', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'closes_at', to_char(now() at time zone 'UTC' + interval '9 days', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'source_url', 'https://example.test/secret-984'),
      'sale_session', jsonb_build_object('opens_at', '2099-01-01T09:00:00Z', 'closes_at', '2099-01-01T10:00:00Z', 'note', 'secret-984'))),
    (2, '{"publication_quarantine":"operator_hold"}', jsonb_build_object(
      'sale_window', jsonb_build_object('opens_at', '2020-01-01T09:00:00Z', 'closes_at', '2099-01-01T09:00:00Z')))
) as f(n, payload, procedure);
insert into public.auction_sales (
  id, source_name, source_url, title, city, department, property_type, starting_price_eur,
  sale_date, status, sale_venue_type, sale_verification_status, raw_payload, sale_procedure
)
values (
  'c9840000-2000-4000-8000-000000000003', 'public-summary-schedule-test', 'https://example.test/c984/3', 'Vente 3',
  'Offreville', '33', 'apartment', 60000, now() + interval '30 days', 'upcoming', 'notary', 'pending', '{}'::jsonb,
  '{"sale_window": "secret-984", "sale_session": null}'::jsonb
);

set local role anon;
select is(
  (select array_agg(schedule.keys order by schedule.name)
     from public.get_public_sale_summary('c9840000-2000-4000-8000-000000000001') summary
     cross join lateral (
       values ('session', (select string_agg(key, ',' order by key) from jsonb_object_keys(summary.sale_session) key)),
              ('window', (select string_agg(key, ',' order by key) from jsonb_object_keys(summary.sale_window) key))
     ) as schedule(name, keys)
    where (summary.sale_window->>'closes_at')::timestamptz > now()
      and summary.sale_session->>'closes_at' = '2099-01-01T10:00:00Z'),
  array['closes_at,opens_at', 'closes_at,opens_at'],
  'une vente ouverte aux offres donne son ouverture et sa clôture, et rien d''autre'
);
select is(
  (select count(*) from generate_series(1, 3) as requested(n)
     cross join lateral public.get_public_sale_summary(
       ('c9840000-2000-4000-8000-' || lpad(requested.n::text, 12, '0'))::uuid) summary
    where to_jsonb(summary)::text like '%secret-984%'),
  0::bigint,
  'aucun autre champ de la procédure ne sort'
);
select is(
  (select array_agg(format('%s %s', requested.n, num_nulls(summary.sale_window, summary.sale_session)) order by requested.n)
     from generate_series(1, 3) as requested(n)
     cross join lateral public.get_public_sale_summary(
       ('c9840000-2000-4000-8000-' || lpad(requested.n::text, 12, '0'))::uuid) summary),
  array['1 0', '3 2'],
  'une vente en quarantaine reste invisible, un calendrier illisible est vide'
);
reset role;

select ok(
  (select bool_and(p.prosecdef = (p.pronamespace = 'app_private'::regnamespace)
                   and p.proconfig @> array['search_path=""']
                   and not exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0))
          and count(*) = 2
     from pg_proc p where p.proname = 'get_public_sale_summary')
  and (select bool_and(has_function_privilege(role_name, 'public.get_public_sale_summary(uuid)', 'execute'))
         from unnest(array['anon', 'authenticated', 'service_role']) as role_name),
  'les droits et le mode d''exécution des deux fonctions restent les mêmes'
);

select * from finish();
rollback;

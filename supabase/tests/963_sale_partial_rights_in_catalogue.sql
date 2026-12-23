-- Droits partiels dans la recherche (migrations 20270103200000 et 20270103200100) :
--   * catalogue_partial_rights suit raw_payload.property_rights.kinds à l'ajout et à la modification d'une vente ;
--   * une liste vide, un code inconnu, une forme inattendue ou une clé absente valent faux ;
--   * une réécriture identique de raw_payload ne corrige pas une ligne restée à faux, une modification si ;
--   * ni ce changement de la colonne ni la colonne seule n'écrivent dans l'historique ou la file d'invalidation, ni
--     ne touchent updated_at et content_changed_at ;
--   * les vues du catalogue et la recherche publique servent le booléen partial_rights, jamais l'extrait de
--     l'annonce ; la vente reste visible ;
--   * les rôles du navigateur ne lisent pas la colonne sur la table.
begin;

select plan(17);

-- Fixtures -------------------------------------------------------------------------------------
insert into public.auction_sales (
  id, source_name, source_url, title, address, city, department, property_type,
  starting_price_eur, sale_date, app_surface_m2, app_surface_kind,
  rooms_count, bedrooms_count, bathrooms_count, status, latitude, longitude,
  sale_venue_type, sale_verification_status, occupancy_status, raw_payload,
  updated_at, content_changed_at
)
select
  ('c9630000-2000-4000-8000-' || lpad(f.n::text, 12, '0'))::uuid,
  'partial-rights-in-catalogue-test', 'https://example.test/c963/' || f.n,
  'Vente ' || f.n, 'Adresse privée ' || f.n, 'Droitville', '33', 'apartment',
  60000, now() + interval '30 days', 50, 'habitable', 2, 1, 1, 'upcoming', 44.837812, -0.579234,
  'tribunal', 'pending', 'vacant', f.payload::jsonb,
  -- Dates passées : now() ne bouge pas dans la transaction, une date réécrite doit se voir.
  now() - interval '10 days', now() - interval '10 days'
from (
  values
    (1, '{"property_rights":{"kinds":["bare_ownership"],"evidence":[{"kind":"bare_ownership","field":"title","quote":"SECRET-QUOTE"}]}}'),
    (2, '{"property_rights":{"kinds":["usufruct"]}}'),
    (3, '{"property_rights":{"kinds":["undivided_share"]}}'),
    (4, '{"property_rights":{"kinds":["full_ownership","usufruct"]}}'),
    (5, '{}'),
    (6, '{"property_rights":{"kinds":[]}}'),
    (7, '{"property_rights":{"kinds":["full_ownership"]}}'),
    (8, '{"property_rights":{"kinds":"bare_ownership"}}'),
    (9, '{"property_rights":{"kinds":{"usufruct":true}}}'),
    (10, '{"property_rights":["usufruct"]}'),
    (11, '{"property_rights":null}')
) as f(n, payload);

create function pg_temp.sale(n integer) returns uuid language sql immutable as
  $$ select ('c9630000-2000-4000-8000-' || lpad(n::text, 12, '0'))::uuid $$;
create function pg_temp.flags(variadic p_sales integer[]) returns boolean[] language sql stable as
  $$ select array_agg(s.catalogue_partial_rights order by t.ord)
       from unnest(p_sales) with ordinality as t(n, ord)
       join public.auction_sales s on s.id = pg_temp.sale(t.n) $$;

-- La colonne ------------------------------------------------------------------------------------
select is(pg_temp.flags(1, 2, 3, 4), array[true, true, true, true], 'each of the three known codes counts');
select is(
  pg_temp.flags(5, 6, 7, 8, 9, 10, 11),
  array[false, false, false, false, false, false, false],
  'an absent, empty, unknown or malformed list does not count'
);
select is(app_private.partial_rights_from_payload(null), false, 'a missing payload does not count');

update public.auction_sales set raw_payload = '{}' where id = pg_temp.sale(2);
update public.auction_sales
   set raw_payload = '{"property_rights":{"kinds":["usufruct"]}}' where id = pg_temp.sale(5);
select is(pg_temp.flags(2, 5), array[false, true], 'a new payload updates the column');

-- Une vente déjà en base, restée à faux ----------------------------------------------------------
create function pg_temp.trace(n integer) returns jsonb language sql stable as
  $$ select jsonb_build_object(
       'updated_at', s.updated_at,
       'content_changed_at', s.content_changed_at,
       'history', (select count(*) from public.auction_sale_history h where h.source_url = s.source_url),
       'invalidations', (select count(*) from app_private.catalogue_invalidations i where i.sale_id = s.id))
     from public.auction_sales s where s.id = pg_temp.sale(n) $$;
create temp table trace_before as select pg_temp.trace(3) as trace;

update public.auction_sales set catalogue_partial_rights = false where id = pg_temp.sale(3);
update public.auction_sales set raw_payload = raw_payload where id = pg_temp.sale(3);
select is(pg_temp.flags(3), array[false], 'rewriting the same payload does not correct a row left at false');
select is(pg_temp.trace(3), (select trace from trace_before),
  'the flag alone writes no history and no invalidation, and keeps updated_at and content_changed_at');

update public.auction_sales set raw_payload = raw_payload || '{"note":"changed"}' where id = pg_temp.sale(3);
select is(
  pg_temp.flags(3) || (pg_temp.trace(3) - 'history' = (select trace - 'history' from trace_before)),
  array[true, true],
  'a changed payload corrects it, without any invalidation nor a new updated_at or content_changed_at'
);

-- Lecture --------------------------------------------------------------------------------------------
select ok(
  not has_column_privilege('anon', 'public.auction_sales', 'catalogue_partial_rights', 'select')
  and not has_column_privilege('authenticated', 'public.auction_sales', 'catalogue_partial_rights', 'select')
  and not has_function_privilege('anon', 'app_private.partial_rights_from_payload(jsonb)', 'execute')
  and not has_function_privilege('authenticated', 'app_private.partial_rights_from_payload(jsonb)', 'execute'),
  'browser roles read neither the table column nor the rule'
);
select ok(
  (select bool_and(has_table_privilege('authenticated', v, 'select') and not has_table_privilege('anon', v, 'select'))
     from unnest(array['public.v_auction_sales_app', 'public.v_auction_sales_app_search',
       'public.v_auction_sales_discovery', 'public.v_auction_sales_discovery_search']) as v),
  'the catalogue views stay open to accounts and closed to anon'
);
select is(
  (select array_agg(c.relname || ' ' || array_to_string(c.reloptions, ',') order by c.relname)
     from pg_class c
    where c.oid in ('public.v_auction_sales_app'::regclass, 'public.v_auction_sales_app_search'::regclass,
      'public.v_auction_sales_discovery'::regclass, 'public.v_auction_sales_discovery_search'::regclass)),
  array[
    'v_auction_sales_app security_invoker=false,security_barrier=true',
    'v_auction_sales_app_search security_invoker=true',
    'v_auction_sales_discovery security_invoker=false,security_barrier=true',
    'v_auction_sales_discovery_search security_invoker=false,security_barrier=true'
  ],
  'the catalogue views keep their options'
);

select is(
  (select array_agg(partial_rights order by id) from public.v_auction_sales_app_search
    where id in (pg_temp.sale(1), pg_temp.sale(7))),
  array[true, false],
  'the search view of the Analyse offer serves the flag'
);
select is(
  (select array_agg(partial_rights order by id) from public.v_auction_sales_discovery_search
    where id in (pg_temp.sale(1), pg_temp.sale(7))),
  array[true, false],
  'the search view of the Discovery account serves the flag'
);

set local role anon;
select is(
  (select array_agg(partial_rights order by id)
     from public.search_auction_sales_preview_v3(p_city => 'Droitville', p_limit => 100)),
  array[true, false, true, true, true, false, false, false, false, false, false],
  'the public search (v3) serves the flag and keeps every sale'
);
select is(
  (select array_agg(partial_rights order by id)
     from public.search_auction_sales_preview_v4(p_city => 'Droitville', p_limit => 100)),
  array[true, false, true, true, true, false, false, false, false, false, false],
  'the public search (v4) serves the flag and keeps every sale'
);
select ok(
  (select bool_and(row_to_json(r)::text not like '%SECRET-QUOTE%' and row_to_json(r)::text not like '%bare_ownership%')
     from public.search_auction_sales_preview_v4(p_city => 'Droitville', p_limit => 100) r),
  'the public search never returns the excerpt nor the code'
);
reset role;
select ok(
  (select bool_and(row_to_json(r)::text not like '%SECRET-QUOTE%')
     from public.v_auction_sales_discovery_search r where r.id = pg_temp.sale(1)),
  'the Discovery view never returns the excerpt'
);
select is(
  (select array_agg(p.oid::regprocedure::text order by p.oid::regprocedure::text) from pg_proc p
    where p.proname in ('search_auction_sales_preview_v3', 'search_auction_sales_preview_v4')
      and (p.prosecdef <> (p.pronamespace = 'app_private'::regnamespace)
        or p.proconfig is distinct from array['search_path=""'])),
  null,
  'the search functions keep their security mode and their empty search_path'
);

select * from finish();
rollback;

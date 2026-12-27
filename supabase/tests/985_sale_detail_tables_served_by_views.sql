-- Tables annexes d'une vente (20270104234740) : lues par les vues du catalogue et le rôle de service. Le dernier test tient la liste
-- complète de ce qu'un client lit directement d'une vente : une table ou une vue de plus le fait échouer.
begin;

select plan(12);

create temporary table pgtap_985_tables (relation text) on commit drop;
insert into pgtap_985_tables values
  ('auction_documents'), ('auction_risks'), ('auction_risk_occurrences'), ('auction_features'),
  ('auction_surfaces'), ('auction_score_factors'), ('auction_surface_measurements'), ('auction_surface_derivations');

select ok(
  not exists (
    select 1
    from unnest(array['anon', 'authenticated']) as client(role_name)
    where has_any_column_privilege(client.role_name, 'public.' || relation, 'SELECT, INSERT, UPDATE, REFERENCES')
      or has_table_privilege(client.role_name, 'public.' || relation, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE, TRIGGER')
  ),
  relation || ' : aucun droit pour anon et authenticated'
)
from pgtap_985_tables;

select ok(
  (select bool_and(
    has_table_privilege('service_role', 'public.' || relation, 'SELECT')
    and has_table_privilege('service_role', 'public.' || relation, 'INSERT')
  ) from pgtap_985_tables),
  'le rôle de service lit et écrit les huit tables'
);

insert into public.auction_sales (id, source_name, source_url, status, sale_date, sale_procedure, raw_payload)
values ('f9850000-0000-4000-8000-000000000001', 'pgtap-985', 'https://example.test/pgtap/985', 'upcoming',
  '2099-01-01T10:00:00Z', '{}'::jsonb, '{}'::jsonb);
insert into public.auction_documents (source_url, document_url, label, document_type)
values ('https://example.test/pgtap/985', 'https://example.test/pgtap/985/cahier.pdf', 'Cahier des conditions', 'other');
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values ('f9850000-0000-4000-8000-000000000010', '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
  'pgtap-985@example.test', '', now(), now(), now(), '{}'::jsonb, '{}'::jsonb);
insert into public.user_subscriptions (user_id, plan_code, status, current_period_end)
values ('f9850000-0000-4000-8000-000000000010', 'analyse', 'active', now() + interval '30 days');

set local role authenticated;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = 'f9850000-0000-4000-8000-000000000010';
select throws_ok(
  'select 1 from public.auction_documents',
  '42501',
  null,
  'un compte Analyse ne lit pas la table des pièces'
);
select ok(
  (select documents_rich::text like '%cahier.pdf%' from public.v_auction_sales_app
   where id = 'f9850000-0000-4000-8000-000000000001'),
  'la vue du catalogue Analyse sert toujours les pièces de la vente en ligne'
);
reset role;

-- Liée à une vente : une clé vers auction_sales, une colonne qui la désigne, ou une vue de l'application.
select is(
  (
    select array_agg(relation.relname::text order by relation.relname::text)
    from pg_class relation
    where relation.relnamespace = 'public'::regnamespace
      and relation.relkind in ('r', 'p', 'v', 'm', 'f')
      and not exists (
        select 1 from pg_depend extension_member
        where extension_member.classid = 'pg_class'::regclass and extension_member.objid = relation.oid
          and extension_member.deptype = 'e'
      )
      and (has_any_column_privilege('anon', relation.oid, 'SELECT')
        or has_any_column_privilege('authenticated', relation.oid, 'SELECT'))
      and (
        relation.relkind in ('v', 'm')
        or relation.oid = 'public.auction_sales'::regclass
        or exists (
          select 1 from pg_constraint link
          where link.conrelid = relation.oid and link.contype = 'f' and link.confrelid = 'public.auction_sales'::regclass
        )
        or exists (
          select 1 from pg_attribute link
          where link.attrelid = relation.oid and not link.attisdropped
            and link.attname ~ '^(source_urls?|lot_id|(.+_)?sale_id)$'
        )
      )
  ),
  array[
    'auction_sales',
    'data_refresh_requests',
    'lawyer_placement_events',
    'listing_publication_requests',
    'sale_workspace_annotations',
    'sale_workspaces',
    'saved_property_reports',
    'user_alert_matches',
    'user_alert_notifications',
    'user_favorites',
    'user_followed_sale_snapshots',
    'user_sale_analysis_items',
    'user_sale_unlocks',
    'v_auction_map_pins',
    'v_auction_sales_app',
    'v_auction_sales_app_preview',
    'v_auction_sales_app_search',
    'v_auction_sales_discovery',
    'v_auction_sales_discovery_search',
    'v_auction_sales_unlocked'
  ],
  'aucune autre table ni vue liée à une vente n''est ouverte aux clients'
);

select * from finish();
rollback;

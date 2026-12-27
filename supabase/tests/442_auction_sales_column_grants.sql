begin;

select plan(18);

select ok(
  not has_table_privilege('authenticated', 'public.auction_sales', 'select'),
  'authenticated no longer holds a table-wide SELECT grant on auction_sales'
);

select ok(
  has_column_privilege('authenticated', 'public.auction_sales', 'id', 'select')
  and has_column_privilege('authenticated', 'public.auction_sales', 'title', 'select')
  and has_column_privilege('authenticated', 'public.auction_sales', 'source_url', 'select'),
  'the columns read by the catalogue views and the app stay selectable'
);

select ok(
  not has_column_privilege('authenticated', 'public.auction_sales', 'raw_text', 'select')
  and not has_column_privilege('authenticated', 'public.auction_sales', 'content_hash', 'select')
  and not has_column_privilege('authenticated', 'public.auction_sales', 'last_run_id', 'select')
  and not has_column_privilege('authenticated', 'public.auction_sales', 'external_id', 'select')
  and not has_column_privilege('authenticated', 'public.auction_sales', 'location', 'select'),
  'internal pipeline columns are not readable through the Data API'
);

select ok(
  not has_column_privilege('authenticated', 'public.auction_sales', 'premium_readiness_status', 'select')
  and not has_column_privilege('authenticated', 'public.auction_sales', 'premium_readiness_override_reason', 'select')
  and not has_column_privilege('authenticated', 'public.auction_sales', 'retention_deadline', 'select'),
  'readiness and retention internals are not readable through the Data API'
);

select ok(
  has_column_privilege('anon', 'public.auction_sales', 'id', 'select')
  and has_column_privilege('anon', 'public.auction_sales', 'starting_price_eur', 'select')
  and not has_column_privilege('anon', 'public.auction_sales', 'raw_payload', 'select'),
  'anon keeps its narrow preview grant'
);

select ok(
  (
    select count(*) = 4
    from pg_class view_row
    where view_row.oid in (
      'public.v_auction_sales_app'::regclass,
      'public.v_auction_sales_discovery'::regclass,
      'public.v_auction_sales_discovery_search'::regclass,
      'public.v_auction_sales_unlocked'::regclass
    )
      and view_row.reloptions @> array['security_invoker=false']
      and view_row.reloptions @> array['security_barrier=true']
  ),
  'the only definer views are the guarded catalogue view, the two documented discovery projections and the unlocked-sale projection'
);

-- Une vue créée SANS option s'exécute aussi avec les droits de son propriétaire : le filtre porte donc sur
-- « pas security_invoker=true », et non sur « security_invoker=false » (qui laissait passer une vue sans
-- option). Les vues installées par une extension (PostGIS) sont hors périmètre. auction_sale_source_presence
-- (20261008102630) est créée sans option : elle lit app_private.auction_sale_source_presence pour le seul rôle
-- de service ; elle est nommée ici pour que toute AUTRE vue de ce genre fasse échouer le test.
select is(
  (
    select coalesce(array_agg(view_row.relname order by view_row.relname), array[]::name[])
    from pg_class view_row
    where view_row.relnamespace = 'public'::regnamespace
      and view_row.relkind = 'v'
      and not coalesce(view_row.reloptions @> array['security_invoker=true'], false)
      and not exists (
        select 1 from pg_depend extension_member
        where extension_member.classid = 'pg_class'::regclass
          and extension_member.objid = view_row.oid
          and extension_member.deptype = 'e'
      )
  ),
  array[
    'auction_sale_source_presence', 'v_auction_sales_app', 'v_auction_sales_discovery',
    'v_auction_sales_discovery_search', 'v_auction_sales_unlocked'
  ]::name[],
  'no other public view runs with the rights of its owner (allowlist for the security_definer_view advisor)'
);

select ok(
  not has_table_privilege('anon', 'public.auction_sale_source_presence', 'select')
  and not has_table_privilege('authenticated', 'public.auction_sale_source_presence', 'select'),
  'the one view created without option is closed to the browser roles'
);

-- Stage 2 (20261110120000) is applied: the raw columns are hidden and the catalogue view is guarded.
select ok(
  not has_column_privilege('authenticated', 'public.auction_sales', 'raw_payload', 'select')
  and not has_column_privilege('authenticated', 'public.auction_sales', 'lawyer_contact', 'select')
  and not has_column_privilege('authenticated', 'public.auction_sales', 'observations', 'select')
  and has_column_privilege('authenticated', 'public.auction_sales', 'lawyer_name', 'select'),
  'raw_payload, lawyer_contact and observations are no longer selectable by authenticated'
);

select ok(
  (
    select view_row.reloptions @> array['security_invoker=false', 'security_barrier=true']
    from pg_class view_row
    where view_row.oid = 'public.v_auction_sales_app'::regclass
  )
  and has_table_privilege('authenticated', 'public.v_auction_sales_app', 'select')
  and not has_table_privilege('anon', 'public.v_auction_sales_app', 'select'),
  'the catalogue view is a guarded definer view and keeps its grants'
);

select ok(
  pg_get_viewdef('public.v_auction_sales_app'::regclass) ~ 'is_admin\(\)'
  and pg_get_viewdef('public.v_auction_sales_app'::regclass) ~ 'has_analysis_access\(\)'
  and pg_get_viewdef('public.v_auction_sales_app'::regclass) ~ 'catalogue_readiness_allows_premium\('
  and pg_get_viewdef('public.v_auction_sales_app'::regclass) ~ 'catalogue_quarantined'
  and pg_get_viewdef('public.v_auction_sales_app'::regclass) ~ 'rolbypassrls',
  'the catalogue view carries the predicate of the authenticated read policy and the clause of the roles that bypass row security'
);

select is(
  app_private.set_catalogue_raw_columns_hidden(true),
  'already hidden',
  'running stage 2 again changes nothing'
);

-- The revert is kept, and the hide can be played again from it.
-- 20270103200100 and 20270104234500 each gave the view a column. supabase/repairs/20270103200200 adds the first one to the
-- saved definition; both are added here.
update app_private.catalogue_view_backups
set definition = regexp_replace(
  definition,
  '\n(\s+FROM (public\.)?auction_sales s\n)',
  E',\n    s.catalogue_partial_rights AS partial_rights\n\\1'
)
where view_name = 'v_auction_sales_app'
  and definition !~ 'catalogue_partial_rights';
update app_private.catalogue_view_backups
set definition = regexp_replace(
  definition,
  '\n(\s+FROM (public\.)?auction_sales s\n)',
  E',\n    app_private.postponed_new_date(s.status, s.sale_date, s.raw_payload) AS postponed_new_date\n\\1'
)
where view_name = 'v_auction_sales_app'
  and definition !~ 'postponed_new_date';

select is(
  app_private.set_catalogue_raw_columns_hidden(false),
  'visible',
  'stage 2 can be reverted'
);

select ok(
  has_column_privilege('authenticated', 'public.auction_sales', 'raw_payload', 'select')
  and has_column_privilege('authenticated', 'public.auction_sales', 'lawyer_contact', 'select')
  and has_column_privilege('authenticated', 'public.auction_sales', 'observations', 'select')
  and (
    select view_row.reloptions @> array['security_invoker=true']
    from pg_class view_row
    where view_row.oid = 'public.v_auction_sales_app'::regclass
  ),
  'the revert restores the invoker view and the column grants'
);

select is(
  app_private.set_catalogue_raw_columns_hidden(true),
  'hidden',
  'stage 2 can be applied again after a revert'
);

select ok(
  not has_column_privilege('authenticated', 'public.auction_sales', 'raw_payload', 'select')
  and not has_column_privilege('authenticated', 'public.auction_sales', 'lawyer_contact', 'select')
  and not has_column_privilege('authenticated', 'public.auction_sales', 'observations', 'select')
  and (
    select view_row.reloptions @> array['security_invoker=false', 'security_barrier=true']
    from pg_class view_row
    where view_row.oid = 'public.v_auction_sales_app'::regclass
  ),
  'after the second hide the columns are closed and the view is guarded again'
);

-- The view gained a column since the hide: the saved definition no longer fits (create or replace view cannot drop a
-- column). Simulated with a saved definition that has fewer columns than the view.
update app_private.catalogue_view_backups
set definition = 'select 1 as id'
where view_name = 'v_auction_sales_app';

select is(
  app_private.set_catalogue_raw_columns_hidden(false),
  'visible (the view kept its current definition and its guard predicate: it changed since the masking)',
  'the revert does not fail when the saved definition no longer fits the view'
);

select ok(
  has_column_privilege('authenticated', 'public.auction_sales', 'raw_payload', 'select')
  and has_column_privilege('authenticated', 'public.auction_sales', 'lawyer_contact', 'select')
  and has_column_privilege('authenticated', 'public.auction_sales', 'observations', 'select')
  and (
    select view_row.reloptions @> array['security_invoker=true']
      and not coalesce(view_row.reloptions @> array['security_barrier=true'], false)
    from pg_class view_row
    where view_row.oid = 'public.v_auction_sales_app'::regclass
  )
  and pg_get_viewdef('public.v_auction_sales_app'::regclass) ~ 'has_analysis_access\(\)',
  'that revert opens the columns and makes the current view an invoker view again, guard predicate kept'
);

select * from finish();
rollback;

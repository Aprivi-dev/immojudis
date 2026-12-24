begin;
-- L'offre de lancement (active par défaut, 20261028120000) donne l'accès Analyse à tout compte
-- connecté : ce test vérifie les règles d'un compte gratuit, il la coupe (annulé par le rollback).
update app_private.launch_offer set active = false where singleton;

select plan(18);

select is(
  (select jsonb_agg(jsonb_build_array(ordinal_position, column_name, data_type) order by ordinal_position)
     from information_schema.columns
    where table_schema = 'public'
      and table_name = 'v_auction_sales_app_preview'),
  jsonb_build_array(
    jsonb_build_array(1, 'id', 'uuid'),
    jsonb_build_array(2, 'starting_price_eur', 'numeric'),
    jsonb_build_array(3, 'sale_venue_type', 'text'),
    jsonb_build_array(4, 'sale_verification_status', 'text')
  ),
  'preview keeps its exact four-column contract'
);

insert into public.auction_sales (
  id,
  source_name,
  source_url,
  city,
  status,
  sale_date,
  latitude,
  longitude,
  starting_price_eur,
  sale_venue_type,
  sale_verification_status,
  raw_payload
)
values
  (
    'c3850000-0000-4000-8000-000000000001',
    'public-quarantine-test',
    'https://example.test/public-quarantine/visible',
    'PublicQuarantineC385',
    'upcoming',
    now() + interval '2 days',
    43.30,
    5.37,
    81000,
    'tribunal',
    'cross_checked',
    '{}'::jsonb
  ),
  (
    'c3850000-0000-4000-8000-000000000002',
    'public-quarantine-test',
    'https://example.test/public-quarantine/blocked',
    'PublicQuarantineC385',
    'upcoming',
    now() + interval '3 days',
    43.31,
    5.38,
    82000,
    'tribunal',
    'cross_checked',
    '{"publication_quarantine":"operator_hold"}'::jsonb
  ),
  (
    'c3850000-0000-4000-8000-000000000003',
    'public-quarantine-test',
    'https://example.test/public-quarantine/visible-2',
    'PublicQuarantineC385',
    'upcoming',
    now() + interval '4 days',
    43.32,
    5.39,
    83000,
    'tribunal',
    'cross_checked',
    '{}'::jsonb
  );

-- Exercise the authenticated policy with a real Analyse identity.  A bare
-- `set role authenticated` has no auth.uid() and would make every row vanish,
-- hiding regressions in the quarantine predicate behind an unrelated access
-- failure.
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
)
values (
  'c3850000-0000-4000-8000-000000000010',
  '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'public-quarantine-premium@example.test', '',
  now(), now(), now(), '{}'::jsonb, '{}'::jsonb
);
insert into public.user_subscriptions (user_id, plan_code, status, current_period_end)
values (
  'c3850000-0000-4000-8000-000000000010', 'analyse', 'active', now() + interval '30 days'
);

set local role anon;
select is(
  (select count(*) from public.v_auction_sales_app_preview
    where id in (
      'c3850000-0000-4000-8000-000000000001',
      'c3850000-0000-4000-8000-000000000002',
      'c3850000-0000-4000-8000-000000000003'
    )),
  2::bigint,
  'anonymous preview omits quarantined rows'
);
select results_eq(
  $$select id, total_count
      from public.search_auction_sales_preview_v3(
        p_city => 'PublicQuarantineC385', p_limit => 1, p_offset => 1
      )$$,
  $$values ('c3850000-0000-4000-8000-000000000003'::uuid, 2::bigint)$$,
  'anonymous v3 filters before pagination and reports the filtered total'
);
select results_eq(
  $$select id, total_count
      from public.search_auction_sales_preview_v4(
        p_city => 'PublicQuarantineC385',
        p_min_sale_date => current_date,
        p_max_sale_date => current_date + 30,
        p_limit => 1,
        p_offset => 1
      )$$,
  $$values ('c3850000-0000-4000-8000-000000000003'::uuid, 2::bigint)$$,
  'anonymous v4 filters quarantine before date pagination and reports the filtered total'
);
select results_eq(
  $$select id, total_count
      from public.search_auction_sales_preview(
        p_city => 'PublicQuarantineC385', p_limit => 1, p_offset => 1
      )$$,
  $$values ('c3850000-0000-4000-8000-000000000003'::uuid, 2::bigint)$$,
  'anonymous v1 filters before pagination and reports the filtered total'
);
select results_eq(
  $$select id, total_count
      from public.search_auction_sales_preview_v2(
        p_city => 'PublicQuarantineC385', p_limit => 1, p_offset => 1
      )$$,
  $$values ('c3850000-0000-4000-8000-000000000003'::uuid, 2::bigint)$$,
  'anonymous v2 filters before pagination and reports the filtered total'
);
reset role;

set local role authenticated;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = 'c3850000-0000-4000-8000-000000000010';
select is(
  (select count(*) from public.v_auction_sales_app_preview
    where id in (
      'c3850000-0000-4000-8000-000000000001',
      'c3850000-0000-4000-8000-000000000002',
      'c3850000-0000-4000-8000-000000000003'
    )),
  2::bigint,
  'authenticated preview omits quarantined rows'
);
select results_eq(
  $$select id, total_count
      from public.search_auction_sales_preview_v3(
        p_city => 'PublicQuarantineC385', p_limit => 1, p_offset => 1
      )$$,
  $$values ('c3850000-0000-4000-8000-000000000003'::uuid, 2::bigint)$$,
  'authenticated v3 filters before pagination and reports the filtered total'
);
select is(
  (select count(*) from public.v_auction_sales_app
    where id = 'c3850000-0000-4000-8000-000000000002'),
  0::bigint,
  'authenticated fiche view omits quarantined rows'
);
select is(
  (select count(*) from public.v_auction_sales_discovery
    where id = 'c3850000-0000-4000-8000-000000000002'),
  0::bigint,
  'authenticated discovery view omits quarantined rows'
);
-- The policy itself, by its behavior and not its text: a signed-in Analyse account that is not an
-- administrator reads the clean rows of the table and none of the quarantined one.
select is(
  (select count(*) from public.auction_sales
    where id = 'c3850000-0000-4000-8000-000000000002'),
  0::bigint,
  'authenticated non-admin account cannot read the quarantined base row'
);
select is(
  (select count(*) from public.auction_sales
    where id in (
      'c3850000-0000-4000-8000-000000000001',
      'c3850000-0000-4000-8000-000000000003'
    )),
  2::bigint,
  'authenticated non-admin account still reads the clean base rows (the policy is not simply empty)'
);
reset role;

-- An administrator keeps access to the quarantined row (the admin bypass of the policy).
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
)
values (
  'c3850000-0000-4000-8000-000000000011',
  '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'public-quarantine-admin@example.test', '',
  now(), now(), now(), '{}'::jsonb, '{}'::jsonb
);
insert into public.user_profiles (user_id, email, user_role)
values (
  'c3850000-0000-4000-8000-000000000011', 'public-quarantine-admin@example.test', 'admin'
)
on conflict (user_id) do update set user_role = 'admin';

set local role authenticated;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = 'c3850000-0000-4000-8000-000000000011';
select is(
  (select count(*) from public.auction_sales
    where id = 'c3850000-0000-4000-8000-000000000002'),
  1::bigint,
  'authenticated administrator reads the quarantined base row'
);
reset role;

select is(
  (select count(*) from public.v_auction_sales_app_preview
    where id = 'c3850000-0000-4000-8000-000000000002'),
  0::bigint,
  'service-role preview also applies the quarantine predicate'
);

select ok(
  not exists (
    select 1
    from unnest(array[
      'app_private.search_auction_sales_preview(text[],text,text,text,text[],text[],numeric,numeric,numeric,numeric,integer,integer,text,numeric,text[],double precision,double precision,double precision,double precision,text,integer,integer)',
      'app_private.search_auction_sales_preview_v2(text[],text,text,text,text[],text[],numeric,numeric,numeric,numeric,integer,integer,text,numeric,text[],double precision,double precision,double precision,double precision,text,integer,integer,text)'
    ]::text[]) as signature
    where position(
      'catalogue_quarantined' in
      pg_catalog.pg_get_functiondef(signature::regprocedure)
    ) = 0
  ),
  'v1 and v2 definitions retain the quarantine predicate (materialized column) after migration'
);

-- v3 and v4 read the materialized catalogue_quarantined column, which the
-- projection trigger derives from the same publication_quarantine flag.
select ok(
  position(
    'catalogue_quarantined' in
    pg_catalog.pg_get_functiondef(
      'app_private.search_auction_sales_preview_v3(text[],text,text,text,text[],text[],numeric,numeric,numeric,numeric,integer,integer,text,numeric,text[],double precision,double precision,double precision,double precision,text,integer,integer,text)'::regprocedure
    )
  ) > 0
  -- Since 20261028110200 the projection calls the single rule, which reads publication_quarantine
  -- and the two other quarantine keys of the pipeline.
  and position(
    'app_private.catalogue_quarantine_from_payload' in
    pg_catalog.pg_get_functiondef(
      'app_private.sync_auction_sale_catalogue_projection()'::regprocedure
    )
  ) > 0
  and position(
    'app_private.catalogue_quarantine_from_payload' in
    pg_catalog.pg_get_functiondef(
      'app_private.sync_auction_sale_catalogue_visibility()'::regprocedure
    )
  ) > 0
  and (
    select bool_and(
      position(
        quarantine_key in
        pg_catalog.pg_get_functiondef(
          'app_private.catalogue_quarantine_from_payload(jsonb)'::regprocedure
        )
      ) > 0
    )
    from unnest(array[
      'publication_quarantine', 'publication_identity_conflict', 'source_identity_mismatch'
    ]) as quarantine_key
  ),
  'v3 filters on the materialized quarantine column, derived from publication_quarantine (and the other pipeline keys) by one rule'
);

select ok(
  position(
    'catalogue_quarantined' in
    pg_catalog.pg_get_functiondef(
      'app_private.search_auction_sales_preview_v4(text[],text,text,text,text[],text[],numeric,numeric,numeric,numeric,integer,integer,text,numeric,text[],double precision,double precision,double precision,double precision,text,integer,integer,text,date,date,boolean)'::regprocedure
    )
  ) > 0,
  'v4 definition retains the quarantine predicate used by date-filtered public cards'
);

select ok(
  exists (
    select 1
    from pg_catalog.pg_policy policy
    where policy.polrelid = 'public.auction_sales'::regclass
      and policy.polname = 'auction_sales_authenticated_read'
      and pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) like '%catalogue_quarantined%'
      and pg_catalog.pg_get_expr(policy.polqual, policy.polrelid) like '%is_admin%'
  ),
  'authenticated base-sale policy keeps the quarantine gate while preserving admin access'
);

select * from finish();

rollback;

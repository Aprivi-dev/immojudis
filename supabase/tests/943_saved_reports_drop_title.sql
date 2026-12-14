-- 20261225100000 : rapports enregistrés, étape 2 (colonne title supprimée).
--   * title n'existe plus ;
--   * les chemins réels marchent toujours, avec leurs colonnes à la date de la migration : enregistrement
--     par le serveur (src/lib/property-reports.ts, upsert puis lecture de SAVED_REPORT_COLUMNS), lecture
--     par le propriétaire (SAVED_REPORT_COLUMNS, src/lib/property-report/saved-report.ts), page partagée et
--     son compteur ;
--   * la copie des données remise à la personne (select *, src/lib/privacy-account-export.ts) ne porte plus
--     title, et l'effacement du compte (suppression par user_id, src/lib/privacy-requests.ts, puis du compte)
--     supprime ses rapports ;
--   * droits inchangés ; aucune fonction ne lit plus title.
-- La garde de la migration (refus devant une fonction qui lit la colonne) ne se rejoue pas ici, où la colonne
-- est déjà supprimée.
begin;

select plan(13);

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values (
  'c9430000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'owner@reports943.example.test', '', now(),
  now(), now(), '{}'::jsonb, '{}'::jsonb
);

insert into public.user_subscriptions (user_id, plan_code, status, current_period_end)
values ('c9430000-0000-4000-8000-000000000001', 'analyse', 'active', now() + interval '30 days');

insert into public.auction_sales (id, source_name, source_url, title, status, sale_date)
values (
  'c9430000-1000-4000-8000-000000000001',
  'saved-reports-drop-title-test',
  'https://example.test/saved-reports-drop-title/1',
  'Saved report drop title',
  'upcoming',
  '2099-01-01 12:00:00Z'::timestamptz
);

select hasnt_column('public', 'saved_property_reports', 'title', 'title is dropped');

-- Enregistrement par le serveur ---------------------------------------------------------------------------
set local role service_role;

prepare save_report as
  insert into public.saved_property_reports
    (user_id, sale_id, report_kind, report_snapshot, market_snapshot, environmental_snapshot,
     ceiling_snapshot)
  values ('c9430000-0000-4000-8000-000000000001', 'c9430000-1000-4000-8000-000000000001',
          'opportunity', '{}'::jsonb, '{}'::jsonb, null, '{}'::jsonb)
  on conflict (user_id, sale_id, report_kind) do update
    set report_snapshot = excluded.report_snapshot,
        market_snapshot = excluded.market_snapshot,
        environmental_snapshot = excluded.environmental_snapshot,
        ceiling_snapshot = excluded.ceiling_snapshot
  returning id, user_id, sale_id, report_kind, report_snapshot, market_snapshot, environmental_snapshot,
            ceiling_snapshot, export_count, last_exported_at, share_enabled, shared_at, share_expires_at,
            share_view_count, created_at, updated_at;

select lives_ok('save_report', 'the server saves a report');
select lives_ok('save_report', 'the server saves the same report again, on its existing row');
select is(
  (select count(*) from public.saved_property_reports
    where user_id = 'c9430000-0000-4000-8000-000000000001'),
  1::bigint,
  'saving twice keeps one row'
);

update public.saved_property_reports
   set share_enabled = true, share_token_hash = repeat('b', 64)
 where user_id = 'c9430000-0000-4000-8000-000000000001';

-- Page partagée : sa propre liste de colonnes, puis le compteur.
select is(
  (select count(*) from (
    select id, user_id, sale_id, report_kind, report_snapshot, market_snapshot, environmental_snapshot,
           ceiling_snapshot, share_enabled, shared_at, share_expires_at, share_view_count, updated_at
    from public.saved_property_reports
    where share_token_hash = repeat('b', 64) and share_enabled
  ) shared),
  1::bigint,
  'the shared page reads the report by its digest'
);
select is(
  public.increment_property_report_share_view(
    (select id from public.saved_property_reports
      where user_id = 'c9430000-0000-4000-8000-000000000001')
  ),
  1,
  'the share view counter still counts a shared report'
);

-- Copie des données remise à la personne : lignes entières.
select is(
  (select count(*) from public.saved_property_reports r
    where r.user_id = 'c9430000-0000-4000-8000-000000000001'
      and not (to_jsonb(r) ? 'title')),
  1::bigint,
  'the account export reads the whole row, which no longer holds a title'
);

reset role;

-- Lecture par le propriétaire -----------------------------------------------------------------------------
set local role authenticated;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = 'c9430000-0000-4000-8000-000000000001';

select is(
  (select count(*) from (
    select id, user_id, sale_id, report_kind, report_snapshot, market_snapshot, environmental_snapshot,
           ceiling_snapshot, export_count, last_exported_at, share_enabled, shared_at, share_expires_at,
           share_view_count, created_at, updated_at
    from public.saved_property_reports
  ) listed),
  1::bigint,
  'the owner lists the report with the columns the code reads'
);

reset role;

-- Droits ---------------------------------------------------------------------------------------------------
select table_privs_are(
  'public', 'saved_property_reports', 'authenticated', array['SELECT'],
  'authenticated still only reads the reports (the server writes them)'
);
select table_privs_are(
  'public', 'saved_property_reports', 'anon', array[]::text[],
  'anon still has no right on the reports'
);

select ok(
  not exists (
    select 1
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname not in ('pg_catalog', 'information_schema')
      and exists (
        select 1
        from pg_catalog.regexp_split_to_table(p.prosrc, ';') as statement(body)
        where statement.body ~ '\msaved_property_reports\M'
          and statement.body ~ '\mtitle\M'
      )
  ),
  'no function reads saved_property_reports.title'
);

-- Effacement du compte : ses rapports, puis le compte (la cascade emporte un rapport écrit entre-temps).
set local role service_role;
select lives_ok(
  $$delete from public.saved_property_reports where user_id = 'c9430000-0000-4000-8000-000000000001'$$,
  'the erasure deletes the reports of the account'
);
insert into public.saved_property_reports (user_id, sale_id, report_kind)
values ('c9430000-0000-4000-8000-000000000001', 'c9430000-1000-4000-8000-000000000001', 'market');
reset role;

delete from auth.users where id = 'c9430000-0000-4000-8000-000000000001';
select is(
  (select count(*) from public.saved_property_reports
    where user_id = 'c9430000-0000-4000-8000-000000000001'),
  0::bigint,
  'deleting the account still deletes its reports'
);

select * from finish();

rollback;

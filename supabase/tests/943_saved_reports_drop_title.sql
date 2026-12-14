-- 20261225100000 : rapports enregistrés, étape 2 (colonne title supprimée).
--   * title n'existe plus ;
--   * la sécurité par ligne laisse toujours le propriétaire lire son rapport (aucune politique ne dépendait
--     de title) ;
--   * aucune fonction ne lit plus title : barrière permanente, mêmes critères que la garde des fonctions de
--     la migration (à changer avec elle). Une fonction ajoutée plus tard qui lirait la colonne échouerait à
--     son appel ; ce test la signale avant.
-- Compteur du lien de partage et effacement avec le compte : 941. Les gardes de la migration ne se rejouent
-- pas ici, où la colonne est déjà supprimée.
begin;

select plan(3);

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

insert into public.saved_property_reports (user_id, sale_id, report_kind)
values ('c9430000-0000-4000-8000-000000000001', 'c9430000-1000-4000-8000-000000000001', 'opportunity');

select hasnt_column('public', 'saved_property_reports', 'title', 'title is dropped');

set local role authenticated;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = 'c9430000-0000-4000-8000-000000000001';

select is(
  (select count(*) from public.saved_property_reports),
  1::bigint,
  'the owner still reads the report through the row-level security'
);

reset role;

select ok(
  not exists (
    select 1
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname not in ('pg_catalog', 'information_schema')
      and (
        (
          p.prosrc ~* '\mtitle\M'
          and (
            exists (
              select 1
              from pg_catalog.pg_trigger t
              where t.tgrelid = 'public.saved_property_reports'::regclass
                and t.tgfoid = p.oid
            )
            or p.prorettype = 'public.saved_property_reports'::regtype
            or 'public.saved_property_reports'::regtype
              = any(coalesce(p.proallargtypes, p.proargtypes::oid[]))
          )
        )
        or exists (
          select 1
          from pg_catalog.regexp_split_to_table(p.prosrc, ';') as statement(body)
          where statement.body ~* '\msaved_property_reports\M'
            and statement.body ~* '\mtitle\M'
        )
      )
  ),
  'no function reads saved_property_reports.title'
);

select * from finish();

rollback;

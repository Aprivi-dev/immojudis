-- 20261220100000 : rapports enregistrés, étape 1 (colonne user_notes supprimée, title facultative).
--   * user_notes n'existe plus ; title existe encore (le code en ligne l'écrit) mais n'est plus obligatoire ;
--   * le serveur enregistre un rapport avec ou sans titre ;
--   * ce qui sert la table marche toujours : compteur du lien de partage, effacement en cascade avec le compte ;
--   * aucune fonction ne nomme plus user_notes.
-- Les gardes de la migration (refus devant une note réelle ou une fonction qui nomme la colonne) ne se
-- rejouent pas ici, où la colonne est déjà supprimée.
begin;

select plan(9);

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values (
  'c9410000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000',
  'authenticated', 'authenticated', 'owner@reports941.example.test', '', now(),
  now(), now(), '{}'::jsonb, '{}'::jsonb
);

insert into public.auction_sales (id, source_name, source_url, title, status, sale_date)
values (
  'c9410000-1000-4000-8000-000000000001',
  'saved-reports-drop-notes-test',
  'https://example.test/saved-reports-drop-notes/1',
  'Saved report drop notes title',
  'upcoming',
  '2099-01-01 12:00:00Z'::timestamptz
);

select hasnt_column('public', 'saved_property_reports', 'user_notes', 'user_notes is dropped');
select has_column(
  'public', 'saved_property_reports', 'title', 'title stays until step 2 (the online code writes it)'
);
select col_is_null('public', 'saved_property_reports', 'title', 'title is no longer required');

select lives_ok(
  $$insert into public.saved_property_reports (id, user_id, sale_id, report_kind)
    values ('c9410000-2000-4000-8000-000000000001', 'c9410000-0000-4000-8000-000000000001',
            'c9410000-1000-4000-8000-000000000001', 'opportunity')$$,
  'the server saves a report without a title'
);
select is(
  (select count(*) from public.saved_property_reports
    where id = 'c9410000-2000-4000-8000-000000000001' and title is null),
  1::bigint,
  'a report saved without a title has none'
);
select lives_ok(
  $$insert into public.saved_property_reports (id, user_id, sale_id, report_kind, title)
    values ('c9410000-2000-4000-8000-000000000002', 'c9410000-0000-4000-8000-000000000001',
            'c9410000-1000-4000-8000-000000000001', 'market', 'Rapport Appartement - Bordeaux 33')$$,
  'the online code still saves a report with its automatic title'
);

update public.saved_property_reports
   set share_enabled = true
 where id = 'c9410000-2000-4000-8000-000000000001';
select is(
  public.increment_property_report_share_view('c9410000-2000-4000-8000-000000000001'),
  1,
  'the share view counter still counts a shared report'
);

select ok(
  not exists (
    select 1
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname not in ('pg_catalog', 'information_schema')
      and p.prosrc ~ '\muser_notes\M'
  ),
  'no function body names user_notes'
);

delete from auth.users where id = 'c9410000-0000-4000-8000-000000000001';
select is(
  (select count(*) from public.saved_property_reports
    where user_id = 'c9410000-0000-4000-8000-000000000001'),
  0::bigint,
  'deleting the account still deletes its reports'
);

select * from finish();

rollback;

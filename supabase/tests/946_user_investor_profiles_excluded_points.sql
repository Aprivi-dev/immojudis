-- Points à écarter du profil d'investisseur (20261227100000) : une liste fermée de sept clés, sans doublon,
-- null ou non vide ; un profil qui n'a que des points est valide ; un profil sans hypothèse ni point ne l'est
-- pas ; les deux contraintes sont validées. Les droits de la table ne changent pas
-- (817_user_investor_profiles.sql) : la colonne ne se lit et ne s'écrit qu'avec le rôle de service.
begin;

select plan(14);

-- Fixtures -------------------------------------------------------------------------------------
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values
  ('c9460000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'points-one@example.test', '', null, now(), now(),
   '{}'::jsonb, '{}'::jsonb),
  ('c9460000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'points-two@example.test', '', null, now(), now(),
   '{}'::jsonb, '{}'::jsonb);

-- Structure -------------------------------------------------------------------------------------
select col_type_is(
  'public', 'user_investor_profiles', 'excluded_points', 'text[]',
  'the excluded points are a text array'
);
select col_is_null(
  'public', 'user_investor_profiles', 'excluded_points',
  'the excluded points are optional'
);
select is(
  array(
    select role || ' ' || privilege
      from unnest(array['anon', 'authenticated', 'service_role']) as role
     cross join unnest(array['select', 'insert', 'update']) as privilege
     where has_column_privilege(role, 'public.user_investor_profiles', 'excluded_points', privilege)
     order by 1
  ),
  array['service_role insert', 'service_role select', 'service_role update'],
  'only service_role reads and writes the excluded points: neither anon nor authenticated'
);
select is(
  array(
    select conname::text
      from pg_constraint
     where conrelid = 'public.user_investor_profiles'::regclass
       and conname in (
         'user_investor_profiles_excluded_points_check', 'user_investor_profiles_not_empty_check'
       )
       and convalidated
     order by 1
  ),
  array['user_investor_profiles_excluded_points_check', 'user_investor_profiles_not_empty_check'],
  'both constraints are validated'
);

-- Profil réduit aux points ----------------------------------------------------------------------
select lives_ok(
  $$insert into public.user_investor_profiles (user_id, excluded_points)
    values ('c9460000-0000-4000-8000-000000000001', array['occupied', 'asbestos'])$$,
  'a profile with excluded points only is valid'
);
select lives_ok(
  $$update public.user_investor_profiles
       set excluded_points = array[
         'occupied', 'rented', 'judicial_partition', 'no_visit', 'major_works_or_defects',
         'easement', 'asbestos'
       ]
     where user_id = 'c9460000-0000-4000-8000-000000000001'$$,
  'the seven points may all be excluded'
);

-- Forme de la liste -----------------------------------------------------------------------------
select throws_ok(
  $$update public.user_investor_profiles set excluded_points = array['occupied', 'pool']
     where user_id = 'c9460000-0000-4000-8000-000000000001'$$,
  '23514',
  'new row for relation "user_investor_profiles" violates check constraint "user_investor_profiles_excluded_points_check"',
  'an unknown point is refused'
);
select throws_ok(
  $$update public.user_investor_profiles set excluded_points = array['rented', 'rented']
     where user_id = 'c9460000-0000-4000-8000-000000000001'$$,
  '23514',
  'new row for relation "user_investor_profiles" violates check constraint "user_investor_profiles_excluded_points_check"',
  'a repeated point is refused'
);
select throws_ok(
  $$update public.user_investor_profiles set excluded_points = '{}'::text[]
     where user_id = 'c9460000-0000-4000-8000-000000000001'$$,
  '23514',
  'new row for relation "user_investor_profiles" violates check constraint "user_investor_profiles_excluded_points_check"',
  'an empty list is refused: no point is null'
);
select throws_ok(
  $$update public.user_investor_profiles set excluded_points = array['occupied', null]
     where user_id = 'c9460000-0000-4000-8000-000000000001'$$,
  '23514',
  'new row for relation "user_investor_profiles" violates check constraint "user_investor_profiles_excluded_points_check"',
  'a null point is refused'
);
select throws_ok(
  $$update public.user_investor_profiles set excluded_points = array[array['occupied'], array['rented']]
     where user_id = 'c9460000-0000-4000-8000-000000000001'$$,
  '23514',
  'new row for relation "user_investor_profiles" violates check constraint "user_investor_profiles_excluded_points_check"',
  'a two-dimensional list is refused'
);

-- Profil vide -----------------------------------------------------------------------------------
select throws_ok(
  $$update public.user_investor_profiles set excluded_points = null
     where user_id = 'c9460000-0000-4000-8000-000000000001'$$,
  '23514',
  'new row for relation "user_investor_profiles" violates check constraint "user_investor_profiles_not_empty_check"',
  'a profile with neither hypothesis nor point is not kept: the account deletes it instead'
);

insert into public.user_investor_profiles (user_id, strategy, excluded_points)
values ('c9460000-0000-4000-8000-000000000002', 'louer', array['no_visit']);
select lives_ok(
  $$update public.user_investor_profiles set excluded_points = null
     where user_id = 'c9460000-0000-4000-8000-000000000002'$$,
  'the points of a profile with hypotheses can be cleared'
);

-- Effacement avec le compte ---------------------------------------------------------------------
delete from auth.users where id = 'c9460000-0000-4000-8000-000000000001';
select is(
  (select count(*) from public.user_investor_profiles
    where user_id = 'c9460000-0000-4000-8000-000000000001'),
  0::bigint,
  'the excluded points go away with the account'
);

select * from finish();
rollback;

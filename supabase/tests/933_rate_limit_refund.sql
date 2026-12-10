-- Rendu d'un appel compté par le limiteur (migration 20261213100100, public.refund_rate_limit_unit) : droits, compteur
-- à 1 (ligne supprimée, puis recréée à 1 par le décompte suivant), compteur à 2 (reste 1), rien à rendre, fenêtre
-- future ou mal alignée refusée, seau du compte et seau d'adresse.
begin;

select plan(19);

select ok(
  not has_function_privilege(
    'anon', 'public.refund_rate_limit_unit(text,integer,timestamptz,uuid,text)', 'execute'
  )
  and not has_function_privilege(
    'authenticated', 'public.refund_rate_limit_unit(text,integer,timestamptz,uuid,text)', 'execute'
  )
  and has_function_privilege(
    'service_role', 'public.refund_rate_limit_unit(text,integer,timestamptz,uuid,text)', 'execute'
  ),
  'only service_role may give back a rate-limit unit'
);

select is(
  (select prosecdef from pg_catalog.pg_proc
    where oid = 'public.refund_rate_limit_unit(text,integer,timestamptz,uuid,text)'::regprocedure),
  true,
  'the refund runs as SECURITY DEFINER'
);

insert into auth.users (
  id,
  instance_id,
  aud,
  role,
  email,
  encrypted_password,
  email_confirmed_at,
  created_at,
  updated_at,
  raw_app_meta_data,
  raw_user_meta_data
) values (
  '93300000-0000-4000-8000-000000000001',
  '00000000-0000-0000-0000-000000000000',
  'authenticated',
  'authenticated',
  'refund-owner@example.test',
  '',
  now(),
  now(),
  now(),
  '{}'::jsonb,
  '{}'::jsonb
);

-- Début de la fenêtre du jour, calculé comme les fonctions du limiteur.
create temporary table pgtap_933_window on commit drop as
select pg_catalog.to_timestamp(
  pg_catalog.floor(extract(epoch from statement_timestamp()) / 86400) * 86400
) as started_at;
grant select on pgtap_933_window to anon, authenticated;

-- Seau du compte : un seul appel compté, rendu, puis compté de nouveau.
select is(
  public.consume_api_rate_limit('93300000-0000-4000-8000-000000000001', 'daily.pgtap933', 86400, 5),
  1,
  'one call is counted for the account'
);

select is(
  public.refund_rate_limit_unit(
    'daily.pgtap933', 86400, (select started_at from pgtap_933_window),
    p_user_id => '93300000-0000-4000-8000-000000000001'
  ),
  true,
  'the single call of the day is given back'
);

select is(
  (select count(*)::integer from public.api_rate_limit_buckets
    where user_id = '93300000-0000-4000-8000-000000000001' and bucket_key = 'daily.pgtap933'),
  0,
  'a counter at 1 is deleted, never written at 0'
);

select is(
  public.consume_api_rate_limit('93300000-0000-4000-8000-000000000001', 'daily.pgtap933', 86400, 5),
  1,
  'the next call recreates the counter at 1'
);

-- Deux appels comptés, un rendu : il en reste un.
select is(
  public.consume_api_rate_limit('93300000-0000-4000-8000-000000000001', 'daily.pgtap933', 86400, 5),
  2,
  'a second call is counted'
);

select is(
  public.refund_rate_limit_unit(
    'daily.pgtap933', 86400, (select started_at from pgtap_933_window),
    p_user_id => '93300000-0000-4000-8000-000000000001'
  ),
  true,
  'one of the two calls is given back'
);

select is(
  (select request_count from public.api_rate_limit_buckets
    where user_id = '93300000-0000-4000-8000-000000000001' and bucket_key = 'daily.pgtap933'),
  1,
  'the other call stays counted'
);

-- Rien à rendre.
select is(
  public.refund_rate_limit_unit(
    'daily.pgtap933.none', 86400, (select started_at from pgtap_933_window),
    p_user_id => '93300000-0000-4000-8000-000000000001'
  ),
  false,
  'without a counter there is nothing to give back, and nothing is written'
);

select is(
  (select count(*)::integer from public.api_rate_limit_buckets
    where bucket_key = 'daily.pgtap933.none'),
  0,
  'no counter is created by a refund'
);

-- Seau d'adresse (et compteur global, même table).
select is(
  public.consume_ip_rate_limit(repeat('b', 64), 'daily.pgtap933', 86400, 5),
  1,
  'one call is counted for the address'
);

select is(
  public.refund_rate_limit_unit(
    'daily.pgtap933', 86400, (select started_at from pgtap_933_window), p_ip_hash => repeat('b', 64)
  ),
  true,
  'the call of the address is given back, and its counter deleted'
);

-- Fenêtres refusées.
select throws_ok(
  $$select public.refund_rate_limit_unit(
    'daily.pgtap933', 86400, (select started_at + interval '1 day' from pgtap_933_window),
    p_user_id => '93300000-0000-4000-8000-000000000001'
  )$$,
  '22023',
  'Rate-limit window is in the future.',
  'a window more recent than the one of the database is refused (midnight UTC)'
);

select throws_ok(
  $$select public.refund_rate_limit_unit(
    'daily.pgtap933', 86400, (select started_at + interval '1 hour' from pgtap_933_window),
    p_user_id => '93300000-0000-4000-8000-000000000001'
  )$$,
  '22023',
  'Invalid rate-limit parameters.',
  'a window that is not the start of a window is refused'
);

select throws_ok(
  $$select public.refund_rate_limit_unit(
    'daily.pgtap933', 86400, (select started_at from pgtap_933_window),
    p_user_id => '93300000-0000-4000-8000-000000000001', p_ip_hash => repeat('b', 64)
  )$$,
  '22023',
  'Invalid rate-limit parameters.',
  'an account and an address together are refused'
);

select throws_ok(
  $$select public.refund_rate_limit_unit(
    'daily.pgtap933', 86400, (select started_at from pgtap_933_window)
  )$$,
  '22023',
  'Invalid rate-limit parameters.',
  'neither an account nor an address is refused'
);

-- Un rôle du navigateur ne peut pas appeler la fonction.
set local role authenticated;
select throws_ok(
  $$select public.refund_rate_limit_unit(
    'daily.pgtap933', 86400, (select started_at from pgtap_933_window),
    p_user_id => '93300000-0000-4000-8000-000000000001'
  )$$,
  '42501',
  null,
  'authenticated cannot execute the refund'
);
reset role;

set local role anon;
select throws_ok(
  $$select public.refund_rate_limit_unit(
    'daily.pgtap933', 86400, (select started_at from pgtap_933_window), p_ip_hash => repeat('b', 64)
  )$$,
  '42501',
  null,
  'anon cannot execute the refund'
);
reset role;

select * from finish();
rollback;

-- Aucune forme normalisée de l'adresse email n'est enregistrée, et aucun compte n'a l'accès Analyse par
-- l'essai, fermé : ni le premier compte d'une boîte, ni les suivants, quelle que soit la date de confirmation.
-- Le test ne touche pas à l'interrupteur : il vérifie l'état laissé par les migrations.
begin;

select plan(13);

-- Rien n'est enregistré --------------------------------------------------------------------------------
select hasnt_table('app_private', 'account_email_identity', 'no table keeps a normalised address');
select hasnt_function('app_private', 'canonical_email', 'no function normalises an address');
select hasnt_function('app_private', 'sync_account_email_identity', 'no function writes one at sign-up');
select is(
  (select count(*) from pg_trigger
    where tgrelid = 'auth.users'::regclass and tgname = 'immojudis_sync_account_email_identity'),
  0::bigint,
  'no trigger on auth.users either'
);

-- 01 et 02 : même boîte ; 03 et 04 : même boîte Gmail ; 05 sans adresse
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values
  ('c9994000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'a+1@mailbox9994.example.test', '', now() - interval '2 days',
   now() - interval '9 days', now(), '{}'::jsonb, '{}'::jsonb),
  ('c9994000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'a+2@mailbox9994.example.test', '', now() - interval '1 day',
   now() - interval '9 days', now(), '{}'::jsonb, '{}'::jsonb),
  ('c9994000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'jo.hn9994@gmail.com', '', now() - interval '2 days',
   now() - interval '9 days', now(), '{}'::jsonb, '{}'::jsonb),
  ('c9994000-0000-4000-8000-000000000004', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'john9994+x@googlemail.com', '', now(),
   now() - interval '9 days', now(), '{}'::jsonb, '{}'::jsonb),
  ('c9994000-0000-4000-8000-000000000005', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', null, '', null,
   now() - interval '9 days', now(), '{}'::jsonb, '{}'::jsonb);

select is(
  (select count(*) from public.user_profiles where user_id::text like 'c9994000-0000-4000-8000-%'),
  5::bigint,
  'accounts are created with their profile, with or without an address'
);
select lives_ok(
  $$update auth.users set email = 'moved@mailbox9994.example.test'
     where id = 'c9994000-0000-4000-8000-000000000005'$$,
  'an account changes its address'
);

-- Essai fermé : aucun accès ------------------------------------------------------------------------------
select is(
  (select count(*) from auth.users
    where id::text like 'c9994000-0000-4000-8000-%' and app_private.has_active_analysis_access(id)),
  0::bigint,
  'no account has the Analyse access, first or later account of a mailbox'
);
select is(
  (select count(*) from auth.users account
    cross join lateral public.get_signup_trial(account.id) trial
    where account.id::text like 'c9994000-0000-4000-8000-%' and trial.gate_open),
  0::bigint,
  'and the server reads the trial as closed for each of them'
);

set local role authenticated;
set local "request.jwt.claims" = '{"sub":"c9994000-0000-4000-8000-000000000002","role":"authenticated"}';
select is(
  public.has_analysis_access(), false,
  'the second account of a mailbox, signed in, has no Analyse access'
);
reset role;
set local "request.jwt.claims" = '';

-- Chaque date de confirmation qui pourrait ouvrir l'une des deux conditions, une à une.
create function pg_temp.access_when_confirmed_at(p_confirmed_at timestamptz) returns boolean
language plpgsql as $$
begin
  update auth.users set email_confirmed_at = p_confirmed_at
   where id = 'c9994000-0000-4000-8000-000000000002';
  return app_private.has_active_analysis_access('c9994000-0000-4000-8000-000000000002');
end;
$$;
select is(
  (select array_agg(moment.label) from (
     values
       ('just before the closing date', (select closed_at - interval '1 second' from app_private.launch_offer)),
       ('at the closing date', (select closed_at from app_private.launch_offer)),
       ('almost 7 days ago', now() - interval '7 days' + interval '1 second'),
       ('now', now()),
       ('later today', now() + interval '1 hour')
   ) as moment(label, confirmed_at)
   where pg_temp.access_when_confirmed_at(moment.confirmed_at)),
  null::text[],
  'no confirmation date opens the access'
);
select ok(
  (select not active and closed_at + interval '7 days' < now() from app_private.launch_offer),
  'a confirmation cannot be both before the closing date and less than 7 days old'
);

-- La prolongation accordée par l'administrateur ne dépend pas de l'adresse ----------------------------------
insert into public.user_subscriptions (user_id, plan_code, status, current_period_end, metadata)
values
  ('c9994000-0000-4000-8000-000000000001', 'analyse', 'trialing', now() - interval '1 hour',
   '{"manual_grant":{"source":"admin_trial_extension"}}'),
  ('c9994000-0000-4000-8000-000000000004', 'analyse', 'trialing', now() + interval '5 days',
   '{"manual_grant":{"source":"admin_trial_extension"}}');
select is(
  app_private.has_active_analysis_access('c9994000-0000-4000-8000-000000000001'), false,
  'an ended extension opens nothing'
);
select is(
  app_private.has_active_analysis_access('c9994000-0000-4000-8000-000000000004'), true,
  'an extension granted by an administrator opens the access until its end'
);

select * from finish();
rollback;

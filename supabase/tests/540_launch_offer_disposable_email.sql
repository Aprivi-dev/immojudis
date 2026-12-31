-- Essai à l'inscription : une adresse d'un domaine jetable n'y a pas droit, même interrupteur actif, et
-- l'éligibilité ne se lit que côté serveur.
begin;

select plan(8);

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values
  ('c5400000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'person@disposable540.example.test', '', now() - interval '1 day',
   now() - interval '9 days', now(), '{}'::jsonb, '{}'::jsonb),
  ('c5400000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'bot@Mailinator.com', '', now() - interval '1 day',
   now() - interval '9 days', now(), '{}'::jsonb, '{}'::jsonb);

update app_private.launch_offer set active = true where singleton;

select is(app_private.is_disposable_email_domain('x@MAILINATOR.com'), true, 'a listed disposable domain is recognised (case ignored)');
select is(app_private.is_disposable_email_domain('x@example.com'), false, 'an ordinary domain is not disposable');
select is(app_private.is_disposable_email_domain(null), false, 'no address is not flagged');

select ok(
  not has_function_privilege('anon', 'app_private.is_disposable_email_domain(text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'app_private.is_disposable_email_domain(text)', 'EXECUTE'),
  'the helper is closed to the browser roles'
);
select ok(
  not has_function_privilege('anon', 'public.get_launch_offer_account_eligibility(uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'public.get_launch_offer_account_eligibility(uuid)', 'EXECUTE')
  and has_function_privilege('service_role', 'public.get_launch_offer_account_eligibility(uuid)', 'EXECUTE'),
  'the server-side read is executable by the service role only'
);

select is(
  public.get_launch_offer_account_eligibility('c5400000-0000-4000-8000-000000000001'), true,
  'a confirmed ordinary address is eligible'
);
select is(
  public.get_launch_offer_account_eligibility('c5400000-0000-4000-8000-000000000002'), false,
  'a disposable address is not eligible'
);
select is(
  app_private.has_active_analysis_access('c5400000-0000-4000-8000-000000000002'), false,
  'and has no Analyse access while the switch is active'
);

select * from finish();
rollback;

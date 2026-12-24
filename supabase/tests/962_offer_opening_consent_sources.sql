-- 20270103190000 : pages d'origine d'une demande « Me prévenir de l'ouverture ». Lignes annulées en fin de test.
begin;

select plan(4);

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values (
  'c9620000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000', 'authenticated',
  'authenticated', 'opening-source@example.test', '', now(), now(), now(), '{}'::jsonb, '{}'::jsonb
);

set local role service_role;
insert into public.offer_opening_notifications (user_id, consent_text_version)
values ('c9620000-0000-4000-8000-000000000001', 'v-test');
select is(
  (select consent_source from public.offer_opening_notifications
    where user_id = 'c9620000-0000-4000-8000-000000000001'),
  'offers_page', 'la valeur par défaut ne change pas'
);
select lives_ok(
  format(
    $$ update public.offer_opening_notifications set consent_source = %L
        where user_id = 'c9620000-0000-4000-8000-000000000001' $$, source
  ),
  source || ' est acceptée'
)
from unnest(array['sale_page', 'home_page']) source;
select throws_ok(
  $$ update public.offer_opening_notifications set consent_source = 'https://example.test/sales/1'
      where user_id = 'c9620000-0000-4000-8000-000000000001' $$,
  '23514', null, 'une adresse ou une autre valeur est refusée'
);
reset role;

select * from finish();
rollback;

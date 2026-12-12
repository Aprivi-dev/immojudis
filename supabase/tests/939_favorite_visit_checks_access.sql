-- 20261218100000 (N20, palier 1) : le droit d'écrire les réponses de « Ma liste pour la visite », tenu par la base.
--   * un compte connecté sans l'offre Analyse ni le déblocage de la vente ne peut écrire aucune réponse,
--     ni par une mise à jour ni par une insertion (42501) ;
--   * il peut toujours effacer ses réponses ('{}'), et modifier les autres colonnes d'une ligne qui garde des
--     réponses anciennes (ancien abonné) ;
--   * l'abonné Analyse répond sur toute vente suivie ; le compte Découverte, sur la vente qu'il a débloquée
--     seulement ;
--   * le client de service et les fonctions security definer (fusion de doublons, purge) ne sont pas visés.
-- La forme des réponses est vérifiée par 938, leur vidage 6 mois après l'audience par 936.
-- Comptes sans email confirmé : aucun essai ne leur ouvre l'offre Analyse.
begin;

select plan(23);

-- 01 Découverte sans droit ; 02 abonné Analyse ; 03 Découverte qui a débloqué s1 ; 04 Découverte (fusion)
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values
  ('c9390000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'access-one@example.test', '', null, now(), now(),
   '{}'::jsonb, '{}'::jsonb),
  ('c9390000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'access-two@example.test', '', null, now(), now(),
   '{}'::jsonb, '{}'::jsonb),
  ('c9390000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'access-three@example.test', '', null, now(), now(),
   '{}'::jsonb, '{}'::jsonb),
  ('c9390000-0000-4000-8000-000000000004', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'access-four@example.test', '', null, now(), now(),
   '{}'::jsonb, '{}'::jsonb);

insert into public.user_subscriptions (user_id, plan_code, status, current_period_end)
values ('c9390000-0000-4000-8000-000000000002', 'analyse', 'active', now() + interval '30 days');

-- s1, s2, s3 : ventes en ligne sans rapport entre elles ; c1 (conservée) liste l'URL de d1 (supprimée).
insert into public.auction_sales (id, source_name, source_url, title, status, sale_date, source_urls)
values
  ('c9390000-1000-4000-8000-000000000001', 'access-test', 'https://example.test/access/s1',
   'Droit s1', 'upcoming', '2099-01-01 12:00:00Z', '[]'::jsonb),
  ('c9390000-1000-4000-8000-000000000002', 'access-test', 'https://example.test/access/s2',
   'Droit s2', 'upcoming', '2099-01-01 12:00:00Z', '[]'::jsonb),
  ('c9390000-1000-4000-8000-000000000003', 'access-test', 'https://example.test/access/s3',
   'Droit s3', 'upcoming', '2099-01-01 12:00:00Z', '[]'::jsonb),
  ('c9390000-1000-4000-8000-000000000011', 'access-test', 'https://example.test/access/c1',
   'Droit c1', 'upcoming', '2099-01-01 12:00:00Z',
   '["https://example.test/access/c1", "https://example.test/access/d1"]'::jsonb),
  ('c9390000-1000-4000-8000-000000000012', 'access-test', 'https://example.test/access/d1',
   'Droit d1', 'upcoming', '2099-01-01 12:00:00Z', '["https://example.test/access/d1"]'::jsonb);

-- Déblocage écrit par unlock_sale en production ; ici directement, le test porte sur le déclencheur.
insert into public.user_sale_unlocks (user_id, sale_id, unlocked_at)
values ('c9390000-0000-4000-8000-000000000003', 'c9390000-1000-4000-8000-000000000001', now());

-- Lignes posées par le propriétaire de la base (le déclencheur ne vise que authenticated). Le compte 1 a des
-- réponses anciennes sur s1 (enregistrées du temps de son abonnement).
insert into public.user_favorites (id, user_id, sale_id, visit_checks) values
  ('c9390000-2000-4000-8000-000000000011', 'c9390000-0000-4000-8000-000000000001', 'c9390000-1000-4000-8000-000000000001', '{"humidite": "vu"}'),
  ('c9390000-2000-4000-8000-000000000012', 'c9390000-0000-4000-8000-000000000001', 'c9390000-1000-4000-8000-000000000002', '{}'),
  ('c9390000-2000-4000-8000-000000000021', 'c9390000-0000-4000-8000-000000000002', 'c9390000-1000-4000-8000-000000000001', '{}'),
  ('c9390000-2000-4000-8000-000000000031', 'c9390000-0000-4000-8000-000000000003', 'c9390000-1000-4000-8000-000000000001', '{}'),
  ('c9390000-2000-4000-8000-000000000032', 'c9390000-0000-4000-8000-000000000003', 'c9390000-1000-4000-8000-000000000002', '{}');

-- Structure ------------------------------------------------------------------------------------------------
select trigger_is(
  'public', 'user_favorites', 'enforce_favorite_visit_checks_access',
  'app_private', 'enforce_favorite_visit_checks_access',
  'the answers of user_favorites are guarded by the access trigger'
);
select ok(
  (select tgtype & 2 = 2 and tgtype & 4 = 4 and tgtype & 16 = 16 and tgtype & 1 = 1
     from pg_catalog.pg_trigger
    where tgrelid = 'public.user_favorites'::regclass and tgname = 'enforce_favorite_visit_checks_access'),
  'the trigger runs before each inserted or updated row'
);
select ok(
  (select not prosecdef and proconfig = array['search_path=""']::text[]
     from pg_catalog.pg_proc
    where oid = 'app_private.enforce_favorite_visit_checks_access()'::regprocedure),
  'the trigger function runs as the caller (its rights are those of the request) with an empty search_path'
);
select ok(
  not has_function_privilege('authenticated', 'app_private.enforce_favorite_visit_checks_access()', 'EXECUTE')
  and not has_function_privilege('anon', 'app_private.enforce_favorite_visit_checks_access()', 'EXECUTE'),
  'no browser role calls the trigger function'
);
select ok(
  (select bool_and(prosecdef) from pg_catalog.pg_proc
    where oid in (
      'app_private.carry_favorite_dossier_to_merged_sale()'::regprocedure,
      'app_private.carry_sale_user_data_to_merged_sale()'::regprocedure,
      'public.purge_followed_sale_dossiers(timestamptz)'::regprocedure
    )),
  'the merge and purge functions run as their owner: the trigger does not see them as an account'
);

-- Compte 1 : Découverte, aucune vente débloquée ------------------------------------------------------------
set local role authenticated;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = 'c9390000-0000-4000-8000-000000000001';

select throws_ok(
  $$update public.user_favorites set visit_checks = '{"fissures": "vu"}'
     where id = 'c9390000-2000-4000-8000-000000000012'$$,
  '42501', 'L''enregistrement des réponses de la liste de visite demande l''offre Analyse ou cette vente débloquée.',
  'an account without the right cannot answer by an update'
);
select throws_ok(
  $$update public.user_favorites set visit_checks = '{"humidite": "pas_pu_voir"}'
     where id = 'c9390000-2000-4000-8000-000000000011'$$,
  '42501', 'L''enregistrement des réponses de la liste de visite demande l''offre Analyse ou cette vente débloquée.',
  'an account without the right cannot change its former answers'
);
select throws_ok(
  $$insert into public.user_favorites (user_id, sale_id, visit_checks)
    values ('c9390000-0000-4000-8000-000000000001', 'c9390000-1000-4000-8000-000000000003', '{"surfaces": "vu"}')$$,
  '42501', 'L''enregistrement des réponses de la liste de visite demande l''offre Analyse ou cette vente débloquée.',
  'an account without the right cannot insert a favorite with answers'
);
select lives_ok(
  $$update public.user_favorites set personal_status = 'bidding'
     where id = 'c9390000-2000-4000-8000-000000000011'$$,
  'a former subscriber changes another column of a row that keeps its answers'
);
select lives_ok(
  $$insert into public.user_favorites (user_id, sale_id)
    values ('c9390000-0000-4000-8000-000000000001', 'c9390000-1000-4000-8000-000000000003')$$,
  'an account without the right still follows a sale (no answer)'
);
select lives_ok(
  $$update public.user_favorites set visit_checks = '{}'
     where id = 'c9390000-2000-4000-8000-000000000011'$$,
  'an account without the right erases its answers'
);
reset role;

select is(
  (select visit_checks from public.user_favorites where id = 'c9390000-2000-4000-8000-000000000012'),
  '{}'::jsonb,
  'the refused answer was not written'
);
select is(
  (select personal_status || ' ' || visit_checks::text from public.user_favorites
    where id = 'c9390000-2000-4000-8000-000000000011'),
  'bidding {}',
  'the other column was written, then the former answers erased'
);

-- Compte 2 : abonné Analyse --------------------------------------------------------------------------------
set local role authenticated;
set local "request.jwt.claim.sub" = 'c9390000-0000-4000-8000-000000000002';

select lives_ok(
  $$update public.user_favorites set visit_checks = '{"surfaces": "vu"}'
     where id = 'c9390000-2000-4000-8000-000000000021'$$,
  'a subscriber answers on a sale it follows'
);
select lives_ok(
  $$insert into public.user_favorites (user_id, sale_id, visit_checks)
    values ('c9390000-0000-4000-8000-000000000002', 'c9390000-1000-4000-8000-000000000002', '{"fissures": "pas_pu_voir"}')$$,
  'a subscriber inserts a favorite with answers'
);

-- Compte 3 : Découverte, s1 débloquée ----------------------------------------------------------------------
set local "request.jwt.claim.sub" = 'c9390000-0000-4000-8000-000000000003';

select lives_ok(
  $$update public.user_favorites set visit_checks = '{"chauffage": "vu"}'
     where id = 'c9390000-2000-4000-8000-000000000031'$$,
  'a free account answers on the sale it unlocked'
);
select throws_ok(
  $$update public.user_favorites set visit_checks = '{"chauffage": "vu"}'
     where id = 'c9390000-2000-4000-8000-000000000032'$$,
  '42501', 'L''enregistrement des réponses de la liste de visite demande l''offre Analyse ou cette vente débloquée.',
  'a free account cannot answer on another sale, which it did not unlock'
);
reset role;

select is(
  (select array_agg(visit_checks::text order by id) from public.user_favorites
    where id in ('c9390000-2000-4000-8000-000000000021', 'c9390000-2000-4000-8000-000000000031')),
  array['{"surfaces": "vu"}', '{"chauffage": "vu"}']::text[],
  'the answers of the subscriber and of the unlocked sale are stored'
);

-- Client de service : écrit des réponses pour un compte sans droit -------------------------------------------
set local role service_role;
select lives_ok(
  $$update public.user_favorites set visit_checks = '{"plomberie": "pas_pu_voir"}'
     where id = 'c9390000-2000-4000-8000-000000000012'$$,
  'the service client is not checked'
);
reset role;
select is(
  (select visit_checks from public.user_favorites where id = 'c9390000-2000-4000-8000-000000000012'),
  '{"plomberie": "pas_pu_voir"}'::jsonb,
  'the answers written by the service client are stored'
);

-- Fonction security definer appelée par un compte sans droit : elle écrit sous son propriétaire --------------
create function public.zz_939_definer_write(p_id uuid, p_checks jsonb) returns void
language sql security definer set search_path = '' as
$$ update public.user_favorites set visit_checks = p_checks where id = p_id $$;
grant execute on function public.zz_939_definer_write(uuid, jsonb) to authenticated;

set local role authenticated;
set local "request.jwt.claim.sub" = 'c9390000-0000-4000-8000-000000000001';
select lives_ok(
  $$select public.zz_939_definer_write('c9390000-2000-4000-8000-000000000011', '{"sols_murs": "vu"}')$$,
  'a security definer function writes answers whoever calls it (merge, purge)'
);
reset role;
set local "request.jwt.claim.sub" = '';

-- Fusion de doublons : compte 4 sans droit, réponses sur d1 (supprimée) et favori vide sur c1 ---------------
insert into public.user_favorites (id, user_id, sale_id, visit_checks) values
  ('c9390000-2000-4000-8000-000000000041', 'c9390000-0000-4000-8000-000000000004', 'c9390000-1000-4000-8000-000000000012', '{"bruit_acces": "vu"}'),
  ('c9390000-2000-4000-8000-000000000042', 'c9390000-0000-4000-8000-000000000004', 'c9390000-1000-4000-8000-000000000011', '{}');

select count(*) from public.bridge_auction_sales_to_outcome_graph();
select lives_ok(
  $$delete from public.auction_sales where id = 'c9390000-1000-4000-8000-000000000012'$$,
  'merging a duplicate sale carries the answers of an account without the right'
);
select is(
  (select visit_checks from public.user_favorites where id = 'c9390000-2000-4000-8000-000000000042'),
  '{"bruit_acces": "vu"}'::jsonb,
  'the answers reach the favorite of the kept sale'
);

select * from finish();
rollback;

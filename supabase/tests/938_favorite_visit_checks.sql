-- 20261217100000 (N20, palier 1) : réponses « Vu » / « Pas pu voir » de « Ma liste pour la visite ».
--   * une colonne de user_favorites, '{}' par défaut, aux seules douze clés du bien et des abords, chacune "vu"
--     ou "pas_pu_voir" ; aucune clé pour l'occupation, aucun texte libre ;
--   * modifiable par le propriétaire de la ligne seulement, colonne par colonne (ni user_id ni sale_id), et
--     seulement avec l'offre Analyse ou la vente débloquée (20261218100000, vérifié en détail par 939) ;
--   * ni dans l'instantané des ventes passées suivies, ni dans l'espace de travail ;
--   * effacée avec le compte (cascade de auth.users) ;
--   * reportée sur la fiche conservée à la fusion de doublons quand celle-ci n'a aucune réponse, sans écraser
--     des réponses déjà données ; déplacée avec la ligne quand le compte ne suivait que la fiche supprimée.
-- Le vidage 6 mois après l'audience est vérifié par 936.
begin;

select plan(42);

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values
  ('c9380000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'checks-one@example.test', '', null, now(), now(),
   '{}'::jsonb, '{}'::jsonb),
  ('c9380000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'checks-two@example.test', '', null, now(), now(),
   '{}'::jsonb, '{}'::jsonb),
  ('c9380000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'checks-three@example.test', '', null, now(), now(),
   '{}'::jsonb, '{}'::jsonb),
  ('c9380000-0000-4000-8000-000000000004', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'checks-four@example.test', '', null, now(), now(),
   '{}'::jsonb, '{}'::jsonb);

-- c1 (conservée) liste l'URL de s1 (supprimée) ; v1 est une vente sans rapport.
insert into public.auction_sales (id, source_name, source_url, title, status, sale_date, source_urls)
values
  ('c9380000-1000-4000-8000-000000000001', 'checks-test', 'https://example.test/checks/c1',
   'Réponses c1', 'upcoming', '2099-01-01 12:00:00Z',
   '["https://example.test/checks/c1", "https://example.test/checks/s1"]'::jsonb),
  ('c9380000-1000-4000-8000-000000000002', 'checks-test', 'https://example.test/checks/s1',
   'Réponses s1', 'upcoming', '2099-01-01 12:00:00Z',
   '["https://example.test/checks/s1"]'::jsonb),
  ('c9380000-1000-4000-8000-000000000003', 'checks-test', 'https://example.test/checks/v1',
   'Réponses v1', 'upcoming', '2099-01-01 12:00:00Z', '[]'::jsonb);

-- Structure ------------------------------------------------------------------------------------------------
select has_column('public', 'user_favorites', 'visit_checks', 'user_favorites stores the visit checklist answers');
select col_not_null('public', 'user_favorites', 'visit_checks', 'the answers are never null');
select ok(
  has_column_privilege('authenticated', 'public.user_favorites', 'visit_checks', 'UPDATE')
  and has_column_privilege('authenticated', 'public.user_favorites', 'preparation_steps', 'UPDATE')
  and has_column_privilege('authenticated', 'public.user_favorites', 'user_surface_m2', 'UPDATE')
  and has_column_privilege('authenticated', 'public.user_favorites', 'personal_status', 'UPDATE')
  and has_column_privilege('authenticated', 'public.user_favorites', 'bid_ceiling_eur', 'UPDATE')
  and not has_column_privilege('authenticated', 'public.user_favorites', 'user_id', 'UPDATE')
  and not has_column_privilege('authenticated', 'public.user_favorites', 'sale_id', 'UPDATE')
  and not has_table_privilege('anon', 'public.user_favorites', 'SELECT'),
  'a signed-in account can update the dossier columns only; visitors read nothing'
);
select ok(
  not has_column_privilege('anon', 'public.user_favorites', 'visit_checks', 'UPDATE')
  and not has_column_privilege('anon', 'public.user_favorites', 'visit_checks', 'INSERT'),
  'visitors can neither insert nor update the answers'
);
select is(
  (select convalidated from pg_catalog.pg_constraint
    where conrelid = 'public.user_favorites'::regclass
      and conname = 'user_favorites_visit_checks_check'),
  true,
  'the shape constraint is validated'
);
select hasnt_column(
  'public', 'user_followed_sale_snapshots', 'visit_checks',
  'the snapshot of a past followed sale carries no answer'
);
select hasnt_column('public', 'sale_workspaces', 'visit_checks', 'the workspace carries no answer');
select is(
  (select prosecdef from pg_catalog.pg_proc
    where oid = 'app_private.carry_favorite_dossier_to_merged_sale()'::regprocedure),
  true,
  'the merge function runs as its owner (it writes rows of every account)'
);
select is(
  (select proconfig from pg_catalog.pg_proc
    where oid = 'app_private.carry_favorite_dossier_to_merged_sale()'::regprocedure),
  array['search_path=""']::text[],
  'the merge function pins an empty search_path'
);

insert into public.user_favorites (id, user_id, sale_id, bid_ceiling_eur, personal_status) values
  ('c9380000-2000-4000-8000-000000000001', 'c9380000-0000-4000-8000-000000000001', 'c9380000-1000-4000-8000-000000000003', 120000, 'bidding'),
  ('c9380000-2000-4000-8000-000000000002', 'c9380000-0000-4000-8000-000000000002', 'c9380000-1000-4000-8000-000000000003', null, null);

select is(
  (select visit_checks from public.user_favorites where id = 'c9380000-2000-4000-8000-000000000001'),
  '{}'::jsonb,
  'a new favorite has no answer'
);

-- Forme ----------------------------------------------------------------------------------------------------
select throws_ok(
  $$update public.user_favorites set visit_checks = '{"occupation": "vu"}' where id = 'c9380000-2000-4000-8000-000000000001'$$,
  '23514', null, 'no answer about the occupation of the property'
);
select throws_ok(
  $$update public.user_favorites set visit_checks = '{"noter_non_vu": "vu"}' where id = 'c9380000-2000-4000-8000-000000000001'$$,
  '23514', null, 'an unknown line is refused'
);
select throws_ok(
  $$update public.user_favorites set visit_checks = '{"humidite": "vu", "occupation": "vu"}' where id = 'c9380000-2000-4000-8000-000000000001'$$,
  '23514', null, 'a known line next to an unknown one is refused as a whole'
);
select throws_ok(
  $$update public.user_favorites set visit_checks = '{"humidite": "fuite sous l''évier"}' where id = 'c9380000-2000-4000-8000-000000000001'$$,
  '23514', null, 'free text is refused'
);
select throws_ok(
  $$update public.user_favorites set visit_checks = '{"humidite": "Vu"}' where id = 'c9380000-2000-4000-8000-000000000001'$$,
  '23514', null, 'the values are exact'
);
select throws_ok(
  $$update public.user_favorites set visit_checks = '{"humidite": true}' where id = 'c9380000-2000-4000-8000-000000000001'$$,
  '23514', null, 'a boolean is not an answer'
);
select throws_ok(
  $$update public.user_favorites set visit_checks = '{"humidite": 1}' where id = 'c9380000-2000-4000-8000-000000000001'$$,
  '23514', null, 'a number is not an answer'
);
select throws_ok(
  $$update public.user_favorites set visit_checks = '{"humidite": null}' where id = 'c9380000-2000-4000-8000-000000000001'$$,
  '23514', null, 'a null answer is refused (no answer: no key)'
);
select throws_ok(
  $$update public.user_favorites set visit_checks = '{"humidite": ["vu"]}' where id = 'c9380000-2000-4000-8000-000000000001'$$,
  '23514', null, 'an answer wrapped in an array is refused'
);
select throws_ok(
  $$update public.user_favorites set visit_checks = '{"humidite": {"valeur": "vu"}}' where id = 'c9380000-2000-4000-8000-000000000001'$$,
  '23514', null, 'a nested object is refused (no date per answer)'
);
select throws_ok(
  $$update public.user_favorites set visit_checks = '["vu"]' where id = 'c9380000-2000-4000-8000-000000000001'$$,
  '23514', null, 'an array is refused'
);
select throws_ok(
  $$update public.user_favorites set visit_checks = '"vu"'::jsonb where id = 'c9380000-2000-4000-8000-000000000001'$$,
  '23514', null, 'a bare string is refused'
);
select throws_ok(
  $$update public.user_favorites set visit_checks = 'null'::jsonb where id = 'c9380000-2000-4000-8000-000000000001'$$,
  '23514', null, 'a JSON null is refused'
);
select throws_ok(
  $$update public.user_favorites set visit_checks = null where id = 'c9380000-2000-4000-8000-000000000001'$$,
  '23502', null, 'null is refused: no answer is {}'
);
select lives_ok(
  $$update public.user_favorites
       set visit_checks = '{"surfaces": "vu", "humidite": "pas_pu_voir", "fissures": "vu", "electricite": "vu",
         "plomberie": "pas_pu_voir", "chauffage": "vu", "fenetres_portes": "vu", "toiture_facade": "pas_pu_voir",
         "cuisine_sdb": "vu", "sols_murs": "vu", "parties_communes": "pas_pu_voir", "bruit_acces": "vu"}'
     where id = 'c9380000-2000-4000-8000-000000000001'$$,
  'the twelve lines, each "vu" or "pas_pu_voir", are accepted'
);
select lives_ok(
  $$update public.user_favorites set visit_checks = '{"bruit_acces": "pas_pu_voir"}' where id = 'c9380000-2000-4000-8000-000000000001'$$,
  'a partial object is accepted'
);
select lives_ok(
  $$update public.user_favorites set visit_checks = '{}' where id = 'c9380000-2000-4000-8000-000000000001'$$,
  'an empty object is accepted'
);

-- Répondre ne date pas à nouveau le statut ni le plafond ----------------------------------------------------
-- Les dates sont posées par la base (touch_favorite_dossier) : on les recule hors déclencheur pour qu'une
-- nouvelle date se voie.
set local session_replication_role = replica;
update public.user_favorites
   set bid_ceiling_saved_at = '2026-01-02 03:04:05Z', personal_status_updated_at = '2026-01-02 03:04:05Z'
 where id = 'c9380000-2000-4000-8000-000000000001';
set local session_replication_role = origin;
update public.user_favorites set visit_checks = '{"surfaces": "vu"}'
 where id = 'c9380000-2000-4000-8000-000000000001';
select ok(
  (select bid_ceiling_saved_at = '2026-01-02 03:04:05Z' and personal_status_updated_at = '2026-01-02 03:04:05Z'
     from public.user_favorites where id = 'c9380000-2000-4000-8000-000000000001'),
  'answering leaves the dates of the status and of the saved ceiling alone'
);
update public.user_favorites set visit_checks = '{}' where id = 'c9380000-2000-4000-8000-000000000001';

-- RLS : le compte 1 écrit sur sa ligne, pas sur celle du compte 2 ------------------------------------------
-- Sans l'offre Analyse ni le déblocage de la vente, la base refuse les réponses (20261218100000, voir 939) ;
-- le compte 1 prend ensuite l'offre Analyse pour la suite.
set local role authenticated;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = 'c9380000-0000-4000-8000-000000000001';

select throws_ok(
  $$update public.user_favorites set visit_checks = '{"fissures": "pas_pu_voir"}'
     where sale_id = 'c9380000-1000-4000-8000-000000000003'$$,
  '42501',
  'L''enregistrement des réponses de la liste de visite demande l''offre Analyse ou cette vente débloquée.',
  'an account without the Analyse offer nor the unlock of the sale cannot answer'
);

reset role;
insert into public.user_subscriptions (user_id, plan_code, status, current_period_end)
values ('c9380000-0000-4000-8000-000000000001', 'analyse', 'active', now() + interval '30 days');
set local role authenticated;

select lives_ok(
  $$update public.user_favorites set visit_checks = '{"fissures": "pas_pu_voir"}'
     where sale_id = 'c9380000-1000-4000-8000-000000000003'$$,
  'an account with the Analyse offer answers on a sale it follows'
);
select is(
  (select visit_checks from public.user_favorites where sale_id = 'c9380000-1000-4000-8000-000000000003'),
  '{"fissures": "pas_pu_voir"}'::jsonb,
  'the answer is stored on its own row'
);
select lives_ok(
  $$update public.user_favorites set visit_checks = '{"humidite": "vu"}'
     where user_id = 'c9380000-0000-4000-8000-000000000002'$$,
  'updating the row of another account is a no-op (row security hides it)'
);
select lives_ok(
  $$update public.user_favorites set visit_checks = '{}'
     where sale_id = 'c9380000-1000-4000-8000-000000000003'$$,
  'an account erases its answers'
);
select throws_ok(
  $$insert into public.user_favorites (user_id, sale_id, visit_checks)
    values ('c9380000-0000-4000-8000-000000000001', 'c9380000-1000-4000-8000-000000000001', '{"occupation": "vu"}')$$,
  '23514',
  'new row for relation "user_favorites" violates check constraint "user_favorites_visit_checks_check"',
  'an account cannot insert a favorite with invalid answers either'
);
reset role;
set local "request.jwt.claim.sub" = '';

select is(
  (select visit_checks from public.user_favorites where id = 'c9380000-2000-4000-8000-000000000002'),
  '{}'::jsonb,
  'the row of the second account was not touched by the first'
);
select is(
  (select visit_checks from public.user_favorites where id = 'c9380000-2000-4000-8000-000000000001'),
  '{}'::jsonb,
  'the erased answers are gone'
);

-- Fusion de doublons ---------------------------------------------------------------------------------------
-- Compte 1 : favori sur s1 (une réponse) ET sur c1 (aucune réponse, rien d'autre) : les réponses passent à c1.
-- Compte 2 : favori sur s1 (une réponse) ET sur c1 (une autre réponse) : les réponses de c1 ne sont pas écrasées.
-- Compte 3 : favori sur s1 (une réponse, un statut) ET sur c1 (un statut, aucune réponse) : seules les
-- réponses passent, le statut de c1 reste.
-- Compte 4 : favori sur s1 seulement (une réponse) : la ligne passe sur c1 avec ses réponses.
insert into public.user_favorites (id, user_id, sale_id, personal_status, visit_checks) values
  ('c9380000-2000-4000-8000-000000000011', 'c9380000-0000-4000-8000-000000000001', 'c9380000-1000-4000-8000-000000000002', null, '{"humidite": "vu"}'),
  ('c9380000-2000-4000-8000-000000000012', 'c9380000-0000-4000-8000-000000000001', 'c9380000-1000-4000-8000-000000000001', null, '{}'),
  ('c9380000-2000-4000-8000-000000000013', 'c9380000-0000-4000-8000-000000000002', 'c9380000-1000-4000-8000-000000000002', null, '{"humidite": "vu"}'),
  ('c9380000-2000-4000-8000-000000000014', 'c9380000-0000-4000-8000-000000000002', 'c9380000-1000-4000-8000-000000000001', null, '{"fissures": "pas_pu_voir"}'),
  ('c9380000-2000-4000-8000-000000000015', 'c9380000-0000-4000-8000-000000000003', 'c9380000-1000-4000-8000-000000000002', 'won', '{"surfaces": "pas_pu_voir"}'),
  ('c9380000-2000-4000-8000-000000000016', 'c9380000-0000-4000-8000-000000000003', 'c9380000-1000-4000-8000-000000000001', 'bidding', '{}'),
  ('c9380000-2000-4000-8000-000000000017', 'c9380000-0000-4000-8000-000000000004', 'c9380000-1000-4000-8000-000000000002', null, '{"cuisine_sdb": "pas_pu_voir"}');

select count(*) from public.bridge_auction_sales_to_outcome_graph();
delete from public.auction_sales where id = 'c9380000-1000-4000-8000-000000000002';

select is(
  (select visit_checks from public.user_favorites
    where user_id = 'c9380000-0000-4000-8000-000000000001' and sale_id = 'c9380000-1000-4000-8000-000000000001'),
  '{"humidite": "vu"}'::jsonb,
  'a duplicate favorite hands its answers over to the kept sale when it has none'
);
select is(
  (select visit_checks from public.user_favorites
    where user_id = 'c9380000-0000-4000-8000-000000000002' and sale_id = 'c9380000-1000-4000-8000-000000000001'),
  '{"fissures": "pas_pu_voir"}'::jsonb,
  'answers already given on the kept sale are not overwritten'
);
select ok(
  (select visit_checks = '{"surfaces": "pas_pu_voir"}'::jsonb and personal_status = 'bidding'
     from public.user_favorites
    where user_id = 'c9380000-0000-4000-8000-000000000003' and sale_id = 'c9380000-1000-4000-8000-000000000001'),
  'the answers alone are carried over to a kept favorite that has a status of its own'
);
select is(
  (select visit_checks from public.user_favorites where id = 'c9380000-2000-4000-8000-000000000017'
      and sale_id = 'c9380000-1000-4000-8000-000000000001'),
  '{"cuisine_sdb": "pas_pu_voir"}'::jsonb,
  'a favorite of the removed sale alone moves to the kept sale with its answers'
);
select is(
  (select count(*) from public.user_favorites where sale_id = 'c9380000-1000-4000-8000-000000000002'),
  0::bigint,
  'the duplicate favorites leave with the removed sale'
);

-- Effacement du compte -------------------------------------------------------------------------------------
delete from auth.users where id = 'c9380000-0000-4000-8000-000000000001';
select is(
  (select count(*) from public.user_favorites where user_id = 'c9380000-0000-4000-8000-000000000001'),
  0::bigint,
  'deleting the account erases its answers'
);

select * from finish();
rollback;

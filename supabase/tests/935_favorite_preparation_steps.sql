-- 20261214100000 (N19, palier 2) : étapes cochées de la liste « Préparer mon audience ».
--   * une colonne de user_favorites, '{}' par défaut, aux seules clés visite, pieces, avocat, garantie
--     (booléens) ; la base accepte un objet partiel (l'API, elle, envoie toujours les quatre clés) ;
--   * modifiable par le propriétaire de la ligne seulement, colonne par colonne (ni user_id ni sale_id) ;
--   * effacée avec le compte (cascade de auth.users) ;
--   * reportée sur la fiche conservée à la fusion de doublons quand celle-ci n'a aucune étape à true, sans
--     écraser des étapes déjà cochées.
begin;

select plan(32);

insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values
  ('c9350000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'steps-one@example.test', '', null, now(), now(),
   '{}'::jsonb, '{}'::jsonb),
  ('c9350000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'steps-two@example.test', '', null, now(), now(),
   '{}'::jsonb, '{}'::jsonb),
  ('c9350000-0000-4000-8000-000000000003', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'steps-three@example.test', '', null, now(), now(),
   '{}'::jsonb, '{}'::jsonb);

-- c1 (conservée) liste l'URL de s1 (supprimée) ; v1 est une vente sans rapport.
insert into public.auction_sales (id, source_name, source_url, title, status, sale_date, source_urls)
values
  ('c9350000-1000-4000-8000-000000000001', 'steps-test', 'https://example.test/steps/c1',
   'Étapes c1', 'upcoming', '2099-01-01 12:00:00Z',
   '["https://example.test/steps/c1", "https://example.test/steps/s1"]'::jsonb),
  ('c9350000-1000-4000-8000-000000000002', 'steps-test', 'https://example.test/steps/s1',
   'Étapes s1', 'upcoming', '2099-01-01 12:00:00Z',
   '["https://example.test/steps/s1"]'::jsonb),
  ('c9350000-1000-4000-8000-000000000003', 'steps-test', 'https://example.test/steps/v1',
   'Étapes v1', 'upcoming', '2099-01-01 12:00:00Z', '[]'::jsonb);

-- Structure ------------------------------------------------------------------------------------------------
select has_column('public', 'user_favorites', 'preparation_steps', 'user_favorites stores the steps checked by the account');
select col_not_null('public', 'user_favorites', 'preparation_steps', 'the checked steps are never null');
select ok(
  has_column_privilege('authenticated', 'public.user_favorites', 'preparation_steps', 'UPDATE')
  and has_column_privilege('authenticated', 'public.user_favorites', 'user_surface_m2', 'UPDATE')
  and has_column_privilege('authenticated', 'public.user_favorites', 'personal_status', 'UPDATE')
  and has_column_privilege('authenticated', 'public.user_favorites', 'bid_ceiling_eur', 'UPDATE')
  and not has_column_privilege('authenticated', 'public.user_favorites', 'user_id', 'UPDATE')
  and not has_column_privilege('authenticated', 'public.user_favorites', 'sale_id', 'UPDATE')
  and not has_table_privilege('anon', 'public.user_favorites', 'SELECT'),
  'a signed-in account can update the steps, the surface, the status and the ceiling only; visitors read nothing'
);
select ok(
  not has_column_privilege('anon', 'public.user_favorites', 'preparation_steps', 'UPDATE')
  and not has_column_privilege('anon', 'public.user_favorites', 'preparation_steps', 'INSERT'),
  'visitors can neither insert nor update the checked steps'
);
select is(
  (select convalidated from pg_catalog.pg_constraint
    where conrelid = 'public.user_favorites'::regclass
      and conname = 'user_favorites_preparation_steps_check'),
  true,
  'the shape constraint is validated'
);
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

insert into public.user_favorites (id, user_id, sale_id, bid_ceiling_eur) values
  ('c9350000-2000-4000-8000-000000000001', 'c9350000-0000-4000-8000-000000000001', 'c9350000-1000-4000-8000-000000000003', 120000),
  ('c9350000-2000-4000-8000-000000000002', 'c9350000-0000-4000-8000-000000000002', 'c9350000-1000-4000-8000-000000000003', null);

select is(
  (select preparation_steps from public.user_favorites where id = 'c9350000-2000-4000-8000-000000000001'),
  '{}'::jsonb,
  'a new favorite has nothing checked'
);

-- Forme ----------------------------------------------------------------------------------------------------
select throws_ok(
  $$update public.user_favorites set preparation_steps = '{"plafond": true}' where id = 'c9350000-2000-4000-8000-000000000001'$$,
  '23514', null, 'an unknown step is refused (the ceiling is deduced, never checked)'
);
select throws_ok(
  $$update public.user_favorites set preparation_steps = '{"visite": "oui"}' where id = 'c9350000-2000-4000-8000-000000000001'$$,
  '23514', null, 'a step that is not a boolean is refused'
);
select throws_ok(
  $$update public.user_favorites set preparation_steps = '{"visite": 1}' where id = 'c9350000-2000-4000-8000-000000000001'$$,
  '23514', null, 'a number is not a boolean'
);
select throws_ok(
  $$update public.user_favorites set preparation_steps = '{"visite": null}' where id = 'c9350000-2000-4000-8000-000000000001'$$,
  '23514', null, 'a null step is refused'
);
select throws_ok(
  $$update public.user_favorites set preparation_steps = '{"visite": [true]}' where id = 'c9350000-2000-4000-8000-000000000001'$$,
  '23514', null, 'a boolean wrapped in an array is refused'
);
select throws_ok(
  $$update public.user_favorites set preparation_steps = '{"visite": {"fait": true}}' where id = 'c9350000-2000-4000-8000-000000000001'$$,
  '23514', null, 'a nested object is refused'
);
select throws_ok(
  $$update public.user_favorites set preparation_steps = '[true]' where id = 'c9350000-2000-4000-8000-000000000001'$$,
  '23514', null, 'an array is refused'
);
select throws_ok(
  $$update public.user_favorites set preparation_steps = 'true'::jsonb where id = 'c9350000-2000-4000-8000-000000000001'$$,
  '23514', null, 'a bare boolean is refused'
);
select throws_ok(
  $$update public.user_favorites set preparation_steps = 'null'::jsonb where id = 'c9350000-2000-4000-8000-000000000001'$$,
  '23514', null, 'a JSON null is refused'
);
select throws_ok(
  $$update public.user_favorites set preparation_steps = null where id = 'c9350000-2000-4000-8000-000000000001'$$,
  '23502', null, 'null is refused: nothing checked is {}'
);
select lives_ok(
  $$update public.user_favorites
       set preparation_steps = '{"visite": true, "pieces": false, "avocat": true, "garantie": false}'
     where id = 'c9350000-2000-4000-8000-000000000001'$$,
  'the four steps, as booleans, are accepted'
);
select lives_ok(
  $$update public.user_favorites
       set preparation_steps = '{"visite": false, "pieces": false, "avocat": false, "garantie": false}'
     where id = 'c9350000-2000-4000-8000-000000000001'$$,
  'the four steps all false are accepted'
);
select lives_ok(
  $$update public.user_favorites set preparation_steps = '{"pieces": true}' where id = 'c9350000-2000-4000-8000-000000000001'$$,
  'a partial object is accepted by the database'
);
select lives_ok(
  $$update public.user_favorites set preparation_steps = '{}' where id = 'c9350000-2000-4000-8000-000000000001'$$,
  'an empty object is accepted'
);

-- Cocher une étape ne date pas à nouveau le plafond ----------------------------------------------------------
-- La date d'enregistrement est posée par la base (touch_favorite_dossier) : on la recule hors déclencheur pour
-- qu'une nouvelle date se voie.
set local session_replication_role = replica;
update public.user_favorites set bid_ceiling_saved_at = '2026-01-02 03:04:05Z'
 where id = 'c9350000-2000-4000-8000-000000000001';
set local session_replication_role = origin;
update public.user_favorites set preparation_steps = '{"avocat": true}'
 where id = 'c9350000-2000-4000-8000-000000000001';
select is(
  (select bid_ceiling_saved_at from public.user_favorites where id = 'c9350000-2000-4000-8000-000000000001'),
  '2026-01-02 03:04:05Z'::timestamptz,
  'checking a step leaves the date of the saved ceiling alone'
);
update public.user_favorites set preparation_steps = '{}' where id = 'c9350000-2000-4000-8000-000000000001';

-- RLS : le compte 1 écrit sur sa ligne, pas sur celle du compte 2 ------------------------------------------
set local role authenticated;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = 'c9350000-0000-4000-8000-000000000001';

select lives_ok(
  $$update public.user_favorites set preparation_steps = '{"pieces": true}'
     where sale_id = 'c9350000-1000-4000-8000-000000000003'$$,
  'an account checks a step on a sale it follows'
);
select is(
  (select preparation_steps from public.user_favorites where sale_id = 'c9350000-1000-4000-8000-000000000003'),
  '{"pieces": true}'::jsonb,
  'the checked step is stored on its own row'
);
select lives_ok(
  $$update public.user_favorites set preparation_steps = '{"avocat": true}'
     where user_id = 'c9350000-0000-4000-8000-000000000002'$$,
  'updating the row of another account is a no-op (row security hides it)'
);
select throws_ok(
  $$insert into public.user_favorites (user_id, sale_id, preparation_steps)
    values ('c9350000-0000-4000-8000-000000000001', 'c9350000-1000-4000-8000-000000000001', '{"plafond": true}')$$,
  '23514',
  'new row for relation "user_favorites" violates check constraint "user_favorites_preparation_steps_check"',
  'an account cannot insert a favorite with invalid steps either'
);
reset role;
set local "request.jwt.claim.sub" = '';

select is(
  (select preparation_steps from public.user_favorites where id = 'c9350000-2000-4000-8000-000000000002'),
  '{}'::jsonb,
  'the row of the second account was not touched by the first'
);

-- Fusion de doublons ---------------------------------------------------------------------------------------
-- Compte 1 : favori sur s1 (visite cochée) ET sur c1 (rien de coché) : les étapes passent à c1.
-- Compte 2 : favori sur s1 (visite cochée) ET sur c1 (avocat coché) : les étapes de c1 ne sont pas écrasées.
-- Compte 3 : favori sur s1 (visite cochée) ET sur c1 (tout à false) : tout à false compte comme rien de coché.
insert into public.user_favorites (id, user_id, sale_id, preparation_steps) values
  ('c9350000-2000-4000-8000-000000000011', 'c9350000-0000-4000-8000-000000000001', 'c9350000-1000-4000-8000-000000000002', '{"visite": true}'),
  ('c9350000-2000-4000-8000-000000000012', 'c9350000-0000-4000-8000-000000000001', 'c9350000-1000-4000-8000-000000000001', '{}'),
  ('c9350000-2000-4000-8000-000000000013', 'c9350000-0000-4000-8000-000000000002', 'c9350000-1000-4000-8000-000000000002', '{"visite": true}'),
  ('c9350000-2000-4000-8000-000000000014', 'c9350000-0000-4000-8000-000000000002', 'c9350000-1000-4000-8000-000000000001', '{"avocat": true}'),
  ('c9350000-2000-4000-8000-000000000015', 'c9350000-0000-4000-8000-000000000003', 'c9350000-1000-4000-8000-000000000002', '{"visite": true}'),
  ('c9350000-2000-4000-8000-000000000016', 'c9350000-0000-4000-8000-000000000003', 'c9350000-1000-4000-8000-000000000001',
   '{"visite": false, "pieces": false, "avocat": false, "garantie": false}');

select count(*) from public.bridge_auction_sales_to_outcome_graph();
delete from public.auction_sales where id = 'c9350000-1000-4000-8000-000000000002';

select is(
  (select preparation_steps from public.user_favorites
    where user_id = 'c9350000-0000-4000-8000-000000000001' and sale_id = 'c9350000-1000-4000-8000-000000000001'),
  '{"visite": true}'::jsonb,
  'a duplicate favorite hands its checked steps over to the kept sale when it has none'
);
select is(
  (select preparation_steps from public.user_favorites
    where user_id = 'c9350000-0000-4000-8000-000000000002' and sale_id = 'c9350000-1000-4000-8000-000000000001'),
  '{"avocat": true}'::jsonb,
  'steps already checked on the kept sale are not overwritten'
);
select is(
  (select preparation_steps -> 'visite' from public.user_favorites
    where user_id = 'c9350000-0000-4000-8000-000000000003' and sale_id = 'c9350000-1000-4000-8000-000000000001'),
  'true'::jsonb,
  'a kept favorite with every step false takes the steps of the duplicate'
);

-- Effacement du compte -------------------------------------------------------------------------------------
delete from auth.users where id = 'c9350000-0000-4000-8000-000000000001';
select is(
  (select count(*) from public.user_favorites where user_id = 'c9350000-0000-4000-8000-000000000001'),
  0::bigint,
  'deleting the account erases its checked steps'
);

select * from finish();
rollback;

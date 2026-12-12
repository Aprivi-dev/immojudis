-- 20261215100000 : « Mon dossier » d'une vente suivie vidé 6 mois après l'audience.
--   * public.purge_followed_sale_dossiers vide statut, plafond, surface saisie et étapes cochées des favoris dont
--     l'audience (la plus tardive de sale_date et catalogue_expiry_deadline) a dépassé le seuil (6 mois moins
--     15 jours de marge hebdomadaire) ; le favori reste ;
--   * mêmes ventes pour l'espace de travail (sale_workspaces) : plafond à nul, statut mis à 'archived' ;
--   * une vente à date incertaine (catalogue_expiry_deadline nulle) n'est vidée qu'une fois terminée ;
--   * seuil sur la sale_date pour l'instantané : statut et plafond à nul, le prix final suit ;
--   * ni vente à venir ou reportée, ni vente sans date, ni vente en ligne fermée récemment ;
--   * p_now future ramenée à maintenant ; SECURITY DEFINER, service_role seul.
-- 20261217100000 : les réponses de « Ma liste pour la visite » (visit_checks) sont vidées avec le reste, y compris
-- dans un dossier qui n'a qu'elles.
-- Dates relatives à now() (début de la transaction) : p_now = now() est toujours dans le passé de l'appel.
begin;

select plan(43);

-- Fixtures -------------------------------------------------------------------------------------------------
insert into auth.users (
  id, instance_id, aud, role, email, encrypted_password, email_confirmed_at,
  created_at, updated_at, raw_app_meta_data, raw_user_meta_data
) values
  ('c9360000-0000-4000-8000-000000000001', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'dossier-one@example.test', '', null, now(), now(),
   '{}'::jsonb, '{}'::jsonb),
  ('c9360000-0000-4000-8000-000000000002', '00000000-0000-0000-0000-000000000000',
   'authenticated', 'authenticated', 'dossier-two@example.test', '', null, now(), now(),
   '{}'::jsonb, '{}'::jsonb);

-- Seuil de la purge appelée avec p_now = now() : 6 mois, moins 15 jours de marge.
create temporary table dossier_threshold on commit drop as
  select now() - interval '6 months' + interval '15 days' as at;

-- Ventes :
--   01 audience il y a 7 mois              02 audience il y a 5 mois
--   03 audience 1 s avant le seuil         04 audience 1 s après le seuil
--   05 à venir : audience il y a 7 mois, déplacée ensuite dans un mois (mise à jour plus bas)
--   06 sans date d'audience                07 en ligne : ouverte il y a 7 mois, fermée il y a 5 mois
--   08 audience hier (supprimée plus bas : prise de l'instantané)
--   Dates incertaines (catalogue_expiry_deadline nulle), audience il y a 7 mois :
--   09 à venir, conflit de sources sur la date  10 reportée, sans nouvelle date
--   11 terminée (past), la source la disait reportée
insert into public.auction_sales (id, source_name, source_url, title, status, sale_date, sale_procedure)
values
  ('c9360000-1000-4000-8000-000000000001', 'dossier-test', 'https://example.test/dossier/01',
   'Dossier 01', 'past', now() - interval '7 months', '{}'::jsonb),
  ('c9360000-1000-4000-8000-000000000002', 'dossier-test', 'https://example.test/dossier/02',
   'Dossier 02', 'past', now() - interval '5 months', '{}'::jsonb),
  ('c9360000-1000-4000-8000-000000000003', 'dossier-test', 'https://example.test/dossier/03',
   'Dossier 03', 'past', (select at from dossier_threshold) - interval '1 second', '{}'::jsonb),
  ('c9360000-1000-4000-8000-000000000004', 'dossier-test', 'https://example.test/dossier/04',
   'Dossier 04', 'past', (select at from dossier_threshold) + interval '1 second', '{}'::jsonb),
  ('c9360000-1000-4000-8000-000000000005', 'dossier-test', 'https://example.test/dossier/05',
   'Dossier 05', 'upcoming', now() - interval '7 months', '{}'::jsonb),
  ('c9360000-1000-4000-8000-000000000006', 'dossier-test', 'https://example.test/dossier/06',
   'Dossier 06', 'upcoming', null, '{}'::jsonb),
  ('c9360000-1000-4000-8000-000000000007', 'dossier-test', 'https://example.test/dossier/07',
   'Dossier 07', 'past', now() - interval '7 months',
   jsonb_build_object('sale_window', jsonb_build_object(
     'opens_at', to_char((now() - interval '7 months') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
     'closes_at', to_char((now() - interval '5 months') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))),
  ('c9360000-1000-4000-8000-000000000008', 'dossier-test', 'https://example.test/dossier/08',
   'Dossier 08', 'adjudicated', now() - interval '1 day', '{}'::jsonb);

insert into public.auction_sales (id, source_name, source_url, title, status, sale_date, raw_payload)
values
  ('c9360000-1000-4000-8000-000000000009', 'dossier-test', 'https://example.test/dossier/09',
   'Dossier 09', 'upcoming', now() - interval '7 months',
   '{"source_conflicts": [{"field": "sale_date"}]}'::jsonb),
  ('c9360000-1000-4000-8000-000000000010', 'dossier-test', 'https://example.test/dossier/10',
   'Dossier 10', 'postponed', now() - interval '7 months', '{}'::jsonb),
  ('c9360000-1000-4000-8000-000000000011', 'dossier-test', 'https://example.test/dossier/11',
   'Dossier 11', 'past', now() - interval '7 months', '{"status": "postponed"}'::jsonb);

-- La date d'audience de la vente 05, à venir, est déplacée dans un mois.
update public.auction_sales set sale_date = now() + interval '1 month'
 where id = 'c9360000-1000-4000-8000-000000000005';

-- Compte 1 : un dossier complet sur les ventes 01 à 07 et 09 à 11. Compte 2 : sur la vente 01, une étape cochée
-- seulement ; sur la vente 02, un favori sans dossier ; sur la vente 03, des réponses de la liste de visite
-- seulement ; sur la vente 08, statut et plafond.
insert into public.user_favorites (
  id, user_id, sale_id, created_at, personal_status, bid_ceiling_eur, user_surface_m2, preparation_steps,
  visit_checks
)
select
  ('c9360000-2000-4000-8000-0000000000' || suffix)::uuid,
  'c9360000-0000-4000-8000-000000000001',
  ('c9360000-1000-4000-8000-0000000000' || suffix)::uuid,
  '2026-01-02 03:04:05Z', 'bidding', 150000, 80, '{"visite": true, "pieces": true}'::jsonb,
  '{"humidite": "vu", "surfaces": "pas_pu_voir"}'::jsonb
from unnest(array['01', '02', '03', '04', '05', '06', '07', '09', '10', '11']) as suffix;

insert into public.user_favorites (
  id, user_id, sale_id, personal_status, bid_ceiling_eur, user_surface_m2, preparation_steps, visit_checks
) values
  ('c9360000-2000-4000-8000-000000000021', 'c9360000-0000-4000-8000-000000000002',
   'c9360000-1000-4000-8000-000000000001', null, null, null, '{"avocat": true}', '{}'),
  ('c9360000-2000-4000-8000-000000000022', 'c9360000-0000-4000-8000-000000000002',
   'c9360000-1000-4000-8000-000000000002', null, null, null, '{}', '{}'),
  ('c9360000-2000-4000-8000-000000000023', 'c9360000-0000-4000-8000-000000000002',
   'c9360000-1000-4000-8000-000000000003', null, null, null, '{}', '{"fissures": "pas_pu_voir"}'),
  ('c9360000-2000-4000-8000-000000000028', 'c9360000-0000-4000-8000-000000000002',
   'c9360000-1000-4000-8000-000000000008', 'bidding', 210000, null, '{}', '{}');

-- Espaces de travail (offre Analyse), compte 1 : statut et plafond sur les ventes 01, 02, 09 et 11. Compte 2, avec
-- une date de mise à jour ancienne : sur la vente 01, déjà archivé sans plafond (rien à vider) ; sur la vente 11,
-- archivé avec un plafond.
insert into public.sale_workspaces (id, user_id, sale_id, tracking_status, user_max_bid_eur)
select
  ('c9360000-4000-4000-8000-0000000000' || suffix)::uuid,
  'c9360000-0000-4000-8000-000000000001',
  ('c9360000-1000-4000-8000-0000000000' || suffix)::uuid,
  'bidding', 150000
from unnest(array['01', '02', '09', '11']) as suffix;

insert into public.sale_workspaces (id, user_id, sale_id, tracking_status, user_max_bid_eur, updated_at)
values
  ('c9360000-4000-4000-8000-000000000021', 'c9360000-0000-4000-8000-000000000002',
   'c9360000-1000-4000-8000-000000000001', 'archived', null, '2026-01-02 03:04:05Z'),
  ('c9360000-4000-4000-8000-000000000031', 'c9360000-0000-4000-8000-000000000002',
   'c9360000-1000-4000-8000-000000000011', 'archived', 90000, '2026-01-02 03:04:05Z');

-- Instantanés (écrits d'ordinaire par le déclencheur de capture ; ici par le rôle de la base) : audience il y a
-- 7 mois, il y a 1 mois, 1 s avant et 1 s après le seuil, tous remportés avec un prix final noté.
insert into public.user_followed_sale_snapshots (
  id, user_id, sale_id, expires_at, sale_date, result_status, personal_status, bid_ceiling_eur, final_price_eur
) values
  ('c9360000-3000-4000-8000-000000000001', 'c9360000-0000-4000-8000-000000000001',
   'c9360000-1000-4000-8000-000000000091', now() + interval '1 month', now() - interval '7 months',
   'adjudicated', 'won', 180000, 175000),
  ('c9360000-3000-4000-8000-000000000002', 'c9360000-0000-4000-8000-000000000001',
   'c9360000-1000-4000-8000-000000000092', now() + interval '5 months', now() - interval '1 month',
   'adjudicated', 'won', 120000, 118000),
  ('c9360000-3000-4000-8000-000000000003', 'c9360000-0000-4000-8000-000000000001',
   'c9360000-1000-4000-8000-000000000093', now() + interval '1 month',
   (select at from dossier_threshold) - interval '1 second', 'adjudicated', 'won', 100000, 99000),
  ('c9360000-3000-4000-8000-000000000004', 'c9360000-0000-4000-8000-000000000001',
   'c9360000-1000-4000-8000-000000000094', now() + interval '1 month',
   (select at from dossier_threshold) + interval '1 second', 'adjudicated', 'won', 100000, 99000);

-- Droits ---------------------------------------------------------------------------------------------------
select ok(
  (
    select procedure_row.prosecdef
      and procedure_row.proconfig @> array['search_path=""']::text[]
      and has_function_privilege('service_role', procedure_row.oid, 'execute')
      and not has_function_privilege('anon', procedure_row.oid, 'execute')
      and not has_function_privilege('authenticated', procedure_row.oid, 'execute')
    from pg_catalog.pg_proc procedure_row
    where procedure_row.oid = 'public.purge_followed_sale_dossiers(timestamptz)'::regprocedure
  ),
  'the purge is SECURITY DEFINER with an empty search_path, for the service role only'
);
select ok(
  not has_function_privilege('anon', 'app_private.followed_sale_dossier_retention()', 'execute')
  and not has_function_privilege('authenticated', 'app_private.followed_sale_dossier_retention()', 'execute'),
  'the retention duration is not readable by the browser roles'
);
select is(
  app_private.followed_sale_dossier_retention(),
  interval '6 months',
  'a dossier is kept 6 months after the hearing'
);

set local role authenticated;
set local "request.jwt.claim.role" = 'authenticated';
set local "request.jwt.claim.sub" = 'c9360000-0000-4000-8000-000000000001';
select throws_ok(
  $$select public.purge_followed_sale_dossiers()$$,
  '42501', null, 'a signed-in account cannot run the purge'
);
reset role;
set local "request.jwt.claim.sub" = '';

-- Préconditions des fixtures ---------------------------------------------------------------------------------
select ok(
  (select bool_and(catalogue_expiry_deadline = sale_date) from public.auction_sales
    where id in ('c9360000-1000-4000-8000-000000000001', 'c9360000-1000-4000-8000-000000000003',
                 'c9360000-1000-4000-8000-000000000004'))
  and (select catalogue_expiry_deadline from public.auction_sales
        where id = 'c9360000-1000-4000-8000-000000000007')
      = date_trunc('second', now() - interval '5 months'),
  'an in-person hearing closes at its date; the online sale closes when its window closes'
);
select ok(
  (select personal_status_updated_at is not null and bid_ceiling_saved_at is not null
     from public.user_favorites where id = 'c9360000-2000-4000-8000-000000000001'),
  'the dossier dates were set by the database'
);
select ok(
  (select bool_and(catalogue_expiry_deadline is null) from public.auction_sales
    where id in ('c9360000-1000-4000-8000-000000000009', 'c9360000-1000-4000-8000-000000000010',
                 'c9360000-1000-4000-8000-000000000011')),
  'a date conflict, a postponement, and a source that said postponed leave the closing date unknown'
);

-- Purge ----------------------------------------------------------------------------------------------------
select is(
  public.purge_followed_sale_dossiers(now()),
  '{"followed_sale_dossiers_cleared": 5, "sale_workspace_dossiers_cleared": 3, "followed_sale_snapshot_dossiers_cleared": 2}'::jsonb,
  'the purge reports the cleared dossiers (an already empty dossier or workspace is not counted)'
);

-- Vente 01, compte 1 : dossier vidé, favori gardé.
select ok(
  exists (
    select 1 from public.user_favorites
     where id = 'c9360000-2000-4000-8000-000000000001'
       and user_id = 'c9360000-0000-4000-8000-000000000001'
       and sale_id = 'c9360000-1000-4000-8000-000000000001'
       and created_at = '2026-01-02 03:04:05Z'
       and personal_status is null and personal_status_updated_at is null
       and bid_ceiling_eur is null and bid_ceiling_saved_at is null
       and user_surface_m2 is null
       and preparation_steps = '{}'::jsonb
       and visit_checks = '{}'::jsonb
  ),
  'a hearing 7 months ago: the five fields and their dates are empty, the favorite stays'
);
select ok(
  exists (
    select 1 from public.user_favorites
     where id = 'c9360000-2000-4000-8000-000000000021' and preparation_steps = '{}'::jsonb
  ),
  'a dossier with only a checked step is cleared too'
);
select ok(
  exists (
    select 1 from public.user_favorites
     where id = 'c9360000-2000-4000-8000-000000000023' and visit_checks = '{}'::jsonb
  ),
  'a dossier with only visit checklist answers is cleared too'
);
select is(
  (
    select count(*) from pg_catalog.pg_attribute attribute
    cross join (
      select to_jsonb(favorite) as row_value from public.user_favorites favorite
       where favorite.id = 'c9360000-2000-4000-8000-000000000001'
    ) cleared
    where attribute.attrelid = 'public.user_favorites'::regclass
      and attribute.attnum > 0 and not attribute.attisdropped
      and has_column_privilege('authenticated', 'public.user_favorites', attribute.attname::text, 'UPDATE')
      and coalesce(cleared.row_value -> attribute.attname::text, 'null'::jsonb)
          not in ('null'::jsonb, '{}'::jsonb)
  ),
  0::bigint,
  'every column an account can update is empty after the purge (a new dossier column must be purged too)'
);
select ok(
  (
    select count(*) from pg_catalog.pg_attribute attribute
    where attribute.attrelid = 'public.user_favorites'::regclass
      and attribute.attnum > 0 and not attribute.attisdropped
      and has_column_privilege('authenticated', 'public.user_favorites', attribute.attname::text, 'UPDATE')
  ) >= 4,
  'the guard above sees the dossier columns'
);

-- Bornes du seuil.
select ok(
  exists (
    select 1 from public.user_favorites
     where id = 'c9360000-2000-4000-8000-000000000003'
       and personal_status is null and bid_ceiling_eur is null and user_surface_m2 is null
       and preparation_steps = '{}'::jsonb and visit_checks = '{}'::jsonb
  ),
  'a hearing 1 second before the threshold is cleared'
);

-- Dossiers intacts.
select ok(
  (
    select bool_and(
      personal_status = 'bidding' and personal_status_updated_at is not null
      and bid_ceiling_eur = 150000 and bid_ceiling_saved_at is not null
      and user_surface_m2 = 80 and preparation_steps = '{"visite": true, "pieces": true}'::jsonb
      and visit_checks = '{"humidite": "vu", "surfaces": "pas_pu_voir"}'::jsonb
    )
    from public.user_favorites where id = 'c9360000-2000-4000-8000-000000000002'
  ),
  'a hearing 5 months ago is left alone'
);
select ok(
  (select personal_status = 'bidding' and preparation_steps <> '{}'::jsonb from public.user_favorites
    where id = 'c9360000-2000-4000-8000-000000000004'),
  'a hearing 1 second after the threshold is left alone'
);
select ok(
  (select personal_status = 'bidding' and bid_ceiling_eur = 150000 from public.user_favorites
    where id = 'c9360000-2000-4000-8000-000000000005'),
  'an upcoming sale whose hearing date moved to the future follows its new date'
);
select ok(
  (select personal_status = 'bidding' and bid_ceiling_eur = 150000 from public.user_favorites
    where id = 'c9360000-2000-4000-8000-000000000006'),
  'a sale without a hearing date is not concerned'
);
select ok(
  (select personal_status = 'bidding' and bid_ceiling_eur = 150000 from public.user_favorites
    where id = 'c9360000-2000-4000-8000-000000000007'),
  'an online sale closed 5 months ago is left alone, even though it opened 7 months ago'
);
select ok(
  (select personal_status = 'bidding' and bid_ceiling_eur = 210000 from public.user_favorites
    where id = 'c9360000-2000-4000-8000-000000000028'),
  'yesterday''s hearing is left alone'
);
select ok(
  (select personal_status = 'bidding' and bid_ceiling_eur = 150000 from public.user_favorites
    where id = 'c9360000-2000-4000-8000-000000000009'),
  'an upcoming sale with conflicting sources on its date, heard 7 months ago, is left alone'
);
select ok(
  (select personal_status = 'bidding' and bid_ceiling_eur = 150000 from public.user_favorites
    where id = 'c9360000-2000-4000-8000-000000000010'),
  'a postponed sale without a new date is left alone'
);
select ok(
  exists (
    select 1 from public.user_favorites
     where id = 'c9360000-2000-4000-8000-000000000011'
       and personal_status is null and bid_ceiling_eur is null and user_surface_m2 is null
       and preparation_steps = '{}'::jsonb and visit_checks = '{}'::jsonb
  ),
  'a finished sale heard 7 months ago is cleared, even without a closing date'
);
select is(
  (select count(*) from public.user_favorites
    where user_id in ('c9360000-0000-4000-8000-000000000001', 'c9360000-0000-4000-8000-000000000002')),
  14::bigint,
  'no favorite is removed'
);

-- Espaces de travail.
select ok(
  (
    select bool_and(tracking_status = 'archived' and user_max_bid_eur is null) and count(*) = 2
    from public.sale_workspaces
    where id in ('c9360000-4000-4000-8000-000000000001', 'c9360000-4000-4000-8000-000000000011')
  ),
  'a workspace of a cleared sale is archived and loses its ceiling'
);
select ok(
  (select tracking_status = 'archived' and user_max_bid_eur is null from public.sale_workspaces
    where id = 'c9360000-4000-4000-8000-000000000031'),
  'an archived workspace with a ceiling loses the ceiling and stays archived'
);
select ok(
  (select tracking_status = 'bidding' and user_max_bid_eur = 150000 from public.sale_workspaces
    where id = 'c9360000-4000-4000-8000-000000000002'),
  'a workspace of a hearing 5 months ago is left alone'
);
select ok(
  (select tracking_status = 'bidding' and user_max_bid_eur = 150000 from public.sale_workspaces
    where id = 'c9360000-4000-4000-8000-000000000009'),
  'a workspace of an upcoming sale with an uncertain date is left alone'
);
select ok(
  (select updated_at = '2026-01-02 03:04:05Z' from public.sale_workspaces
    where id = 'c9360000-4000-4000-8000-000000000021'),
  'an archived workspace without a ceiling has nothing to clear and is not rewritten'
);

-- Instantanés.
select ok(
  exists (
    select 1 from public.user_followed_sale_snapshots
     where id = 'c9360000-3000-4000-8000-000000000001'
       and personal_status is null and bid_ceiling_eur is null and final_price_eur is null
       and result_status = 'adjudicated'
  ),
  'a snapshot whose hearing is 7 months old loses its status, its ceiling and its final price'
);
select ok(
  exists (
    select 1 from public.user_followed_sale_snapshots
     where id = 'c9360000-3000-4000-8000-000000000002'
       and personal_status = 'won' and bid_ceiling_eur = 120000 and final_price_eur = 118000
  ),
  'a recent snapshot is left alone'
);
select ok(
  exists (
    select 1 from public.user_followed_sale_snapshots
     where id = 'c9360000-3000-4000-8000-000000000003'
       and personal_status is null and bid_ceiling_eur is null and final_price_eur is null
  ),
  'a snapshot whose hearing is 1 second before the threshold is cleared'
);
select ok(
  exists (
    select 1 from public.user_followed_sale_snapshots
     where id = 'c9360000-3000-4000-8000-000000000004'
       and personal_status = 'won' and bid_ceiling_eur = 100000 and final_price_eur = 99000
  ),
  'a snapshot whose hearing is 1 second after the threshold is left alone'
);
select is(
  (
    select count(*) from pg_catalog.pg_attribute attribute
    cross join (
      select to_jsonb(snapshot) as row_value from public.user_followed_sale_snapshots snapshot
       where snapshot.id = 'c9360000-3000-4000-8000-000000000001'
    ) cleared
    where attribute.attrelid = 'public.user_followed_sale_snapshots'::regclass
      and attribute.attnum > 0 and not attribute.attisdropped
      and has_column_privilege(
        'authenticated', 'public.user_followed_sale_snapshots', attribute.attname::text, 'UPDATE'
      )
      and coalesce(cleared.row_value -> attribute.attname::text, 'null'::jsonb) <> 'null'::jsonb
  ),
  0::bigint,
  'every snapshot column an account can update is empty after the purge'
);
select ok(
  (
    select count(*) from pg_catalog.pg_attribute attribute
    where attribute.attrelid = 'public.user_followed_sale_snapshots'::regclass
      and attribute.attnum > 0 and not attribute.attisdropped
      and has_column_privilege(
        'authenticated', 'public.user_followed_sale_snapshots', attribute.attname::text, 'UPDATE'
      )
  ) >= 2,
  'the snapshot guard above sees the status and the final price'
);

-- Second passage, et date de référence dans le futur ----------------------------------------------------------
select is(
  public.purge_followed_sale_dossiers(now()),
  '{"followed_sale_dossiers_cleared": 0, "sale_workspace_dossiers_cleared": 0, "followed_sale_snapshot_dossiers_cleared": 0}'::jsonb,
  'a second pass finds nothing left to clear'
);
select is(
  public.purge_followed_sale_dossiers(now() + interval '10 years'),
  '{"followed_sale_dossiers_cleared": 0, "sale_workspace_dossiers_cleared": 0, "followed_sale_snapshot_dossiers_cleared": 0}'::jsonb,
  'a reference date in the future is brought back to now'
);
select ok(
  (select personal_status = 'bidding' from public.user_favorites
    where id = 'c9360000-2000-4000-8000-000000000002')
  and (select personal_status = 'won' from public.user_followed_sale_snapshots
        where id = 'c9360000-3000-4000-8000-000000000002'),
  'a future reference date does not clear recent dossiers'
);
select is(
  public.purge_followed_sale_dossiers(null),
  '{"followed_sale_dossiers_cleared": 0, "sale_workspace_dossiers_cleared": 0, "followed_sale_snapshot_dossiers_cleared": 0}'::jsonb,
  'a null reference date means now'
);

-- Prise de l'instantané à la suppression d'une vente récente : inchangée -------------------------------------------
select count(*) from public.bridge_auction_sales_to_outcome_graph();
select lives_ok(
  $$delete from public.auction_sales where id = 'c9360000-1000-4000-8000-000000000008'$$,
  'yesterday''s sale is removed from the catalogue'
);
select ok(
  exists (
    select 1 from public.user_followed_sale_snapshots
     where user_id = 'c9360000-0000-4000-8000-000000000002'
       and sale_id = 'c9360000-1000-4000-8000-000000000008'
       and personal_status = 'bidding' and bid_ceiling_eur = 210000
  ),
  'its snapshot still carries the status and the ceiling of the dossier'
);
select is(
  public.purge_followed_sale_dossiers(now()),
  '{"followed_sale_dossiers_cleared": 0, "sale_workspace_dossiers_cleared": 0, "followed_sale_snapshot_dossiers_cleared": 0}'::jsonb,
  'the purge leaves the fresh snapshot alone'
);
select ok(
  exists (
    select 1 from public.user_followed_sale_snapshots
     where user_id = 'c9360000-0000-4000-8000-000000000002'
       and sale_id = 'c9360000-1000-4000-8000-000000000008'
       and personal_status = 'bidding' and bid_ceiling_eur = 210000
  ),
  'the fresh snapshot keeps its status and its ceiling'
);

select * from finish();
rollback;

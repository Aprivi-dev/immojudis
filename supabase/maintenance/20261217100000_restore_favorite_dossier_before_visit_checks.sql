-- MAINTENANCE MANUELLE. Ne pas placer ce fichier dans supabase/migrations.
--
-- Valable tant que 20261217100000 est la dernière définition des deux fonctions
-- (app_private.carry_favorite_dossier_to_merged_sale et public.purge_followed_sale_dossiers). Ordre de retour
-- arrière : 20261218, 20261217, 20261215, 20261214 (celui de 20261218 d'abord :
-- supabase/maintenance/20261218100000_drop_favorite_visit_checks_access.sql, dont le déclencheur lit la
-- colonne supprimée ici).
--
-- Retour arrière de la migration 20261217100000_favorite_visit_checks.sql (réponses « Vu » / « Pas pu voir »
-- de « Ma liste pour la visite ») : les réponses enregistrées par les comptes sont PERDUES.
--
-- Ordre :
--   1. app_private.carry_favorite_dossier_to_merged_sale() reprend le corps de 20261214100000, qui ne lit pas
--      visit_checks (sinon la suppression de la colonne laisserait une fonction qui échoue à la prochaine
--      fusion de doublons) ;
--   2. public.purge_followed_sale_dossiers(timestamptz) reprend le corps de 20261215100000, pour la même raison
--      (sinon la tâche data-retention échouerait à chaque passage) ;
--   3. suppression de la colonne, qui emporte sa contrainte et le droit de mise à jour accordé sur elle ;
--   4. rechargement du schéma de PostgREST.
--
-- Prérequis : déployer d'abord un code qui ne lit plus visit_checks. Le code de la migration la lit et l'écrit
-- sans repli (DOSSIER_COLUMNS, src/lib/favorite-dossier.ts) : la colonne supprimée, la lecture et l'écriture de
-- « Mon dossier » échouent.
--
-- Verrous : ACCESS EXCLUSIVE bref sur public.user_favorites (la suppression d'une colonne ne réécrit pas la
-- table) ; lock_timeout (5 s) fait échouer la transaction sans effet si le verrou n'est pas obtenu.
--
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/maintenance/20261217100000_restore_favorite_dossier_before_visit_checks.sql
--
-- Idempotent : rejoué après coup, il ne change rien.

\set ON_ERROR_STOP on

begin;

set local lock_timeout = '5s';

-- 1. Fusion de doublons : corps de 20261214100000 ------------------------------------------------------------
create or replace function app_private.carry_favorite_dossier_to_merged_sale()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_target uuid;
begin
  select merged.id
    into v_target
  from public.auction_sales merged
  where merged.id <> old.id
    and jsonb_typeof(merged.source_urls) = 'array'
    and merged.source_urls ? old.source_url
  order by merged.updated_at desc nulls last, merged.id
  limit 1;

  if v_target is null then
    return old;
  end if;

  update public.user_favorites kept
     set personal_status = coalesce(kept.personal_status, duplicate.personal_status),
         bid_ceiling_eur = coalesce(kept.bid_ceiling_eur, duplicate.bid_ceiling_eur),
         user_surface_m2 = coalesce(kept.user_surface_m2, duplicate.user_surface_m2),
         -- « Rien de coché » : aucune étape à true (un objet tout à false compte comme vide).
         preparation_steps = case
           when not (kept.preparation_steps @? '$.* ? (@ == true)') then duplicate.preparation_steps
           else kept.preparation_steps
         end
    from public.user_favorites duplicate
   where duplicate.sale_id = old.id
     and kept.sale_id = v_target
     and kept.user_id = duplicate.user_id
     and (
       (kept.personal_status is null and duplicate.personal_status is not null)
       or (kept.bid_ceiling_eur is null and duplicate.bid_ceiling_eur is not null)
       or (kept.user_surface_m2 is null and duplicate.user_surface_m2 is not null)
       or (
         not (kept.preparation_steps @? '$.* ? (@ == true)')
         and duplicate.preparation_steps @? '$.* ? (@ == true)'
       )
     );

  return old;
end;
$$;

revoke all on function app_private.carry_favorite_dossier_to_merged_sale()
  from public, anon, authenticated;

comment on function app_private.carry_favorite_dossier_to_merged_sale() is
  'Avant la suppression d''une fiche fusionnée : reporte le statut, le plafond, la surface saisie et les étapes cochées d''un favori en double sur le favori de la fiche conservée, s''il n''en a pas.';

-- 2. Purge 6 mois après l'audience : corps de 20261215100000 --------------------------------------------------
create or replace function public.purge_followed_sale_dossiers(
  p_now timestamptz default statement_timestamp()
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '5s'
as $function$
declare
  -- Tâche hebdomadaire : 7 jours entre passages, 7 de plus pour un passage manqué, 1 jour de jeu.
  weekly_margin constant interval := interval '15 days';
  v_threshold timestamptz;
  v_favorites integer := 0;
  v_workspaces integer := 0;
  v_snapshots integer := 0;
begin
  -- La date de référence ne peut pas être dans le futur : un appel ne peut pas vider les dossiers des ventes à venir.
  p_now := least(coalesce(p_now, pg_catalog.statement_timestamp()), pg_catalog.statement_timestamp());
  v_threshold := p_now - app_private.followed_sale_dossier_retention() + weekly_margin;

  -- Ventes dont l'audience a passé le seuil, écrites une fois pour le favori et l'espace de travail.
  with due_sale as (
    select sale.id
      from public.auction_sales sale
     where sale.sale_date < v_threshold
       and (
         sale.catalogue_expiry_deadline < v_threshold
         -- Date incertaine (reportée, conflit de sources) : seulement une vente terminée.
         or (
           sale.catalogue_expiry_deadline is null
           and sale.status in ('past', 'adjudicated', 'cancelled', 'withdrawn', 'quarantined')
         )
       )
  ),
  cleared_favorite as (
    update public.user_favorites favorite
       set personal_status = null,   -- personal_status_updated_at remise à nul par touch_favorite_dossier
           bid_ceiling_eur = null,   -- bid_ceiling_saved_at remise à nul par touch_favorite_dossier
           user_surface_m2 = null,
           preparation_steps = '{}'::jsonb
     where favorite.sale_id in (select due_sale.id from due_sale)
       and (
         favorite.personal_status is not null
         or favorite.bid_ceiling_eur is not null
         or favorite.user_surface_m2 is not null
         or favorite.preparation_steps <> '{}'::jsonb
       )
    returning 1
  ),
  cleared_workspace as (
    update public.sale_workspaces workspace
       set tracking_status = 'archived',   -- hors des listes actives (not null : pas de statut vide)
           user_max_bid_eur = null
     where workspace.sale_id in (select due_sale.id from due_sale)
       and (workspace.tracking_status <> 'archived' or workspace.user_max_bid_eur is not null)
    returning 1
  )
  select (select count(*) from cleared_favorite), (select count(*) from cleared_workspace)
    into v_favorites, v_workspaces;

  update public.user_followed_sale_snapshots snapshot
     set personal_status = null,   -- final_price_eur remis à nul par clear_final_price_unless_result
         bid_ceiling_eur = null
   where snapshot.sale_date < v_threshold
     and (snapshot.personal_status is not null or snapshot.bid_ceiling_eur is not null);
  get diagnostics v_snapshots = row_count;

  return pg_catalog.jsonb_build_object(
    'followed_sale_dossiers_cleared', v_favorites,
    'sale_workspace_dossiers_cleared', v_workspaces,
    'followed_sale_snapshot_dossiers_cleared', v_snapshots
  );
end;
$function$;

revoke all on function public.purge_followed_sale_dossiers(timestamptz) from public, anon, authenticated;
grant execute on function public.purge_followed_sale_dossiers(timestamptz) to service_role;

comment on function public.purge_followed_sale_dossiers(timestamptz) is
  'Vide « Mon dossier » (statut, plafond, surface saisie, étapes cochées) des favoris dont l''audience (la plus tardive de sale_date et catalogue_expiry_deadline) a plus de 6 mois moins 15 jours, le favori restant, et, pour les mêmes ventes, statut (mis à archived, hors des listes actives) et plafond de l''espace de travail (sale_workspaces) ; une vente à date incertaine (catalogue_expiry_deadline nulle) n''est visée qu''une fois terminée. Remet à nul statut et plafond (et donc prix final) des instantanés dont la sale_date a passé le même seuil. Ventes sans date non visées ; p_now future ramenée à maintenant. Appelée par la tâche data-retention ; réservée au service_role.';


-- 3. Colonne ----------------------------------------------------------------------------------------------------
alter table public.user_favorites drop column if exists visit_checks;

-- 4. Schéma de l'API --------------------------------------------------------------------------------------------
notify pgrst, 'reload schema';

commit;

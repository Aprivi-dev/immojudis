begin;

set local lock_timeout = '5s';

-- 20261215100000 : « Mon dossier » d'une vente suivie vidé 6 mois après l'audience (décision du propriétaire du
-- 12/12/2026).
--
-- POURQUOI. « Mon dossier » (public.user_favorites : statut personnel, enchère plafond enregistrée, surface lue dans
-- les pièces, étapes cochées de « Préparer mon audience » ; 20261028190000, 20261112100000, 20261214100000) n'avait
-- d'autre fin que le retrait du favori, la suppression de la vente ou l'effacement du compte. Le plafond est une
-- donnée financière personnelle : il ne sert plus une fois l'audience passée.
--
-- 1. app_private.followed_sale_dossier_retention() : 6 mois, dans UNE fonction (comme
--    app_private.followed_sale_snapshot_retention).
-- 2. public.purge_followed_sale_dossiers, appelée par la tâche data-retention (src/lib/data-retention-job.ts,
--    hebdomadaire) après public.run_data_retention, qui n'est pas redéfinie :
--      * public.user_favorites : les quatre champs du dossier sont vidés (statut et plafond à nul, leurs dates
--        remises à nul par le déclencheur app_private.touch_favorite_dossier ; surface à nul ; étapes à '{}'). Le
--        favori reste : la vente reste suivie ;
--      * public.user_followed_sale_snapshots : statut personnel et plafond à nul ; le prix final noté par le
--        compte suit (déclencheur app_private.clear_final_price_unless_result : pas de prix sans statut won ou
--        lost). Le reste de l'instantané ne change pas : il est supprimé 6 mois après sa capture par
--        app_private.purge_followed_sale_snapshots (run_data_retention).
--
-- Repère de date. Fin de l'audience d'une vente = la plus tardive de auction_sales.sale_date et de
-- auction_sales.catalogue_expiry_deadline (fermeture d'une vente en ligne, minuit à Paris pour une date sans heure ;
-- nulle pour une vente reportée : sale_date seule compte alors). Une vente reportée dont la date change suit sa
-- nouvelle date. Une vente sans date d'audience n'est pas visée. Instantané : sa sale_date (copiée de la vente à la
-- capture).
--
-- Marge. La tâche passe une fois par semaine : un dossier est vidé au passage qui précède ses 6 mois (seuil : 6 mois
-- moins 8 jours, 7 jours entre deux passages et un jour de jeu). Si un passage échoue, la tâche échoue (alerte de
-- tâche en retard) et le passage suivant rattrape.
--
-- Garde. p_now est ramenée à l'instant de l'appel quand elle est dans le futur : un appel ne peut pas vider les
-- dossiers des ventes à venir.
--
-- ORDRE DE DÉPLOIEMENT : migration d'abord, code ensuite. Le code appelle la fonction à chaque passage et échoue
-- (PGRST202) tant qu'elle n'existe pas.
--
-- Verrous : création de deux fonctions ; aucune table n'est touchée par la migration, et rien n'est vidé ici (le
-- premier vidage a lieu au premier passage de la tâche). À l'exécution, la purge prend des verrous de ligne sur les
-- dossiers qu'elle vide (lock_timeout de 5 s : un dossier modifié au même moment fait échouer le passage, retenté la
-- semaine suivante).
--
-- Retour arrière : retirer l'appel de src/lib/data-retention-job.ts (déployé d'abord), puis
--   drop function public.purge_followed_sale_dossiers(timestamptz);
--   drop function app_private.followed_sale_dossier_retention();
--   notify pgrst, 'reload schema';
-- Les dossiers déjà vidés ne reviennent pas.

-- 1. Durée de conservation ------------------------------------------------------------------------------------------
create or replace function app_private.followed_sale_dossier_retention()
returns interval
language sql
immutable
parallel safe
security invoker
set search_path = ''
as $$
  select interval '6 months';
$$;

revoke all on function app_private.followed_sale_dossier_retention() from public, anon, authenticated;
grant execute on function app_private.followed_sale_dossier_retention() to service_role;

comment on function app_private.followed_sale_dossier_retention() is
  'Durée de conservation de « Mon dossier » d''une vente suivie (user_favorites) et du statut et du plafond d''un instantané (user_followed_sale_snapshots), comptée depuis la fin de l''audience. Lue par public.purge_followed_sale_dossiers.';

-- 2. Purge ----------------------------------------------------------------------------------------------------------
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
  -- Tâche hebdomadaire : un dossier est vidé au passage qui précède ses 6 mois ; 7 jours entre passages + 1 jour de jeu.
  weekly_margin constant interval := interval '8 days';
  v_threshold timestamptz;
  v_favorites integer := 0;
  v_snapshots integer := 0;
begin
  -- La date de référence ne peut pas être dans le futur : un appel ne peut pas vider les dossiers des ventes à venir.
  p_now := least(coalesce(p_now, pg_catalog.statement_timestamp()), pg_catalog.statement_timestamp());
  v_threshold := p_now - app_private.followed_sale_dossier_retention() + weekly_margin;

  update public.user_favorites favorite
     set personal_status = null,   -- personal_status_updated_at remise à nul par touch_favorite_dossier
         bid_ceiling_eur = null,   -- bid_ceiling_saved_at remise à nul par touch_favorite_dossier
         user_surface_m2 = null,
         preparation_steps = '{}'::jsonb
    from public.auction_sales sale
   where sale.id = favorite.sale_id
     and sale.sale_date < v_threshold
     and (sale.catalogue_expiry_deadline is null or sale.catalogue_expiry_deadline < v_threshold)
     and (
       favorite.personal_status is not null
       or favorite.bid_ceiling_eur is not null
       or favorite.user_surface_m2 is not null
       or favorite.preparation_steps <> '{}'::jsonb
     );
  get diagnostics v_favorites = row_count;

  update public.user_followed_sale_snapshots snapshot
     set personal_status = null,   -- final_price_eur remis à nul par clear_final_price_unless_result
         bid_ceiling_eur = null
   where snapshot.sale_date < v_threshold
     and (snapshot.personal_status is not null or snapshot.bid_ceiling_eur is not null);
  get diagnostics v_snapshots = row_count;

  return pg_catalog.jsonb_build_object(
    'followed_sale_dossiers_cleared', v_favorites,
    'followed_sale_snapshot_dossiers_cleared', v_snapshots
  );
end;
$function$;

revoke all on function public.purge_followed_sale_dossiers(timestamptz) from public, anon, authenticated;
grant execute on function public.purge_followed_sale_dossiers(timestamptz) to service_role;

comment on function public.purge_followed_sale_dossiers(timestamptz) is
  'Vide « Mon dossier » (statut, plafond, surface saisie, étapes cochées) des favoris dont l''audience (la plus tardive de sale_date et catalogue_expiry_deadline) a plus de 6 mois moins 8 jours, le favori restant ; remet à nul statut et plafond (et donc prix final) des instantanés au même seuil. Ventes sans date non visées ; p_now future ramenée à maintenant. Appelée par la tâche data-retention ; réservée au service_role.';

notify pgrst, 'reload schema';

commit;

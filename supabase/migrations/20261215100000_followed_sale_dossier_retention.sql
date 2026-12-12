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
--      * public.sale_workspaces (copies de l'offre Analyse, décision du propriétaire du 12/12/2026) : mêmes ventes,
--        même seuil ; enchère plafond (user_max_bid_eur) à nul et statut (tracking_status, not null) mis à
--        'archived'. Pas la valeur par défaut 'watching' : le statut personnel (« Remporté », « Je prépare mon
--        enchère »…) disparaît, mais la ligne d'une vente terminée depuis 6 mois reste hors des listes actives, que
--        le suivi des audiences (src/lib/audience-tracking.ts) et les ventes surveillées (loadWorkspaceWatches de
--        src/lib/sale-change-monitor.ts) filtrent sur tracking_status <> 'archived' ; 'watching' l'y ferait
--        revenir, en tête puisque le déclencheur immojudis_sale_workspaces_updated_at avance updated_at des
--        lignes vidées. Une ligne déjà 'archived' sans plafond n'est pas réécrite. Les autres colonnes de l'espace
--        de travail (notes, liste de contrôle, rendement visé, prochaine action, relecture des pièces) ne sont pas
--        visées ;
--      * public.user_followed_sale_snapshots : statut personnel et plafond à nul ; le prix final noté par le
--        compte suit (déclencheur app_private.clear_final_price_unless_result : pas de prix sans statut won ou
--        lost). Le reste de l'instantané ne change pas : il est supprimé 6 mois après sa capture par
--        app_private.purge_followed_sale_snapshots (run_data_retention).
--   Seules les lignes qui ont quelque chose à vider sont modifiées (et comptées).
--
-- Repère de date. Fin de l'audience d'une vente = la plus tardive de auction_sales.sale_date et de
-- auction_sales.catalogue_expiry_deadline (fermeture d'une vente en ligne, minuit à Paris pour une date sans heure).
-- Une vente dont la date est incertaine (catalogue_expiry_deadline nulle : vente reportée, conflit de sources sur
-- la date) n'est vidée qu'une fois terminée (statut past, adjudicated, cancelled, withdrawn ou quarantined : les
-- statuts terminaux de app_private.sale_catalogue_retention_deadline) ; sale_date seule compte alors. Une vente
-- reportée dont la date change suit sa nouvelle date. Une vente sans date d'audience n'est pas visée.
--
-- Instantané : sa sale_date seule (copiée de la vente à la capture ; catalogue_expiry_deadline n'est pas copiée).
-- Pour une vente en ligne, c'est l'ouverture de la fenêtre : l'instantané est vidé plus tôt que le favori, qui
-- attend la plus tardive des deux dates. C'est acceptable : la durée annoncée est un maximum (« au plus tard 6 mois
-- après l'audience »), un effacement plus tôt la respecte, et il ne touche qu'à une vente déjà retirée du
-- catalogue, dont l'audience était passée à la capture (app_private.snapshot_followed_sale_before_delete : ni
-- vente à venir, ni reportée, annulée, retirée ou en quarantaine). Pour la même raison, aucune condition de statut
-- n'est ajoutée pour les instantanés : la vente n'existe plus, sa date ne peut plus changer.
--
-- Marge. La tâche passe une fois par semaine (scheduled-jobs.test.ts le vérifie) : un dossier est vidé avant ses
-- 6 mois (seuil : 6 mois moins 15 jours ; 7 jours entre deux passages, 7 de plus pour absorber un passage manqué,
-- et un jour de jeu). Si un passage échoue, la tâche échoue (alerte de tâche en retard) et le passage suivant
-- rattrape, encore dans les 6 mois.
--
-- Garde. p_now est ramenée à l'instant de l'appel quand elle est dans le futur : un appel ne peut pas vider les
-- dossiers des ventes à venir.
--
-- ORDRE DE DÉPLOIEMENT : migration d'abord, code ensuite. Le code appelle la fonction à chaque passage et échoue
-- (PGRST202) tant qu'elle n'existe pas.
--
-- Verrous : création de deux fonctions ; aucune table n'est touchée par la migration, et rien n'est vidé ici (le
-- premier vidage a lieu au premier passage de la tâche). À l'exécution, la purge prend des verrous de ligne sur les
-- dossiers et les espaces de travail qu'elle vide (lock_timeout de 5 s : un dossier modifié au même moment fait échouer le passage, retenté la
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
  'Durée de conservation de « Mon dossier » d''une vente suivie (user_favorites), de ses copies dans l''espace de travail (sale_workspaces : statut et plafond) et du statut et du plafond d''un instantané (user_followed_sale_snapshots), comptée depuis la fin de l''audience. Lue par public.purge_followed_sale_dossiers.';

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

notify pgrst, 'reload schema';

commit;

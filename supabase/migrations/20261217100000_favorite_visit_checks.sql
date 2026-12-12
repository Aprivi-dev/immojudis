begin;

set local lock_timeout = '5s';

-- « Ma liste pour la visite », palier 1 (N20, décisions du propriétaire du 12/12/2026).
--
-- Un compte peut répondre « Vu » ou « Pas pu voir » aux lignes de « Ma liste pour la visite » qui portent sur
-- le bien (dix lignes, une seule pour un terrain) et aux deux premières lignes de l'immeuble et des abords, sur
-- une vente qu'il suit (un favori). « Vu » veut dire que la personne a pu regarder le point, rien sur son état.
-- Aucune réponse sur l'occupation, ni sur les démarches d'avant et d'après la visite, ni sur la date ; aucun
-- texte libre ; aucune date par réponse.
--
-- Stockage : une colonne de public.user_favorites, comme les étapes cochées de « Préparer mon audience »
-- (20261214100000). Conséquences voulues :
--   - attachée au suivi de la vente : sans favori, aucune réponse ;
--   - effacée avec le favori et avec le compte (clé étrangère user_favorites.user_id -> auth.users on delete
--     cascade, et effacement explicite de user_favorites par ERASURE_TABLES, src/lib/privacy-requests.ts) ;
--   - exportée avec la ligne du favori (ACCOUNT_EXPORT_RULES.user_favorites, src/lib/privacy-account-export.ts,
--     qui lit select("*")) ;
--   - vidée 6 mois après l'audience avec le reste de « Mon dossier » (public.purge_followed_sale_dossiers,
--     redéfinie plus bas) ;
--   - copiée ni dans l'instantané des ventes passées suivies (user_followed_sale_snapshots), ni dans l'espace
--     de travail (sale_workspaces) ; lue ni par un email, ni par un journal, ni par un rapport, ni par les
--     statistiques, ni par les alertes, ni par un envoi à l'IA.
--
-- Droit d'écrire : l'offre Analyse, ou le déblocage (ou l'achat à l'unité) de cette vente par un compte
-- Découverte (droit workspace.visitChecks de src/lib/plans.ts, contrôlé par le serveur avant toute écriture,
-- src/lib/favorite-dossier.ts). La base, elle, ne contrôle que la forme et le propriétaire de la ligne : comme
-- les autres colonnes du dossier, la colonne est modifiable par le propriétaire de la ligne. Sans le droit, les
-- réponses déjà enregistrées restent lisibles par leur propriétaire et peuvent être effacées ('{}').
--
-- Forme : un objet JSON dont les seules clés possibles sont les douze de VISIT_CHECK_KEYS
-- (src/lib/visit-checks.ts), chacune valant "vu" ou "pas_pu_voir" (VISIT_CHECK_VALUES) ; clé absente : pas de
-- réponse ; '{}' (valeur par défaut) : aucune réponse. Un test (src/lib/visit-checks.test.ts) vérifie que les
-- listes concordent.
--
-- Verrous : la colonne a une valeur par défaut constante, son ajout ne réécrit pas la table ; il prend un
-- verrou ACCESS EXCLUSIVE bref sur user_favorites, gardé jusqu'au commit (lock_timeout : 5 s, sinon rien n'est
-- appliqué). Dans cette seule transaction, ajouter la contrainte « not valid » puis la valider n'allège aucun
-- verrou ; la validation est triviale, chaque ligne existante portant la valeur par défaut '{}'. Aucune donnée
-- n'est modifiée par la migration.
--
-- Sécurité (RLS stricte, inchangée) : les politiques de user_favorites restent celles du propriétaire seul. La
-- mise à jour reste accordée COLONNE PAR COLONNE : visit_checks s'ajoute à personal_status, bid_ceiling_eur,
-- user_surface_m2 et preparation_steps ; ni user_id ni sale_id ne deviennent modifiables.
--
-- Fusion de doublons : les réponses voyagent avec la ligne déplacée et passent sur la ligne conservée quand
-- celle-ci n'en a aucune (redéfinition de app_private.carry_favorite_dossier_to_merged_sale, identique à
-- 20261214100000 aux réponses près).
--
-- Purge : public.purge_followed_sale_dossiers est redéfinie, identique à 20261215100000 à la colonne près, vidée
-- dans le « set » et cherchée dans le « where » (un dossier qui n'a que des réponses est vidé aussi).
--
-- ORDRE DE MISE EN LIGNE : migration d'abord, code ensuite. Le code qui lit et écrit les réponses nomme la
-- colonne dans la liste des colonnes du dossier (DOSSIER_COLUMNS, src/lib/favorite-dossier.ts), sans repli :
-- déployé avant la migration, la lecture et l'écriture de « Mon dossier » échoueraient (42703). La migration,
-- elle, est compatible avec le code en ligne avant elle (une colonne de plus, que ce code ne lit pas ; même
-- signature et même réponse pour la purge).
--
-- Retour arrière : supabase/maintenance/20261217100000_restore_favorite_dossier_before_visit_checks.sql
-- (fonctions de fusion et de purge des migrations précédentes, puis suppression de la colonne, puis
-- rechargement du schéma), après le déploiement d'un code qui ne lit plus la colonne.

-- 1. Colonne ------------------------------------------------------------------------------------------------------
alter table public.user_favorites
  add column if not exists visit_checks jsonb not null default '{}'::jsonb;

comment on column public.user_favorites.visit_checks is
  'Réponses du compte aux lignes de « Ma liste pour la visite » qui portent sur le bien et ses abords, sur cette vente : objet aux seules clés surfaces, humidite, fissures, electricite, plomberie, chauffage, fenetres_portes, toiture_facade, cuisine_sdb, sols_murs, parties_communes, bruit_acces, valant "vu" ou "pas_pu_voir". ''{}'' : aucune réponse. Aucune réponse sur l''occupation, aucun texte libre. Effacé avec le favori et le compte, vidé 6 mois après l''audience.';

alter table public.user_favorites
  drop constraint if exists user_favorites_visit_checks_check;
alter table public.user_favorites
  -- Le « case » fixe l'ordre : les tests de clés et de valeurs ne voient qu'un objet (un « and » ne fixe pas
  -- l'ordre d'évaluation). « strict » : en mode lax, jsonpath déroulerait {"humidite": ["vu"]} et
  -- l'accepterait. Un résultat null (« silent ») compte comme un refus : une contrainte qui rend null laisse
  -- passer la ligne.
  add constraint user_favorites_visit_checks_check check (
    case
      when jsonb_typeof(visit_checks) is distinct from 'object' then false
      else (
          visit_checks - array[
            'surfaces', 'humidite', 'fissures', 'electricite', 'plomberie', 'chauffage',
            'fenetres_portes', 'toiture_facade', 'cuisine_sdb', 'sols_murs', 'parties_communes',
            'bruit_acces'
          ]::text[]
        ) = '{}'::jsonb
        and not coalesce(
          jsonb_path_exists(
            visit_checks,
            'strict $.* ? (@.type() != "string" || !(@ == "vu" || @ == "pas_pu_voir"))',
            '{}'::jsonb,
            true
          ),
          true
        )
    end
  ) not valid;
alter table public.user_favorites
  validate constraint user_favorites_visit_checks_check;

-- 2. Droits -------------------------------------------------------------------------------------------------------
grant update (visit_checks) on table public.user_favorites to authenticated;

-- 3. Fusion de doublons -------------------------------------------------------------------------------------------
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
         end,
         -- « Aucune réponse » : l'objet vide (une clé porte toujours "vu" ou "pas_pu_voir").
         visit_checks = case
           when kept.visit_checks = '{}'::jsonb then duplicate.visit_checks
           else kept.visit_checks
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
       or (kept.visit_checks = '{}'::jsonb and duplicate.visit_checks <> '{}'::jsonb)
     );

  return old;
end;
$$;

revoke all on function app_private.carry_favorite_dossier_to_merged_sale()
  from public, anon, authenticated;

comment on function app_private.carry_favorite_dossier_to_merged_sale() is
  'Avant la suppression d''une fiche fusionnée : reporte le statut, le plafond, la surface saisie, les étapes cochées et les réponses de la liste de visite d''un favori en double sur le favori de la fiche conservée, s''il n''en a pas.';

-- 4. Purge 6 mois après l'audience ----------------------------------------------------------------------------------
-- Corps de 20261215100000, la colonne visit_checks en plus dans le « set » et le « where » de user_favorites.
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
           preparation_steps = '{}'::jsonb,
           visit_checks = '{}'::jsonb
     where favorite.sale_id in (select due_sale.id from due_sale)
       and (
         favorite.personal_status is not null
         or favorite.bid_ceiling_eur is not null
         or favorite.user_surface_m2 is not null
         or favorite.preparation_steps <> '{}'::jsonb
         or favorite.visit_checks <> '{}'::jsonb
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
  'Vide « Mon dossier » (statut, plafond, surface saisie, étapes cochées, réponses de la liste de visite) des favoris dont l''audience (la plus tardive de sale_date et catalogue_expiry_deadline) a plus de 6 mois moins 15 jours, le favori restant, et, pour les mêmes ventes, statut (mis à archived, hors des listes actives) et plafond de l''espace de travail (sale_workspaces) ; une vente à date incertaine (catalogue_expiry_deadline nulle) n''est visée qu''une fois terminée. Remet à nul statut et plafond (et donc prix final) des instantanés dont la sale_date a passé le même seuil. Ventes sans date non visées ; p_now future ramenée à maintenant. Appelée par la tâche data-retention ; réservée au service_role.';

notify pgrst, 'reload schema';

commit;

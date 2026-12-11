begin;

set local lock_timeout = '5s';

-- « Préparer mon audience », palier 2 (N19, validé par le propriétaire le 11/12/2026).
--
-- La liste des étapes de la fiche (étape « Démarches ») laisse un compte cocher, sur une vente qu'il suit
-- (un favori), les étapes qu'il a faites : la visite, les pièces, l'avocat, la garantie pour enchérir.
-- L'enchère plafond, elle, se déduit du plafond déjà enregistré (bid_ceiling_eur) ; l'audience, la
-- surenchère et le paiement ne se cochent pas.
--
-- Stockage : une colonne de public.user_favorites, la ligne du dossier gratuit (20261028190000), comme le
-- statut personnel, le plafond enregistré et la surface saisie (20261112100000). Conséquences voulues :
--   - gratuit, attaché au suivi de la vente : sans favori, aucune case (la limite de favoris du compte
--     gratuit s'applique telle quelle) ;
--   - effacée avec le favori et avec le compte (clé étrangère user_favorites.user_id -> auth.users on delete
--     cascade, et effacement explicite de user_favorites par ERASURE_TABLES, src/lib/privacy-requests.ts) ;
--   - exportée avec la ligne du favori (ACCOUNT_EXPORT_RULES.user_favorites, src/lib/privacy-account-export.ts,
--     qui lit select("*")) ;
--   - lue ni par les statistiques, ni par les alertes, ni par les rappels, ni par le rapport PDF.
--
-- Forme : un objet JSON dont les seules clés possibles sont visite, pieces, avocat et garantie, chacune un
-- booléen ; '{}' (valeur par défaut) : rien de coché. Même liste que PREPARATION_STEP_KEYS
-- (src/lib/favorite-dossier-shared.ts), que reprend le schéma de /api/favorites/dossier.
--
-- Verrous : la colonne a une valeur par défaut constante, son ajout ne réécrit pas la table. La contrainte
-- s'ajoute « not valid » puis se valide : la validation ne lit que user_favorites (quelques lignes par
-- compte), et chaque ligne existante porte la valeur par défaut.
--
-- Sécurité (RLS stricte, inchangée) : les politiques de user_favorites restent celles du propriétaire seul. La
-- mise à jour reste accordée COLONNE PAR COLONNE : preparation_steps s'ajoute à personal_status,
-- bid_ceiling_eur et user_surface_m2 ; ni user_id ni sale_id ne deviennent modifiables.
--
-- Fusion de doublons : comme la surface, les étapes cochées voyagent avec la ligne déplacée, et passent sur la
-- ligne conservée quand celle-ci n'en a aucune (redéfinition de app_private.carry_favorite_dossier_to_merged_sale,
-- identique à 20261112100000 aux étapes près).
--
-- Déploiement : le code applicatif fonctionne avant cette migration (la colonne absente se lit comme « pas de
-- cases », sans erreur : src/lib/favorite-dossier.ts relit le dossier sans elle).
-- Retour arrière : redéfinir app_private.carry_favorite_dossier_to_merged_sale telle que 20261112100000, puis
-- revoke update (preparation_steps) on public.user_favorites from authenticated;
-- alter table public.user_favorites drop column preparation_steps;

-- 1. Colonne ------------------------------------------------------------------------------------------------------
alter table public.user_favorites
  add column if not exists preparation_steps jsonb not null default '{}'::jsonb;

comment on column public.user_favorites.preparation_steps is
  'Étapes de la liste « Préparer mon audience » que le compte a cochées sur cette vente : objet aux seules clés visite, pieces, avocat, garantie (booléens). ''{}'' : rien de coché. Effacé avec le favori et le compte.';

alter table public.user_favorites
  drop constraint if exists user_favorites_preparation_steps_check;
alter table public.user_favorites
  -- « strict » : en mode lax, jsonpath déroulerait {"visite": [true]} et l'accepterait. « silent » : sur une
  -- valeur qui n'est pas un objet, le test rend null au lieu d'une erreur, et le premier terme la refuse déjà.
  add constraint user_favorites_preparation_steps_check check (
    jsonb_typeof(preparation_steps) = 'object'
    and (preparation_steps - array['visite', 'pieces', 'avocat', 'garantie']::text[]) = '{}'::jsonb
    and not jsonb_path_exists(
      preparation_steps, 'strict $.* ? (@.type() != "boolean")', '{}'::jsonb, true
    )
  ) not valid;
alter table public.user_favorites
  validate constraint user_favorites_preparation_steps_check;

-- 2. Droits -------------------------------------------------------------------------------------------------------
grant update (preparation_steps) on table public.user_favorites to authenticated;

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
         preparation_steps = case
           when kept.preparation_steps = '{}'::jsonb then duplicate.preparation_steps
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
       or (kept.preparation_steps = '{}'::jsonb and duplicate.preparation_steps <> '{}'::jsonb)
     );

  return old;
end;
$$;

revoke all on function app_private.carry_favorite_dossier_to_merged_sale()
  from public, anon, authenticated;

comment on function app_private.carry_favorite_dossier_to_merged_sale() is
  'Avant la suppression d''une fiche fusionnée : reporte le statut, le plafond, la surface saisie et les étapes cochées d''un favori en double sur le favori de la fiche conservée, s''il n''en a pas.';

notify pgrst, 'reload schema';

commit;

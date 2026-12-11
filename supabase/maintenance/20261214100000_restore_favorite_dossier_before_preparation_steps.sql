-- MAINTENANCE MANUELLE. Ne pas placer ce fichier dans supabase/migrations.
--
-- Retour arrière de la migration 20261214100000_favorite_preparation_steps.sql (étapes cochées de la liste
-- « Préparer mon audience ») : les cases cochées par les comptes sont PERDUES.
--
-- Ordre :
--   1. app_private.carry_favorite_dossier_to_merged_sale() reprend le corps de 20261112100000, qui ne lit pas
--      preparation_steps (sinon la suppression de la colonne laisserait une fonction qui échoue à la prochaine
--      fusion de doublons) ;
--   2. suppression de la colonne, qui emporte sa contrainte et le droit de mise à jour accordé sur elle ;
--   3. rechargement du schéma de PostgREST.
--
-- Le site peut rester déployé tant que src/lib/favorite-dossier.ts relit le dossier sans la colonne quand elle
-- manque (withPreparationSteps) : la liste n'a alors plus de cases. Une fois ce repli retiré, redéployer
-- d'abord un code qui ne lit plus preparation_steps.
--
-- Verrous : ACCESS EXCLUSIVE bref sur public.user_favorites (la suppression d'une colonne ne réécrit pas la
-- table) ; lock_timeout (5 s) fait échouer la transaction sans effet si le verrou n'est pas obtenu.
--
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/maintenance/20261214100000_restore_favorite_dossier_before_preparation_steps.sql
--
-- Idempotent : rejoué après coup, il ne change rien.

\set ON_ERROR_STOP on

begin;

set local lock_timeout = '5s';

-- 1. Fusion de doublons : corps de 20261112100000 ------------------------------------------------------------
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
         user_surface_m2 = coalesce(kept.user_surface_m2, duplicate.user_surface_m2)
    from public.user_favorites duplicate
   where duplicate.sale_id = old.id
     and kept.sale_id = v_target
     and kept.user_id = duplicate.user_id
     and (
       (kept.personal_status is null and duplicate.personal_status is not null)
       or (kept.bid_ceiling_eur is null and duplicate.bid_ceiling_eur is not null)
       or (kept.user_surface_m2 is null and duplicate.user_surface_m2 is not null)
     );

  return old;
end;
$$;

revoke all on function app_private.carry_favorite_dossier_to_merged_sale()
  from public, anon, authenticated;

comment on function app_private.carry_favorite_dossier_to_merged_sale() is
  'Avant la suppression d''une fiche fusionnée : reporte le statut, le plafond et la surface saisie d''un favori en double sur le favori de la fiche conservée, s''il n''en a pas.';

-- 2. Colonne ----------------------------------------------------------------------------------------------------
alter table public.user_favorites drop column if exists preparation_steps;

-- 3. Schéma de l'API --------------------------------------------------------------------------------------------
notify pgrst, 'reload schema';

commit;

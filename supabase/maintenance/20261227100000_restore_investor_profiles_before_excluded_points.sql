-- MAINTENANCE MANUELLE. Ne pas placer ce fichier dans supabase/migrations.
--
-- Retour arrière de la migration 20261227100000_user_investor_profiles_excluded_points.sql (« Mes points à
-- écarter ») : les points cochés par les comptes sont PERDUS.
--
-- Ordre :
--   1. suppression des profils qui n'ont que des points à écarter (aucune hypothèse) : l'ancienne contrainte
--      de profil vide les refuserait ;
--   2. contrainte user_investor_profiles_not_empty_check de 20261110160100 (quatre hypothèses) ;
--   3. suppression de la colonne, qui emporte sa contrainte et son commentaire ;
--   4. commentaire de la table de 20261110160100, rechargement du schéma de PostgREST.
--
-- Historique : ce script ne touche pas à supabase_migrations.schema_migrations, où la ligne 20261227100000
-- reste. Étape attendue : retirer le fichier de migration de main par un commit de retour (revert). Tant que la
-- ligne reste sans son fichier, le workflow « Apply Supabase Migrations » refuse tout le lot (« Remote migration
-- 20261227100000_… is missing from the local migration directory ») : la ligne est à traiter en même temps.
--
-- Prérequis : déployer d'abord un code qui ne lit plus excluded_points. Le code de la migration la lit et
-- l'écrit sans repli (PROFILE_COLUMNS, src/lib/investor-profile-store.ts) : la colonne supprimée, la lecture et
-- l'écriture du profil échouent.
--
-- Verrous : ACCESS EXCLUSIVE sur public.user_investor_profiles seule, jusqu'à la validation. Bref : la
-- suppression d'une colonne ne réécrit pas la table, la table a une ligne par compte au plus. lock_timeout
-- (5 s) fait échouer la transaction sans effet si le verrou n'est pas obtenu ; elle se relance.
--
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/maintenance/20261227100000_restore_investor_profiles_before_excluded_points.sql
--
-- Idempotent : rejoué après coup, il ne change rien.

\set ON_ERROR_STOP on

begin;

set local lock_timeout = '5s';

lock table public.user_investor_profiles in access exclusive mode;

-- Sans la colonne, une telle ligne ne peut pas exister (ancienne contrainte) : rejoué, rien n'est supprimé.
delete from public.user_investor_profiles
where down_payment_eur is null
  and target_margin_pct is null
  and works_per_m2_eur is null
  and strategy is null;

alter table public.user_investor_profiles
  drop constraint if exists user_investor_profiles_not_empty_check;
alter table public.user_investor_profiles
  add constraint user_investor_profiles_not_empty_check check (
    down_payment_eur is not null
    or target_margin_pct is not null
    or works_per_m2_eur is not null
    or strategy is not null
  );

alter table public.user_investor_profiles drop column if exists excluded_points;

comment on table public.user_investor_profiles is
  'Hypothèses d''investisseur d''un compte (apport, marge cible, travaux au m², stratégie), reprises dans le calcul de l''enchère plafond. Donnée personnelle financière : propriétaire seul (RLS), effacée avec le compte.';

notify pgrst, 'reload schema';

commit;

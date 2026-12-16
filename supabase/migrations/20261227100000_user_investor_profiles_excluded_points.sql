begin;

set local lock_timeout = '5s';

-- « Mes points à écarter », palier 1 : le réglage du compte (décisions du propriétaire du 16/12/2026).
--
-- Avec l'offre Analyse, un compte coche, dans une liste fermée de sept points, ce qu'il ne veut pas dans un
-- bien : bien occupé, bien loué, licitation, aucune visite annoncée, travaux importants ou désordres signalés,
-- servitude, amiante. Aucun texte libre, aucun montant.
--
-- Stockage : une colonne de public.user_investor_profiles (20261110160100), la ligne du compte qui porte déjà
-- son profil d'investisseur. Conséquences voulues :
--   - même table, mêmes droits : aucun droit pour anon ni authenticated, sécurité par ligne « propriétaire
--     seul », lecture et écriture par le rôle de service seulement, chaque requête filtrée sur le compte
--     (src/lib/investor-profile-store.ts) ;
--   - effacée avec le compte (clé étrangère user_id -> auth.users on delete cascade, et effacement explicite
--     par ERASURE_TABLES, src/lib/privacy-requests.ts) et par « Effacer mon profil » (suppression de la ligne) ;
--   - remise à la personne dans la copie de ses données (ACCOUNT_EXPORT_RULES.user_investor_profiles,
--     src/lib/privacy-account-export.ts, qui lit select("*")) ;
--   - lue ni par un email, ni par un journal, ni par un rapport, ni par les statistiques, ni par les alertes,
--     ni par un instantané, ni par un envoi à l'IA (invariant excluded-points-only-in-account-profile de
--     scripts/check-security-invariants.mjs).
--
-- Droit d'écrire : l'offre Analyse, contrôlée par le serveur avant toute écriture d'une liste non vide
-- (src/lib/investor-profile-store.ts). Sans elle, les points déjà enregistrés restent lisibles par leur
-- propriétaire et peuvent être effacés ; ils ne sont pas effacés à la fin de l'accès Analyse.
--
-- Forme : null (aucun point) ou un tableau non vide, à une dimension, des seules clés de EXCLUDED_POINTS
-- (src/lib/excluded-points.ts), chacune une fois au plus. Un test (src/lib/investor-profile.test.ts) vérifie
-- que les listes concordent.
--
-- Profil vide : la contrainte user_investor_profiles_not_empty_check est refaite pour qu'une ligne qui n'a que
-- des points à écarter soit valide. Une ligne sans hypothèse ni point n'a toujours pas d'objet : le serveur la
-- supprime plutôt que de la vider.
--
-- Verrous : la colonne n'a pas de valeur par défaut, son ajout ne réécrit pas la table ; il prend un verrou
-- ACCESS EXCLUSIVE bref sur user_investor_profiles, gardé jusqu'au commit (lock_timeout : 5 s, sinon rien
-- n'est appliqué). Dans cette seule transaction, ajouter les contraintes « not valid » puis les valider
-- n'allège aucun verrou ; les validations sont triviales : la colonne est nulle sur chaque ligne existante, et
-- la nouvelle contrainte de profil vide est plus large que l'ancienne. Aucune donnée n'est modifiée par la
-- migration.
--
-- ORDRE DE MISE EN LIGNE : migration d'abord, code ensuite. Le code lit la colonne dans la liste des colonnes
-- du profil (PROFILE_COLUMNS, src/lib/investor-profile-store.ts), sans repli : déployé avant la migration, la
-- lecture et l'écriture du profil échoueraient (42703). La migration, elle, est compatible avec le code en
-- ligne avant elle (une colonne de plus, que ce code ne lit ni n'écrit).
--
-- Retour arrière : supabase/maintenance/20261227100000_restore_investor_profiles_before_excluded_points.sql,
-- après le déploiement d'un code qui ne lit plus la colonne.

-- 1. Colonne ------------------------------------------------------------------------------------------------------
alter table public.user_investor_profiles
  add column if not exists excluded_points text[];

comment on column public.user_investor_profiles.excluded_points is
  'Points à écarter cochés par le compte (offre Analyse) : tableau non vide des seules clés occupied, rented, judicial_partition, no_visit, major_works_or_defects, easement, asbestos, chacune une fois au plus ; null : aucun point. Aucun texte libre. Effacé avec le profil et avec le compte.';

alter table public.user_investor_profiles
  drop constraint if exists user_investor_profiles_excluded_points_check;
alter table public.user_investor_profiles
  -- Le « case » fixe l'ordre : array_positions refuse un tableau à plusieurs dimensions, qui doit être écarté
  -- avant (un « and » ne fixe pas l'ordre d'évaluation). Un tableau vide n'a pas de dimension
  -- (array_ndims null) : refusé. Une clé nulle n'est contenue dans aucun tableau (<@) : refusée. Aucune
  -- sous-requête n'est permise dans une contrainte : chaque clé est comptée par array_positions.
  add constraint user_investor_profiles_excluded_points_check check (
    case
      when excluded_points is null then true
      when array_ndims(excluded_points) is distinct from 1 then false
      else excluded_points <@ array[
          'occupied', 'rented', 'judicial_partition', 'no_visit', 'major_works_or_defects', 'easement',
          'asbestos'
        ]::text[]
        and cardinality(array_positions(excluded_points, 'occupied')) <= 1
        and cardinality(array_positions(excluded_points, 'rented')) <= 1
        and cardinality(array_positions(excluded_points, 'judicial_partition')) <= 1
        and cardinality(array_positions(excluded_points, 'no_visit')) <= 1
        and cardinality(array_positions(excluded_points, 'major_works_or_defects')) <= 1
        and cardinality(array_positions(excluded_points, 'easement')) <= 1
        and cardinality(array_positions(excluded_points, 'asbestos')) <= 1
    end
  ) not valid;
alter table public.user_investor_profiles
  validate constraint user_investor_profiles_excluded_points_check;

comment on table public.user_investor_profiles is
  'Hypothèses d''investisseur d''un compte (apport, marge cible, travaux au m², stratégie), reprises dans le calcul de l''enchère plafond, et ses points à écarter (offre Analyse). Donnée personnelle, financière pour les hypothèses : propriétaire seul (RLS), effacée avec le compte.';

-- 2. Profil vide --------------------------------------------------------------------------------------------------
alter table public.user_investor_profiles
  drop constraint if exists user_investor_profiles_not_empty_check;
alter table public.user_investor_profiles
  -- Une ligne sans aucune hypothèse ni aucun point n'a pas d'objet : on supprime le profil plutôt que de le
  -- vider.
  add constraint user_investor_profiles_not_empty_check check (
    down_payment_eur is not null
    or target_margin_pct is not null
    or works_per_m2_eur is not null
    or strategy is not null
    or excluded_points is not null
  ) not valid;
alter table public.user_investor_profiles
  validate constraint user_investor_profiles_not_empty_check;

notify pgrst, 'reload schema';

commit;

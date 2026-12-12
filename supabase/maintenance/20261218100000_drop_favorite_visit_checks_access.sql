-- MAINTENANCE MANUELLE. Ne pas placer ce fichier dans supabase/migrations.
--
-- Retour arrière de la migration 20261218100000_favorite_visit_checks_access.sql : supprime le déclencheur qui
-- refuse à un compte connecté sans droit (ni offre Analyse, ni vente débloquée) l'écriture directe de ses
-- réponses de « Ma liste pour la visite », puis sa fonction. Aucune donnée n'est touchée.
--
-- Ordre de retour arrière des migrations de « Mon dossier » : 20261218, 20261217, 20261215, 20261214. Celui-ci
-- passe AVANT supabase/maintenance/20261217100000_restore_favorite_dossier_before_visit_checks.sql : ce
-- déclencheur lit la colonne visit_checks, que ce dernier supprime (sinon chaque écriture d'un favori
-- échouerait).
--
-- Après ce retour arrière, seul le serveur contrôle le droit avant d'écrire (saveFavoriteDossier,
-- src/lib/favorite-dossier.ts) ; le code fonctionne avec et sans le déclencheur.
--
-- Verrous : drop trigger prend un verrou ACCESS EXCLUSIVE bref sur public.user_favorites ; lock_timeout (5 s)
-- fait échouer la transaction sans effet si le verrou n'est pas obtenu.
--
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/maintenance/20261218100000_drop_favorite_visit_checks_access.sql
--
-- Idempotent : rejoué après coup, il ne change rien.

\set ON_ERROR_STOP on

begin;

set local lock_timeout = '5s';

drop trigger if exists enforce_favorite_visit_checks_access on public.user_favorites;
drop function if exists app_private.enforce_favorite_visit_checks_access();

commit;

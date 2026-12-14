-- MAINTENANCE MANUELLE. Ne pas placer ce fichier dans supabase/migrations.
--
-- Retour arrière de la migration 20261225100000_saved_reports_drop_title.sql : recrée la colonne
-- public.saved_property_reports.title VIDE et facultative (text, sans valeur par défaut, sans contrainte, sans
-- index ni commentaire), l'état laissé par 20261220100000.
--
-- NOT NULL ne revient pas : les lignes existantes n'ont plus de titre. Ce script ne restaure AUCUNE donnée :
-- les titres supprimés ne reviennent pas (sauvegarde Supabase seulement).
--
-- Seul cas d'usage : revenir à un déploiement antérieur à la PR 652, dont le code écrit encore title. Le code
-- en ligne depuis n'écrit ni ne lit la colonne : recréée, elle reste nulle tant qu'il est en ligne.
--
-- Retour de secours seulement : 20261225100000 reste notée appliquée, et `npm run check:schema-drift`
-- signalera la colonne recréée comme un écart avec supabase/migrations. Un retour durable passe par une
-- nouvelle migration.
--
-- Verrous : ACCESS EXCLUSIVE sur public.saved_property_reports seule, jusqu'à la validation. Bref : add column
-- sans valeur par défaut ne réécrit pas la table. lock_timeout (2 s) fait échouer la transaction sans effet si
-- le verrou n'est pas obtenu ; elle se relance.
--
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/maintenance/20261225100000_restore_saved_reports_title.sql
--
-- Idempotent : rejoué après coup, il ne change rien.

\set ON_ERROR_STOP on

begin;

set local lock_timeout = '2s';

lock table public.saved_property_reports in access exclusive mode;

alter table public.saved_property_reports add column if not exists title text;

notify pgrst, 'reload schema';

commit;

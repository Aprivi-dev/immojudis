-- MAINTENANCE MANUELLE. Ne pas placer ce fichier dans supabase/migrations.
--
-- Retour arrière de la migration 20261220100000_saved_reports_drop_user_notes.sql : recrée la colonne
-- public.saved_property_reports.user_notes VIDE, telle que 20260706112000 l'avait créée (text, facultative,
-- sans valeur par défaut, sans contrainte, sans index ni commentaire).
--
-- title reste facultative : remettre son NOT NULL ne réparerait rien (le code fonctionne avec title
-- facultative) et ferait échouer chaque enregistrement de rapport dès le code de l'étape 2, qui n'écrit plus
-- le titre.
--
-- Ce script ne restaure AUCUNE donnée : les notes supprimées ne reviennent pas (sauvegarde Supabase
-- seulement). La migration ne supprimait de toute façon que des notes vides : elle refuse s'il en existe une
-- réelle.
--
-- Retour de secours seulement : 20261220100000 reste notée appliquée, et `npm run check:schema-drift`
-- signalera la colonne recréée comme un écart avec supabase/migrations. Un retour durable passe par une
-- nouvelle migration.
--
-- Verrous : ACCESS EXCLUSIVE sur public.saved_property_reports seule, jusqu'à la validation. Bref : add column
-- sans valeur par défaut ne réécrit pas la table. lock_timeout (2 s) fait échouer la transaction sans effet si
-- le verrou n'est pas obtenu ; elle se relance.
--
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/maintenance/20261220100000_restore_saved_reports_user_notes.sql
--
-- Idempotent : rejoué après coup, il ne change rien.

\set ON_ERROR_STOP on

begin;

set local lock_timeout = '2s';

lock table public.saved_property_reports in access exclusive mode;

alter table public.saved_property_reports add column if not exists user_notes text;

notify pgrst, 'reload schema';

commit;

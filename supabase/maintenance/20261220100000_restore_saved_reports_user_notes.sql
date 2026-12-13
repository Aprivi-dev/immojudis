-- MAINTENANCE MANUELLE. Ne pas placer ce fichier dans supabase/migrations.
--
-- Retour arrière de la migration 20261220100000_saved_reports_drop_user_notes.sql :
--   * recrée la colonne public.saved_property_reports.user_notes VIDE, telle que 20260706112000 l'avait créée
--     (text, facultative, sans valeur par défaut, sans contrainte, sans index ni commentaire) ;
--   * remet NOT NULL sur title seulement si aucune ligne n'a de titre nul. Sinon le script le dit
--     (WARNING) et laisse title facultative : remplir les titres manquants est une modification de données,
--     elle ne se fait pas ici.
--
-- Ce script ne restaure AUCUNE donnée : les notes supprimées ne reviennent pas (sauvegarde Supabase
-- seulement). La migration ne supprimait de toute façon que des notes vides : elle refuse s'il en existe une
-- réelle.
--
-- Valable entre l'étape 1 (20261220100000) et l'étape 2 des rapports enregistrés. Il refuse de s'appliquer si
-- title n'existe plus (étape 2 appliquée). Remettre NOT NULL sur title n'est sans risque que tant que le code
-- en ligne écrit encore le titre (defaultReportTitle, src/lib/property-reports.ts) : à partir du code de
-- l'étape 2, qui ne l'écrit plus, chaque nouvel enregistrement de rapport échouerait.
--
-- Retour de secours seulement : 20261220100000 reste notée appliquée, et `npm run check:schema-drift`
-- signalera la colonne recréée comme un écart avec supabase/migrations. Un retour durable passe par une
-- nouvelle migration.
--
-- Verrous : ACCESS EXCLUSIVE sur public.saved_property_reports seule, jusqu'à la validation. Bref : add column
-- sans valeur par défaut ne réécrit pas la table, set not null la parcourt (quelques lignes). lock_timeout
-- (2 s) fait échouer la transaction sans effet si le verrou n'est pas obtenu ; elle se relance.
--
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/maintenance/20261220100000_restore_saved_reports_user_notes.sql
--
-- Idempotent : rejoué après coup, il ne change rien.

\set ON_ERROR_STOP on

begin;

set local lock_timeout = '2s';

lock table public.saved_property_reports in access exclusive mode;

do $restore$
begin
  if not exists (
    select 1
    from pg_catalog.pg_attribute
    where attrelid = 'public.saved_property_reports'::regclass
      and attname = 'title'
      and not attisdropped
  ) then
    raise exception using
      errcode = '55000',
      message = 'public.saved_property_reports.title no longer exists (step 2 applied); this script restores step 1 only.';
  end if;

  alter table public.saved_property_reports add column if not exists user_notes text;

  if exists (select 1 from public.saved_property_reports where title is null) then
    raise warning 'public.saved_property_reports has rows without title: title stays nullable.';
  else
    alter table public.saved_property_reports alter column title set not null;
  end if;
end;
$restore$;

notify pgrst, 'reload schema';

commit;

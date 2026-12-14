begin;

set local lock_timeout = '2s';

-- Rapports enregistrés, étape 2 sur 2 (décisions 52 et 53 du propriétaire) : suppression de la colonne
-- title de public.saved_property_reports, facultative depuis l'étape 1 (20261220100000, appliquée en
-- production).
--
-- Ordre de déploiement. Le code de la PR 652 (étape 2a) est déjà en ligne : il n'écrit plus title (le
-- serveur enregistre un rapport sans titre, src/lib/property-reports.ts) et ne la lit plus (liste
-- SAVED_REPORT_COLUMNS, src/lib/property-report/saved-report.ts ; invariant saved-reports-never-read-whole).
-- La migration peut donc suivre la fusion de cette PR sans risque, avant ou après le déploiement de son code,
-- qui ne change que des types. La copie des données remise à la personne et l'effacement d'un compte lisent
-- la table en entier (select("*")) et suppriment par user_id : ils ne nomment aucune colonne.
-- Après application, un retour à un déploiement antérieur à la PR 652 n'est plus possible : ce code écrit
-- title, et chaque enregistrement de rapport échouerait. Il faudrait d'abord le retour arrière ci-dessous.
--
-- Pas de garde sur le contenu : les titres stockés sont perdus, sur décision du propriétaire (décision 53).
-- Ils n'étaient plus lus depuis #647 ; une ligne jamais réenregistrée depuis peut garder un ancien titre
-- saisi librement.
--
-- 1. La table est verrouillée avant la garde : aucune fonction ne peut s'y attacher entre la lecture du
--    catalogue et la suppression.
-- 2. Garde : refus (rien n'est alors changé : tout est dans la même transaction) si une fonction lit encore
--    la colonne. Une fonction SQL ou plpgsql n'est pas liée à la colonne dans pg_depend : elle casserait à
--    son prochain appel. Le mot title est courant (titre d'une vente, d'une annonce) : la garde ne vise que
--    les fonctions qui lisent la table, pour ne pas refuser à cause d'un autre title. Sont visées
--    (pg_proc.prosrc, tout schéma hors pg_catalog et information_schema) :
--      * une fonction de déclencheur de la table dont le corps nomme title (new.title, old.title) ;
--      * une fonction dont une même instruction (corps découpé aux points-virgules) nomme
--        saved_property_reports et title.
--    Limite : une variable de type ligne de la table déclarée dans une instruction et lue dans une autre
--    (r.title) échappe à la garde. Aucune fonction des migrations ne lit la table de cette façon.
--    Inventaire à la date de 20261224100000 (schéma rejoué) : les fonctions qui nomment la table
--    (app_private.carry_sale_user_data_to_merged_sale, app_private.empty_listing_links,
--    public.increment_property_report_share_view) et la fonction de son déclencheur
--    (app_private.set_user_profiles_updated_at) ne nomment pas title.
-- 3. drop column sans cascade : une vue, une politique, un index, une contrainte ou une condition de
--    déclencheur qui dépendrait de la colonne (tous liés à elle dans pg_depend) fait échouer la migration au
--    lieu d'être emporté. Aucun n'en dépend : colonne créée par 20260706112000 sans contrainte, sans index,
--    sans commentaire ni droit par colonne ; les politiques portent sur user_id, sale_id et report_snapshot.
--
-- Verrous : ACCESS EXCLUSIVE sur public.saved_property_reports seule, jusqu'à la validation (lectures et
-- écritures des rapports attendent). Bref : la garde ne lit que le catalogue, drop column ne réécrit pas la
-- table. lock_timeout (2 s) fait échouer la transaction sans effet si le verrou n'est pas obtenu ; elle se
-- relance.
--
-- Retour arrière : supabase/maintenance/20261225100000_restore_saved_reports_title.sql (recrée title VIDE et
-- facultative ; les titres supprimés ne reviennent pas).
-- Rejouée après coup, la migration ne change rien.

lock table public.saved_property_reports in access exclusive mode;

do $guard$
declare
  readers text;
begin
  select pg_catalog.string_agg(distinct p.oid::regprocedure::text, ', ')
    into readers
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname not in ('pg_catalog', 'information_schema')
    and (
      (
        p.prosrc ~ '\mtitle\M'
        and exists (
          select 1
          from pg_catalog.pg_trigger t
          where t.tgrelid = 'public.saved_property_reports'::regclass
            and t.tgfoid = p.oid
        )
      )
      or exists (
        select 1
        from pg_catalog.regexp_split_to_table(p.prosrc, ';') as statement(body)
        where statement.body ~ '\msaved_property_reports\M'
          and statement.body ~ '\mtitle\M'
      )
    );

  if readers is not null then
    raise exception using
      errcode = '55000',
      message = 'A function still reads public.saved_property_reports.title; review it before dropping the column: '
        || readers;
  end if;
end;
$guard$;

alter table public.saved_property_reports drop column if exists title;

notify pgrst, 'reload schema';

commit;

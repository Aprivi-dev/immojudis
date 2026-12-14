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
-- Pas de garde sur le contenu : les titres stockés sont perdus pour l'application, sur décision du
-- propriétaire (décision 53). Ils n'étaient plus lus depuis #647 ; une ligne jamais réenregistrée depuis peut
-- garder un ancien titre saisi librement. drop column ne réécrit pas la table : les anciens titres restent
-- physiquement dans les lignes, illisibles, jusqu'à la réécriture de chaque ligne (mise à jour, VACUUM FULL),
-- et dans les sauvegardes jusqu'à leur expiration. La migration ne les efface pas (pas de changement de
-- données dans une migration).
--
-- 1. La table est verrouillée avant la garde : aucun objet ne peut s'y attacher entre la lecture du catalogue
--    et la suppression.
-- 2. Garde sur les fonctions : refus si une fonction lit encore la colonne. Une fonction SQL ou plpgsql n'est
--    pas liée à la colonne dans pg_depend : elle casserait à son prochain appel. Le mot title est courant
--    (titre d'une vente, d'une annonce) : la garde ne vise que les fonctions qui lisent la table, pour ne pas
--    refuser à cause d'un autre title. Sont visées (pg_proc.prosrc, tout schéma hors pg_catalog et
--    information_schema, sans tenir compte de la casse) :
--      * une fonction de déclencheur de la table dont le corps nomme title (new.title, old.title) ;
--      * une fonction qui prend en paramètre ou renvoie une ligne de la table et dont le corps nomme title
--        ($1.title, r.title) ;
--      * une fonction dont une même instruction (corps découpé aux points-virgules) nomme
--        saved_property_reports et title.
--    Limite : une variable locale de type ligne de la table, déclarée dans une instruction et lue dans une
--    autre (declare r saved_property_reports; … r.title), échappe à la garde. Aucune fonction des migrations
--    ne lit la table de cette façon.
--    Inventaire à la date de 20261224100000 (schéma rejoué) : les fonctions qui nomment la table
--    (app_private.carry_sale_user_data_to_merged_sale, app_private.empty_listing_links,
--    public.increment_property_report_share_view) et la fonction de son déclencheur
--    (app_private.set_user_profiles_updated_at) ne nomment pas title ; aucune ne prend ni ne renvoie une
--    ligne de la table.
-- 3. Garde sur les tâches planifiées : si pg_cron est installée (cron.job, lue en SQL dynamique, un seul
--    littéral comme l'exigent les invariants : la table peut manquer), refus si une même instruction d'une commande nomme saved_property_reports et title.
--    pg_cron ne montre que les tâches du rôle qui applique la migration (politique cron_job_policy :
--    username = current_user) ; les tâches des migrations sont les siennes. Aucune ne nomme la table.
-- 4. Garde sur pg_depend : refus si un objet quelconque dépend de la colonne. Constaté sur PostgreSQL 16, un
--    drop column sans cascade EMPORTE EN SILENCE les index (simples ou à plusieurs colonnes), les contraintes
--    CHECK et UNIQUE et les statistiques étendues qui portent sur la colonne ; il REFUSE devant une vue, une
--    politique, une colonne générée ou un déclencheur (UPDATE OF title, condition WHEN). Les droits par
--    colonne et le commentaire de la colonne, hors de pg_depend, partent avec elle sans conséquence. La garde
--    fait refuser le premier groupe aussi : un objet emporté doit être une décision, pas un effet de bord.
--    Aucun n'existe : colonne créée par 20260706112000 sans contrainte, sans index, sans commentaire ni droit
--    par colonne ; les politiques portent sur user_id, sale_id et report_snapshot.
-- 5. drop column if exists, sans cascade.
--
-- Verrous : ACCESS EXCLUSIVE sur public.saved_property_reports seule, jusqu'à la validation (lectures et
-- écritures des rapports attendent). Bref : les gardes ne lisent que le catalogue (et cron.job), drop column
-- ne réécrit pas la table. lock_timeout (2 s) fait échouer la transaction sans effet si le verrou n'est pas
-- obtenu ; il faut alors relancer à la main le workflow « Apply Supabase Migrations » (il ne part que sur
-- demande).
--
-- Retour arrière : supabase/maintenance/20261225100000_restore_saved_reports_title.sql (recrée title VIDE et
-- facultative ; les titres supprimés ne reviennent pas).
-- Rejouée après coup, la migration ne change rien.

lock table public.saved_property_reports in access exclusive mode;

do $guard$
declare
  readers text;
  jobs text;
  dependents text;
begin
  select pg_catalog.string_agg(distinct p.oid::regprocedure::text, ', ')
    into readers
  from pg_catalog.pg_proc p
  join pg_catalog.pg_namespace n on n.oid = p.pronamespace
  where n.nspname not in ('pg_catalog', 'information_schema')
    and (
      (
        p.prosrc ~* '\mtitle\M'
        and (
          exists (
            select 1
            from pg_catalog.pg_trigger t
            where t.tgrelid = 'public.saved_property_reports'::regclass
              and t.tgfoid = p.oid
          )
          or p.prorettype = 'public.saved_property_reports'::regtype
          or 'public.saved_property_reports'::regtype
            = any(coalesce(p.proallargtypes, p.proargtypes::oid[]))
        )
      )
      or exists (
        select 1
        from pg_catalog.regexp_split_to_table(p.prosrc, ';') as statement(body)
        where statement.body ~* '\msaved_property_reports\M'
          and statement.body ~* '\mtitle\M'
      )
    );

  if readers is not null then
    raise exception using
      errcode = '55000',
      message = 'A function still reads public.saved_property_reports.title; review it before dropping the column: '
        || readers;
  end if;

  if pg_catalog.to_regclass('cron.job') is not null then
    execute '
      select pg_catalog.string_agg(coalesce(j.jobname, j.jobid::text), '', '')
      from cron.job j
      where exists (
        select 1
        from pg_catalog.regexp_split_to_table(j.command, '';'') as statement(body)
        where statement.body ~* ''\msaved_property_reports\M''
          and statement.body ~* ''\mtitle\M''
      )'
      into jobs;

    if jobs is not null then
      raise exception using
        errcode = '55000',
        message = 'A scheduled job still reads public.saved_property_reports.title; review it before dropping the column: '
          || jobs;
    end if;
  end if;

  select pg_catalog.string_agg(
           distinct pg_catalog.pg_describe_object(d.classid, d.objid, d.objsubid), ', ')
    into dependents
  from pg_catalog.pg_depend d
  join pg_catalog.pg_attribute a
    on a.attrelid = d.refobjid and a.attnum = d.refobjsubid
  where d.refclassid = 'pg_catalog.pg_class'::regclass
    and d.refobjid = 'public.saved_property_reports'::regclass
    and a.attname = 'title'
    and not a.attisdropped;

  if dependents is not null then
    raise exception using
      errcode = '55000',
      message = 'Objects depend on public.saved_property_reports.title; drop or change them before dropping the column: '
        || dependents;
  end if;
end;
$guard$;

alter table public.saved_property_reports drop column if exists title;

notify pgrst, 'reload schema';

commit;

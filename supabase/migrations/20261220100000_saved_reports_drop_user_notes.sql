begin;

set local lock_timeout = '2s';

-- Rapports enregistrés, étape 1 sur 2 (décisions 52 et 53 du propriétaire) : suppression de la colonne
-- user_notes de public.saved_property_reports et fin du NOT NULL de title. L'étape 2, une fois celle-ci en
-- ligne, retire l'écriture du titre puis la colonne title elle-même.
--
-- Le code ne lit plus ces deux colonnes (SAVED_REPORT_COLUMNS, src/lib/property-report/saved-report.ts ;
-- invariant saved-reports-never-read-whole) et n'écrit jamais user_notes. Il écrit encore title
-- (defaultReportTitle, src/lib/property-reports.ts), et le garde dans cette étape : le déploiement du code
-- part dès la fusion dans main, la migration après (workflow « Apply Supabase Migrations ») ; un code qui
-- n'écrirait plus le titre échouerait à chaque enregistrement entre les deux, la colonne étant encore
-- NOT NULL sans valeur par défaut (20260706112000). Compatible dans les deux ordres :
--   * code en ligne actuel, migration appliquée : il écrit le titre dans une colonne devenue facultative,
--     ne nomme jamais user_notes ;
--   * code de cette PR, migration pas encore appliquée : même écriture qu'avant ; la copie des données et
--     l'effacement d'un compte lisent et effacent des lignes entières, avec ou sans user_notes.
--
-- 1. La table est verrouillée avant la garde : aucune note ne peut être écrite entre la lecture et la
--    suppression.
-- 2. Garde : la migration refuse (et n'a alors rien changé : tout est dans la même transaction) s'il existe
--    une note réelle, nullif(btrim(user_notes), '') is not null. Effacer une note est une décision du
--    propriétaire, pas un effet de bord d'une migration (règle 2) ; une note vide ou faite d'espaces n'en
--    est pas une (btrim ne retire que l'espace : une note faite d'une tabulation compte, et fait refuser).
-- 3. Garde : refus si le corps d'une fonction (pg_proc.prosrc, tout schéma hors pg_catalog et
--    information_schema) nomme user_notes. Une fonction SQL ou plpgsql n'est pas liée à la colonne dans
--    pg_depend : supprimer la colonne ne l'empêcherait pas, et elle casserait à son prochain appel.
--    Aucune migration n'en définit (inventaire ci-dessous) ; la garde couvre une définition faite à la
--    main en production.
-- 4. title perd son NOT NULL ; user_notes est supprimée sans cascade : une vue, un index ou une contrainte
--    qui en dépendrait ferait échouer la migration au lieu d'être emporté.
--
-- Inventaire des dépendances dans supabase/migrations (aucune ne nomme user_notes ni title) :
--   * colonnes créées par 20260706112000 : title text not null, user_notes text, sans contrainte CHECK,
--     sans index, sans commentaire, sans droit par colonne ;
--   * contraintes CHECK de la table (20260714162932 : taille des aperçus, expiration du partage ;
--     20260706121000 et 20261010001000 : compteur et empreinte du partage), index (propriétaire et date,
--     vente, partage) : sur d'autres colonnes ;
--   * politiques RLS (20260706112000, 20261121100000) : user_id, sale_id, report_snapshot ;
--   * déclencheur immojudis_saved_property_reports_updated_at (app_private.set_user_profiles_updated_at :
--     updated_at seulement) ;
--   * fonctions : public.increment_property_report_share_view (share_view_count, share_enabled),
--     app_private.carry_sale_user_data_to_merged_sale (20261118100200 : sale_id),
--     app_private.empty_listing_links (nom de table) ; aucune vue, aucune tâche planifiée ;
--   * property_report_exports référence la table par id : non touchée.
--
-- Verrous : ACCESS EXCLUSIVE sur public.saved_property_reports seule, du début de la garde à la validation
-- (lectures et écritures des rapports attendent). Bref : la garde lit une table de quelques lignes,
-- drop not null ne vérifie rien et drop column ne réécrit pas la table (catalogue seulement). Aucun verrou
-- sur auth.users ni sur auction_sales. lock_timeout (2 s) fait échouer la transaction sans effet si le verrou
-- n'est pas obtenu ; elle se relance.
--
-- Retour arrière : supabase/maintenance/20261220100000_restore_saved_reports_user_notes.sql (recrée
-- user_notes VIDE, remet NOT NULL sur title s'il n'y a aucune ligne sans titre).
-- Rejouée après coup, la migration ne change rien.

lock table public.saved_property_reports in access exclusive mode;

do $guard$
begin
  -- Deux if imbriqués : la requête sur user_notes n'est préparée que si la colonne existe (rejeu).
  if exists (
    select 1
    from pg_catalog.pg_attribute
    where attrelid = 'public.saved_property_reports'::regclass
      and attname = 'user_notes'
      and not attisdropped
  ) then
    if exists (
      select 1
      from public.saved_property_reports
      where nullif(pg_catalog.btrim(user_notes), '') is not null
    ) then
      raise exception using
        errcode = '55000',
        message = 'public.saved_property_reports still holds a non-empty user_notes; decide what to do with it before dropping the column.';
    end if;
  end if;

  if exists (
    select 1
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname not in ('pg_catalog', 'information_schema')
      and p.prosrc ~ '\muser_notes\M'
  ) then
    raise exception using
      errcode = '55000',
      message = 'A function body still names user_notes; review it before dropping public.saved_property_reports.user_notes.';
  end if;
end;
$guard$;

alter table public.saved_property_reports
  alter column title drop not null,
  drop column if exists user_notes;

notify pgrst, 'reload schema';

commit;

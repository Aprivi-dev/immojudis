-- REMPLISSAGE MANUEL DE DONNÉES, PAS UNE MIGRATION DE SCHÉMA. Mode d'emploi : supabase/repairs/README.md.
--
-- NON APPLIQUÉ : à relire, puis à lancer par le propriétaire du projet avec psql (13 ou plus), de préférence hors
-- collecte, APRÈS les migrations 20270103200000 (la colonne et son déclencheur) et 20270103200100 (les vues) :
--
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -f supabase/repairs/20270103200200_fill_sale_partial_rights.sql
--       -> COMPTAGE SEULEMENT (défaut) : aucune écriture, la transaction est annulée.
--   psql "$SUPABASE_DB_URL" -v ON_ERROR_STOP=1 -v apply=1 -f supabase/repairs/20270103200200_fill_sale_partial_rights.sql
--       -> APPLICATION, dans une seule transaction.
--
-- Ou depuis GitHub Actions, sur main : .github/workflows/fill-sale-partial-rights.yml (« Fill partial rights of stored
-- sales »). Comptage par défaut ; écriture avec `apply` coché et `confirm_target` égal à production. Son journal est
-- public : ce fichier n'affiche que des nombres, jamais un identifiant ni un texte de vente.
--
-- Ce qu'il fait :
--   1. auction_sales.catalogue_partial_rights des ventes déjà en base, là où elle diffère de la règle
--      (app_private.partial_rights_from_payload) : les seules ventes qui mentionnent une nue-propriété, un usufruit ou
--      une quote-part. Tant qu'il n'a pas tourné, une telle vente garde ses chiffres dans la recherche jusqu'à ce que
--      son raw_payload change : une réécriture identique ne déclenche rien.
--   2. La définition de v_auction_sales_app gardée pour le retour arrière du masquage (20261110120000) reçoit la
--      colonne que la vue a gagnée, sinon app_private.set_catalogue_raw_columns_hidden(false) ne la rétablirait plus.
--      Si elle ne peut pas la recevoir (forme inattendue), rien n'est écrit, ventes comprises.
--
-- Refuse de tourner, comptage compris, tant que v_auction_sales_app n'a pas la colonne partial_rights.
--
-- Verrous : le comptage lit raw_payload de toute la table, sans verrou bloquant. L'application prend ensuite SHARE ROW
-- EXCLUSIVE sur auction_sales, le temps d'écrire ces quelques lignes : le catalogue reste lisible, les écritures
-- attendent. S'il ne l'obtient pas en 5 s (collecte en cours), le fichier échoue sans rien écrire : le relancer. Le
-- verrou d'écriture du catalogue (catalogue_lock.py) n'est pas nécessaire : tout tient dans cette transaction, et la
-- règle est relue sur la ligne verrouillée. Les déclencheurs ordinaires sont suspendus : ni journal, ni relecture IA,
-- ni invalidation, et updated_at ne bouge pas, donc aucune alerte n'est réévaluée. Les pages déjà en cache se
-- renouvellent à leur échéance.
--
-- Idempotent : une seconde application ne trouve plus rien. Pas de sauvegarde : la colonne se recalcule.

\set ON_ERROR_STOP on
\if :{?apply}
\else
  \set apply off
\endif

begin;
set local lock_timeout = '5s';
-- Le comptage lit raw_payload de toute la table : la limite par défaut de la base peut être trop courte.
set local statement_timeout = '5min';

do $guard$
begin
  if not exists (
    select 1 from pg_catalog.pg_attribute
     where attrelid = pg_catalog.to_regclass('public.v_auction_sales_app')
       and attname = 'partial_rights' and not attisdropped
  ) then
    raise exception 'v_auction_sales_app n''a pas la colonne partial_rights : appliquer d''abord la migration 20270103200100.';
  end if;
end;
$guard$;

create temporary table partial_rights_rows on commit drop as
select sale.id
  from public.auction_sales sale
 where sale.catalogue_partial_rights
         is distinct from app_private.partial_rights_from_payload(sale.raw_payload);

create temporary table partial_rights_view_backup on commit drop as
select backup.view_name
  from app_private.catalogue_view_backups backup
 where backup.view_name = 'v_auction_sales_app'
   and backup.definition !~ 'catalogue_partial_rights';

select (select count(*) from partial_rights_rows) as ventes_a_remplir,
       (select count(*) from partial_rights_view_backup) as definitions_a_completer;

\if :apply
  do $fill$
  declare
    v_suspended name[];
  begin
    if exists (select 1 from partial_rights_rows) then
      v_suspended := app_private.suspend_ordinary_sale_triggers();
      -- La règle est relue sur la ligne verrouillée : une écriture arrivée depuis le comptage garde le dernier mot.
      update public.auction_sales sale
         set catalogue_partial_rights = app_private.partial_rights_from_payload(sale.raw_payload)
        from partial_rights_rows planned
       where sale.id = planned.id;
      perform app_private.resume_ordinary_sale_triggers(v_suspended);
    end if;
  end;
  $fill$;

  update app_private.catalogue_view_backups backup
     set definition = regexp_replace(
           backup.definition,
           '\n(\s+FROM (public\.)?auction_sales s\n)',
           E',\n    s.catalogue_partial_rights AS partial_rights\n\\1'
         )
    from partial_rights_view_backup planned
   where backup.view_name = planned.view_name;

  do $check$
  begin
    if exists (
      select 1 from app_private.catalogue_view_backups
       where view_name = 'v_auction_sales_app' and definition !~ 'catalogue_partial_rights'
    ) then
      raise exception 'La définition gardée de v_auction_sales_app n''a pas la forme attendue : rien n''est écrit.';
    end if;
  end;
  $check$;

  -- Échec fermé : rien n'est validé si un déclencheur du registre des pièces n'est plus en mode « always ».
  select app_private.assert_fact_registry_triggers();
  commit;
  \echo Application terminee.
\else
  rollback;
  \echo Comptage seulement : relancer avec -v apply=1 pour appliquer.
\endif

-- Retour arrière : aucun n'est nécessaire. Le site sans cette colonne l'ignore, et la règle la recalcule.

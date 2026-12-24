-- Ventes en ligne sans créneau, lues avant que leur source ne dise si leur date est une ouverture : les garder 30 jours.
--
-- À lancer juste après la migration 20270104130000 et la mise en ligne du collecteur. Sans ce fichier, une de ces ventes est
-- encore supprimée à sa date tant que sa source n'a pas été relue.
--
-- CRITÈRE, le plus prudent : vente à venir, tenue en ligne (ou en salle et en ligne) d'après sa procédure, sans aucun créneau,
-- hors audience confirmée au tribunal. Même critère que la collecte (mark_unknown_end, src/sale_procedure.py).
-- Écartées aussi, parce que leur date est une clôture ou une limite d'offres : les ventes que leur source décrit ainsi
-- (sale_date_kind, operator_closing_date).
-- Sa date peut être une clôture : la vente est alors gardée 30 jours de trop, masquée. Rien n'est supprimé plus tôt.
-- Limite : une vente dont la procédure ne dit pas « en ligne » attend la relecture de sa source.
--
-- Par défaut, le fichier COMPTE et n'écrit rien :
--   psql -X -v ON_ERROR_STOP=1 -f supabase/repairs/20270104130100_mark_unknown_openings.sql
-- Application, après lecture du comptage : la même commande avec -v apply=1
--
-- PLAFOND : au-delà de 60 ventes, il refuse d'écrire ; relire alors le comptage.
--
-- Écrit raw_payload.sale_date_role ; les déclencheurs de rétention recalculent les échéances. La visibilité ne change pas.
-- Idempotent.

\set ON_ERROR_STOP on
\if :{?apply}
\else
  \set apply off
\endif

begin;
set local lock_timeout = '5s';
set local statement_timeout = '5min';

do $guard$
begin
  if pg_catalog.to_regprocedure('app_private.sales_due_for_purge(timestamptz)') is null then
    raise exception 'Appliquer d''abord la migration 20270104130000.';
  end if;
end;
$guard$;

create temporary table unknown_openings on commit drop as
select sale.id, coalesce(sale.source_name, '?') as source_name
  from public.auction_sales sale
 where sale.status in ('active', 'upcoming', 'unknown')
   and sale.sale_date is not null
   and jsonb_typeof(sale.raw_payload) = 'object'
   and not sale.raw_payload ? 'sale_date_role'
   and sale.sale_procedure->>'participation_mode' in ('online', 'hybrid')
   and not (
     coalesce(sale.sale_procedure->>'venue_type', '') = 'tribunal'
     and coalesce(sale.sale_procedure#>>'{verification,status}', '') in ('verified', 'cross_checked')
   )
   and not sale.raw_payload ? 'sale_date_kind'
   and sale.raw_payload#>>'{source_blocks,operator_closing_date}' is null
   and coalesce(sale.sale_procedure->'sale_window', 'null') = 'null'
   and coalesce(sale.sale_procedure->'sale_session', 'null') = 'null'
   and coalesce(sale.raw_payload->'source_sale_schedule', 'null') = 'null';

select source_name, count(*) as ventes_a_marquer
  from unknown_openings
 group by source_name
 order by ventes_a_marquer desc, source_name;

\if :apply
  do $cap$
  declare
    c_max_sales constant integer := 60;
    v_total integer := (select count(*) from unknown_openings);
  begin
    if v_total > c_max_sales then
      raise exception 'Trop de ventes à marquer (%, maximum %) : rien n''est écrit.', v_total, c_max_sales;
    end if;
  end;
  $cap$;
  update public.auction_sales sale
     set raw_payload = sale.raw_payload || '{"sale_date_role": "opening"}'
    from unknown_openings opening
   where sale.id = opening.id
     and sale.status in ('active', 'upcoming', 'unknown');
  select app_private.assert_fact_registry_triggers();
  commit;
  \echo Application terminee.
\else
  rollback;
  \echo Comptage seulement : relancer avec -v apply=1 pour appliquer.
\endif

-- RETOUR ARRIÈRE : retirer la clé sale_date_role des ventes dont la source n'a pas été relue. Elles suivent alors la règle
-- ordinaire, et la purge suivante supprime celles dont la date est passée.

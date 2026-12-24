-- Comptage, en lecture seule, des ventes masquées sans date exploitable : à lire avant une migration à part,
-- qui les fera supprimer 30 jours après la dernière fois où leur source les affichait.
--
--   psql -X -v ON_ERROR_STOP=1 -f supabase/repairs/20270104160100_count_undated_sales_no_longer_shown.sql
--
-- a_supprimer : supprimées dès que cette migration sera appliquée. absentes_depuis_moins_de_30_jours : elles le seront ensuite, si
-- aucune source ne les affiche de nouveau. gardees_sans_preuve_d_absence : encore affichées par une source, ou d'une source sans
-- inventaire complet (désactivée, ou jamais lue en entier) ; elles ne sont pas supprimées.
-- Ce fichier n'écrit rien : la transaction est en lecture seule.

\set ON_ERROR_STOP on
begin read only;
set local statement_timeout = '5min';

do $guard$
begin
  if pg_catalog.to_regprocedure('app_private.undated_sales_without_deadline(timestamptz)') is null then
    raise exception 'Appliquer d''abord la migration 20270104160000.';
  end if;
end;
$guard$;

with undated as (
  select coalesce(sale.source_name, '?') as source_name, sale.sale_date, hidden.due, hidden.last_shown_at,
         exists (select 1 from public.user_favorites favorite where favorite.sale_id = sale.id) as followed,
         exists (
           select 1 from app_private.auction_sale_source_presence source
            where source.sale_id = sale.id and source.state = 'absent' and source.absent_inventories >= 2
         ) and not exists (
           select 1 from app_private.auction_sale_source_presence source
            where source.sale_id = sale.id
              and (source.state is distinct from 'absent' or source.absent_inventories < 2)
         ) as absent
    from app_private.undated_sales_without_deadline(now()) hidden
    join public.auction_sales sale on sale.id = hidden.sale_id
)
select case when grouping(source_name) = 1 then 'TOTAL' else source_name end as source,
       count(*) filter (where due) as a_supprimer,
       count(*) filter (where due and followed) as dont_avec_favori,
       count(*) filter (where due and sale_date is not null) as dont_date_ou_creneau_illisible,
       count(*) filter (where not due and absent) as absentes_depuis_moins_de_30_jours,
       count(*) filter (where not due and not absent) as gardees_sans_preuve_d_absence,
       min(last_shown_at) filter (where due)::date as plus_ancienne_a_supprimer
  from undated
 group by rollup (source_name)
 order by grouping(source_name) desc, a_supprimer desc, source;

rollback;
\echo Comptage seulement : rien n’est ecrit.

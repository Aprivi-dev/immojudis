-- Comptage, en lecture seule, des ventes masquées sans date exploitable : à lire avant une migration à part,
-- qui les fera supprimer 30 jours après la dernière fois où leur source les affichait.
--
--   psql -X -v ON_ERROR_STOP=1 -f supabase/repairs/20270104160100_count_undated_sales_no_longer_shown.sql
--
-- Une ligne pour le total, une par source, une par statut. a_supprimer : supprimées dès que cette migration sera appliquée ; les
-- colonnes « dont_ » en sont une part. Les autres sont gardées, chacune comptée une fois, par le premier contrôle qui la retient :
--   absentes_depuis_moins_de_30_jours    elles seront supprimées ensuite, si aucune source ne les affiche de nouveau ;
--   gardees_sans_preuve_d_absence        encore affichées par une source, ou d'une source sans inventaire complet (désactivée,
--                                        ou jamais lue en entier) ;
--   gardees_sans_inventaire_a_30_jours   une source n'a plus été lue en entier 30 jours après le début de l'absence ;
--   gardees_source_inconnue              une lecture ou une adresse n'est rattachée à aucune source connue de la vente ;
--   gardees_date_a_venir                 une date à venir est écrite quelque part (reportée : de moins de 180 jours).
-- dont_pont_en_conflit : l'archive statistique refuserait la vente, et la purge s'arrêterait sur elle. À régler avant.
-- dont_debloquees réunit déblocages gratuits et achats, sans les distinguer : le journal du workflow est public.
-- Ce fichier n'écrit rien : la transaction est en lecture seule.

\set ON_ERROR_STOP on
begin read only;
set local statement_timeout = '5min';

do $guard$
begin
  if pg_catalog.to_regprocedure('app_private.text_states_day_from(text,timestamptz)') is null then
    raise exception 'Appliquer d''abord la migration 20270104170000.';
  end if;
end;
$guard$;

with undated as (
  select coalesce(sale.source_name, '?') as source_name, coalesce(sale.status, '?') as status, sale.sale_date,
         hidden.due, hidden.kept_by, hidden.last_shown_at,
         exists (select 1 from public.user_favorites favorite where favorite.sale_id = sale.id) as followed,
         exists (
           select 1 from public.user_sale_unlocks unlocked
            where unlocked.sale_id = sale.id and unlocked.unlocked_at > now() - interval '24 months'
         ) as unlocked,
         exists (select 1 from public.saved_property_reports report where report.sale_id = sale.id) as reported,
         exists (select 1 from public.lawyer_referral_requests request where request.sale_id = sale.id) as referred,
         exists (select 1 from public.information_agent_missions mission where mission.sale_id = sale.id)
           or exists (select 1 from public.information_agent_cases dossier where dossier.sale_id = sale.id) as asked,
         -- Les refus de bridge_auction_sales_to_outcome_graph_batch.
         exists (
           select 1 from public.auction_sale_outcome_bridges bridge
            where (bridge.auction_sale_id = sale.id
                   or bridge.source_key = app_private.auction_sale_catalogue_source_key(sale.source_url))
              and (bridge.auction_sale_id <> sale.id
                   or bridge.source_name_snapshot <> sale.source_name
                   or bridge.source_url_snapshot <> sale.source_url)
         ) as bridge_conflict
    from app_private.undated_sales_without_deadline(now()) hidden
    join public.auction_sales sale on sale.id = hidden.sale_id
)
select case when grouping(source_name) = 0 then source_name when grouping(status) = 0 then 'statut ' || status else 'TOTAL' end as ventes,
       count(*) filter (where due) as a_supprimer,
       count(*) filter (where due and followed) as dont_avec_favori,
       count(*) filter (where due and sale_date is not null) as dont_date_ou_creneau_illisible,
       count(*) filter (where kept_by = 'shown_recently') as absentes_depuis_moins_de_30_jours,
       count(*) filter (where kept_by = 'absence_not_proven') as gardees_sans_preuve_d_absence,
       count(*) filter (where due and unlocked) as dont_debloquees,
       count(*) filter (where due and reported) as dont_avec_rapport,
       count(*) filter (where due and referred) as dont_avec_dossier_avocat,
       count(*) filter (where due and asked) as dont_avec_mission_agent,
       count(*) filter (where due and bridge_conflict) as dont_pont_en_conflit,
       count(*) filter (where kept_by = 'not_inventoried_since') as gardees_sans_inventaire_a_30_jours,
       count(*) filter (where kept_by = 'source_unknown') as gardees_source_inconnue,
       count(*) filter (where kept_by = 'date_to_come') as gardees_date_a_venir,
       min(last_shown_at) filter (where due)::date as plus_ancienne_a_supprimer
  from undated
 group by grouping sets ((), (source_name), (status))
 order by grouping(source_name) + grouping(status) desc, grouping(source_name), a_supprimer desc, ventes;

rollback;
\echo Comptage seulement : rien n’est ecrit.

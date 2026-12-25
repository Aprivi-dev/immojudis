-- Comptage, en lecture seule, des ventes masquées sans date exploitable : à lire avant d'appliquer la migration
-- 20270104190000, qui les fait supprimer 30 jours après la dernière fois où leur source les affichait, ou 180 jours après la
-- dernière lecture de leur annonce si un contrôle les retient sans date à venir.
--
--   psql -X -v ON_ERROR_STOP=1 -f supabase/repairs/20270104160100_count_undated_sales_no_longer_shown.sql
--
-- PREMIER TABLEAU, la durée de 180 jours : les ventes que la règle des 30 jours garde, au total, par contrôle qui les retient et
-- par source.
--   a_supprimer_apres_180_jours          supprimées dès que cette migration est appliquée, en plus de a_supprimer (second tableau) ;
--   plus_ancienne_derniere_lecture       parmi toutes les ventes de la ligne, y compris celles que les 180 jours suppriment ;
--   colonnes « dont_ »                   une part de a_supprimer_apres_180_jours, avec le sens du second tableau, sur la ligne du
--                                        total seulement : le journal du workflow est public.
-- La lecture et les dates sont celles de la migration (src/lib/undated-sales-count.test.ts et le test pgTAP 973 le vérifient).
-- Lu après elle, ce tableau n'a plus rien à supprimer : ces ventes sont passées dans a_supprimer.
--
-- SECOND TABLEAU, la règle des 30 jours : une ligne pour le total, une par source, une par statut.
-- a_supprimer : supprimées dès que cette migration est appliquée ; les
-- colonnes « dont_ » en sont une part. Les autres sont retenues, chacune comptée une fois, par le premier contrôle qui la retient :
--   absentes_depuis_moins_de_30_jours    elles seront supprimées ensuite, si aucune source ne les affiche de nouveau ;
--   gardees_sans_preuve_d_absence        encore affichées par une source, ou d'une source sans inventaire complet (désactivée,
--                                        ou jamais lue en entier) ;
--   gardees_sans_inventaire_a_30_jours   une source n'a plus été lue en entier 30 jours après le début de l'absence ;
--   gardees_source_inconnue              une lecture ou une adresse n'est rattachée à aucune source connue de la vente ;
--   gardees_date_a_venir                 une date à venir est écrite quelque part (reportée : de moins de 180 jours).
-- dont_pont_en_conflit : l'archive statistique refuserait la vente, et la purge la garderait. À régler avant.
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

with kept as (
  select hidden.id, hidden.source_name, hidden.due, hidden.kept_by, hidden.last_read_at,
         coalesce(hidden.last_read_at <= now() - interval '4320 hours', false) and not exists (
         select 1
           from (
             select stated.value #>> '{}' as text, hidden.dates_from as from_day
               from jsonb_path_query(
                      jsonb_build_array(hidden.sale_procedure, hidden.raw_payload, hidden.observations),
                      'strict $.** ? (exists (@.sale_date) || exists (@.opens_at) || exists (@.closes_at)
                        || exists (@.withdrawn_closing) || @.field == "sale_date")'
                    ) as dated(entry)
              cross join lateral (values
                (dated.entry->'sale_date'), (dated.entry->'opens_at'), (dated.entry->'closes_at'), (dated.entry->'withdrawn_closing'),
                -- Désaccord entre sources (source_conflicts).
                (case when dated.entry->>'field' = 'sale_date' then dated.entry->'selected' end),
                (case when dated.entry->>'field' = 'sale_date' then dated.entry->'alternative' end),
                -- Date lue dans une pièce (pdf_fact_provenance), date acceptée (information_agent_verified_facts).
                (dated.entry #> '{sale_date,value}'), (dated.entry #> '{sale_date,value,value}')
              ) as stated(value)
              where jsonb_typeof(stated.value) = 'string'
             union all
             select publication.new_values->>'sale_date', hidden.dates_from
               from public.information_agent_fact_publications publication
              where publication.sale_id = hidden.id and publication.fact_key = 'sale_date'
             union all
             select candidate.proposed_value->>'value', hidden.dates_from
               from public.information_agent_fact_candidates candidate
              where candidate.sale_id = hidden.id and candidate.fact_key = 'sale_date' and candidate.status <> 'rejected'
             union all
             select hidden.raw_payload->>'kept_until', now()
           ) as given
          where app_private.text_states_day_from(given.text, given.from_day)
       ) as past_limit
    from (
      select sale.id, sale.source_name, sale.sale_procedure, sale.raw_payload, sale.observations, listed.due, listed.kept_by,
             greatest(coalesce(sale.last_seen_at, sale.updated_at), presence.present_at, collected.last_at) as last_read_at,
             now() - case when announced.postponed then app_private.postponed_margin() else interval '0' end as dates_from
        from app_private.undated_sales_without_deadline(now()) listed
        join public.auction_sales sale on sale.id = listed.sale_id
       cross join lateral (
         select coalesce(sale.status, '') = 'postponed'
                  or lower(coalesce(sale.raw_payload->>'status', '')) ~ '(postponed|reported|report[eé]e?)' as postponed
       ) as announced
       cross join lateral (
         select max(source.checked_at) filter (where source.state = 'present') as present_at
           from app_private.auction_sale_source_presence source
          where source.sale_id = sale.id
       ) as presence
       cross join lateral (
         select max(item.discovered_at) as last_at
           from (
             -- Tous les noms de source présents dans les lectures, lus une fois par un saut de nom en nom dans l'index.
             with recursive reader(name) as (
               select min(first.source_name) from public.auction_collection_items first
               union all
               select (select min(next.source_name) from public.auction_collection_items next where next.source_name > reader.name)
                 from reader where reader.name is not null
             )
             select reader.name from reader where reader.name is not null
           ) as known
          cross join (
             select sale.source_url as url
             union
             select listed.url from jsonb_array_elements_text(
               case when jsonb_typeof(sale.source_urls) = 'array' then sale.source_urls else '[]'::jsonb end
             ) as listed(url)
             union
             select reading.entry->>'source_url' from jsonb_array_elements(
               case when jsonb_typeof(sale.observations) = 'array' then sale.observations else '[]'::jsonb end
             ) as reading(entry)
          ) as page
          cross join lateral (
            select latest.discovered_at
              from public.auction_collection_items latest
             where latest.source_name = known.name and latest.source_url = page.url
             order by latest.discovered_at desc
             limit 1
          ) as item
       ) as collected
    ) as hidden
), traced as (
  select kept.*,
         exists (select 1 from public.user_favorites favorite where favorite.sale_id = sale.id) as followed,
         exists (
           select 1 from public.user_sale_unlocks unlocked
            where unlocked.sale_id = sale.id and unlocked.unlocked_at > now() - interval '24 months'
         ) as unlocked,
         exists (select 1 from public.saved_property_reports report where report.sale_id = sale.id) as reported,
         exists (select 1 from public.lawyer_referral_requests request where request.sale_id = sale.id) as referred,
         -- Les refus de bridge_auction_sales_to_outcome_graph_batch.
         exists (
           select 1 from public.auction_sale_outcome_bridges bridge
            where (bridge.auction_sale_id = sale.id
                   or bridge.source_key = app_private.auction_sale_catalogue_source_key(sale.source_url))
              and (bridge.auction_sale_id <> sale.id
                   or bridge.source_name_snapshot <> sale.source_name
                   or bridge.source_url_snapshot <> sale.source_url)
         ) as bridge_conflict
    from kept
    join public.auction_sales sale on sale.id = kept.id
)
select case when grouping(source_name) = 0 then source_name when grouping(kept_by) = 0 then 'controle ' || kept_by else 'TOTAL' end as ventes_gardees,
       count(*) as gardees_par_un_controle,
       count(*) filter (where past_limit) as a_supprimer_apres_180_jours,
       min(last_read_at)::date as plus_ancienne_derniere_lecture,
       case when grouping(source_name, kept_by) = 3 then count(*) filter (where past_limit and followed) end as dont_avec_favori,
       case when grouping(source_name, kept_by) = 3 then count(*) filter (where past_limit and unlocked) end as dont_debloquees,
       case when grouping(source_name, kept_by) = 3 then count(*) filter (where past_limit and reported) end as dont_avec_rapport,
       case when grouping(source_name, kept_by) = 3 then count(*) filter (where past_limit and referred) end as dont_avec_dossier_avocat,
       case when grouping(source_name, kept_by) = 3 then count(*) filter (where past_limit and bridge_conflict) end as dont_pont_en_conflit
  from traced
 where not due
 group by grouping sets ((), (source_name), (kept_by))
 order by grouping(source_name) + grouping(kept_by) desc, grouping(source_name), gardees_par_un_controle desc, ventes_gardees;

with undated as (
  select coalesce(sale.source_name, '?') as source_name, coalesce(sale.status, '?') as status, sale.sale_date,
         hidden.due, hidden.kept_by, hidden.last_shown_at,
         exists (select 1 from public.information_agent_missions mission where mission.sale_id = sale.id)
           or exists (select 1 from public.information_agent_cases dossier where dossier.sale_id = sale.id) as asked,
         exists (select 1 from public.user_favorites favorite where favorite.sale_id = sale.id) as followed,
         exists (
           select 1 from public.user_sale_unlocks unlocked
            where unlocked.sale_id = sale.id and unlocked.unlocked_at > now() - interval '24 months'
         ) as unlocked,
         exists (select 1 from public.saved_property_reports report where report.sale_id = sale.id) as reported,
         exists (select 1 from public.lawyer_referral_requests request where request.sale_id = sale.id) as referred,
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

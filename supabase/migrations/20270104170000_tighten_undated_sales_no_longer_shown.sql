begin;

set local lock_timeout = '5s';

-- La liste des ventes masquées sans date exploitable (20270104160000), resserrée. Rien n'est supprimé : aucune tâche ne lit
-- cette fonction, seul le comptage (supabase/repairs/20270104160100_count_undated_sales_no_longer_shown.sql) la lit.
--
-- POURQUOI. Une suppression ne se rattrape pas : une vente dans le doute est gardée. Pour être « due », elle doit maintenant
-- passer tous ces contrôles (kept_by dit lequel l'a retenue, le premier dans cet ordre) :
--   absence_not_proven      sa source d'origine est comptée comme les autres : inventoriée, et sans elle deux fois de suite ;
--   shown_recently          comme avant : pas encore 30 jours depuis son dernier affichage ;
--   not_inventoried_since   chaque source a encore été inventoriée en entier 30 jours après le début de l'absence. Sinon deux
--                           inventaires tronqués, suivis d'une panne, passeraient pour une disparition ;
--   source_unknown          une lecture sans nom de source, ou une adresse d'un site qui n'est celui d'aucune source connue de
--                           la vente, ne prouve rien ;
--   date_to_come            une date du jour ou à venir est écrite quelque part : vente, lectures des sources, désaccords,
--                           pièces, réponse reçue par l'agent d'information (même en attente de relecture).
--
-- LA DATE. Un texte qui commence par une date ISO vaut ce jour. Un autre texte (« 04/01/2027 ») retient la vente jusqu'à la fin
-- de l'année à quatre chiffres qu'il cite : jamais sans limite. Pour une vente reportée, une date lue est l'ancienne audience :
-- elle la garde 180 jours de plus. L'échéance calculée par la collecte (kept_until) compte déjà cette marge, et vaut ici
-- quel que soit le statut. Une vente reportée dont la date est enregistrée n'est jamais dans la liste (sales_due_for_purge).
--
-- Verrous : fonctions seulement, aucune table touchée. La fonction est recréée, car elle rend une colonne de plus.
-- RETOUR ARRIÈRE : drop function app_private.undated_sales_without_deadline(timestamptz), puis rejouer 20270104160000, puis
--   drop function app_private.text_states_day_from(text, timestamptz) et app_private.postponed_margin().

-- Garde de départ : la fonction porte le corps de 20270104160000, ou celui de cette migration (rejeu).
do $guard$
declare
  found_md5 text;
begin
  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid = to_regprocedure('app_private.undated_sales_without_deadline(timestamptz)');
  if found_md5 is null or found_md5 not in ('8f63bde3cae087008552c3d0f8e21948', 'e144429656460191e86c3e6788dcb97f') then
    raise exception using
      errcode = '55000',
      message = format('Unexpected body for app_private.undated_sales_without_deadline(timestamptz) (md5 %s).', found_md5);
  end if;
end;
$guard$;

-- En heures, comme unknown_end_margin. Même valeur dans sales_due_for_purge, et en Python : POSTPONED_MARGIN dans
-- services/data-pipeline/src/sale_schedule.py.
create or replace function app_private.postponed_margin()
returns interval language sql immutable security invoker set search_path = '' as $$
  select interval '4320 hours';
$$;
revoke all on function app_private.postponed_margin() from public, anon, authenticated;
grant execute on function app_private.postponed_margin() to service_role;
comment on function app_private.postponed_margin() is
  'Garde d''une vente reportée sans nouvelle date, comptée depuis l''ancienne : 180 jours.';

create or replace function app_private.text_states_day_from(p_text text, p_from timestamptz)
returns boolean language sql stable security invoker set search_path = '' as $$
  select case
    when p_text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'
      then left(p_text, 10) >= to_char(p_from at time zone 'UTC', 'YYYY-MM-DD')
    else exists (
      select 1
        from regexp_matches(p_text, '(?<![0-9])(20[0-9]{2})(?![0-9])', 'g') as cited(year)
       where cited.year[1] >= to_char(p_from at time zone 'UTC', 'YYYY')
    )
  end;
$$;
revoke all on function app_private.text_states_day_from(text, timestamptz) from public, anon, authenticated;
grant execute on function app_private.text_states_day_from(text, timestamptz) to service_role;
comment on function app_private.text_states_day_from(text, timestamptz) is
  'Vrai si le texte donne ce jour (UTC) ou un jour plus tardif : date ISO en tête, sinon une année à quatre chiffres au moins égale.';

drop function app_private.undated_sales_without_deadline(timestamptz);
create function app_private.undated_sales_without_deadline(p_now timestamptz)
returns table (sale_id uuid, last_shown_at timestamptz, due boolean, kept_by text)
language sql stable security invoker set search_path = '' as $$
  select hidden.id, hidden.last_shown_at, verdict.kept_by is null, verdict.kept_by
    from (
      select sale.id, sale.source_name, sale.source_url, sale.source_urls, sale.observations, sale.sale_procedure, sale.raw_payload,
             presence.gone, presence.inventoried_since,
             -- Le premier inventaire complet sans la vente, ou une lecture plus récente, même partielle.
             greatest(presence.absent_since, sale.last_seen_at, collected.last_at) as last_shown_at,
             p_now - case when announced.postponed then app_private.postponed_margin() else interval '0' end as dates_from,
             case when jsonb_typeof(sale.observations) = 'array' then sale.observations else '[]'::jsonb end as readings,
             case when jsonb_typeof(sale.source_urls) = 'array' then sale.source_urls else '[]'::jsonb end as pages
        from public.auction_sales sale
       cross join lateral (
         select coalesce(sale.status, '') = 'postponed'
                  or lower(coalesce(sale.raw_payload->>'status', '')) ~ '(postponed|reported|report[eé]e?)' as postponed
       ) as announced
       cross join lateral (
         select max(source.absent_since) as absent_since,
                coalesce(bool_and(coalesce(
                  source.state = 'absent' and source.absent_inventories >= 2 and source.absent_since is not null, false
                )), false) as gone,
                bool_and(coalesce(
                  source.checked_at >= source.absent_since + app_private.unknown_end_margin(), false
                )) as inventoried_since
           from app_private.auction_sale_source_presence source
          where source.sale_id = sale.id
       ) as presence
       cross join lateral (
         select max(item.discovered_at) as last_at
           from app_private.auction_sale_source_presence source
          cross join lateral jsonb_array_elements_text(
            case when jsonb_typeof(sale.source_urls) = 'array' then sale.source_urls else '[]'::jsonb end
              || jsonb_build_array(sale.source_url)
          ) as page(url)
           join public.auction_collection_items item
             on item.source_name = source.source_name and item.source_url = page.url
          where source.sale_id = sale.id
            and item.discovered_at > p_now - app_private.unknown_end_margin()
       ) as collected
       where sale.retention_deadline_materialized
         and sale.retention_deadline is null
         and sale.catalogue_expiry_materialized
         and sale.catalogue_expiry_deadline is null
         and (sale.sale_date is null or sale.sale_date <= p_now)
         -- Reportée avec une ancienne date : 180 jours après celle-ci (sales_due_for_purge).
         and (sale.sale_date is null or not announced.postponed)
         and not app_private.auction_sale_is_publicly_visible(sale.id)
    ) as hidden
   cross join lateral (
     select case
       when not hidden.gone or exists (
         select 1
           from jsonb_array_elements(hidden.readings || jsonb_build_object('source_name', hidden.source_name)) as reading(entry)
          where reading.entry->>'source_name' is not null
            and not exists (
              select 1 from app_private.auction_sale_source_presence known
               where known.sale_id = hidden.id and known.source_name = reading.entry->>'source_name'
            )
       ) then 'absence_not_proven'
       when hidden.last_shown_at > p_now - app_private.unknown_end_margin() then 'shown_recently'
       when not hidden.inventoried_since then 'not_inventoried_since'
       when coalesce(jsonb_typeof(hidden.observations), 'null') not in ('array', 'null')
         or coalesce(jsonb_typeof(hidden.source_urls), 'null') not in ('array', 'null')
         or exists (
           select 1 from jsonb_array_elements(hidden.readings) as reading(entry)
            where nullif(btrim(reading.entry->>'source_name'), '') is null
         )
         or exists (
           select 1
             from (
               select hidden.source_url as url, true as known
               union all
               select reading.entry->>'source_url', true from jsonb_array_elements(hidden.readings) as reading(entry)
               union all
               select page.url, false from jsonb_array_elements_text(hidden.pages) as page(url)
             ) as address
            cross join lateral (
              select substring(lower(address.url) from '^https?://(?:www[.])?([^/:?#]+)') as name
            ) as site
            group by site.name
           having bool_or(not address.known) and (site.name is null or not bool_or(address.known))
         ) then 'source_unknown'
       when exists (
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
             select hidden.raw_payload->>'kept_until', p_now
           ) as given
          where app_private.text_states_day_from(given.text, given.from_day)
       ) then 'date_to_come'
     end as kept_by
   ) as verdict;
$$;
revoke all on function app_private.undated_sales_without_deadline(timestamptz) from public, anon, authenticated;
grant execute on function app_private.undated_sales_without_deadline(timestamptz) to service_role;
comment on function app_private.undated_sales_without_deadline(timestamptz) is
  $$Ventes masquées sans échéance. due : disparition prouvée pour chacune de leurs sources, plus vues depuis 30 jours, et aucune date du jour ou à venir écrite nulle part. kept_by : le premier contrôle qui retient les autres.$$;

commit;

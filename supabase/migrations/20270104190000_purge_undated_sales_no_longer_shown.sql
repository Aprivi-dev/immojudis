begin;

set local lock_timeout = '5s';

-- NE PAS APPLIQUER AVANT L'ACCORD SUR LE COMPTAGE (supabase/repairs/20270104160100_count_undated_sales_no_longer_shown.sql, lu
-- après 20270104170000). La politique de confidentialité 2026-12-25.1 annonce cette règle : publier les deux ensemble.
--
-- Les ventes masquées sans date exploitable (absente, passée mais contestée, ou créneau illisible), que plus aucune source
-- n'affiche depuis 30 jours, entrent dans la purge planifiée.
-- La liste et ses contrôles restent dans app_private.undated_sales_without_deadline (20270104170000), recréée ici avec la durée
-- maximale. La règle des 30 jours ne s'élargit pas : une lecture sous un
-- autre nom de source, ou à l'adresse d'une observation, la fait seulement attendre.
--
-- LA DURÉE MAXIMALE. Une vente que le contrôle retient sans date à venir (absence_not_proven, shown_recently,
-- not_inventoried_since, source_unknown) devient due 180 jours après la dernière lecture de son annonce. Une date du jour ou à
-- venir (date_to_come) la garde toujours : elle est donc cherchée aussi pour une vente retenue par un autre contrôle, et
-- kept_by la nomme alors. La dernière lecture est la plus récente de :
--   last_seen_at (une collecte a écrit la vente ; un enrichissement, un recalcul ou une fusion garde sa valeur) ;
--   discovered_at (l'annonce lue par une collecte qui n'a pas écrit la vente), pour toute adresse de la vente (source_url,
--     source_urls, observations), quel que soit le nom de source qui l'a lue (autre source, source renommée ou retirée), et sans
--     limite d'ancienneté : la fenêtre de 30 jours de 20270104170000 aurait caché une lecture d'il y a 100 jours ;
--   checked_at d'une source où le dernier inventaire complet a trouvé la vente.
-- Le début d'une absence n'en est pas une. Sans last_seen_at, updated_at le remplace : une collecte écrit les deux ensemble, donc
-- la lecture inconnue n'est pas plus récente, et la vente n'est jamais supprimée trop tôt. Sans aucune des dates, elle est gardée.
-- À GARDER 180 JOURS : auction_collection_items s'efface en cascade avec auction_runs ; purgé plus tôt, des ventes partiraient à tort.
-- LIMITE CONNUE : les adresses sont comparées à l'identique ; une lecture sous une autre écriture de l'adresse ne compte pas.
--
-- LA TRACE DE RÉTENTION D'UNE VENTE SANS DATE porte le jour de la purge. Sans date, elle aurait refusé cette adresse d'annonce
-- pour toujours (app_private.prevent_retention_tombstone_reimport, inchangée). Republiée avec une date à venir, l'annonce
-- revient ; sans date ou avec une date passée, elle reste refusée. Une trace déjà là ne recule jamais, et une trace sans date
-- ne s'ouvre pas parce qu'une vente sans date est purgée.
--
-- LES DÉBLOCAGES. La purge rend ceux d'une vente de cette liste, sauf statut « postponed » ou « adjudicated » (conditions
-- générales : « Il n'est pas rendu si la vente est reportée ou adjugée »). Les autres ventes gardent leur règle : seule une
-- vente au statut « withdrawn » rend les siens (app_private.release_unlocks_of_withdrawn_sale, inchangée).
--
-- UNE ARCHIVE STATISTIQUE REFUSÉE (pont en conflit, colonne dont_pont_en_conflit du comptage) n'arrête pas la purge pour une
-- vente de cette liste : la vente est gardée, un avertissement la nomme dans le journal de la base, elle reste comptée dans
-- « remaining », et la purge passe à la suivante. Pour une vente ordinaire, l'erreur arrête toujours le passage.
--
-- LE RESTE DE LA PURGE : même ordre, même limite par passage, même archive, mêmes fichiers mis en file. La file n'est lue
-- qu'une fois par appel ; « remaining » en est déduit, car le verrou empêche tout autre changement et aucune échéance ne dépend
-- d'une autre vente. Deux effets à savoir :
--   une vente ordinaire sans sale_date, mais dont le créneau est terminé, laisse aussi une trace datée du jour de la purge ;
--   un favori sur une vente sans date disparaît sans instantané (app_private.snapshot_followed_sale_before_delete demande une
--   date passée).
-- ALERTE POSSIBLE : tant que l'arriéré n'est pas épuisé, ou qu'une archive est refusée, retention.sale.overdue peut s'ouvrir
-- (six passages de suite avec des ventes restantes). Elle se referme seule ensuite.
--
-- Verrous : remplacement de fonctions et commentaire d'une colonne, aucune ligne écrite par la migration ; les suppressions
-- commencent au passage suivant.
-- RETOUR ARRIÈRE : drop function app_private.sales_due_for_purge(timestamptz) (elle rend une colonne de plus), puis rejouer
-- sales_due_for_purge et purge_expired_auction_sales de 20270104130000, puis undated_sales_without_deadline de 20270104170000
-- (la fonction, ses droits et son commentaire, sans la garde de départ). Annuler ce lot avant 20270104170000. Une vente purgée
-- ne revient pas.

-- Garde de départ : chaque fonction porte le corps de sa migration d'origine, ou celui de cette migration (rejeu).
do $guard$
declare
  expected record;
  found_md5 text;
begin
  for expected in
    select * from (values
      ('app_private.undated_sales_without_deadline(timestamptz)', 'e144429656460191e86c3e6788dcb97f', '1b6dfab40470df5152c25092c818adad'),
      ('app_private.sales_due_for_purge(timestamptz)', '2fd491baaa02b03e9cf10ef91434ccdf', '82f0a068162ff18d1cccce155a7b285c'),
      ('public.purge_expired_auction_sales(timestamptz,integer)', '4c5bd894841e45656d3ec7ae4ffabb75', 'c9fa202915f8349e4493531aa8975972')
    ) as body(signature, before_md5, after_md5)
  loop
    select md5(procedure_row.prosrc) into found_md5
      from pg_catalog.pg_proc procedure_row
     where procedure_row.oid = to_regprocedure(expected.signature);
    if found_md5 is null or found_md5 not in (expected.before_md5, expected.after_md5) then
      raise exception using
        errcode = '55000',
        message = format('Unexpected body for %s (md5 %s).', expected.signature, found_md5);
    end if;
  end loop;
end;
$guard$;

-- Le corps de 20270104170000, avec la durée maximale : last_read_at, et la date lue à part des autres contrôles. En heures, comme
-- unknown_end_margin. Le comptage reprend last_read_at et la lecture des dates (src/lib/undated-sales-count.test.ts les compare).
-- Durée d'un passage : « offset 0 » évite de lire deux fois chaque contrôle, et jit = off une compilation plus longue que la lecture.
create or replace function app_private.undated_sales_without_deadline(p_now timestamptz)
returns table (sale_id uuid, last_shown_at timestamptz, due boolean, kept_by text)
language sql stable security invoker set search_path = '' set jit = off as $$
  select hidden.id, hidden.last_shown_at, verdict.kept_by is null, verdict.kept_by
    from (
      select sale.id, sale.source_name, sale.source_url, sale.source_urls, sale.observations, sale.sale_procedure, sale.raw_payload,
             presence.gone, presence.inventoried_since,
             -- Le premier inventaire complet sans la vente, ou une lecture plus récente, même partielle.
             greatest(presence.absent_since, sale.last_seen_at, collected.last_at) as last_shown_at,
             greatest(coalesce(sale.last_seen_at, sale.updated_at), presence.present_at, collected.last_at) as last_read_at,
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
                max(source.checked_at) filter (where source.state = 'present') as present_at,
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
     end as kept_by
     offset 0
   ) as doubt
   cross join lateral (
     select case
       when doubt.kept_by is not null and coalesce(hidden.last_read_at > p_now - interval '4320 hours', true) then doubt.kept_by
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
     offset 0
   ) as verdict;
$$;
revoke all on function app_private.undated_sales_without_deadline(timestamptz) from public, anon, authenticated;
grant execute on function app_private.undated_sales_without_deadline(timestamptz) to service_role;
comment on function app_private.undated_sales_without_deadline(timestamptz) is
  $$Ventes masquées sans échéance. due : aucune date du jour ou à venir écrite nulle part, et soit une disparition prouvée pour chacune de leurs sources depuis 30 jours, soit aucune lecture de l'annonce depuis 180 jours. kept_by : ce qui retient les autres.$$;

-- Mêmes lectures que 20270104130000, avec la dernière et la marge des ventes reportées tirée de postponed_margin. undated :
-- la vente n'est due qu'à titre de vente masquée sans date exploitable.
drop function app_private.sales_due_for_purge(timestamptz);
create function app_private.sales_due_for_purge(p_now timestamptz)
returns table (sale_id uuid, undated boolean) language sql stable security invoker set search_path = '' as $$
  select due.id, bool_and(due.undated) from (
    select sale.id, false
      from public.auction_sales sale
     where sale.catalogue_expiry_materialized
       and sale.catalogue_expiry_deadline <= p_now
    union all
    -- Vente gardée après sa date, donc sans date limite au catalogue : l'échéance suit la fin de la garde de 24 heures.
    select sale.id, false
      from public.auction_sales sale
     where sale.retention_deadline_materialized
       and sale.retention_deadline <= p_now + interval '24 hours'
       and sale.catalogue_expiry_materialized
       and sale.catalogue_expiry_deadline is null
    union all
    select sale.id, false
      from public.auction_sales sale
     where (
             sale.status = 'postponed'
             or lower(coalesce(sale.raw_payload->>'status', '')) ~ '(postponed|reported|report[eé]e?)'
           )
       and app_private.sale_catalogue_expiry(
             sale.sale_date,
             (case
               when jsonb_typeof(coalesce(sale.raw_payload, '{}'::jsonb)) = 'object' then coalesce(sale.raw_payload, '{}'::jsonb)
               else '{}'::jsonb
              end) || jsonb_build_object('sale_procedure', coalesce(sale.sale_procedure, '{}'::jsonb))
           ) <= p_now - case
             when sale.raw_payload->>'sale_date_role' = 'new_hearing'
               or app_private.sale_kept_until(sale.status, sale.raw_payload) is not null then interval '0'
             else app_private.postponed_margin()
           end
       and coalesce(app_private.sale_kept_until(sale.status, sale.raw_payload) <= p_now, true)
    union all
    -- Vente masquée sans date exploitable : plus affichée depuis 30 jours, ou plus lue depuis 180 jours.
    select undated.sale_id, true from app_private.undated_sales_without_deadline(p_now) undated where undated.due
  ) as due(id, undated)
   group by due.id;
$$;
revoke all on function app_private.sales_due_for_purge(timestamptz) from public, anon, authenticated;
grant execute on function app_private.sales_due_for_purge(timestamptz) to service_role;

-- Le corps de 20270104130000, avec une seule lecture de la file et les règles des ventes sans date dites en tête.
create or replace function public.purge_expired_auction_sales(p_now timestamp with time zone DEFAULT statement_timestamp(), p_limit integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  sale_row public.auction_sales%rowtype;
  due_ids uuid[];
  undated_ids uuid[];
  given_back_ids uuid[];
  previous_id uuid;
  bridge_result record;
  deleted_count integer := 0;
  remaining_count integer;
begin
  if p_limit is null or p_limit < 1 or p_limit > 25 or p_now is null then
    raise exception using
      errcode = '22023',
      message = 'Retention requires a timestamp and batch size between 1 and 25.';
  end if;

  if not pg_try_advisory_xact_lock(
    hashtextextended('immojudis:outcome_catalogue_bridge:v1', 0)
  ) then
    return jsonb_build_object('deleted', 0, 'busy', true, 'remaining', null);
  end if;

  begin
    lock table public.auction_sales in share row exclusive mode nowait;
  exception when lock_not_available then
    return jsonb_build_object('deleted', 0, 'busy', true, 'remaining', null);
  end;

  select coalesce(array_agg(due.sale_id), '{}'), coalesce(array_agg(due.sale_id) filter (where due.undated), '{}')
    into due_ids, undated_ids
    from app_private.sales_due_for_purge(p_now) due;
  remaining_count := cardinality(due_ids);

  loop
    select sale.*
      into sale_row
      from public.auction_sales sale
     where sale.id = any(due_ids)
     order by sale.sale_date, sale.id
     limit least(p_limit, 1);
    exit when not found;

    select id
      into previous_id
      from public.auction_sales
     where id < sale_row.id
     order by id desc
     limit 1;

    begin
      select *
        into bridge_result
        from public.bridge_auction_sales_to_outcome_graph_batch(previous_id, 1);

      if not bridge_result.complete or bridge_result.next_cursor <> sale_row.id then
        raise exception 'Incomplete statistical archive before retention';
      end if;
    exception when check_violation or raise_exception then
      if sale_row.id <> all(undated_ids) then
        raise;
      end if;
      raise warning 'Undated sale % is kept, its statistical archive is refused: %', sale_row.id, sqlerrm;
      due_ids := array_remove(due_ids, sale_row.id);
      continue;
    end;

    insert into public.sale_retention_storage_queue(bucket, object_path)
      select storage_bucket, storage_path
        from public.information_agent_evidence_assets
       where sale_id = sale_row.id
         and storage_bucket = 'information-agent-evidence'
      union
      select 'information-agent-approved', metadata->>'approved_public_path'
        from public.information_agent_evidence_assets
       where sale_id = sale_row.id
         and nullif(metadata->>'approved_public_path', '') is not null
      union
      select 'information-agent-approved', file_path
        from public.auction_documents
       where source_url = sale_row.source_url
         and file_path like sale_row.id::text || '/%'
         and document_url like '%/storage/v1/object/public/information-agent-approved/%'
      on conflict (bucket, object_path) do nothing;


    insert into public.auction_sale_retention_tombstones(source_url, sale_date, expired_at)
    values (sale_row.source_url, coalesce(sale_row.sale_date, p_now), p_now)
    on conflict (source_url) do update
      set sale_date = case
        when public.auction_sale_retention_tombstones.sale_date is null then sale_row.sale_date
        else greatest(public.auction_sale_retention_tombstones.sale_date, excluded.sale_date)
      end,
      expired_at = greatest(public.auction_sale_retention_tombstones.expired_at, excluded.expired_at),
      reason = excluded.reason;
    delete from public.valuation_estimates
     where auction_sale_id = sale_row.id;
    delete from public.information_agent_missions
     where sale_id = sale_row.id;
    delete from public.lawyer_placement_events
     where sale_id = sale_row.id;
    delete from public.lawyer_referral_requests
     where sale_id = sale_row.id;
    delete from public.auction_observations
     where canonical_source_url = sale_row.source_url
        or source_url = sale_row.source_url;

    select array_agg(unlock_row.id)
      into given_back_ids
      from public.user_sale_unlocks unlock_row
     where unlock_row.sale_id = sale_row.id
       and sale_row.id = any(undated_ids)
       and coalesce(sale_row.status, '') not in ('postponed', 'adjudicated');
    delete from public.auction_sales
     where id = sale_row.id;
    -- Après la vente : auction_sales_carry_sale_unlocks a pu porter un déblocage sur la vente qui a repris cette annonce.
    delete from public.user_sale_unlocks
     where id = any(given_back_ids)
       and sale_id is null;

    deleted_count := deleted_count + 1;
    remaining_count := remaining_count - 1;
    exit;
  end loop;

  return jsonb_build_object(
    'deleted', deleted_count,
    'remaining', remaining_count,
    'busy', false
  );
end;
$function$;
revoke all on function public.purge_expired_auction_sales(timestamptz, integer) from public, anon, authenticated;
grant execute on function public.purge_expired_auction_sales(timestamptz, integer) to service_role;
comment on column public.auction_sale_retention_tombstones.sale_date is
  'Last expired sale date, or the purge time of a sale that had none; a later date at the same source URL may be reimported.';

commit;

begin;

set local lock_timeout = '5s';

-- Trois ventes que la purge supprimait trop tôt.
--
-- A. VENTE REPORTÉE. Elle était supprimée dès l'ancienne date passée. Sans nouvelle date, elle est désormais gardée 180 jours
-- après l'ancienne. Une nouvelle date connue reprend la règle ordinaire, sur cette date : soit la vente n'est plus « reportée »,
-- soit son annonce dit « reportée au … » (raw_payload.sale_date_role = 'new_hearing').
-- 180 jours : le temps qu'une nouvelle audience soit fixée et publiée.
--
-- B. VENTE EN LIGNE SANS FIN LISIBLE. Quand la date de la vente n'est que son ouverture (sale_date_role = 'opening', écrit par
-- le lecteur de la source), elle était supprimée à l'ouverture. Elle est gardée 30 jours après
-- (app_private.unknown_end_margin, comme les dates en désaccord). Un créneau lisible l'emporte toujours.
-- Même règle en Python : retention_deadline dans services/data-pipeline/src/admission.py.
--
-- C. VENTE QUE PLUSIEURS SOURCES ANNONCENT. La ligne ne porte que la date retenue. La collecte calcule sur la dernière lecture de
-- chaque source l'instant avant lequel rien n'est supprimé, marges comprises, et l'écrit dans raw_payload.kept_until
-- (src/sale_schedule.py). Il ne fait que repousser l'échéance, sauf vente adjugée, annulée ou retirée. Une ligne qui ne le
-- porte pas encore garde l'échéance ci-dessus. Il remplace aussi les 180 jours d'une vente reportée, qu'il compte déjà : quand
-- une autre source donne une date plus tardive, c'est la règle des dates en désaccord qui vaut.
--
-- LA VISIBILITÉ NE CHANGE PAS : ces ventes restent masquées dès leur date passée (catalogue_expiry_fallback).
--
-- LA FILE DE PURGE ET L'ALERTE retention.sale.overdue. Une vente gardée n'entre dans la file (sales_due_for_purge) qu'à la fin
-- de sa marge, sans attendre le statut « past » : sa date limite, vieille de 30 jours, la ferait compter en retard.
--
-- LES VENTES DÉJÀ EN BASE ne disent pas si leur date est une ouverture : la règle B ne les couvre qu'à la relecture suivante de
-- leur source. Pour ne pas attendre, lancer aussitôt supabase/repairs/20270104130100_mark_unknown_openings.sql.
--
-- Verrous : remplacement de fonctions, aucune ligne écrite.
--
-- RETOUR ARRIÈRE : rejouer purge_expired_auction_sales de 20261004190000, sale_catalogue_retention_deadline de 20261029100200
-- et sale_retention_deadline de 20270104100000, puis drop function app_private.sales_due_for_purge(timestamptz)
-- et app_private.sale_kept_until(text, jsonb).
-- Les ventes reportées dont l'ancienne date est passée seront alors purgées aussitôt : elles ne reviennent pas. Les ventes
-- marquées « opening » attendent leur prochaine écriture : leur échéance enregistrée (catalogue_expiry_deadline) reste nulle
-- jusque-là.

-- 1. Échéance de garde ------------------------------------------------------------------------------------------------
create or replace function app_private.sale_kept_until(p_status text, p_raw jsonb)
returns timestamptz language plpgsql stable security invoker set search_path = '' as $$
begin
  if lower(coalesce(p_status, '')) in ('adjudicated', 'cancelled', 'withdrawn')
    or coalesce(p_raw->>'kept_until', '') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}([.]\d+)?(Z|[+-]\d{2}:\d{2})$' then
    return null;
  end if;
  return (p_raw->>'kept_until')::timestamptz;
exception when data_exception then
  -- Une valeur illisible, décalage horaire impossible compris, ne fait jamais échouer la purge.
  return null;
end;
$$;
revoke all on function app_private.sale_kept_until(text, jsonb) from public, anon, authenticated;
grant execute on function app_private.sale_kept_until(text, jsonb) to service_role;
comment on function app_private.sale_kept_until(text, jsonb) is
  $$L'instant avant lequel une vente n'est pas supprimée (raw_payload.kept_until) ; nul pour une vente adjugée, annulée ou retirée.$$;

-- Même corps que 20270104100000, avec l'ouverture d'une vente en ligne et l'instant écrit par la collecte.
create or replace function app_private.sale_retention_deadline(
  p_sale_date timestamptz, p_status text, p_procedure jsonb, p_raw jsonb
) returns timestamptz language plpgsql stable security invoker set search_path = '' as $$
declare
  schedule jsonb;
  start_at timestamptz;
  end_at timestamptz;
  v_raw jsonb := case
    when jsonb_typeof(p_raw) = 'object' then p_raw || '{}'::jsonb
    else p_raw
  end;
  raw_date text := coalesce(v_raw->>'sale_date', '');
  raw_precision text := lower(coalesce(
    nullif(btrim(v_raw->>'date_precision'), ''),
    nullif(btrim(v_raw->>'sale_date_precision'), ''),
    ''
  ));
  -- Une vente passée ou en quarantaine n'attend plus rien : ni conflit de date à instruire, ni fenêtre
  -- en ligne à comprendre. Elle suit la règle des ventes à venir (échéance après l'audience).
  v_terminal boolean := lower(coalesce(p_status, '')) in ('past', 'quarantined');
  -- La plus tardive des dates en désaccord ; nulle sans désaccord, infinie si l'une est inconnue.
  v_disputed timestamptz;
  v_grace interval := interval '24 hours';
  v_kept_until timestamptz := app_private.sale_kept_until(p_status, v_raw) + interval '24 hours';
begin
  if lower(coalesce(v_raw->>'status','')) ~ '(postponed|reported|report[eé]e?)' then return null; end if;
  if not v_terminal then
    v_disputed := app_private.latest_disputed_date(v_raw);
    if v_disputed is not null then
      v_disputed := greatest(v_disputed, p_sale_date);
      if p_sale_date is null or v_disputed = 'infinity' then return null; end if;
      v_grace := v_grace + app_private.unknown_end_margin();
    end if;
  end if;
  if lower(coalesce(p_status,'')) in ('postponed','reported','reportee','reporté','reportée') then return null; end if;
  foreach schedule in array array[p_procedure->'sale_window', p_procedure->'sale_session', v_raw->'source_sale_schedule'] loop
    if schedule is not null and schedule <> 'null'::jsonb then
      begin
        if (schedule->>'opens_at') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}([.]\d+)?(Z|[+-]\d{2}:\d{2})$'
          or (schedule->>'closes_at') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}([.]\d+)?(Z|[+-]\d{2}:\d{2})$'
          or schedule->>'opens_at' is null or schedule->>'closes_at' is null then
          if not v_terminal then return null; end if;
        else
          start_at := (schedule->>'opens_at')::timestamptz;
          end_at := (schedule->>'closes_at')::timestamptz;
          if not isfinite(start_at) or not isfinite(end_at) or end_at <= start_at then
            if not v_terminal then return null; end if;
          else
            return greatest(greatest(end_at, v_disputed) + v_grace, v_kept_until);
          end if;
        end if;
      exception when invalid_datetime_format or datetime_field_overflow then
        if not v_terminal then return null; end if;
      end;
    end if;
  end loop;
  if p_sale_date is null or not isfinite(p_sale_date) then return null; end if;
  if not v_terminal and v_raw->>'sale_date_role' = 'opening' then
    v_grace := interval '24 hours' + app_private.unknown_end_margin();
  end if;
  if raw_precision in ('day', 'date', 'day_only', 'date_only', 'unknown_time', 'time_unknown')
     or (raw_date <> '' and raw_date !~ '[0-9]{1,2}[[:space:]]*([hH]|:[0-9]{2})') then
    -- Legacy collectors stored an identified date-only value at UTC midnight.
    -- Move to the following Paris midnight, then add 24 elapsed hours.
    end_at := ((p_sale_date at time zone 'Europe/Paris')::date + 1)::timestamp at time zone 'Europe/Paris';
  else
    end_at := p_sale_date;
  end if;
  return greatest(greatest(end_at, v_disputed) + v_grace, v_kept_until);
end;
$$;
revoke all on function app_private.sale_retention_deadline(timestamptz,text,jsonb,jsonb) from public, anon, authenticated;
grant execute on function app_private.sale_retention_deadline(timestamptz,text,jsonb,jsonb) to service_role;

-- 2. Date limite du catalogue ------------------------------------------------------------------------------------------
-- Même corps que 20261029100200, avec l'ouverture d'une vente en ligne et l'instant écrit par la collecte.
create or replace function app_private.sale_catalogue_retention_deadline(
  p_sale_date timestamptz,
  p_status text,
  p_procedure jsonb,
  p_raw jsonb
)
returns timestamptz
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  v_raw jsonb := case
    when jsonb_typeof(coalesce(p_raw, '{}'::jsonb)) = 'object' then coalesce(p_raw, '{}'::jsonb)
    else '{}'::jsonb
  end;
  v_schedule jsonb;
  v_start_at timestamptz;
  v_end_at timestamptz;
  v_terminal boolean := lower(coalesce(p_status, '')) in ('past', 'quarantined');
  v_kept_until timestamptz := app_private.sale_kept_until(p_status, v_raw);
begin
  -- A source-level postponement is not enough evidence to expire the old
  -- hearing.  A row carrying a concrete rescheduled date remains visible
  -- through sale_catalogue_expiry and is handled by the explicit postponed
  -- fallback in the purge below.
  if lower(coalesce(v_raw->>'status', '')) ~ '(postponed|reported|report[eé]e?)'
     or lower(coalesce(p_status, '')) in ('postponed', 'reported', 'reportee', 'reporté', 'reportée') then
    return null;
  end if;

  -- A contradictory upcoming/unknown date is retained for investigation.
  -- Terminal status is positive evidence that the contradiction is stale and
  -- may be archived at its exact catalogue cutoff.  A quarantined sale is out
  -- of the catalogue: it no longer waits for the contradiction to be settled.
  if jsonb_path_exists(
       coalesce(v_raw, '{}'::jsonb),
       '$.source_conflicts[*] ? (@.field == "sale_date")'
     )
     and lower(coalesce(p_status, '')) not in (
       'past', 'adjudicated', 'cancelled', 'withdrawn', 'quarantined'
     ) then
    return null;
  end if;

  foreach v_schedule in array array[
    coalesce(p_procedure, '{}'::jsonb)->'sale_window',
    coalesce(p_procedure, '{}'::jsonb)->'sale_session',
    v_raw->'source_sale_schedule'
  ] loop
    if v_schedule is not null and v_schedule <> 'null'::jsonb then
      begin
        if (v_schedule->>'opens_at') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}([.]\d+)?(Z|[+-]\d{2}:\d{2})$'
           or (v_schedule->>'closes_at') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}([.]\d+)?(Z|[+-]\d{2}:\d{2})$'
           or v_schedule->>'opens_at' is null
           or v_schedule->>'closes_at' is null then
          -- An unreadable window keeps an upcoming sale for investigation; a past or
          -- quarantined sale falls back to its hearing date.
          if not v_terminal then return null; end if;
        else
          v_start_at := (v_schedule->>'opens_at')::timestamptz;
          v_end_at := (v_schedule->>'closes_at')::timestamptz;
          if not isfinite(v_start_at) or not isfinite(v_end_at) or v_end_at <= v_start_at then
            if not v_terminal then return null; end if;
          else
            return case when v_kept_until > v_end_at then null else v_end_at end;
          end if;
        end if;
      exception
        when invalid_datetime_format or datetime_field_overflow then
          if not v_terminal then return null; end if;
      end;
    end if;
  end loop;

  -- Vente gardée après sa date (ouverture d'une vente en ligne, ou fin plus tardive selon une autre source) : aucune date
  -- limite avant la fin de sa garde. Le catalogue suit alors catalogue_expiry_fallback, qui la masque à sa date comme avant.
  if v_raw->>'sale_date_role' = 'opening' and lower(coalesce(p_status, '')) in ('active', 'upcoming', 'unknown') then
    return null;
  end if;

  v_end_at := app_private.sale_catalogue_expiry(p_sale_date, v_raw);
  return case when v_kept_until > v_end_at then null else v_end_at end;
end;
$$;
revoke all on function app_private.sale_catalogue_retention_deadline(timestamptz,text,jsonb,jsonb) from public, anon, authenticated;
grant execute on function app_private.sale_catalogue_retention_deadline(timestamptz,text,jsonb,jsonb) to service_role;

-- 3. Les ventes à purger ------------------------------------------------------------------------------------------------
create or replace function app_private.sales_due_for_purge(p_now timestamptz)
returns setof uuid language sql stable security invoker set search_path = '' as $$
  select sale.id
    from public.auction_sales sale
   where sale.catalogue_expiry_materialized
     and sale.catalogue_expiry_deadline <= p_now
  union
  -- Vente gardée après sa date, donc sans date limite au catalogue : l'échéance suit la fin de la garde de 24 heures.
  select sale.id
    from public.auction_sales sale
   where sale.retention_deadline_materialized
     and sale.retention_deadline <= p_now + interval '24 hours'
     and sale.catalogue_expiry_materialized
     and sale.catalogue_expiry_deadline is null
  union
  select sale.id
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
           else interval '4320 hours'  -- 180 jours
         end
     and coalesce(app_private.sale_kept_until(sale.status, sale.raw_payload) <= p_now, true);
$$;
revoke all on function app_private.sales_due_for_purge(timestamptz) from public, anon, authenticated;
grant execute on function app_private.sales_due_for_purge(timestamptz) to service_role;

-- 4. La purge ------------------------------------------------------------------------------------------------------------
-- Même corps que 20261004190000 ; seules les deux lectures de la file passent par sales_due_for_purge.
create or replace function public.purge_expired_auction_sales(p_now timestamp with time zone DEFAULT statement_timestamp(), p_limit integer DEFAULT 25)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  sale_row public.auction_sales%rowtype;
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

  for sale_row in
    select sale.*
      from public.auction_sales sale
      join app_private.sales_due_for_purge(p_now) due(id) on due.id = sale.id
     order by sale.sale_date, sale.id
     limit least(p_limit, 1)
  loop
    select id
      into previous_id
      from public.auction_sales
     where id < sale_row.id
     order by id desc
     limit 1;

    select *
      into bridge_result
      from public.bridge_auction_sales_to_outcome_graph_batch(previous_id, 1);

    if not bridge_result.complete or bridge_result.next_cursor <> sale_row.id then
      raise exception 'Incomplete statistical archive before retention';
    end if;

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
    values (sale_row.source_url, sale_row.sale_date, p_now)
    on conflict (source_url) do update
      set sale_date = case
        when excluded.sale_date is null then public.auction_sale_retention_tombstones.sale_date
        when public.auction_sale_retention_tombstones.sale_date is null then excluded.sale_date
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
    delete from public.auction_sales
     where id = sale_row.id;

    deleted_count := deleted_count + 1;
  end loop;

  select count(*)::integer
    into remaining_count
    from app_private.sales_due_for_purge(p_now);

  return jsonb_build_object(
    'deleted', deleted_count,
    'remaining', remaining_count,
    'busy', false
  );
end;
$function$;
revoke all on function public.purge_expired_auction_sales(timestamptz, integer) from public, anon, authenticated;
grant execute on function public.purge_expired_auction_sales(timestamptz, integer) to service_role;

notify pgrst, 'reload schema';

commit;

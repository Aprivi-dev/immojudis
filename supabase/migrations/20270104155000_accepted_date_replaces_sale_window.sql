begin;

set local lock_timeout = '5s';

-- Une date acceptée par l'agent d'information remplace aussi la fin de la vente.
--
-- POURQUOI. L'échéance d'une vente se lit d'abord dans son créneau, puis dans la garde que la collecte calcule sur toutes ses
-- sources (raw_payload.kept_until, 20270104130000). Accepter une autre date n'écrivait que sale_date : une vente repoussée
-- était supprimée à la fin de l'ancien créneau, avant sa nouvelle date.
--
-- RÈGLE. Le jour accepté tombe dans le créneau : rien d'autre ne change. Il en sort, ou la vente n'a pas de créneau : le
-- créneau et la garde sont retirés, et la date acceptée suit la règle ordinaire. Dans les deux cas la date est notée comme un
-- jour sans heure (raw_payload.date_precision), et comme la nouvelle audience si la vente était reportée
-- (sale_date_role = 'new_hearing') : sans cela, les 180 jours d'un report sans date repartiraient d'elle.
-- Le créneau est écrit à quatre endroits : la colonne sale_procedure, ses copies raw_payload.sale_procedure (lue par
-- sale_catalogue_expiry) et raw_payload.source_blocks.sale_procedure (lue par le site), et raw_payload.source_sale_schedule.
-- Les lectures gardées de chaque source (observations, merged_sources) ne changent pas : aucune échéance ne les lit.
-- Une date qui n'était que l'ouverture d'une vente en ligne (sale_date_role = 'opening') garde ses 30 jours : le jour accepté
-- peut n'être encore qu'une ouverture.
-- LIMITE : la garde et le créneau sont recalculés à la lecture suivante d'une source.
--
-- app_private.apply_information_agent_fact : même corps que 20270102100000, sauf ce passage.
-- La comparaison à « land_surface_m2 » y est écrite avec « in » : même effet, et l'analyse des secrets n'y voit plus une clé.
-- Verrous : création et remplacement de fonctions, aucune ligne écrite.
-- RETOUR ARRIÈRE : rejouer apply_information_agent_fact de 20270102100000, puis
-- drop function app_private.sale_window_holds_day(jsonb, date), app_private.sale_payload_at_accepted_date(jsonb, text, boolean),
-- app_private.sale_procedure_without_window(jsonb).

-- Garde de départ : le noyau porte le corps de 20270102100000, ou celui de cette migration (rejeu).
do $guard$
declare
  found_md5 text;
begin
  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid = to_regprocedure('app_private.apply_information_agent_fact(uuid,text,uuid,text)');
  if found_md5 is distinct from '34203c54daf660e2f9fa2fd6c6ac8d9e' and found_md5 is distinct from 'bd31ca47a75bd17008179700d81f8602' then
    raise exception using
      errcode = '55000',
      message = format('Unexpected body for app_private.apply_information_agent_fact(uuid,text,uuid,text) (md5 %s).', found_md5);
  end if;
end;
$guard$;

-- Vrai si le créneau couvre ce jour (heure de Paris), ouverture et clôture comprises. Un créneau illisible ne couvre rien.
create or replace function app_private.sale_window_holds_day(p_schedule jsonb, p_day date)
returns boolean language plpgsql stable security invoker set search_path = '' as $$
begin
  return coalesce(
    p_day between ((p_schedule->>'opens_at')::timestamptz at time zone 'Europe/Paris')::date
              and ((p_schedule->>'closes_at')::timestamptz at time zone 'Europe/Paris')::date,
    false
  );
exception when data_exception then
  return false;
end;
$$;
revoke all on function app_private.sale_window_holds_day(jsonb, date) from public, anon, authenticated;
grant execute on function app_private.sale_window_holds_day(jsonb, date) to service_role;

create or replace function app_private.sale_procedure_without_window(p_procedure jsonb)
returns jsonb language sql immutable security invoker set search_path = '' as $$
  select case
    when jsonb_typeof(p_procedure) = 'object' then p_procedure - 'sale_window' - 'sale_session' else p_procedure
  end;
$$;
revoke all on function app_private.sale_procedure_without_window(jsonb) from public, anon, authenticated;
grant execute on function app_private.sale_procedure_without_window(jsonb) to service_role;

-- raw_payload d'une vente dont une personne vient d'accepter la date.
create or replace function app_private.sale_payload_at_accepted_date(p_raw jsonb, p_status text, p_in_window boolean)
returns jsonb language plpgsql immutable security invoker set search_path = '' as $$
declare
  -- « day » : sans lui, l'heure écrite par l'ancienne page ferait échoir la vente à minuit, avant son audience.
  v_raw jsonb := coalesce(p_raw, '{}'::jsonb) || jsonb_build_object('date_precision', 'day');
begin
  if lower(coalesce(p_status, '')) = 'postponed'
    or lower(coalesce(v_raw->>'status', '')) ~ '(postponed|reported|report[eé]e?)' then
    v_raw := v_raw || jsonb_build_object('sale_date_role', 'new_hearing');
  end if;
  if p_in_window then
    return v_raw;
  end if;
  v_raw := v_raw - 'source_sale_schedule' - 'kept_until';
  if v_raw ? 'sale_procedure' then
    v_raw := jsonb_set(v_raw, '{sale_procedure}', app_private.sale_procedure_without_window(v_raw->'sale_procedure'));
  end if;
  if jsonb_typeof(v_raw #> '{source_blocks,sale_procedure}') = 'object' then
    v_raw := jsonb_set(
      v_raw, '{source_blocks,sale_procedure}',
      app_private.sale_procedure_without_window(v_raw #> '{source_blocks,sale_procedure}')
    );
  end if;
  return v_raw;
end;
$$;
revoke all on function app_private.sale_payload_at_accepted_date(jsonb, text, boolean) from public, anon, authenticated;
grant execute on function app_private.sale_payload_at_accepted_date(jsonb, text, boolean) to service_role;

create or replace function app_private.apply_information_agent_fact(
  p_fact_id uuid,
  p_actor_kind text,
  p_actor_id uuid,
  p_policy_version text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_fact public.information_agent_fact_candidates%rowtype;
  v_sale public.auction_sales%rowtype;
  v_source_url text;
  v_value_text text;
  v_value_numeric numeric;
  v_value_integer integer;
  v_value_date date;
  v_public_url text;
  v_document_kind text;
  v_now timestamptz := statement_timestamp();
  v_valuation_queued boolean := false;
  v_publication_mode text;
  v_policy_version text := nullif(btrim(p_policy_version), '');
  v_received_at timestamptz;
  v_recipient_kind text;
  v_sender_matches boolean;
  v_attributed_kind text;
  v_previous_fact jsonb;
  v_previous_values jsonb := '{}'::jsonb;
  v_previous_provenance jsonb := '{}'::jsonb;
  v_new_values jsonb := '{}'::jsonb;
  -- Champ que le registre des pièces tient : ses colonnes sont écrites par la projection, après la décision.
  v_held boolean;
  v_registry_field text;
  -- Le jour accepté tombe dans le créneau de la vente.
  v_in_window boolean;
begin
  if p_actor_kind is null or p_actor_kind not in ('admin', 'auto') then
    raise exception using errcode = '22023', message = 'Invalid publication actor.';
  end if;
  if p_actor_kind = 'admin' then
    if p_actor_id is null or v_policy_version is not null then
      raise exception using errcode = '22023',
        message = 'An administrator publication needs the administrator and no policy version.';
    end if;
    if not exists (
      select 1 from public.user_profiles profile
      where profile.user_id = p_actor_id and profile.user_role = 'admin'
    ) then
      raise exception using errcode = '42501', message = 'Administrator review is required.';
    end if;
  elsif p_actor_id is not null or v_policy_version is null then
    raise exception using errcode = '22023',
      message = 'An automatic publication needs a policy version and no person.';
  end if;
  v_publication_mode := case p_actor_kind when 'admin' then 'manual' else 'auto' end;

  select * into v_fact
  from public.information_agent_fact_candidates fact
  where fact.id = p_fact_id
  for update;

  if v_fact.id is null then
    raise exception using errcode = 'P0002', message = 'Information agent fact not found.';
  end if;
  if v_fact.status <> 'accepted' then
    raise exception using errcode = '55000',
      message = 'Only an accepted information agent fact can be published.';
  end if;
  if p_actor_kind = 'admin' and v_fact.reviewed_by is distinct from p_actor_id then
    raise exception using errcode = '55000',
      message = 'The publishing administrator must be the reviewer of the fact.';
  end if;
  if p_actor_kind = 'auto' and v_fact.reviewed_by is not null then
    raise exception using errcode = '55000',
      message = 'A fact reviewed by a person cannot be published automatically.';
  end if;
  if p_actor_kind = 'auto' and v_fact.fact_key in ('document', 'photo') then
    raise exception using errcode = '55000',
      message = 'Attachments are never published automatically.';
  end if;
  if exists (
    select 1 from public.information_agent_fact_publications publication
    where publication.fact_id = p_fact_id
  ) then
    raise exception using errcode = '55000',
      message = 'Information agent fact was already published.';
  end if;
  if v_fact.fact_key in ('document', 'photo') then
    v_public_url := nullif(btrim(v_fact.proposed_value->>'public_url'), '');
    if v_public_url is null
      or v_public_url !~ '^https://[a-z0-9]+[.]supabase[.]co/storage/v1/object/public/information-agent-approved/'
    then
      raise exception using errcode = '55000',
        message = 'Attachment publication must be staged before acceptance.';
    end if;
  end if;

  -- Date de réception de la réponse, quand elle est connue (jamais l'expéditeur ni l'objet), et accord de
  -- l'expéditeur avec le contact sollicité (lecture de la réponse ; déclaré sur le portail).
  select coalesce(
    message.received_at,
    case when message.direction = 'inbound' then message.created_at end
  ),
  coalesce(message.metadata->>'sender_matches_recipient' = 'true', false)
  into v_received_at, v_sender_matches
  from public.information_agent_messages message
  where message.id = v_fact.message_id;

  -- Destinataire du dossier : seul « source_lawyer » est l'avocat poursuivant.
  select case_row.recipient_kind into v_recipient_kind
  from public.information_agent_cases case_row
  where case_row.id = v_fact.case_id;
  if v_recipient_kind is null then
    raise exception using errcode = 'P0002', message = 'Information agent case not found.';
  end if;
  -- Une réponse n'est attribuée à l'avocat poursuivant (mention de la fiche, libellé d'une pièce) que si son
  -- expéditeur est le contact sollicité. Expéditeur différent, réponse consignée à la main (téléphone,
  -- courrier) : « unverified_sender » dans raw_payload, jamais de mention. Le journal garde le destinataire du
  -- dossier.
  v_attributed_kind := case
    when v_recipient_kind = 'source_lawyer' and not coalesce(v_sender_matches, false) then 'unverified_sender'
    else v_recipient_kind
  end;

  select * into v_sale
  from public.auction_sales sale where sale.id = v_fact.sale_id
  for update;
  v_source_url := v_sale.source_url;
  v_value_text := nullif(btrim(v_fact.proposed_value->>'value'), '');
  v_registry_field := app_private.information_agent_fact_registry_field(v_fact.fact_key);
  v_held := app_private.information_agent_fact_held_by_registry(v_fact.fact_key);

  -- Provenance précédente commune à toutes les clés : l'entrée de raw_payload que cette publication
  -- remplace, réduite à ses métadonnées (ni valeur affichée ni texte issu d'un message).
  v_previous_fact := case
    when jsonb_typeof(v_sale.raw_payload->'information_agent_verified_facts'->v_fact.fact_key) = 'object'
      then v_sale.raw_payload->'information_agent_verified_facts'->v_fact.fact_key
    else null
  end;
  v_previous_provenance := jsonb_build_object(
    'verified_fact',
    case when v_previous_fact is null then null else jsonb_strip_nulls(jsonb_build_object(
      'fact_id', v_previous_fact->'fact_id',
      'evidence_asset_id', v_previous_fact->'evidence_asset_id',
      'source_page', v_previous_fact->'source_page',
      'reviewed_at', v_previous_fact->'reviewed_at',
      'received_at', v_previous_fact->'received_at',
      'publication_mode', v_previous_fact->'publication_mode',
      'source', v_previous_fact->'source'
    )) end
  );

  if v_fact.fact_key = 'surface_m2' then
    v_value_numeric := v_value_text::numeric;
    if v_value_numeric <= 0 or v_value_numeric > 1000000 then
      raise exception using errcode = '22023', message = 'Invalid accepted surface.';
    end if;
    v_previous_values := jsonb_build_object(
      'surface_m2', v_sale.surface_m2,
      'app_surface_m2', v_sale.app_surface_m2
    );
    -- surface_evidence précédente : gardée quand elle vient de l'annonce ou des pièces ; retenue quand
    -- elle vient déjà d'une réponse (c'est un extrait de message, retrouvable par verified_fact.fact_id).
    v_previous_provenance := v_previous_provenance || jsonb_build_object(
      'app_surface_kind', v_sale.app_surface_kind,
      'surface_source', v_sale.surface_source,
      'surface_confidence', v_sale.surface_confidence,
      'surface_evidence', case
        when v_sale.surface_source = 'information_agent_verified' then null
        else v_sale.surface_evidence
      end,
      'surface_evidence_withheld',
      v_sale.surface_source = 'information_agent_verified' and v_sale.surface_evidence is not null
    );
    if v_held then
      v_new_values := jsonb_build_object('fact_registry', jsonb_build_object(
        'field_key', v_registry_field, 'value', v_value_numeric
      ));
    else
      update public.auction_sales sale set
        surface_m2 = v_value_numeric,
        app_surface_m2 = v_value_numeric,
        app_surface_kind = 'information_agent_verified',
        surface_source = 'information_agent_verified',
        surface_confidence = greatest(v_fact.confidence, 0.85),
        surface_evidence = left(coalesce(v_fact.evidence_excerpt, v_fact.display_value), 2000),
        updated_at = v_now
      where sale.id = v_fact.sale_id;
      v_new_values := jsonb_build_object(
        'surface_m2', v_value_numeric,
        'app_surface_m2', v_value_numeric,
        'app_surface_kind', 'information_agent_verified',
        'surface_source', 'information_agent_verified',
        'surface_confidence', greatest(v_fact.confidence, 0.85)
      );
    end if;
    v_valuation_queued := true;
  elsif v_fact.fact_key in ('land_surface_m2') then
    v_value_numeric := v_value_text::numeric;
    if v_value_numeric <= 0 or v_value_numeric > 100000000 then
      raise exception using errcode = '22023', message = 'Invalid accepted land surface.';
    end if;
    v_previous_values := jsonb_build_object('land_surface_m2', v_sale.land_surface_m2);
    if v_held then
      v_new_values := jsonb_build_object('fact_registry', jsonb_build_object(
        'field_key', v_registry_field, 'value', v_value_numeric
      ));
    else
      update public.auction_sales sale set land_surface_m2 = v_value_numeric, updated_at = v_now
      where sale.id = v_fact.sale_id;
      v_new_values := jsonb_build_object('land_surface_m2', v_value_numeric);
    end if;
    v_valuation_queued := true;
  elsif v_fact.fact_key = 'rooms_count' then
    v_value_integer := v_value_text::integer;
    if v_value_integer < 1 or v_value_integer > 100 then
      raise exception using errcode = '22023', message = 'Invalid accepted room count.';
    end if;
    v_previous_values := jsonb_build_object('rooms_count', v_sale.rooms_count);
    if v_held then
      v_new_values := jsonb_build_object('fact_registry', jsonb_build_object(
        'field_key', v_registry_field, 'value', v_value_integer
      ));
    else
      update public.auction_sales sale set rooms_count = v_value_integer, updated_at = v_now
      where sale.id = v_fact.sale_id;
      v_new_values := jsonb_build_object('rooms_count', v_value_integer);
    end if;
    v_valuation_queued := true;
  elsif v_fact.fact_key = 'occupancy_status' then
    -- Une seule définition de l'occupation affichable : celle du registre (libre, occupé, loué). Qui occupe et
    -- pourquoi (owner_occupied, squatted) ne s'affichent jamais, ni une occupation inconnue.
    if v_value_text is null
      or app_private.sale_field_claim_value('property.occupancy_status', to_jsonb(v_value_text)) is null
    then
      raise exception using errcode = '22023',
        message = 'Occupancy status cannot be displayed: only vacant, occupied or rented can be accepted.';
    end if;
    v_previous_values := jsonb_build_object('occupancy_status', v_sale.occupancy_status);
    if v_held then
      v_new_values := jsonb_build_object('fact_registry', jsonb_build_object(
        'field_key', v_registry_field, 'value', v_value_text
      ));
    else
      update public.auction_sales sale set occupancy_status = v_value_text, updated_at = v_now
      where sale.id = v_fact.sale_id;
      v_new_values := jsonb_build_object('occupancy_status', v_value_text);
    end if;
    v_valuation_queued := true;
  elsif v_fact.fact_key = 'starting_price_eur' then
    v_value_numeric := v_value_text::numeric;
    if v_value_numeric <= 0 or v_value_numeric > 1000000000 then
      raise exception using errcode = '22023', message = 'Invalid accepted starting price.';
    end if;
    v_previous_values := jsonb_build_object('starting_price_eur', v_sale.starting_price_eur);
    update public.auction_sales sale set starting_price_eur = v_value_numeric, updated_at = v_now
    where sale.id = v_fact.sale_id;
    v_new_values := jsonb_build_object('starting_price_eur', v_value_numeric);
    v_valuation_queued := true;
  elsif v_fact.fact_key = 'sale_date' then
    v_value_date := v_value_text::date;
    v_previous_values := jsonb_build_object('sale_date', v_sale.sale_date);
    -- La réponse ne donne qu'un jour. Même jour (heure de Paris) que la date de la fiche : l'heure d'audience connue
    -- est gardée ; autre jour : la fiche prend le jour, sans heure.
    if (v_sale.sale_date at time zone 'Europe/Paris')::date is distinct from v_value_date then
      -- Hors du créneau connu, celui-ci et la garde calculée sur l'ancienne date (kept_until) ne valent plus.
      v_in_window := app_private.sale_window_holds_day(
        coalesce(
          nullif(v_sale.sale_procedure->'sale_window', 'null'::jsonb),
          nullif(v_sale.sale_procedure->'sale_session', 'null'::jsonb),
          v_sale.raw_payload->'source_sale_schedule'
        ),
        v_value_date
      );
      update public.auction_sales sale set
        sale_date = v_value_date,
        sale_procedure = case
          when v_in_window then sale.sale_procedure else app_private.sale_procedure_without_window(sale.sale_procedure)
        end,
        raw_payload = app_private.sale_payload_at_accepted_date(sale.raw_payload, sale.status, v_in_window),
        updated_at = v_now
      where sale.id = v_fact.sale_id;
      v_new_values := jsonb_build_object('sale_date', v_value_date);
    else
      v_new_values := jsonb_build_object('sale_date', v_sale.sale_date);
    end if;
  elsif v_fact.fact_key = 'property_type' then
    if v_value_text not in ('house', 'apartment', 'building', 'commercial', 'mixed', 'land', 'parking', 'other') then
      raise exception using errcode = '22023', message = 'Invalid accepted property type.';
    end if;
    v_previous_values := jsonb_build_object('property_type', v_sale.property_type);
    update public.auction_sales sale set property_type = v_value_text, updated_at = v_now
    where sale.id = v_fact.sale_id;
    v_new_values := jsonb_build_object('property_type', v_value_text);
    v_valuation_queued := true;
  elsif v_fact.fact_key = 'photo' then
    -- Politique 2026-11-29.1, comme une pièce : une photo transmise n'est jamais diffusée. Son adresse (bucket privé,
    -- jamais lisible sans URL signée) n'est pas ajoutée à raw_payload.source_images, que servent les vues et les RPC
    -- publiques de la fiche : elle y serait une image cassée et y exposerait le chemin de la copie privée. La copie
    -- préparée reste dans le bucket privé, rattachée à la pièce (metadata.approved_public_path), purgée avec elle.
    v_previous_values := '{}'::jsonb;
    v_new_values := '{}'::jsonb;
  elsif v_fact.fact_key = 'document' then
    select extraction.document_kind into v_document_kind
    from public.information_agent_evidence_extractions extraction
    where extraction.asset_id = v_fact.evidence_asset_id;
    -- Procès-verbal descriptif, bail : ils nomment les occupants ou le débiteur. Jamais publiés (juridique-rgpd,
    -- 14/11/2026).
    if v_document_kind in ('pv_huissier', 'bail') then
      raise exception using errcode = '22023',
        message = 'This document cannot be published: a descriptive report or a lease names the occupants or the debtor.';
    end if;
    -- Politique 2026-11-29.1 : une pièce transmise n'est jamais diffusée. L'acceptation n'écrit rien dans
    -- public.auction_documents (que servent v_auction_sales_app, v_auction_sales_unlocked et les comptages de
    -- pièces) : la fiche des abonnés la mentionne sans fichier (public.get_sale_lawyer_pieces). La copie aplatie
    -- préparée par l'application reste dans le bucket privé, rattachée à la pièce
    -- (metadata.approved_public_path), purgée avec elle ; seul un administrateur l'ouvre.
    v_previous_values := '{}'::jsonb;
    v_new_values := '{}'::jsonb;
  end if;

  update public.auction_sales sale
  set raw_payload = (
        (coalesce(sale.raw_payload, '{}'::jsonb)
          - 'llm_display_description'
          - 'llm_display_description_word_count'
          - 'llm_prompt_version')
        || jsonb_build_object(
          'information_agent_verified_facts',
          coalesce(sale.raw_payload->'information_agent_verified_facts', '{}'::jsonb)
            || jsonb_build_object(
              v_fact.fact_key,
              -- Pièce, photo, visite et DPE : ni valeur ni libellé, seulement les identifiants. Le nom du fichier
              -- d'origine ou le texte libre de la réponse peut citer une personne, et cette trace reste quand le
              -- dossier est purgé. La fiche lit la visite et le DPE dans l'information acceptée
              -- (get_sale_accepted_reply_facts), qui part avec le dossier.
              case
                when v_fact.fact_key in ('document', 'photo', 'visit_information', 'energy_diagnostics')
                  then '{}'::jsonb
                else jsonb_build_object('value', v_fact.proposed_value, 'display_value', v_fact.display_value)
              end
              || jsonb_build_object(
                'fact_id', v_fact.id,
                'evidence_asset_id', v_fact.evidence_asset_id,
                'source_page', v_fact.source_page,
                'reviewed_at', case when p_actor_kind = 'admin' then v_now end,
                'source', 'professional_email',
                'publication_mode', v_publication_mode,
                'received_at', v_received_at,
                'recipient_kind', v_attributed_kind
              )
            )
        )
      ),
      updated_at = v_now
  where sale.id = v_fact.sale_id;

  if v_source_url is not null then
    insert into public.auction_enrichment_jobs (source_url, job_type, priority, input_hash)
    values (
      v_source_url, 'display_description', 90,
      md5(
        jsonb_build_object(
          'fingerprint_version', 1,
          'source', 'information-agent',
          'fact_id', v_fact.id,
          'case_id', v_fact.case_id,
          'message_id', v_fact.message_id,
          'sale_id', v_fact.sale_id,
          'fact_key', v_fact.fact_key,
          'proposed_value', v_fact.proposed_value,
          'display_value', v_fact.display_value,
          'evidence_excerpt', v_fact.evidence_excerpt,
          'evidence_asset_id', v_fact.evidence_asset_id,
          'source_page', v_fact.source_page,
          'source_locator', v_fact.source_locator,
          'confidence', v_fact.confidence,
          'extraction_method', v_fact.extraction_method,
          'metadata', v_fact.metadata
        )::text
      )
    )
    on conflict (source_url, job_type, input_hash) do nothing;
  end if;

  if v_valuation_queued then
    perform public.enqueue_auction_sale_market_estimate(
      p_auction_sale_id => v_fact.sale_id,
      p_priority => 90,
      p_reason => 'information_agent_verified_fact',
      p_now => v_now
    );
  end if;

  insert into public.information_agent_fact_publications (
    fact_id, sale_id, fact_key, previous_values, previous_provenance, new_values,
    actor_kind, actor_id, policy_version, response_received_at, recipient_kind, published_at
  ) values (
    v_fact.id, v_fact.sale_id, v_fact.fact_key, v_previous_values, v_previous_provenance,
    v_new_values, p_actor_kind, p_actor_id, v_policy_version, v_received_at, v_recipient_kind, v_now
  );

  return jsonb_build_object(
    'fact_id', p_fact_id,
    'status', 'accepted',
    'sale_id', v_fact.sale_id,
    'valuation_queued', v_valuation_queued,
    'description_queued', v_source_url is not null
  );
end;
$$;

revoke all on function app_private.apply_information_agent_fact(uuid, text, uuid, text)
  from public, anon, authenticated, service_role;

comment on function app_private.apply_information_agent_fact(uuid, text, uuid, text) is
  'Noyau de publication d''un fait accepté de l''agent d''information : raw_payload.information_agent_verified_facts, une ligne de journal, et la fiche pour un champ que le registre des pièces ne tient pas (un champ tenu est écrit par la décision de l''administrateur et la projection). Occupation : libre, occupé ou loué seulement. Une pièce ou une photo acceptée n''est jamais diffusée (politique 2026-11-29.1) : ni auction_documents, ni raw_payload.source_images, et sa trace dans raw_payload ne porte ni nom de fichier ni chemin de stockage. La trace d''une visite ou d''un DPE ne porte que des identifiants. Appelé seulement par review_information_agent_fact_candidate (auteur admin) et publish_information_agent_fact_auto (auteur auto, jamais pour une pièce).';

notify pgrst, 'reload schema';

commit;

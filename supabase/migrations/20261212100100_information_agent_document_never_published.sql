begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 20261212100100 : une pièce transmise à l'agent d'information n'est jamais diffusée (politique 2026-11-29.1,
-- arbitrage du propriétaire du 29/11/2026 sur le lot « pièce de l'avocat mentionnée sans fichier »).
--
-- Jusqu'ici, l'acceptation d'un fait « document » par un administrateur insérait la pièce dans
-- public.auction_documents, que servent v_auction_sales_app (offre Analyse), v_auction_sales_unlocked (vente
-- débloquée), les comptages de pièces des autres vues et les RPC de la fiche. Le fichier nomme la personne saisie et
-- les créanciers : il ne doit être servi ni aux abonnés ni au public. La seule trace visible est la mention sans
-- fichier (public.get_sale_lawyer_pieces, 20261212100000).
--
-- Choix : ne plus insérer, plutôt que filtrer les vues. v_auction_sales_app est reconstruite depuis sa définition
-- en base (pg_get_viewdef, 20261110120000) : la filtrer demanderait d'en réécrire le texte entier ; et chaque autre
-- lecteur de auction_documents (comptages, RPC de la fiche, rapports) devrait être filtré aussi. Ne plus écrire la
-- ligne couvre tous les lecteurs d'un coup.
--
-- app_private.apply_information_agent_fact : redéfinition complète (20261119100900), une seule différence : la
-- branche « document » n'écrit plus auction_documents (ni libellé, ni ligne). Elle garde ses contrôles (copie
-- préparée dans le bucket privé, procès-verbal descriptif et bail refusés), la trace de raw_payload, la tâche de
-- description et la ligne du journal (valeurs précédentes et nouvelles vides : rien n'est écrit sur la fiche).
-- Les gardes et les purges ne dépendent pas de la ligne : la copie préparée est retrouvée par
-- information_agent_evidence_assets.metadata.approved_public_path (purge des dossiers, 20261101150000 ; purge des
-- ventes, 20260929210000), et l'ouverture par un administrateur passe par /api/admin/information-agent/evidence/[id]
-- (pièce d'origine) ou /api/information-agent/evidence (copie préparée, administrateurs seulement).
--
-- Aucune donnée n'est réécrite. Précondition vérifiée par la migration elle-même : aucune ligne de auction_documents
-- écrite par l'agent d'information (raw_payload->>'source' = 'information_agent') ; une telle ligne resterait
-- servie. app_private.assert_no_information_agent_auction_documents() lève une erreur (55000) sinon, et la migration
-- échoue entière, sans rien changer. 0 ligne en production au 29/11/2026 (mesure de l'architecte).
--
-- Verrous : création et remplacement de fonctions, lecture de auction_documents. Aucun verrou de table.
-- Possible pendant un import.
--
-- Retour arrière : recréer app_private.apply_information_agent_fact dans sa définition de 20261119100900, puis
--   drop function if exists app_private.assert_no_information_agent_auction_documents();

-- Précondition ------------------------------------------------------------------------------------------------------
create or replace function app_private.assert_no_information_agent_auction_documents()
returns void
language plpgsql
stable
set search_path = ''
as $function$
declare
  v_count integer;
begin
  select count(*)::integer into v_count
  from public.auction_documents document
  where document.raw_payload ->> 'source' = 'information_agent';
  if v_count > 0 then
    raise exception using errcode = '55000',
      message = pg_catalog.format(
        '%s auction_documents row(s) written by the information agent would stay served: remove them before this migration.',
        v_count
      );
  end if;
end;
$function$;

revoke all on function app_private.assert_no_information_agent_auction_documents()
  from public, anon, authenticated, service_role;

comment on function app_private.assert_no_information_agent_auction_documents() is
  'Précondition de 20261212100100 : aucune ligne de auction_documents écrite par l''agent d''information (elle resterait servie aux abonnés). Lève 55000 sinon.';

select app_private.assert_no_information_agent_auction_documents();

-- Noyau de publication ----------------------------------------------------------------------------------------------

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
  v_source_images jsonb;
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
  elsif v_fact.fact_key = 'land_surface_m2' then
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
    update public.auction_sales sale set sale_date = v_value_date, updated_at = v_now
    where sale.id = v_fact.sale_id;
    v_new_values := jsonb_build_object('sale_date', v_value_date);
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
    select case
      when jsonb_typeof(sale.raw_payload->'source_images') = 'array'
        then sale.raw_payload->'source_images'
      else '[]'::jsonb
    end into v_source_images
    from public.auction_sales sale
    where sale.id = v_fact.sale_id;
    v_previous_values := jsonb_build_object(
      'raw_payload.source_images', v_sale.raw_payload->'source_images'
    );
    if not v_source_images @> jsonb_build_array(v_public_url) then
      v_source_images := v_source_images || jsonb_build_array(v_public_url);
    end if;
    update public.auction_sales sale
    set raw_payload = jsonb_set(
          coalesce(sale.raw_payload, '{}'::jsonb),
          '{source_images}',
          v_source_images,
          true
        ),
        updated_at = v_now
    where sale.id = v_fact.sale_id;
    v_new_values := jsonb_build_object('raw_payload.source_images', v_source_images);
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
              jsonb_build_object(
                'value', v_fact.proposed_value,
                'display_value', v_fact.display_value,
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
  'Noyau de publication d''un fait accepté de l''agent d''information : raw_payload.information_agent_verified_facts, une ligne de journal, et la fiche pour un champ que le registre des pièces ne tient pas (un champ tenu est écrit par la décision de l''administrateur et la projection). Occupation : libre, occupé ou loué seulement. Une pièce acceptée n''est jamais écrite dans auction_documents (politique 2026-11-29.1). Appelé seulement par review_information_agent_fact_candidate (auteur admin) et publish_information_agent_fact_auto (auteur auto, jamais pour une pièce).';

commit;

begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 20270102100000 : lecture des réponses de l'agent d'information.
--
-- 1. app_private.apply_information_agent_fact (redéfinition complète de 20261212100700, deux différences) :
--    accepter une date du même jour que celle de la fiche (heure de Paris) n'efface plus l'heure d'audience ; la
--    trace d'une visite ou d'un DPE accepté dans raw_payload ne garde que des identifiants, jamais le texte.
-- 2. app_private.information_agent_message_evidence_state : une pièce refusée à la réception (format non pris en
--    charge, trop lourde ; metadata.rejected_attachment_count) rend le message « unreadable », comme une pièce
--    illisible ; les pièces déposées sur le lien du même dossier comptent avec celles du message.
-- 3. app_private.information_agent_message_processed_for_publication : un dépôt sur le lien du dossier
--    (metadata.channel = 'portal'), qui n'a pas de traitement de réception, n'arrête plus la réponse par e-mail du
--    même dossier. Il ne devient pas publiable pour autant (not_email_reply). Même règle dans le moteur
--    (src/lib/information-agent/auto-publication-policy.ts), qui lit en plus son texte.
-- 4. public.get_sale_accepted_reply_facts(vente) : visite et classe de DPE ou de GES acceptées par une personne,
--    affichées sur la fiche. Lues dans les informations acceptées, jamais recopiées sur la vente : la collecte ne
--    peut pas les écraser, et la purge du dossier emporte l'affichage. Même règle d'accès et d'opposition que
--    public.get_sale_lawyer_pieces (20261212100000), opposition d'identité comprise.
--      * une visite est affichée telle qu'elle a été acceptée, adresses e-mail, liens et numéros masqués ;
--      * une valeur lue dans une pièce est rendue avec le type de la pièce et sa page ; sans page connue, elle ne
--        l'est pas. Une visite lue dans une pièce demande en plus un type connu (ni procès-verbal descriptif ni bail)
--        et une page hors des annexes.
-- 5. Administration (service_role seulement) : public.preview_information_agent_reply_facts (ce que la fiche
--    afficherait pour une information à relire), public.list_sale_accepted_reply_facts (ce qui est affiché) et
--    public.withdraw_sale_accepted_reply_fact (retirer une visite ou un DPE de la fiche, sans opposition).
-- 6. app_private.get_sale_lawyer_pieces (redéfinition complète de 20261212100000, une seule différence) : une
--    opposition par identité retire aussi la mention des pièces.
--
-- Aucune donnée n'est réécrite. Verrous : remplacement et création de fonctions, aucun verrou de table. Possible
-- pendant un import, et sans effet sur l'ancien code (mêmes signatures).
--
-- Ordre de déploiement : appliquer la migration AVANT le code (la fiche des abonnés lit la fonction du point 4).
--
-- Retour arrière : déployer d'abord le code qui n'appelle plus la fonction du point 4 et la supprimer
--   (drop function if exists public.get_sale_accepted_reply_facts(uuid);
--    drop function if exists app_private.get_sale_accepted_reply_facts(uuid);), avec celles du point 5
--   (drop function if exists public.withdraw_sale_accepted_reply_fact(uuid, uuid);
--    drop function if exists public.list_sale_accepted_reply_facts();
--    drop function if exists public.preview_information_agent_reply_facts(uuid[]);
--    drop function if exists app_private.information_agent_reply_facts_display(uuid[]);
--    drop function if exists app_private.information_agent_visit_display_text(text);),
--   puis recréer les quatre autres dans leur définition précédente (20261212100700, 20261211100000 et
--   20261212100000).

-- Garde de départ : le noyau porte le corps de 20261212100700, ou celui de cette migration (rejeu).
do $guard$
declare
  found_md5 text;
begin
  select md5(procedure_row.prosrc) into found_md5
    from pg_catalog.pg_proc procedure_row
   where procedure_row.oid =
     to_regprocedure('app_private.apply_information_agent_fact(uuid,text,uuid,text)');
  if found_md5 is distinct from '1825592bf1db845d5c3612129487bf4c'
    and found_md5 is distinct from '34203c54daf660e2f9fa2fd6c6ac8d9e'
  then
    raise exception using
      errcode = '55000',
      message = format(
        'Unexpected body for app_private.apply_information_agent_fact(uuid,text,uuid,text) (md5 %s).',
        found_md5
      );
  end if;
end;
$guard$;

-- 1. Noyau de publication --------------------------------------------------------------------------------------------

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
    -- La réponse ne donne qu'un jour. Même jour (heure de Paris) que la date de la fiche : l'heure d'audience connue
    -- est gardée ; autre jour : la fiche prend le jour, sans heure.
    if (v_sale.sale_date at time zone 'Europe/Paris')::date is distinct from v_value_date then
      update public.auction_sales sale set sale_date = v_value_date, updated_at = v_now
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

-- 2. Lecture du message ---------------------------------------------------------------------------------------------
-- Même règle que messageEvidenceState (auto-publication-policy.ts) : 'pending', 'unreadable' ou null (tout est lu).
create or replace function app_private.information_agent_message_evidence_state(p_message_id uuid)
returns text
language sql
stable
set search_path = ''
as $$
  with read_messages as (
    select own.id, own.metadata
    from public.information_agent_messages own
    where own.id = p_message_id
    union
    select deposit.id, deposit.metadata
    from public.information_agent_messages own
    join public.information_agent_messages deposit on deposit.case_id = own.case_id
    where own.id = p_message_id
      and deposit.direction = 'inbound'
      and deposit.metadata ->> 'channel' = 'portal'
  ),
  analyses as (
    select
      (extraction.status in ('queued', 'failed') and extraction.attempts < 3)
        or (
          extraction.status = 'processing'
          and (
            extraction.attempts < 3
            or extraction.locked_at >= pg_catalog.statement_timestamp() - interval '45 minutes'
          )
        ) as pending,
      not (
        extraction.status = 'completed'
        and coalesce(extraction.metadata #> '{reading,complete}', 'false'::jsonb) = 'true'::jsonb
      ) as incomplete
    from public.information_agent_evidence_extractions extraction
    where extraction.message_id in (select read_messages.id from read_messages)
  )
  select case
    when (select bool_or(analyses.pending) from analyses) then 'pending'
    when (select bool_or(analyses.incomplete) from analyses)
      -- Nombre de pièces refusées à la réception : absent ou 0 quand tout a été gardé.
      or exists (
        select 1 from read_messages
        where coalesce(read_messages.metadata ->> 'rejected_attachment_count', '0') <> '0'
      )
    then 'unreadable'
  end;
$$;

revoke all on function app_private.information_agent_message_evidence_state(uuid)
  from public, anon, authenticated, service_role;

-- 3. Message traité sans motif bloquant -----------------------------------------------------------------------------
-- Même règle que processedForPublication (auto-publication-policy.ts).
create or replace function app_private.information_agent_message_processed_for_publication(
  p_metadata jsonb,
  p_own_message boolean
)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    case p_metadata #>> '{inbound_processing,status}'
      when 'completed' then coalesce(pg_catalog.jsonb_typeof(p_metadata #> '{inbound_processing,reason}'), 'null') = 'null'
      when 'review' then p_metadata #>> '{inbound_processing,reason}' = 'candidate_or_attachment_review'
      when 'ignored' then not p_own_message and p_metadata #>> '{inbound_processing,reason}' = 'auto_reply'
      else not p_own_message
        and p_metadata ->> 'channel' = 'portal'
        and coalesce(pg_catalog.jsonb_typeof(p_metadata -> 'inbound_processing'), 'null') = 'null'
    end,
    false
  );
$$;

revoke all on function app_private.information_agent_message_processed_for_publication(jsonb, boolean)
  from public, anon, authenticated, service_role;

-- 4. Visite et DPE acceptés -----------------------------------------------------------------------------------------
-- Texte d'une visite tel que la fiche l'affiche : une ligne, 300 caractères au plus ; adresses e-mail, liens et toute
-- suite de 9 chiffres ou plus, quels que soient ses séparateurs, sont masqués. Une date, une heure ou une liste de
-- jours sans ambiguïté est gardée : deux marques l'encadrent le temps du masquage. Sans
-- ambiguïté : pas collée à d'autres chiffres, sauf à un numéro de téléphone complet. Dans le doute, l'heure est masquée
-- en entier avec le numéro : la fiche n'affiche ni numéro, ni heure tronquée.
create or replace function app_private.information_agent_visit_display_text(p_text text)
returns text
language plpgsql
immutable
set search_path = ''
as $function$
declare
  -- Espaces insécables (160, 8199, 8239) ramenées à une espace ; marques et caractères invisibles retirés.
  v_text text := pg_catalog.translate(
    coalesce(p_text, ''),
    pg_catalog.concat(
      pg_catalog.chr(160), pg_catalog.chr(8199), pg_catalog.chr(8239), '⟦⟧', pg_catalog.chr(8203),
      pg_catalog.chr(8204), pg_catalog.chr(8205), pg_catalog.chr(8288), pg_catalog.chr(65279)
    ),
    '   '
  );
  c_separator constant text := '[][ ,./()_:;*+|•·‐‑‒–—―-]';
  c_hour_mark constant text := ' ?h(?:eures?)?(?![[:alpha:]])';
  c_time constant text := '(?:[01]?[0-9]|2[0-3])(?:' || c_hour_mark || '(?: ?[0-5][0-9])?|:[0-5][0-9])';
  c_short_date constant text := '(?:0?[1-9]|[12][0-9]|3[01])[./-](?:0?[1-9]|1[0-2])[./-][23][0-9]';
  c_moments constant text := pg_catalog.format('(?:%1$s|%2$s)(?:[ ,;–-]{1,3}(?:%1$s|%2$s))*', c_short_date, c_time);
  c_phone constant text := pg_catalog.format(
    '(?:[+(]*(?:00)?33%1$s{0,4}(?:0%1$s{1,3})?[1-9]|[(]?0[1-9])(?:%1$s{0,4}[0-9]){8}', c_separator);
  c_day constant text := '(?:0?[1-9]|[12][0-9]|3[01])';
begin
  v_text := pg_catalog.regexp_replace(v_text, '[[:cntrl:][:space:]]+', ' ', 'g');
  v_text := pg_catalog.regexp_replace(v_text, '[^\s<>()]+@[^\s<>()]+', '(adresse masquée)', 'g');
  v_text := pg_catalog.regexp_replace(
    v_text, '[^\s<>()\[\]]+\s*[(\[]\s*(?:at|arobase|a)\s*[)\]]\s*[^\s<>()]+', '(adresse masquée)', 'gi');
  v_text := pg_catalog.regexp_replace(v_text, '(?:https?://|\mwww[.])\S+', '(lien masqué)', 'gi');
  -- « 10h.Me Martin », « 14h30.Paris » : un point sans espace après une heure ou devant « Me Nom » n'est pas un lien.
  v_text := pg_catalog.regexp_replace(
    v_text, '(\m[0-9]{1,2}h(?:[0-5][0-9])?[.])(?=[[:upper:]][[:lower:]]+(?![[:alnum:]./-]))', '\1⟧', 'g');
  v_text := pg_catalog.regexp_replace(v_text, '[.](?=Me [[:upper:]])', '.⟧', 'g');
  v_text := pg_catalog.regexp_replace(
    v_text,
    '\m[a-z0-9-]+(?:[.][a-z0-9-]+)*[.](?:fr|com|net|org|eu|info|immo|paris|pro|io|me|app|avocat|link|ly|gl)\M(?:/\S*)?',
    '(lien masqué)', 'gi');
  v_text := pg_catalog.regexp_replace(
    v_text, '(?<![0-9][ .,/:-]?)([0-3]?[0-9][./-][01]?[0-9][./-]20[2-3][0-9])(?![./-]?[0-9])', '⟦\1⟧', 'g');
  v_text := pg_catalog.regexp_replace(
    v_text,
    pg_catalog.format(
      '(?<![0-9]%1$s{0,4})(%2$s(?:, ?%2$s)+)(?=(?: (?:et|ou) %2$s)? (?:janv|f[ée]vr|mars|avr|mai|juin|juil|ao[ûu]t|sept|oct|nov|d[ée]c))',
      c_separator, c_day),
    '⟦\1⟧', 'gi');
  v_text := pg_catalog.regexp_replace(
    v_text,
    pg_catalog.format(
      '(?:(?<![0-9]%1$s{0,4})|(?<=(?<![0-9])%3$s%1$s{1,4}))(%2$s)(?:(?!%1$s{0,4}[0-9])|(?=%1$s{1,4}%3$s(?:%1$s{1,4}%3$s)*(?:(?!%1$s{0,4}[0-9])|%1$s{1,4}%2$s(?!%1$s{0,4}[0-9]))))',
      c_separator, c_moments, c_phone),
    '⟦\1⟧', 'gi');
  -- L'heure collée au numéro (« 14h06 12 34 56 78 ») part avec lui.
  v_text := pg_catalog.regexp_replace(
    v_text,
    pg_catalog.format(
      '(?<!⟦[^⟧]*)(?:\m[0-9]{1,2}%2$s%1$s{0,4})?[+(]*[0-9](?:%1$s{0,4}[0-9]){8,}(?:%2$s(?: ?[0-5][0-9])?)?',
      c_separator, c_hour_mark),
    '(numéro masqué)', 'gi');
  v_text := pg_catalog.btrim(pg_catalog.translate(v_text, '⟦⟧', ''));
  if pg_catalog.char_length(v_text) > 300 then
    -- Coupé entre deux mots, sans date ni heure entamée à la fin.
    v_text := pg_catalog.regexp_replace(pg_catalog.left(v_text, 299), '\s*\S*$', '');
    v_text := pg_catalog.regexp_replace(v_text, '(?:[\s,;:–-]+(?:[0-9]\S*|h(?:eures?)?|à))+$', '', 'i') || '…';
  end if;
  return v_text;
end;
$function$;

revoke all on function app_private.information_agent_visit_display_text(text)
  from public, anon, authenticated, service_role;

-- Visites et DPE désignés par leurs identifiants, tels que la fiche les afficherait, hors tout dossier frappé d'une
-- opposition. L'appelant choisit les informations et contrôle l'accès avant l'appel : rien d'autre n'est lu ni masqué.
-- value est nul quand la fiche n'affiche rien : classe illisible, page inconnue, visite lue dans une pièce écartée.
create or replace function app_private.information_agent_reply_facts_display(p_fact_ids uuid[])
returns table (
  fact_id uuid, sale_id uuid, fact_key text, value text, received_on date, from_lawyer boolean,
  document_type text, page_number integer, reviewed_by uuid, reviewed_at timestamptz, received_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $function$
  select
    fact.id, fact.sale_id, fact.fact_key,
    case
      when origin.from_piece and fact.source_page is null then null
      when fact.fact_key = 'energy_diagnostics' then nullif(pg_catalog.concat_ws(
        ', ',
        'DPE ' || pg_catalog.substring(
          fact.display_value, '\mDPE\s*:?\s*(?:classe\s+)?([A-G])(?=\s*(?:$|[][,;./·()-]|GES\M|et\M))'),
        'GES ' || pg_catalog.substring(
          fact.display_value, '\mGES\s*:?\s*(?:classe\s+)?([A-G])(?=\s*(?:$|[][,;./·()-]|DPE\M|et\M))')
      ), '')
      -- Une visite lue dans une pièce : type connu (ni procès-verbal descriptif ni bail) et page hors des annexes.
      when origin.from_piece and (
        app_private.sale_lawyer_piece_type(extraction.document_kind) is null
        or not app_private.information_agent_auto_publication_outside_annexes(
          extraction.metadata -> 'reading', fact.source_page, fact.evidence_excerpt)
      ) then null
      else nullif(app_private.information_agent_visit_display_text(fact.display_value), '')
    end as value,
    (coalesce(message.received_at, message.created_at) at time zone 'Europe/Paris')::date as received_on,
    -- L'avocat poursuivant contacté, authentifié ; un dépôt sur le lien du dossier ne prouve pas son auteur.
    case_row.recipient_kind = 'source_lawyer'
      and coalesce(message.metadata ->> 'channel', '') <> 'portal'
      and coalesce(message.metadata ->> 'sender_matches_recipient', '') = 'true'
      and coalesce(message.metadata #>> '{sender_authentication,dkim}', '') = 'pass'
      and coalesce(message.metadata #>> '{sender_authentication,dmarc}', '') = 'pass' as from_lawyer,
    case when origin.from_piece then app_private.sale_lawyer_piece_type(extraction.document_kind) end as document_type,
    case when origin.from_piece then fact.source_page end as page_number,
    fact.reviewed_by, fact.reviewed_at,
    coalesce(message.received_at, message.created_at) as received_at
  from public.information_agent_fact_candidates fact
  join public.information_agent_messages message on message.id = fact.message_id
  join public.information_agent_cases case_row on case_row.id = fact.case_id
  left join public.information_agent_evidence_assets asset on asset.id = fact.evidence_asset_id
  left join public.information_agent_evidence_extractions extraction on extraction.asset_id = asset.id
  -- Le corps du message relu par l'analyse est une pièce technique, pas une pièce de la vente. Une page sans pièce :
  -- la pièce a été supprimée depuis.
  cross join lateral (
    select (asset.id is not null or fact.source_page is not null)
      and coalesce(asset.metadata ->> 'evidence_kind', '') <> 'email_body' as from_piece
  ) origin
  where fact.id = any (p_fact_ids)
    and fact.fact_key in ('visit_information', 'energy_diagnostics')
    and message.direction = 'inbound'
    and coalesce(case_row.metadata ->> 'last_inbound_contact_opposed', 'false') = 'false'
    and not exists (
      select 1 from public.information_agent_contacts contact
      where contact.normalized_email = case_row.normalized_recipient_email
        and contact.opposition_status = 'opposed'
    )
    and not exists (
      select 1 from public.information_agent_messages other
      where other.case_id = case_row.id
        and coalesce(other.metadata ->> 'admin_handled_action', '') in ('record_opposition', 'wrong_recipient')
    )
    and not exists (
      select 1 from public.information_agent_missions mission
      where mission.case_id = case_row.id
        and app_private.information_agent_identity_is_blocked(mission.recipient_identity_keys)
    );
$function$;

revoke all on function app_private.information_agent_reply_facts_display(uuid[])
  from public, anon, authenticated, service_role;

-- La dernière valeur lisible acceptée par une personne pour chaque champ : un DPE récent illisible n'en masque pas un
-- plus ancien. Vente visible et accès du compte sont vérifiés dans la sélection, avant toute lecture du texte.
create or replace function app_private.get_sale_accepted_reply_facts(p_sale_id uuid)
returns table (
  fact_key text, value text, received_on date, from_lawyer boolean, document_type text, page_number integer
)
language sql
stable
security definer
set search_path = ''
as $function$
  select distinct on (shown.fact_key)
    shown.fact_key, shown.value, shown.received_on, shown.from_lawyer, shown.document_type, shown.page_number
  from app_private.information_agent_reply_facts_display(array(
    select fact.id
    from public.information_agent_fact_candidates fact
    where fact.sale_id = p_sale_id
      and app_private.auction_sale_is_publicly_visible(p_sale_id)
      and ((select public.has_analysis_access()) or app_private.current_user_unlocked_sale(p_sale_id))
      and fact.status = 'accepted'
      and fact.reviewed_by is not null
      and fact.fact_key in ('visit_information', 'energy_diagnostics')
  )) shown
  where shown.value is not null
  order by shown.fact_key, shown.received_at desc, shown.reviewed_at desc, shown.fact_id;
$function$;

comment on function app_private.get_sale_accepted_reply_facts(uuid) is
  'Visite et classe de DPE ou de GES reçues par l''agent d''information et acceptées par une personne, sans opposition : dernière valeur lisible de chaque champ (adresses e-mail, liens et numéros masqués), jour de réception, si elle vient de l''avocat poursuivant authentifié et, pour une valeur lue dans une pièce, le type de la pièce et la page. Seulement pour un compte qui reçoit déjà les pièces de la vente (offre Analyse, vente débloquée). Ni extrait, ni adresse, ni nom d''expéditeur.';

revoke all on function app_private.get_sale_accepted_reply_facts(uuid) from public, anon, authenticated;
grant execute on function app_private.get_sale_accepted_reply_facts(uuid) to authenticated, service_role;

create or replace function public.get_sale_accepted_reply_facts(p_sale_id uuid)
returns table (
  fact_key text, value text, received_on date, from_lawyer boolean, document_type text, page_number integer
)
language sql
stable
set search_path = ''
as $function$
  select accepted.fact_key, accepted.value, accepted.received_on, accepted.from_lawyer, accepted.document_type,
    accepted.page_number
  from app_private.get_sale_accepted_reply_facts(p_sale_id) accepted;
$function$;

revoke all on function public.get_sale_accepted_reply_facts(uuid) from public, anon;
grant execute on function public.get_sale_accepted_reply_facts(uuid) to authenticated, service_role;

comment on function public.get_sale_accepted_reply_facts(uuid) is
  'Visite et DPE reçus par l''agent d''information et acceptés par une personne, pour la fiche des abonnés. Vide pour un compte qui ne reçoit pas les pièces de la vente ; jamais exécutable par anon.';

-- 5. Administration --------------------------------------------------------------------------------------------------
-- Ce que la fiche afficherait pour une information à relire. Aucune ligne, ou value nul : la fiche n'affichera rien.
create or replace function public.preview_information_agent_reply_facts(p_fact_ids uuid[])
returns table (
  fact_id uuid, fact_key text, value text, received_on date, from_lawyer boolean, document_type text,
  page_number integer
)
language sql
stable
security definer
set search_path = ''
as $function$
  select shown.fact_id, shown.fact_key, shown.value, shown.received_on, shown.from_lawyer, shown.document_type,
    shown.page_number
  from app_private.information_agent_reply_facts_display(p_fact_ids) shown;
$function$;

revoke all on function public.preview_information_agent_reply_facts(uuid[]) from public, anon, authenticated;
grant execute on function public.preview_information_agent_reply_facts(uuid[]) to service_role;

comment on function public.preview_information_agent_reply_facts(uuid[]) is
  'Administration : texte exact que la fiche des abonnés afficherait pour une visite ou un DPE à relire (mêmes règles et mêmes masques que get_sale_accepted_reply_facts). Exécutable par service_role seulement.';

-- Ce que les fiches du catalogue affichent aujourd'hui : une ligne par vente et par champ.
create or replace function public.list_sale_accepted_reply_facts()
returns table (
  fact_id uuid, sale_id uuid, fact_key text, value text, received_on date, from_lawyer boolean, document_type text,
  page_number integer, reviewed_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $function$
  select latest.fact_id, latest.sale_id, latest.fact_key, latest.value, latest.received_on, latest.from_lawyer,
    latest.document_type, latest.page_number, latest.reviewed_at
  from (
    select distinct on (shown.sale_id, shown.fact_key) shown.*
    from app_private.information_agent_reply_facts_display(array(
      select fact.id
      from public.information_agent_fact_candidates fact
      where fact.status = 'accepted'
        and fact.reviewed_by is not null
        and fact.fact_key in ('visit_information', 'energy_diagnostics')
        and app_private.auction_sale_is_publicly_visible(fact.sale_id)
    )) shown
    where shown.value is not null
    order by shown.sale_id, shown.fact_key, shown.received_at desc, shown.reviewed_at desc, shown.fact_id
  ) latest
  order by latest.reviewed_at desc, latest.fact_id;
$function$;

revoke all on function public.list_sale_accepted_reply_facts() from public, anon, authenticated;
grant execute on function public.list_sale_accepted_reply_facts() to service_role;

comment on function public.list_sale_accepted_reply_facts() is
  'Administration : visites et DPE affichés sur les fiches du catalogue public, à retirer au besoin (withdraw_sale_accepted_reply_fact). Exécutable par service_role seulement.';

-- Retirer de la fiche. L'information cliquée doit être encore acceptée. Les valeurs acceptées plus anciennes du même
-- champ de la vente partent avec elle : elles ne réapparaissent pas. Une valeur plus récente, que l'administrateur n'a
-- pas vue, n'est jamais touchée (même ordre que l'affichage). Aucune opposition n'est enregistrée. Trace : l'information passe à « refusée », avec l'auteur et la
-- date du retrait (reviewed_by, reviewed_at, metadata.withdrawn_from_sale_at) ; l'auteur de l'acceptation reste au
-- journal (information_agent_fact_publications).
create or replace function public.withdraw_sale_accepted_reply_fact(p_reviewer_id uuid, p_fact_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_fact public.information_agent_fact_candidates%rowtype;
  v_received_at timestamptz;
  v_now timestamptz := pg_catalog.statement_timestamp();
  v_withdrawn uuid[];
begin
  if not exists (
    select 1 from public.user_profiles profile
    where profile.user_id = p_reviewer_id and profile.user_role = 'admin'
  ) then
    raise exception using errcode = '42501', message = 'Administrator review is required.';
  end if;
  select * into v_fact from public.information_agent_fact_candidates fact where fact.id = p_fact_id for update;
  if v_fact.id is null then
    raise exception using errcode = 'P0002', message = 'Information agent fact not found.';
  end if;
  if v_fact.fact_key not in ('visit_information', 'energy_diagnostics') then
    raise exception using errcode = '22023',
      message = 'Only an accepted visit or energy class can be withdrawn here.';
  end if;

  if v_fact.status <> 'accepted' then
    raise exception using errcode = '55000', message = 'Information agent fact is no longer accepted.';
  end if;
  select coalesce(message.received_at, message.created_at) into v_received_at
  from public.information_agent_messages message where message.id = v_fact.message_id;

  with withdrawn as (
    update public.information_agent_fact_candidates fact
    set status = 'rejected', reviewed_by = p_reviewer_id, reviewed_at = v_now,
        review_notes = 'Retiré de la fiche par un administrateur.',
        metadata = fact.metadata || pg_catalog.jsonb_build_object('withdrawn_from_sale_at', v_now),
        updated_at = v_now
    from public.information_agent_messages message
    where message.id = fact.message_id
      and fact.sale_id = v_fact.sale_id and fact.fact_key = v_fact.fact_key and fact.status = 'accepted'
      and (
        fact.id = v_fact.id
        or (coalesce(message.received_at, message.created_at), coalesce(fact.reviewed_at, '-infinity'), v_fact.id)
          <= (v_received_at, coalesce(v_fact.reviewed_at, '-infinity'), fact.id)
      )
    returning fact.id
  )
  select pg_catalog.array_agg(withdrawn.id) into v_withdrawn from withdrawn;

  update public.auction_sales sale
  set raw_payload = sale.raw_payload #- array['information_agent_verified_facts', v_fact.fact_key],
      updated_at = v_now
  where sale.id = v_fact.sale_id
    and sale.raw_payload #>> array['information_agent_verified_facts', v_fact.fact_key, 'fact_id']
      = any (v_withdrawn::text[]);

  return pg_catalog.jsonb_build_object(
    'sale_id', v_fact.sale_id, 'fact_key', v_fact.fact_key, 'withdrawn', pg_catalog.cardinality(v_withdrawn)
  );
end;
$function$;

revoke all on function public.withdraw_sale_accepted_reply_fact(uuid, uuid) from public, anon, authenticated;
grant execute on function public.withdraw_sale_accepted_reply_fact(uuid, uuid) to service_role;

comment on function public.withdraw_sale_accepted_reply_fact(uuid, uuid) is
  'Administration : retire de la fiche une visite ou un DPE accepté, sans enregistrer d''opposition ; refuse (55000) si elle n''est plus acceptée, ne touche jamais une valeur plus récente ; garde l''auteur et la date du retrait. Exécutable par service_role seulement.';

-- 6. Pièces transmises par l'avocat : opposition par identité ---------------------------------------------------------
create or replace function app_private.get_sale_lawyer_pieces(p_sale_id uuid)
returns table (document_type text, received_on date, page_count integer)
language sql
stable
security definer
set search_path = ''
as $function$
  select piece.document_type, piece.received_on, piece.page_count
  from (
    select distinct on (asset.sha256)
      app_private.sale_lawyer_piece_type(extraction.document_kind) as document_type,
      (coalesce(message.received_at, message.created_at) at time zone 'Europe/Paris')::date as received_on,
      case when extraction.page_count > 0 then extraction.page_count end as page_count
    from public.information_agent_evidence_assets asset
    join public.information_agent_evidence_extractions extraction on extraction.asset_id = asset.id
    join public.information_agent_messages message on message.id = asset.message_id
    join public.information_agent_cases case_row on case_row.id = asset.case_id
    where asset.sale_id = p_sale_id
      and app_private.auction_sale_is_publicly_visible(asset.sale_id)
      and ((select public.has_analysis_access()) or app_private.current_user_unlocked_sale(asset.sale_id))
      -- Une pièce, pas une photo (choix du webhook), qu'aucun administrateur n'a rejetée.
      and exists (
        select 1 from public.information_agent_fact_candidates fact
        where fact.evidence_asset_id = asset.id and fact.fact_key = 'document'
      )
      and asset.review_status <> 'rejected'
      -- Analyse terminée ; ni procès-verbal descriptif ni bail.
      and extraction.status = 'completed'
      and coalesce(extraction.document_kind, '') not in ('pv_huissier', 'bail')
      -- Expéditeur authentifié : l'adresse contactée, DKIM et DMARC « pass ».
      and message.direction = 'inbound'
      and (message.metadata ->> 'sender_matches_recipient') = 'true'
      and (message.metadata #>> '{sender_authentication,dkim}') = 'pass'
      and (message.metadata #>> '{sender_authentication,dmarc}') = 'pass'
      -- Dossier adressé à l'avocat poursuivant, sans opposition.
      and case_row.recipient_kind = 'source_lawyer'
      and coalesce(case_row.metadata ->> 'last_inbound_contact_opposed', 'false') = 'false'
      and not exists (
        select 1 from public.information_agent_contacts contact
        where contact.normalized_email = case_row.normalized_recipient_email
          and contact.opposition_status = 'opposed'
      )
      and not exists (
        select 1 from public.information_agent_messages other
        where other.case_id = case_row.id
          and coalesce(other.metadata ->> 'admin_handled_action', '') in ('record_opposition', 'wrong_recipient')
      )
      and not exists (
        select 1 from public.information_agent_missions mission
        where mission.case_id = case_row.id
          and app_private.information_agent_identity_is_blocked(mission.recipient_identity_keys)
      )
    order by asset.sha256, coalesce(message.received_at, message.created_at), asset.id
  ) piece
  order by piece.received_on, piece.document_type nulls last, piece.page_count nulls last;
$function$;

comment on function app_private.get_sale_lawyer_pieces(uuid) is
  'Pièces transmises par l''avocat poursuivant (expéditeur authentifié, sans opposition, analyse terminée, ni procès-verbal descriptif ni bail), mentionnées sans fichier : type de la pièce (liste fermée), jour de réception, nombre de pages. Seulement pour un compte qui reçoit déjà les pièces de la vente (offre Analyse, vente débloquée). Ni nom de fichier, ni contenu, ni chemin, ni adresse, ni nom.';

revoke all on function app_private.get_sale_lawyer_pieces(uuid) from public, anon, authenticated;
grant execute on function app_private.get_sale_lawyer_pieces(uuid) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;

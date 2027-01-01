begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 20270105002900 : réponses publiées sans relecture, pour tout professionnel au type établi, et visites datées.
--
--   1. Qui est le destinataire d'un dossier (public.information_agent_case_recipients), et qui écrit en son nom
--      (app_private.information_agent_contacted_sender) : seules définitions en base de ces deux règles.
--   2. à 4. Champs, conditions et journaux : la visite devient un champ éligible, à ses propres conditions.
--   5. à 7. Publication : un destinataire établi remplace « l'avocat poursuivant » ; les autres contrôles ne changent pas.
--   8. et 9. Affichage : qualité du professionnel, jamais son nom ; visite réduite à ses créneaux, retirée une fois passée
--      ou contredite (app_private.information_agent_visit_outdated).
--
-- Ordre : À APPLIQUER AVANT LE CODE, qui lit les fonctions de 1, 8 et 9. Le code précédent fonctionne sur cette base.
-- Verrous : remplacement de fonctions et de contraintes (ACCESS EXCLUSIVE bref). Aucune ligne écrite.
-- Retour arrière, par une nouvelle migration, APRÈS le retour du code : reprendre les définitions nommées ci-dessous. Une
-- ligne 'auto' d'un autre destinataire ou d'une visite empêche de reprendre les anciennes contraintes.

-- 1. Destinataire et expéditeur -----------------------------------------------------------------------------------------
-- Type établi du destinataire, ou nul : adresse saisie par l'équipe, greffe, rôle non établi.
-- Un autre professionnel que l'avocat n'a de type que si son message portait established_recipient_type, écrit par l'envoi
-- avec le texte qui annonce la publication sans relecture (announced) : un message plus ancien promettait une relecture.
-- RÈGLE LIÉE : types de REPLY_SENDERS (src/lib/lawyer-fact-sources.ts), test de concordance.
create function public.information_agent_case_recipients(p_case_ids uuid[])
returns table (case_id uuid, recipient_type text, announced boolean)
language sql
stable
set search_path = ''
as $$
  select
    case_row.id,
    case
      when case_row.recipient_kind = 'source_lawyer' then 'lawyer'
      when case_row.recipient_kind = 'source_contact'
        and sent.established_type in ('notary', 'state_service', 'judicial_officer', 'sale_organizer')
      then sent.established_type
    end,
    sent.established_type is not null
  from public.information_agent_cases case_row
  left join lateral (
    select message.metadata ->> 'established_recipient_type' as established_type
    from public.information_agent_messages message
    where message.case_id = case_row.id
      and message.direction = 'outbound'
      and message.message_kind = 'initial'
    order by message.created_at desc, message.id desc
    limit 1
  ) sent on true
  where case_row.id = any (p_case_ids);
$$;

revoke all on function public.information_agent_case_recipients(uuid[]) from public, anon, authenticated;
grant execute on function public.information_agent_case_recipients(uuid[]) to service_role;

comment on function public.information_agent_case_recipients(uuid[]) is
  'Type établi du destinataire de chaque dossier demandé (nul : sa réponse attend une relecture) et annonce, dans le message envoyé, de la publication des dates de visite. Rôle de service seul.';

-- L'adresse contactée, ou une adresse de la même structure (sender_same_structure, posé à la réception).
create function app_private.information_agent_contacted_sender(p_metadata jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(p_metadata ->> 'sender_matches_recipient', '') = 'true'
    or coalesce(p_metadata ->> 'sender_same_structure', '') = 'true';
$$;

revoke all on function app_private.information_agent_contacted_sender(jsonb)
  from public, anon, authenticated, service_role;

-- Créneaux d'une visite (proposed_value.slots : « AAAA-MM-JJ HH:MM » ou « AAAA-MM-JJ HH:MM-HH:MM »). Aucune ligne si un
-- seul est illisible : tous ou aucun.
create function app_private.information_agent_visit_slots(p_proposed jsonb)
returns table (label text, "position" bigint, day date, starts_at time, ends_at time)
language plpgsql
immutable
set search_path = ''
as $$
begin
  if pg_catalog.jsonb_typeof(p_proposed -> 'slots') is distinct from 'array'
    or pg_catalog.jsonb_array_length(p_proposed -> 'slots') not between 1 and 6
  then
    return;
  end if;
  if exists (
    select 1 from pg_catalog.jsonb_array_elements_text(p_proposed -> 'slots') item(value)
    where case
      when item.value !~ '^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(-\d{2}:\d{2})?$' then true
      when not pg_catalog.pg_input_is_valid(pg_catalog.left(item.value, 10), 'date')
        or not pg_catalog.pg_input_is_valid(pg_catalog.substring(item.value, 12, 5), 'time')
        or not pg_catalog.pg_input_is_valid(coalesce(nullif(pg_catalog.substring(item.value, 18, 5), ''), '00:00'), 'time')
      then true
      else pg_catalog.substring(item.value, 18, 5) <> ''
        and pg_catalog.substring(item.value, 18, 5) <= pg_catalog.substring(item.value, 12, 5)
    end
  ) then
    return;
  end if;
  return query
  select item.value, item.ordinality, pg_catalog.left(item.value, 10)::date,
    pg_catalog.substring(item.value, 12, 5)::time, nullif(pg_catalog.substring(item.value, 18, 5), '')::time
  from pg_catalog.jsonb_array_elements_text(p_proposed -> 'slots') with ordinality item;
end;
$$;

revoke all on function app_private.information_agent_visit_slots(jsonb)
  from public, anon, authenticated, service_role;

-- Texte affiché : les créneaux pas encore passés au lieu de la vente ; nul quand ils le sont tous.
create function app_private.information_agent_visit_slots_text(p_proposed jsonb, p_zone text)
returns text
language sql
stable
set search_path = ''
as $$
  select pg_catalog.string_agg(
    'le ' || pg_catalog.to_char(slot.day, 'DD/MM/YYYY')
      || case when slot.ends_at is null then ' à ' else ' de ' end || times.starts
      || coalesce(' à ' || times.ends, ''),
    ' ; ' order by slot.day, slot.starts_at
  ) || ', à confirmer auprès du contact'
  from app_private.information_agent_visit_slots(p_proposed) slot
  cross join lateral (
    select
      pg_catalog.regexp_replace(pg_catalog.to_char(slot.starts_at, 'FMHH24 "h" MI'), ' 00$', '') as starts,
      pg_catalog.regexp_replace(pg_catalog.to_char(slot.ends_at, 'FMHH24 "h" MI'), ' 00$', '') as ends
  ) times
  where slot.day + coalesce(slot.ends_at, slot.starts_at)
    > (pg_catalog.statement_timestamp() at time zone p_zone);
$$;

revoke all on function app_private.information_agent_visit_slots_text(jsonb, text)
  from public, anon, authenticated, service_role;

-- 2. Listes fermées, valeur jugée et conditions de la vente ---------------------------------------------------------
-- Définitions de 20261212100200 : la visite est un champ éligible, jugée par ses créneaux.
create or replace function app_private.information_agent_auto_publication_closed_lists()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'fields', pg_catalog.jsonb_build_array(
      'surface_m2', 'land_surface_m2', 'rooms_count', 'starting_price_eur', 'occupancy_status',
      'visit_information'
    ),
    'occupancy_values', pg_catalog.jsonb_build_array('vacant', 'occupied', 'rented'),
    'document_kinds', pg_catalog.jsonb_build_array('cahier_conditions_vente', 'conditions_vente'),
    'property_types', pg_catalog.jsonb_build_array(
      'house', 'apartment', 'building', 'commercial', 'mixed', 'land', 'parking', 'other'
    ),
    'starting_price_eur', pg_catalog.jsonb_build_array(1, 100000000)
  );
$$;

create or replace function app_private.information_agent_auto_publication_judged_value(
  p_fact_key text,
  p_proposed jsonb
)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case
    when p_fact_key in ('surface_m2', 'land_surface_m2', 'rooms_count') then
      pg_catalog.to_jsonb(app_private.information_agent_auto_publication_value(p_proposed))
    when p_fact_key = 'starting_price_eur' then (
      select pg_catalog.to_jsonb(price.value)
      from (
        select app_private.information_agent_auto_publication_value(p_proposed) as value,
          app_private.information_agent_auto_publication_closed_lists() -> 'starting_price_eur' as bounds
      ) price
      where price.value >= (price.bounds ->> 0)::numeric and price.value <= (price.bounds ->> 1)::numeric
    )
    when p_fact_key = 'occupancy_status'
      and pg_catalog.jsonb_typeof(p_proposed -> 'value') = 'string'
      and (app_private.information_agent_auto_publication_closed_lists() -> 'occupancy_values')
        ? pg_catalog.btrim(p_proposed ->> 'value')
      then pg_catalog.to_jsonb(pg_catalog.btrim(p_proposed ->> 'value'))
    when p_fact_key = 'visit_information' then (
      select pg_catalog.to_jsonb(pg_catalog.string_agg(slot.label, ', ' order by slot.position))
      from app_private.information_agent_visit_slots(p_proposed) slot
    )
  end;
$$;

-- Une visite ne dépend pas du type de bien.
create or replace function app_private.information_agent_auto_publication_sale_blocks(
  p_sale_id uuid,
  p_fact_key text
)
returns text[]
language plpgsql
stable
set search_path = ''
as $$
declare
  v_sale record;
  v_reasons text[] := '{}'::text[];
begin
  select sale.surface_m2, sale.app_surface_m2, sale.habitable_surface_m2, sale.carrez_surface_m2,
    sale.land_surface_m2, sale.rooms_count, sale.starting_price_eur, sale.occupancy_status, sale.property_type,
    coalesce(sale.quality_flags ? 'multi_lot_sale', false)
      or coalesce(pg_catalog.jsonb_typeof(sale.raw_payload -> 'source_lot_selection'), 'null') <> 'null'
      as multi_lot
  into v_sale
  from public.auction_sales sale
  where sale.id = p_sale_id;
  if not found then
    return array['input_unreadable']::text[];
  end if;
  if (p_fact_key = 'surface_m2' and (
        v_sale.surface_m2 is not null or v_sale.app_surface_m2 is not null
        or v_sale.habitable_surface_m2 is not null or v_sale.carrez_surface_m2 is not null))
    or (p_fact_key in ('land_surface_m2') and v_sale.land_surface_m2 is not null)
    or (p_fact_key = 'rooms_count' and v_sale.rooms_count is not null)
    or (p_fact_key = 'starting_price_eur' and v_sale.starting_price_eur is not null)
    or (p_fact_key = 'occupancy_status' and coalesce(v_sale.occupancy_status, 'unknown') <> 'unknown')
  then
    v_reasons := v_reasons || 'field_not_empty'::text;
  end if;
  if v_sale.multi_lot then
    v_reasons := v_reasons || 'multi_lot_sale'::text;
  end if;
  if p_fact_key is distinct from 'visit_information' and (
    v_sale.property_type is null
    or not (app_private.information_agent_auto_publication_closed_lists() -> 'property_types') ? v_sale.property_type
  ) then
    v_reasons := v_reasons || 'implausible_value'::text;
  end if;
  return v_reasons;
end;
$$;

-- 3. Conditions propres à une visite, et conditions de la source ------------------------------------------------------
-- Motifs : attachment_source (lue dans une pièce), statement_review_reason, publication_not_announced (le message envoyé
-- n'annonçait pas la reprise des dates de visite), visit_out_of_window (créneau passé, le jour de l'audience ou après, ou
-- date d'audience inconnue), et au regard des visites déjà acceptées : visit_conflict (texte libre, ou autre heure le même
-- jour, même si la fiche ne l'affiche plus) ou field_not_empty (la fiche affiche déjà tous les créneaux). Les visites de
-- l'annonce sont comparées par le moteur.
create function app_private.information_agent_auto_publication_visit_blocks(p_fact_id uuid)
returns text[]
language plpgsql
stable
set search_path = ''
as $$
declare
  v_fact record;
  v_now timestamp;
  v_hearing date;
  v_reasons text[] := '{}'::text[];
begin
  select fact.sale_id, fact.proposed_value, fact.evidence_asset_id, fact.metadata, recipient.announced,
    sale.sale_date, coalesce(sale.sale_procedure ->> 'sale_timezone', 'Europe/Paris') as zone
  into v_fact
  from public.information_agent_fact_candidates fact
  join public.auction_sales sale on sale.id = fact.sale_id
  left join public.information_agent_case_recipients(array[fact.case_id]) recipient on true
  where fact.id = p_fact_id;
  if not found then
    return array['input_unreadable']::text[];
  end if;
  v_now := pg_catalog.statement_timestamp() at time zone v_fact.zone;
  v_hearing := (v_fact.sale_date at time zone v_fact.zone)::date;

  if v_fact.evidence_asset_id is not null then
    v_reasons := v_reasons || 'attachment_source'::text;
  end if;
  if coalesce(v_fact.metadata -> 'review_reasons', '[]'::jsonb) <> '[]'::jsonb then
    v_reasons := v_reasons || 'statement_review_reason'::text;
  end if;
  if v_fact.announced is not true then
    v_reasons := v_reasons || 'publication_not_announced'::text;
  end if;
  if v_hearing is null or exists (
    select 1 from app_private.information_agent_visit_slots(v_fact.proposed_value) slot
    where slot.day + slot.starts_at <= v_now or slot.day >= v_hearing
  ) then
    v_reasons := v_reasons || 'visit_out_of_window'::text;
  end if;
  if exists (
    select 1
    from public.information_agent_fact_candidates shown
    left join app_private.information_agent_visit_slots(shown.proposed_value) old_slot on shown.reviewed_by is null
    where shown.sale_id = v_fact.sale_id and shown.fact_key = 'visit_information' and shown.status = 'accepted'
      and (
        old_slot.label is null
        or exists (
          select 1 from app_private.information_agent_visit_slots(v_fact.proposed_value) slot
          where slot.day = old_slot.day and slot.label <> old_slot.label
        )
      )
  ) then
    v_reasons := v_reasons || 'visit_conflict'::text;
  elsif not exists (
    select 1 from app_private.information_agent_visit_slots(v_fact.proposed_value) slot
    where not exists (
      select 1
      from app_private.information_agent_reply_facts_display(array(
        select accepted.id from public.information_agent_fact_candidates accepted
        where accepted.sale_id = v_fact.sale_id and accepted.fact_key = 'visit_information'
          and accepted.status = 'accepted'
      )) displayed
      join public.information_agent_fact_candidates shown on shown.id = displayed.fact_id
      cross join lateral app_private.information_agent_visit_slots(shown.proposed_value) old_slot
      where old_slot.label = slot.label
    )
  ) then
    v_reasons := v_reasons || 'field_not_empty'::text;
  end if;
  return v_reasons;
end;
$$;

revoke all on function app_private.information_agent_auto_publication_visit_blocks(uuid)
  from public, anon, authenticated, service_role;

-- Définition de 20270104230000, avec le destinataire établi, la visite, et la lecture du corps par l'IA qui ne compte pas
-- comme une seconde visite : la règle lit déjà toutes les dates du message.
create or replace function app_private.information_agent_auto_publication_source_blocks(p_fact_id uuid)
returns text[]
language plpgsql
stable
set search_path = ''
as $$
declare
  v_fact public.information_agent_fact_candidates%rowtype;
  v_value jsonb;
  v_asset record;
  v_extraction record;
  -- Lecture de la pièce du fait (nulle pour un fait du corps) : pages admissibles des autres valeurs.
  v_reading jsonb;
  v_reasons text[] := '{}'::text[];
begin
  select * into v_fact
  from public.information_agent_fact_candidates fact
  where fact.id = p_fact_id;
  if v_fact.id is null then
    return array['input_unreadable']::text[];
  end if;

  if v_fact.fact_key is null
    or not (app_private.information_agent_auto_publication_closed_lists() -> 'fields') ? v_fact.fact_key
  then
    v_reasons := v_reasons || 'field_not_eligible'::text;
  else
    v_value := app_private.information_agent_auto_publication_judged_value(v_fact.fact_key, v_fact.proposed_value);
    if v_value is null then
      v_reasons := v_reasons || 'implausible_value'::text;
    end if;
  end if;

  if not exists (
    select 1 from public.information_agent_case_recipients(array[v_fact.case_id]) recipient
    where recipient.recipient_type is not null
  ) then
    v_reasons := v_reasons || 'recipient_not_established'::text;
  end if;
  if v_fact.fact_key = 'visit_information' then
    v_reasons := v_reasons || app_private.information_agent_auto_publication_visit_blocks(v_fact.id);
  end if;

  if v_fact.evidence_asset_id is not null then
    select asset.id, asset.message_id, asset.metadata, asset.provider_attachment_id
    into v_asset
    from public.information_agent_evidence_assets asset
    where asset.id = v_fact.evidence_asset_id;
    if v_asset.id is null or v_asset.message_id is distinct from v_fact.message_id then
      v_reasons := v_reasons || 'input_unreadable'::text;
    elsif coalesce(v_asset.metadata ->> 'evidence_kind', '') = 'email_body' then
      v_reasons := v_reasons || 'semantic_only_body'::text;
    else
      if coalesce(v_asset.provider_attachment_id, '') like 'portal:%' then
        v_reasons := v_reasons || 'not_email_reply'::text;
      end if;
      -- Vente exclue de la lecture des pièces : rien n'est publié d'une pièce, même lue avant l'exclusion.
      if cardinality(public.sales_excluded_from_document_reading(array[v_fact.sale_id])) > 0 then
        v_reasons := v_reasons || 'attachment_reading_excluded'::text;
      end if;
      select extraction.status, extraction.document_kind, extraction.metadata, extraction.extracted_facts
      into v_extraction
      from public.information_agent_evidence_extractions extraction
      where extraction.asset_id = v_asset.id;
      if not found then
        v_reasons := v_reasons || 'attachment_unreadable'::text;
      else
        v_reading := v_extraction.metadata -> 'reading';
        -- Pièce lue par l'IA, page source comprise. reading.complete vrai : l'IA a lu toutes les pages qu'elle devait lire,
        -- c'est-à-dire, pour une lecture filtrée (reading.scope = 'filtered_v1', toujours écrit quand le filtre des pages
        -- s'applique), toutes les pages retenues par le filtre et son échantillon de contrôle, pas les pages écartées
        -- (clauses types, annexes) ; sans filtre, toutes les pages de texte. Une contradiction que seule l'IA aurait
        -- vue sur une page écartée n'est pas détectée (les règles, elles, lisent toutes les pages).
        if v_extraction.status is distinct from 'completed'
          or coalesce(v_extraction.metadata #> '{reading,complete}', 'false'::jsonb) <> 'true'::jsonb
          or v_fact.source_page is null
          or pg_catalog.jsonb_typeof(v_extraction.metadata #> '{reading,model_pages}') is distinct from 'array'
          or not (
            (v_extraction.metadata #> '{reading,model_pages}') @> pg_catalog.jsonb_build_array(v_fact.source_page)
          )
        then
          v_reasons := v_reasons || 'attachment_unreadable'::text;
        end if;
        -- Fait lu par l'IA, citation retrouvée sur la page (le worker ne garde un fait de l'IA qu'avec elle).
        if coalesce(v_fact.extraction_method, '') not like 'semantic%'
          or coalesce(pg_catalog.btrim(v_fact.evidence_excerpt), '') = ''
        then
          v_reasons := v_reasons || 'semantic_not_confirmed'::text;
        end if;
        -- Type de pièce de la liste fermée (un type nul ou autre, dont procès-verbal descriptif, bail ou diagnostic,
        -- est refusé).
        if v_extraction.document_kind is null
          or not (app_private.information_agent_auto_publication_closed_lists() -> 'document_kinds')
            ? v_extraction.document_kind
        then
          v_reasons := v_reasons || 'attachment_kind_excluded'::text;
        end if;
        -- Page source hors d'une annexe procès-verbal ou bail (information_agent_auto_publication_outside_annexes) ; refus
        -- dans le doute.
        if not app_private.information_agent_auto_publication_outside_annexes(
          v_extraction.metadata -> 'reading', v_fact.source_page, v_fact.evidence_excerpt
        ) then
          v_reasons := v_reasons || 'source_page_in_pv_or_lease'::text;
        end if;
        -- Page de l'échantillon de contrôle du filtre des pages : jamais publiée ; lecture filtrée sans échantillon lisible :
        -- refus aussi.
        if (v_reading ->> 'scope') = 'filtered_v1'
          and (
            pg_catalog.jsonb_typeof(v_reading #> '{page_filter,sample}') is distinct from 'array'
            or (v_reading #> '{page_filter,sample}') @> pg_catalog.jsonb_build_array(v_fact.source_page)
          )
        then
          v_reasons := v_reasons || 'source_page_in_control_sample'::text;
        end if;
        -- Le worker l'écrit à chaque lecture : absent, il ne prouve rien.
        if (v_extraction.metadata #> '{reading,prompt_injection_seen}') is distinct from 'false'::jsonb then
          v_reasons := v_reasons || 'possible_manipulation'::text;
        end if;
        -- Motif de relecture posé par la lecture sur le fait (citation douteuse, désaccord…) : jamais publié seul.
        if coalesce(v_fact.metadata -> 'review_reasons', '[]'::jsonb) <> '[]'::jsonb then
          v_reasons := v_reasons || 'statement_review_reason'::text;
        end if;
        -- Aucune autre valeur pour ce champ dans la pièce : faits des règles et de l'IA gardés par l'analyse, et
        -- valeurs des règles gardées hors des faits (metadata.rule_signals : occupation, type de bien d'un cahier),
        -- sauf une valeur lue sur une page exclue de la pièce (annexe, procès-verbal, bail, occupant nommé :
        -- information_agent_auto_publication_excluded_page).
        if v_value is not null and (
          pg_catalog.jsonb_typeof(v_extraction.extracted_facts) is distinct from 'array'
          or coalesce(pg_catalog.jsonb_typeof(v_extraction.metadata -> 'rule_signals'), 'array') <> 'array'
          or exists (
            select 1
            from pg_catalog.jsonb_array_elements(
              v_extraction.extracted_facts || coalesce(v_extraction.metadata -> 'rule_signals', '[]'::jsonb)
            ) item
            where item ->> 'fact_key' = v_fact.fact_key
              and app_private.information_agent_auto_publication_judged_value(
                v_fact.fact_key, item -> 'proposed_value'
              ) is distinct from v_value
              and not app_private.information_agent_auto_publication_excluded_page(
                v_reading, item -> 'source_page', v_fact.fact_key
              )
          )
        ) then
          v_reasons := v_reasons || 'other_value_in_reply'::text;
        end if;
      end if;
    end if;
  end if;

  -- Professionnel opposé, sous cette adresse ou une autre (corps et pièces).
  if cardinality(public.information_agent_opposed_cases(array[v_fact.case_id])) > 0 then
    v_reasons := v_reasons || 'contact_opposed'::text;
  end if;

  -- Aucun autre fait du message pour ce champ (corps et pièces, tout statut), QUELLE QUE SOIT sa valeur : la réponse
  -- dit deux fois le champ, relecture humaine (même règle que le moteur), sauf un fait de la même pièce lu sur une de
  -- ses pages exclues (information_agent_auto_publication_excluded_page) ; ni d'autre valeur dans un fait en attente d'un autre message de la vente.
  if exists (
    select 1
    from public.information_agent_fact_candidates other
    where other.message_id = v_fact.message_id
      and other.fact_key = v_fact.fact_key
      and other.id <> v_fact.id
      and not (
        other.evidence_asset_id is not distinct from v_fact.evidence_asset_id
        and app_private.information_agent_auto_publication_excluded_page(
          v_reading, pg_catalog.to_jsonb(other.source_page), v_fact.fact_key
        )
      )
      and not (
        v_fact.fact_key = 'visit_information' and exists (
          select 1 from public.information_agent_evidence_assets body
          where body.id = other.evidence_asset_id and body.metadata ->> 'evidence_kind' = 'email_body'
        )
      )
  ) then
    v_reasons := v_reasons || 'other_value_in_reply'::text;
  end if;
  if v_value is not null and exists (
    select 1
    from public.information_agent_fact_candidates other
    where other.sale_id = v_fact.sale_id
      and other.fact_key = v_fact.fact_key
      and other.id <> v_fact.id
      and other.message_id <> v_fact.message_id
      and other.status = 'pending'
      and app_private.information_agent_auto_publication_judged_value(other.fact_key, other.proposed_value)
        is distinct from v_value
  ) then
    v_reasons := v_reasons || 'other_value_for_sale'::text;
  end if;

  return app_private.information_agent_auto_publication_distinct_reasons(v_reasons);
end;
$$;

-- 4. Journaux : champs, valeur et motifs admis ------------------------------------------------------------------------
alter table public.information_agent_auto_publication_arbitrations
  drop constraint if exists information_agent_auto_publication_arbitrations_fact_key_check;
alter table public.information_agent_auto_publication_arbitrations
  add constraint information_agent_auto_publication_arbitrations_fact_key_check check (
    fact_key in (
      'surface_m2', 'land_surface_m2', 'rooms_count', 'starting_price_eur', 'occupancy_status', 'visit_information'
    )
  );
alter table public.information_agent_auto_publication_arbitrations
  drop constraint if exists information_agent_auto_publication_arbitrations_value_shape;
-- Valeur jugée : un nombre, l'occupation de la liste fermée, ou les créneaux d'une visite (chiffres seuls).
alter table public.information_agent_auto_publication_arbitrations
  add constraint information_agent_auto_publication_arbitrations_value_shape check (
    case fact_key
      when 'occupancy_status' then
        value is null and value_text is not null and value_text in ('vacant', 'occupied', 'rented')
      when 'visit_information' then
        value is null and value_text is not null and value_text ~ '^[0-9][0-9 :,-]{15,160}$'
      else value is not null and value_text is null
    end
  );
comment on column public.information_agent_auto_publication_arbitrations.value_text is
  'Valeur jugée d''une occupation (vacant, occupied, rented) ou créneaux d''une visite ; nulle pour les champs numériques, jugés par value.';

alter table public.information_agent_auto_publication_decisions
  drop constraint if exists information_agent_auto_publication_decisions_eligible_check;
alter table public.information_agent_auto_publication_decisions
  drop constraint if exists information_agent_auto_publication_decisions_reasons_check;
alter table public.information_agent_auto_publication_decisions
  -- Liste fermée des champs éligibles : même liste que AUTO_PUBLICATION_ELIGIBLE_FIELDS (test de concordance).
  add constraint information_agent_auto_publication_decisions_eligible_check check (
    outcome not in ('would_publish', 'published')
    or fact_key in ('surface_m2', 'land_surface_m2', 'rooms_count', 'starting_price_eur', 'occupancy_status',
      'visit_information')
  ),
  -- Codes de motifs : même liste que AUTO_PUBLICATION_REASON_LABELS (test de concordance) ; les anciens codes restent
  -- admis pour les lignes déjà écrites.
  add constraint information_agent_auto_publication_decisions_reasons_check check (
    cardinality(reasons) <= 32
    and array_position(reasons, null) is null
    and reasons <@ array[
      'input_unreadable', 'field_not_eligible', 'candidate_not_pending', 'not_email_reply',
      'sender_not_contacted_address', 'sender_not_authenticated', 'reply_outside_window',
      'recipient_not_lawyer', 'case_not_replied', 'attachment_source', 'semantic_only_body',
      'semantic_not_confirmed', 'other_value_in_reply', 'other_value_for_sale',
      'later_message_in_case', 'statement_review_reason', 'reply_in_review', 'possible_manipulation',
      'do_not_publish_requested', 'private_person_named', 'field_not_empty',
      'field_already_filled_in_simulation', 'implausible_value', 'daily_cap_reached',
      'case_cap_reached', 'other_message_in_case', 'contact_opposed', 'multi_lot_sale', 'arbiter_pending',
      'arbiter_unavailable', 'arbiter_declined', 'arbiter_value_mismatch', 'publication_failed',
      'evidence_pending', 'attachment_unreadable', 'arbiter_skipped', 'publication_deferred',
      'attachment_kind_excluded', 'source_page_in_pv_or_lease', 'source_page_in_control_sample',
      'attachment_reading_excluded', 'recipient_not_established', 'publication_not_announced', 'visit_out_of_window',
      'visit_conflict'
    ]::text[]
  );

-- Publication automatique : un destinataire trouvé dans l'annonce, jamais une adresse saisie à la main. Son type est
-- contrôlé par la RPC de publication.
alter table public.information_agent_fact_publications
  drop constraint if exists information_agent_fact_publications_auto_shape;
alter table public.information_agent_fact_publications
  add constraint information_agent_fact_publications_auto_shape check (
    actor_kind <> 'auto' or (
      actor_id is null and policy_version ~ '^auto_publication_v[0-9]{1,4}$'
      and recipient_kind in ('source_lawyer', 'source_contact')
    )
  );
alter table public.auction_fact_claim_decisions
  drop constraint if exists auction_fact_claim_decisions_auto_shape;
alter table public.auction_fact_claim_decisions
  add constraint auction_fact_claim_decisions_auto_shape check (
    publication_mode <> 'auto' or (
      decision = 'accepted' and actor_kind = 'system' and actor_id is null
      and information_agent_fact_id is not null and supersedes_decision_id is null
      and lot_attachment = 'single_lot' and recipient_kind in ('source_lawyer', 'source_contact')
    )
  );

-- 5. Noyau de publication : expéditeur et type du destinataire --------------------------------------------------------
-- Définition de 20270104155000 : la réponse d'un tiers n'est attribuée à aucun destinataire, quel que soit son type.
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
  v_recipient_type text;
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
  app_private.information_agent_contacted_sender(message.metadata)
  into v_received_at, v_sender_matches
  from public.information_agent_messages message
  where message.id = v_fact.message_id;

  -- Destinataire du dossier : seul « source_lawyer » est l'avocat poursuivant ; un autre type, établi à l'envoi, suit.
  select case_row.recipient_kind, recipient.recipient_type into v_recipient_kind, v_recipient_type
  from public.information_agent_cases case_row
  left join public.information_agent_case_recipients(array[v_fact.case_id]) recipient on recipient.case_id = case_row.id
  where case_row.id = v_fact.case_id;
  if v_recipient_kind is null then
    raise exception using errcode = 'P0002', message = 'Information agent case not found.';
  end if;
  -- Une réponse n'est attribuée au destinataire du dossier (mention de la fiche, libellé d'une pièce) que si son
  -- expéditeur est le contact sollicité. Expéditeur différent, réponse consignée à la main (téléphone,
  -- courrier) : « unverified_sender » dans raw_payload, jamais de mention. Le journal garde le destinataire du
  -- dossier.
  v_attributed_kind := case
    when not coalesce(v_sender_matches, false) then 'unverified_sender'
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
                'recipient_kind', v_attributed_kind,
                'recipient_type', case when v_sender_matches then v_recipient_type end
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

-- 6. Décision automatique du registre --------------------------------------------------------------------------------
-- Définition de 20261212100200, pour tout destinataire établi ; le type est contrôlé avant, par la publication.
create or replace function app_private.accept_information_agent_claim_automatically(
  p_claim_id uuid,
  p_policy_version text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '3s'
as $$
declare
  v_claim record;
  v_fact_id uuid;
  v_fact record;
  v_publication record;
  v_sale record;
  v_decision_id uuid;
  v_projection jsonb;
  -- Champ tenu par le registre (surface, terrain, pièces, occupation) ; la mise à prix ne l'est pas : sa décision
  -- est enregistrée, non affichée, comme celle d'un administrateur.
  v_tracked boolean;
begin
  if p_claim_id is null or p_policy_version is null
    or p_policy_version !~ '^auto_publication_v[0-9]{1,4}$'
  then
    raise exception using errcode = '22023', message = 'invalid_argument';
  end if;
  -- Échec fermé : pas d'écriture du registre sans ses déclencheurs.
  perform app_private.assert_fact_registry_triggers();

  select claim.auction_sale_id, claim.field_key, claim.value_jsonb, claim.evidence_kind, claim.extractor_name,
    claim.evidence_locator
  into v_claim
  from public.auction_fact_claims claim
  where claim.id = p_claim_id;
  if not found then
    raise exception using errcode = 'P0002', message = 'claim_not_found';
  end if;
  if v_claim.auction_sale_id is null then
    raise exception using errcode = '55000', message = 'claim_detached';
  end if;
  -- Observation du pont de l'agent, d'une réponse d'avocat par e-mail (son corps, ou une de ses pièces jointes),
  -- et rien d'autre.
  if v_claim.extractor_name is distinct from 'information_agent'
    or v_claim.evidence_kind is null
    or v_claim.evidence_kind not in ('professional_email', 'email_attachment')
    or app_private.fact_claim_source_kind(
      v_claim.evidence_kind, v_claim.extractor_name, v_claim.evidence_locator
    ) is distinct from 'lawyer_email'
    or coalesce(v_claim.evidence_locator ->> 'information_agent_fact_id', '')
      !~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
  then
    raise exception using errcode = '55000', message = 'origin_not_automatic';
  end if;
  v_fact_id := (v_claim.evidence_locator ->> 'information_agent_fact_id')::uuid;

  -- L'observation porte la vente et la valeur du fait (jamais une autre), et l'origine de sa source : le corps
  -- (professional_email) pour un fait sans pièce, une pièce jointe (email_attachment) sinon.
  select fact.sale_id, fact.evidence_asset_id,
    app_private.information_agent_auto_publication_judged_value(fact.fact_key, fact.proposed_value) as value
  into v_fact
  from public.information_agent_fact_candidates fact
  where fact.id = v_fact_id;
  if not found
    or v_fact.sale_id is distinct from v_claim.auction_sale_id
    or v_fact.value is null
    or v_claim.value_jsonb is distinct from v_fact.value
    or (v_claim.evidence_kind = 'professional_email') is distinct from (v_fact.evidence_asset_id is null)
  then
    raise exception using errcode = '55000', message = 'claim_does_not_match_fact';
  end if;

  -- Le fait a été publié automatiquement, avec cette version, pour un destinataire trouvé dans l'annonce.
  select publication.recipient_kind, publication.response_received_at
  into v_publication
  from public.information_agent_fact_publications publication
  where publication.fact_id = v_fact_id
    and publication.actor_kind = 'auto'
    and publication.policy_version = p_policy_version
  order by publication.published_at desc, publication.id desc
  limit 1;
  if not found or v_publication.recipient_kind not in ('source_lawyer', 'source_contact') then
    raise exception using errcode = '55000', message = 'not_published_automatically';
  end if;

  -- La vente d'abord, puis l'observation (même ordre que la décision d'un administrateur).
  if not app_private.lock_sale_for_registry(v_claim.auction_sale_id) then
    raise exception using errcode = 'P0002', message = 'sale_not_found';
  end if;
  perform 1 from public.auction_fact_claims claim
  where claim.id = p_claim_id and claim.auction_sale_id = v_claim.auction_sale_id
  for no key update;
  if not found then
    raise exception using errcode = '40001', message = 'retry';
  end if;
  if exists (
    select 1 from public.auction_fact_claim_decisions decision where decision.claim_id = p_claim_id
  ) then
    raise exception using errcode = '55000', message = 'already_decided';
  end if;

  -- Champ du registre : il le tient pour une réponse d'avocat, et la valeur est une valeur qu'il peut tenir. Champ hors
  -- du registre : seulement la mise à prix (sale.starting_price_eur), et l'origine « email d'avocat » doit pouvoir
  -- tenir au moins un champ (même règle que la décision d'un administrateur) ; la décision est enregistrée, rien
  -- n'est tenu.
  v_tracked := exists (
    select 1 from public.auction_fact_fields field where field.field_key = v_claim.field_key
  );
  if v_tracked then
    if not exists (
      select 1
      from public.auction_fact_fields field
      join public.auction_fact_source_precedence precedence on precedence.field_key = field.field_key
      where field.field_key = v_claim.field_key
        and field.hold_enabled
        and precedence.source_kind = 'lawyer_email'
        and precedence.can_hold
    ) then
      raise exception using errcode = '55000', message = 'origin_cannot_hold';
    end if;
    if app_private.sale_field_claim_value(v_claim.field_key, v_claim.value_jsonb) is null then
      raise exception using errcode = '22023', message = 'invalid_argument';
    end if;
  elsif v_claim.field_key is distinct from 'sale.starting_price_eur' then
    raise exception using errcode = '55000', message = 'field_not_applicable';
  elsif not exists (
    select 1
    from public.auction_fact_source_precedence precedence
    where precedence.source_kind = 'lawyer_email'
      and precedence.can_hold
  ) then
    raise exception using errcode = '55000', message = 'origin_cannot_hold';
  end if;

  -- Vente à un seul lot (seul rattachement qu'une décision sans personne peut dire), et pas de surface bâtie
  -- sur un terrain.
  select app_private.sale_is_land_sale(
      sale.property_type, sale.surface_scope, sale.app_surface_kind, sale.held_fields
    ) as land,
    coalesce(sale.quality_flags ? 'multi_lot_sale', false)
      or coalesce(pg_catalog.jsonb_typeof(sale.raw_payload -> 'source_lot_selection'), 'null') <> 'null'
      as multi_lot
  into v_sale
  from public.auction_sales sale
  where sale.id = v_claim.auction_sale_id;
  if v_sale.multi_lot then
    raise exception using errcode = '55000', message = 'multi_lot_sale';
  end if;
  if v_claim.field_key in ('property.surface_m2') and v_sale.land then
    raise exception using errcode = '55000', message = 'field_not_applicable';
  end if;

  insert into public.auction_fact_claim_decisions (
    claim_id, sale_id, field_key, decision, lot_attachment, actor_kind, actor_id, information_agent_fact_id,
    recipient_kind, received_at, publication_mode, policy_version
  ) values (
    p_claim_id, v_claim.auction_sale_id, v_claim.field_key, 'accepted', 'single_lot', 'system', null, v_fact_id,
    v_publication.recipient_kind, v_publication.response_received_at, 'auto', p_policy_version
  )
  returning id into v_decision_id;

  -- Projection de toute la vente, dans la même transaction.
  v_projection := app_private.project_sale_fields(v_claim.auction_sale_id, null, true);

  return pg_catalog.jsonb_build_object(
    'claim_id', p_claim_id,
    'decision_id', v_decision_id,
    'sale_id', v_claim.auction_sale_id,
    'field_key', v_claim.field_key,
    'state', v_projection #> array['fields', v_claim.field_key, 'state']
  );
end;
$$;

-- 7. Faits à juger et publication --------------------------------------------------------------------------------------
-- Définition de 20261212100600 : le type du destinataire est lu par source_blocks ; un arbitre d'avant cette migration
-- ne reçoit pas de visite.
create or replace function public.list_information_agent_facts_to_arbitrate(
  p_prompt_version text,
  p_limit integer
)
returns table (
  fact_id uuid,
  case_id uuid,
  message_id uuid,
  sale_id uuid,
  fact_key text,
  value numeric,
  value_text text,
  evidence_asset_id uuid,
  source_page integer
)
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_mode text;
begin
  if p_prompt_version is null or p_prompt_version !~ '^auto_publication_arbiter_v[0-9]{1,4}$' then
    raise exception using errcode = '22023', message = 'Invalid prompt version.';
  end if;
  if p_limit is null or p_limit < 1 or p_limit > 200 then
    raise exception using errcode = '22023', message = 'The limit must be between 1 and 200.';
  end if;
  select settings.mode into v_mode
  from public.information_agent_auto_publication_settings settings
  where settings.singleton;
  if v_mode is null or v_mode not in ('simulation', 'auto') then
    return;
  end if;

  return query
  select fact.id, fact.case_id, fact.message_id, fact.sale_id, fact.fact_key, candidate.value_number,
    candidate.value_text, fact.evidence_asset_id, fact.source_page
  from public.information_agent_fact_candidates fact
  cross join lateral (
    select app_private.information_agent_auto_publication_judged_value(fact.fact_key, fact.proposed_value) as value
  ) judged
  cross join lateral (
    select
      case when pg_catalog.jsonb_typeof(judged.value) = 'number' then (judged.value #>> '{}')::numeric end
        as value_number,
      case when pg_catalog.jsonb_typeof(judged.value) = 'string' then judged.value #>> '{}' end as value_text
  ) candidate
  join public.information_agent_messages message on message.id = fact.message_id
  join public.information_agent_cases case_row on case_row.id = fact.case_id
  where fact.status = 'pending'
    and fact.reviewed_by is null
    and (app_private.information_agent_auto_publication_closed_lists() -> 'fields') ? fact.fact_key
    and (
      p_prompt_version <> 'auto_publication_arbiter_v1'
      or (fact.fact_key in ('surface_m2', 'land_surface_m2', 'rooms_count') and fact.evidence_asset_id is null)
    )
    and (
      fact.fact_key <> 'visit_information'
      or p_prompt_version not in ('auto_publication_arbiter_v1', 'auto_publication_arbiter_v2')
    )
    and fact.created_at >= pg_catalog.statement_timestamp() - interval '45 days'
    and judged.value is not null
    -- Minimisation : rien n'est envoyé à Haiku pour une réponse qui ne peut pas être publiée.
    and message.direction = 'inbound'
    and (message.metadata ->> 'imported_manually') = 'false'
    and coalesce(message.metadata ->> 'channel', 'email') = 'email'
    and app_private.information_agent_contacted_sender(message.metadata)
    and (message.metadata #>> '{sender_authentication,dkim}') = 'pass'
    and (message.metadata #>> '{sender_authentication,dmarc}') = 'pass'
    and case_row.status in ('replied', 'review')
    and coalesce(case_row.metadata ->> 'last_inbound_contact_opposed', 'false') = 'false'
    and not exists (
      select 1 from public.information_agent_contacts contact
      where contact.normalized_email = case_row.normalized_recipient_email
        and contact.opposition_status = 'opposed'
    )
    and cardinality(app_private.information_agent_auto_publication_sale_blocks(fact.sale_id, fact.fact_key)) = 0
    and app_private.information_agent_message_evidence_state(fact.message_id) is null
    -- Source du fait : corps, ou pièce jointe lue en entier par l'IA, citation retrouvée ; aucune autre valeur.
    and cardinality(app_private.information_agent_auto_publication_source_blocks(fact.id)) = 0
    and not exists (
      select 1 from public.information_agent_auto_publication_arbitrations verdict
      where verdict.fact_id = fact.id and verdict.prompt_version = p_prompt_version
        and verdict.value is not distinct from candidate.value_number
        and verdict.value_text is not distinct from candidate.value_text
        and (
          verdict.status in ('completed', 'skipped')
          or verdict.recorded_at > pg_catalog.statement_timestamp() - interval '1 hour'
        )
    )
    and (
      select count(*) from public.information_agent_auto_publication_arbitrations verdict
      where verdict.fact_id = fact.id and verdict.prompt_version = p_prompt_version
        and verdict.value is not distinct from candidate.value_number
        and verdict.value_text is not distinct from candidate.value_text
        -- Verdict de l'ancienne règle (avant le 01/12/2026) : un pied sans prestataire enregistré comptait comme
        -- Replicate. Il ne compte plus parmi les 3 permis : le fait est jugé par le prestataire actuel.
        and not (
          verdict.error_code is not distinct from 'AI_PROVIDER_MISMATCH'
          and app_private.information_agent_footer_ai_provider(fact.case_id) is null
        )
    ) < 3
  order by fact.created_at asc, fact.id asc
  limit p_limit;
end;
$$;

-- Définition de 20270104230000 : expéditeur contacté ou de la même structure ; une visite n'a pas de champ au registre, sa
-- publication s'arrête au noyau et au journal.
create or replace function public.publish_information_agent_fact_auto(
  p_fact_id uuid,
  p_fact_key text,
  p_policy_version text,
  p_arbiter_version text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '3s'
as $$
declare
  v_mode text;
  v_fact public.information_agent_fact_candidates%rowtype;
  v_message record;
  v_case record;
  v_arbitration record;
  v_value jsonb;
  v_reasons text[] := '{}'::text[];
  v_day_start timestamptz;
  v_claim_id uuid;
  v_registry jsonb;
  v_evidence text;
begin
  if p_policy_version is null or p_policy_version !~ '^auto_publication_v[0-9]{1,4}$' then
    raise exception using errcode = '22023', message = 'Invalid policy version.';
  end if;
  if p_arbiter_version is null or p_arbiter_version !~ '^auto_publication_arbiter_v[0-9]{1,4}$' then
    raise exception using errcode = '22023', message = 'Invalid arbiter version.';
  end if;

  -- a. Mode relu sous verrou partagé : l'arrêt d'urgence (verrou exclusif) attend cette publication, puis bloque
  --    toutes les suivantes.
  select settings.mode into v_mode
  from public.information_agent_auto_publication_settings settings
  where settings.singleton
  for share;
  if v_mode is distinct from 'auto' then
    return pg_catalog.jsonb_build_object('status', 'inactive');
  end if;

  -- b. Une publication à la fois : les plafonds sont comptés exactement.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('information_agent_auto_publication:publish', 0)
  );

  select * into v_fact
  from public.information_agent_fact_candidates fact
  where fact.id = p_fact_id
  for update;
  if v_fact.id is null then
    return pg_catalog.jsonb_build_object('status', 'missing');
  end if;
  if v_fact.fact_key is distinct from p_fact_key then
    raise exception using errcode = '22023', message = 'The publication does not match the fact key.';
  end if;

  -- Déjà publié (second appel après une réponse perdue, ou deux passes) : rien n'est réécrit.
  if v_fact.status = 'accepted' and exists (
    select 1 from public.information_agent_auto_publication_decisions decision
    where decision.fact_id = v_fact.id and decision.outcome = 'published'
  ) then
    return pg_catalog.jsonb_build_object('status', 'already_published', 'fact_id', v_fact.id);
  end if;

  -- La vente est verrouillée avant les contrôles, dans le même ordre que le noyau (fait, puis vente) : une opposition ou
  -- une exclusion enregistrée pendant l'attente de ce verrou est lue par les contrôles.
  perform 1 from public.auction_sales sale where sale.id = v_fact.sale_id for update;

  -- c. Contrôles de sécurité, redits en base.
  if v_fact.status <> 'pending' or v_fact.reviewed_by is not null then
    v_reasons := v_reasons || 'candidate_not_pending'::text;
  end if;
  -- Champ de la liste fermée, valeur lisible, source (corps, ou pièce jointe lue en entier par l'IA) et aucune autre
  -- valeur pour ce champ dans la pièce, la réponse ni la vente (mêmes conditions que la liste des faits à juger).
  v_reasons := v_reasons || app_private.information_agent_auto_publication_source_blocks(v_fact.id);

  select message.direction, message.metadata, message.received_at into v_message
  from public.information_agent_messages message
  where message.id = v_fact.message_id;
  if not found or pg_catalog.jsonb_typeof(v_message.metadata) is distinct from 'object' then
    v_reasons := v_reasons || 'input_unreadable'::text;
  else
    if v_message.direction is distinct from 'inbound'
      or (v_message.metadata ->> 'imported_manually') is distinct from 'false'
      or coalesce(v_message.metadata ->> 'channel', 'email') <> 'email'
    then
      v_reasons := v_reasons || 'not_email_reply'::text;
    end if;
    if not app_private.information_agent_contacted_sender(v_message.metadata) then
      v_reasons := v_reasons || 'sender_not_contacted_address'::text;
    end if;
    if (v_message.metadata #>> '{sender_authentication,dkim}') is distinct from 'pass'
      or (v_message.metadata #>> '{sender_authentication,dmarc}') is distinct from 'pass'
    then
      v_reasons := v_reasons || 'sender_not_authenticated'::text;
    end if;
    -- La réponse elle-même est traitée, sans autre motif de relecture que le motif générique.
    if not app_private.information_agent_message_processed_for_publication(v_message.metadata, true) then
      v_reasons := v_reasons || 'reply_in_review'::text;
    end if;
  end if;

  -- Tout le message est lu : une pièce jointe ou la lecture du corps encore en file, en cours ou à reprendre peut
  -- contredire la valeur ; une pièce illisible ou lue en partie renvoie à la relecture humaine.
  v_evidence := app_private.information_agent_message_evidence_state(v_fact.message_id);
  if v_evidence = 'pending' then
    v_reasons := v_reasons || 'evidence_pending'::text;
  elsif v_evidence is not null then
    v_reasons := v_reasons || 'attachment_unreadable'::text;
  end if;

  select case_row.status, case_row.metadata, case_row.normalized_recipient_email,
    case_row.sent_at
  into v_case
  from public.information_agent_cases case_row
  where case_row.id = v_fact.case_id;
  if not found then
    v_reasons := v_reasons || 'input_unreadable'::text;
  else
    if v_case.status not in ('replied', 'review')
      or coalesce(v_case.metadata ->> 'last_inbound_contact_opposed', 'false') <> 'false'
    then
      v_reasons := v_reasons || 'case_not_replied'::text;
    end if;
    if exists (
      select 1 from public.information_agent_contacts contact
      where contact.normalized_email = v_case.normalized_recipient_email
        and contact.opposition_status = 'opposed'
    ) then
      v_reasons := v_reasons || 'contact_opposed'::text;
    end if;
    -- Réponse reçue moins de 30 jours après l'envoi (même délai que le moteur).
    if v_case.sent_at is null or v_message.received_at is null then
      v_reasons := v_reasons || 'input_unreadable'::text;
    elsif v_message.received_at < v_case.sent_at
      or v_message.received_at - v_case.sent_at >= interval '30 days'
    then
      v_reasons := v_reasons || 'reply_outside_window'::text;
    end if;
  end if;

  -- Aucun autre message entrant du dossier en relecture bloquante, en cours de traitement, opposé ou adressé à un
  -- autre destinataire (la demande « ne pas publier » écrite dans un autre message est lue par le moteur).
  if exists (
    select 1 from public.information_agent_messages other
    where other.case_id = v_fact.case_id
      and other.id <> v_fact.message_id
      and other.direction = 'inbound'
      and (
        not app_private.information_agent_message_processed_for_publication(other.metadata, false)
        or coalesce(other.metadata ->> 'admin_handled_action', '') in ('record_opposition', 'wrong_recipient')
      )
  ) then
    v_reasons := v_reasons || 'other_message_in_case'::text;
  end if;

  -- Dernier verdict de Haiku : « publier », de la version courante du prompt, pour la valeur du fait (un nombre, ou
  -- l'occupation de la liste fermée).
  v_value := app_private.information_agent_auto_publication_judged_value(v_fact.fact_key, v_fact.proposed_value);
  select arbitration.status, arbitration.publish, arbitration.value, arbitration.value_text,
    arbitration.prompt_version
  into v_arbitration
  from public.information_agent_auto_publication_arbitrations arbitration
  where arbitration.fact_id = v_fact.id
  order by arbitration.recorded_at desc, arbitration.id desc
  limit 1;
  if not found or v_arbitration.prompt_version is distinct from p_arbiter_version then
    v_reasons := v_reasons || 'arbiter_pending'::text;
  elsif v_arbitration.status = 'skipped' then
    v_reasons := v_reasons || 'arbiter_skipped'::text;
  elsif v_arbitration.status <> 'completed' then
    v_reasons := v_reasons || 'arbiter_unavailable'::text;
  elsif not v_arbitration.publish then
    v_reasons := v_reasons || 'arbiter_declined'::text;
  elsif v_value is null
    or (pg_catalog.jsonb_typeof(v_value) = 'number'
      and v_arbitration.value is distinct from (v_value #>> '{}')::numeric)
    or (pg_catalog.jsonb_typeof(v_value) = 'string' and v_arbitration.value_text is distinct from v_value #>> '{}')
  then
    v_reasons := v_reasons || 'arbiter_value_mismatch'::text;
  end if;

  -- Champ vide sur la fiche (toute colonne que la fiche peut afficher) et vente à un seul lot.
  v_reasons := v_reasons || app_private.information_agent_auto_publication_sale_blocks(v_fact.sale_id, v_fact.fact_key);

  -- Un motif n'est écrit qu'une fois, dans l'ordre où il est trouvé.
  v_reasons := app_private.information_agent_auto_publication_distinct_reasons(v_reasons);

  -- Plafonds : 10 publications par jour de Paris, 2 par dossier.
  if cardinality(v_reasons) = 0 then
    v_day_start := (
      pg_catalog.date_trunc('day', pg_catalog.statement_timestamp() at time zone 'Europe/Paris')
    ) at time zone 'Europe/Paris';
    if (
      select count(distinct decision.fact_id)
      from public.information_agent_auto_publication_decisions decision
      where decision.outcome = 'published' and decision.decided_at >= v_day_start
    ) >= 10 then
      v_reasons := v_reasons || 'daily_cap_reached'::text;
    end if;
    if (
      select count(distinct decision.fact_id)
      from public.information_agent_auto_publication_decisions decision
      where decision.outcome = 'published' and decision.case_id = v_fact.case_id
    ) >= 2 then
      v_reasons := v_reasons || 'case_cap_reached'::text;
    end if;
  end if;

  if cardinality(v_reasons) > 0 then
    perform app_private.write_information_agent_auto_publication_decision(
      v_fact.id, v_fact.case_id, v_fact.sale_id, v_fact.fact_key, 'auto', 'review', v_reasons,
      p_policy_version
    );
    return pg_catalog.jsonb_build_object('status', 'review', 'reasons', pg_catalog.to_jsonb(v_reasons));
  end if;

  -- d. Publication : fait accepté sans relecteur, noyau, observation, décision du registre, journal du moteur.
  update public.information_agent_fact_candidates fact
  set status = 'accepted', reviewed_by = null, reviewed_at = pg_catalog.statement_timestamp(),
      review_notes = null, updated_at = pg_catalog.statement_timestamp(),
      -- Visites de l'annonce à la publication, lues par app_private.information_agent_visit_outdated.
      metadata = case when fact.fact_key = 'visit_information' then
        coalesce(fact.metadata, '{}'::jsonb) || pg_catalog.jsonb_build_object('listed_visits_md5', (
          select app_private.information_agent_listed_visits_md5(sale.visit_dates) from public.auction_sales sale where sale.id = fact.sale_id))
        else fact.metadata end
  where fact.id = v_fact.id;

  perform app_private.apply_information_agent_fact(v_fact.id, 'auto', null, p_policy_version);

  if v_fact.fact_key = 'visit_information' then
    perform app_private.write_information_agent_auto_publication_decision(
      v_fact.id, v_fact.case_id, v_fact.sale_id, v_fact.fact_key, 'auto', 'published', '{}'::text[],
      p_policy_version
    );
    return pg_catalog.jsonb_build_object('status', 'published', 'fact_id', v_fact.id);
  end if;

  -- Le pont est différé à la fin de la transaction ; il est rendu immédiat ici pour que l'observation existe avant
  -- la décision du registre, puis remis en différé.
  set constraints public.information_agent_fact_claim_bridge immediate;
  set constraints public.information_agent_fact_claim_bridge deferred;

  -- L'observation du pont pour ce fait et cette vente (la plus récente, ordre déterministe).
  select claim.id into v_claim_id
  from public.auction_fact_claims claim
  where claim.evidence_locator ->> 'information_agent_fact_id' = v_fact.id::text
    and claim.auction_sale_id = v_fact.sale_id
  order by claim.created_at desc, claim.id desc
  limit 1;
  if v_claim_id is null then
    raise exception using errcode = '55000', message = 'The automatic publication has no fact claim.';
  end if;

  v_registry := app_private.accept_information_agent_claim_automatically(v_claim_id, p_policy_version);

  perform app_private.write_information_agent_auto_publication_decision(
    v_fact.id, v_fact.case_id, v_fact.sale_id, v_fact.fact_key, 'auto', 'published', '{}'::text[],
    p_policy_version
  );

  return pg_catalog.jsonb_build_object(
    'status', 'published',
    'fact_id', v_fact.id,
    'claim_id', v_claim_id,
    'decision_id', v_registry -> 'decision_id',
    'state', v_registry -> 'state'
  );
end;
$$;

-- 8. Source affichée d'une valeur, selon la qualité du professionnel --------------------------------------------------
-- Définition de get_public_sale_lawyer_fact_sources (20261119100900), avec la qualité de l'expéditeur. L'ancienne fonction
-- garde sa forme et n'en rend que les lignes de l'avocat : le code en ligne ne voit aucun changement.
create or replace function app_private.get_public_sale_reply_fact_sources(p_sale_id uuid)
returns table (fact_key text, received_on date, publication_mode text, sender_type text)
language sql
stable
security definer
set search_path = ''
as $function$
  with entries as (
    select
      s.id as sale_id,
      s.app_surface_m2,
      s.surface_source,
      s.land_surface_m2,
      s.rooms_count,
      s.occupancy_status,
      s.starting_price_eur,
      s.sale_date,
      s.property_type,
      s.held_fields -> app_private.information_agent_fact_registry_field(entry.key) as held_entry,
      entry.key as fact_key,
      nullif(btrim(entry.value #>> '{value,value}'), '') as value_text,
      coalesce(entry.value->>'publication_mode', 'manual') as publication_mode,
      entry.value->>'recipient_kind' as payload_recipient_kind,
      entry.value->>'recipient_type' as payload_recipient_type,
      case
        when entry.value->>'received_at' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}'
          then (entry.value->>'received_at')::timestamptz
      end as payload_received_at,
      case
        when entry.value->>'fact_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          then (entry.value->>'fact_id')::uuid
      end as fact_id
    from public.auction_sales s
    cross join lateral jsonb_each(
      case
        when jsonb_typeof(s.raw_payload->'information_agent_verified_facts') = 'object'
          then s.raw_payload->'information_agent_verified_facts'
        else '{}'::jsonb
      end
    ) entry
    where s.id = p_sale_id
      and app_private.auction_sale_is_publicly_visible(s.id)
      and jsonb_typeof(entry.value) = 'object'
      and entry.key in (
        'surface_m2', 'land_surface_m2', 'rooms_count', 'occupancy_status',
        'starting_price_eur', 'sale_date', 'property_type'
      )
  ),
  dated as (
    select
      entries.*,
      coalesce(
        entries.payload_received_at,
        message.received_at,
        case when message.direction = 'inbound' then message.created_at end
      ) as received_at,
      coalesce(entries.payload_recipient_kind, case_row.recipient_kind) as recipient_kind
    from entries
    left join public.information_agent_fact_candidates fact
      on fact.id = entries.fact_id
      and fact.sale_id = entries.sale_id
      and fact.status = 'accepted'
    left join public.information_agent_messages message on message.id = fact.message_id
    left join public.information_agent_cases case_row on case_row.id = fact.case_id
  ),
  -- L'observation du pont pour ce fait, si sa dernière décision est une acceptation.
  decided as (
    select dated.*, claim.id as claim_id
    from dated
    join public.auction_fact_claims claim
      on claim.evidence_locator ? 'information_agent_fact_id'
      and claim.evidence_locator->>'information_agent_fact_id' = dated.fact_id::text
      and claim.auction_sale_id = dated.sale_id
    cross join lateral (
      select decision.decision
      from public.auction_fact_claim_decisions decision
      where decision.claim_id = claim.id
      order by decision.seq desc
      limit 1
    ) last
    where last.decision = 'accepted'
  )
  select
    decided.fact_key,
    (decided.received_at at time zone 'Europe/Paris')::date as received_on,
    decided.publication_mode,
    case decided.recipient_kind when 'source_lawyer' then 'lawyer' else decided.payload_recipient_type end as sender_type
  from decided
  where decided.received_at is not null
    -- Une réponse n'est attribuée qu'à l'avocat poursuivant, ou au professionnel dont le message annonçait que sa qualité
    -- serait affichée ; sans cette information, aucune mention.
    and (
      decided.recipient_kind = 'source_lawyer'
      or (decided.recipient_kind = 'source_contact' and decided.payload_recipient_type is not null)
    )
    and decided.publication_mode in ('manual', 'auto')
    and decided.value_text is not null
    -- Champ tenu par le registre : la fiche tient cette observation-là.
    and (
      not app_private.information_agent_fact_held_by_registry(decided.fact_key)
      or (
        decided.held_entry->>'state' = 'held'
        and decided.held_entry->>'claim_id' = decided.claim_id::text
      )
    )
    and case decided.fact_key
      when 'surface_m2' then
        -- La même valeur réécrite depuis l'annonce change la provenance : plus de mention. Une surface tenue
        -- par le registre des pièces porte le libellé neutre « fact_registry » (lot C du 14/11/2026).
        decided.surface_source in ('information_agent_verified', 'fact_registry')
        and decided.app_surface_m2 = case
          when decided.value_text ~ '^[0-9]{1,9}([.][0-9]{1,4})?$' then decided.value_text::numeric
        end
      when 'land_surface_m2' then
        decided.land_surface_m2 = case
          when decided.value_text ~ '^[0-9]{1,9}([.][0-9]{1,4})?$' then decided.value_text::numeric
        end
      when 'rooms_count' then
        decided.rooms_count = case
          when decided.value_text ~ '^[0-9]{1,3}$' then decided.value_text::integer
        end
      when 'occupancy_status' then decided.occupancy_status = decided.value_text
      when 'starting_price_eur' then
        decided.starting_price_eur = case
          when decided.value_text ~ '^[0-9]{1,10}([.][0-9]{1,2})?$' then decided.value_text::numeric
        end
      when 'sale_date' then
        decided.sale_date::date = case
          when decided.value_text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then decided.value_text::date
        end
      when 'property_type' then decided.property_type = decided.value_text
      else false
    end
  order by decided.fact_key;
$function$;

revoke all on function app_private.get_public_sale_reply_fact_sources(uuid)
  from public, anon, authenticated;
grant execute on function app_private.get_public_sale_reply_fact_sources(uuid)
  to anon, authenticated, service_role;

create or replace function app_private.get_public_sale_lawyer_fact_sources(p_sale_id uuid)
returns table (fact_key text, received_on date, publication_mode text)
language sql
stable
security definer
set search_path = ''
as $function$
  select source.fact_key, source.received_on, source.publication_mode
  from app_private.get_public_sale_reply_fact_sources(p_sale_id) source
  where source.sender_type = 'lawyer';
$function$;

create function public.get_public_sale_reply_fact_sources(p_sale_id uuid)
returns table (fact_key text, received_on date, publication_mode text, sender_type text)
language sql
stable
set search_path = ''
as $function$
  select source.fact_key, source.received_on, source.publication_mode, source.sender_type
  from app_private.get_public_sale_reply_fact_sources(p_sale_id) source;
$function$;

revoke all on function public.get_public_sale_reply_fact_sources(uuid) from public;
grant execute on function public.get_public_sale_reply_fact_sources(uuid)
  to anon, authenticated, service_role;

comment on function public.get_public_sale_reply_fact_sources(uuid) is
  'Clés de la fiche publique dont la valeur affichée a été transmise par un professionnel contacté : clé, jour de réception, mode de publication, qualité (lawyer, notary, state_service, judicial_officer, sale_organizer). Ni valeur, ni nom, ni extrait, ni expéditeur, ni objet, ni identifiant de fait.';

-- 9. Visites et DPE affichés aux abonnés --------------------------------------------------------------------------------
-- Définitions de 20270104230000 et 20270102100000, avec la qualité de l'expéditeur et les visites publiées sans
-- relecture : elles s'ajoutent à la dernière acceptée par une personne. Accès inchangé.

-- Le corps d'un message peut-il toucher à une visite ? Mot de visite ou de report, jour, date ou heure, accents ôtés. Large
-- exprès : retirer une visite à tort se corrige, une visite annulée encore affichée non. Un numéro pointé n'est pas une date.
create function app_private.information_agent_may_affect_visit(p_body text)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.regexp_replace(pg_catalog.normalize(coalesce(p_body, ''), 'NFKD'), '[\u0300-\u036f]', '', 'g') ~* (
    'visit|rendez[[:space:]-]*vous|\mrdv|creneau|annul|report|deplac|decal'
    || '|\m(lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)'
    || '|\d[[:space:]]*(h|heures?)([[:space:]]*\d{2})?\M|\m\d{1,2}:\d{2}\M'
    || '|\m\d{1,2}(er)?[[:space:]]+(janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre'
    || '|janv|fevr?|avr|juil|sept|oct|nov|dec)\M'
    || '|(?<![\d./])(0?[1-9]|[12]\d|3[01])[./](0?[1-9]|1[0-2])([./](\d{4}|\d{2}))?(?!\d|[./]\d)'
  );
$$;

revoke all on function app_private.information_agent_may_affect_visit(text)
  from public, anon, authenticated, service_role;

-- Empreinte des visites de l'annonce, gardée à la publication d'une visite et comparée à l'affichage.
create function app_private.information_agent_listed_visits_md5(p_visit_dates jsonb)
returns text
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.md5(coalesce(p_visit_dates, '[]'::jsonb)::text);
$$;

revoke all on function app_private.information_agent_listed_visits_md5(jsonb)
  from public, anon, authenticated, service_role;

-- Une visite publiée sans relecture quitte la fiche quand un message reçu depuis, dans tout dossier de la vente, peut y
-- toucher (une personne tranche, ou la visite que ce message donne est publiée à sa place), ou quand les visites de
-- l'annonce ont changé : l'annonce, plus récente, l'emporte.
create function app_private.information_agent_visit_outdated(p_fact_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $$
  select exists (
    select 1
    from public.information_agent_fact_candidates fact
    join public.information_agent_messages message on message.id = fact.message_id
    join public.auction_sales sale on sale.id = fact.sale_id
    where fact.id = p_fact_id
      and (
        fact.metadata ->> 'listed_visits_md5' is distinct from app_private.information_agent_listed_visits_md5(sale.visit_dates)
        or exists (
          select 1
          from public.information_agent_cases any_case
          join public.information_agent_messages later on later.case_id = any_case.id
          where any_case.sale_id = fact.sale_id
            and later.direction = 'inbound'
            and (coalesce(later.received_at, later.created_at), later.created_at, later.id)
              > (coalesce(message.received_at, message.created_at), message.created_at, message.id)
            and app_private.information_agent_may_affect_visit(later.body_text)
        )
      )
  );
$$;

revoke all on function app_private.information_agent_visit_outdated(uuid)
  from public, anon, authenticated, service_role;

drop function app_private.information_agent_reply_facts_display(uuid[]);
create or replace function app_private.information_agent_reply_facts_display(p_fact_ids uuid[])
returns table (
  fact_id uuid, sale_id uuid, fact_key text, value text, received_on date, from_lawyer boolean,
  document_type text, page_number integer, reviewed_by uuid, reviewed_at timestamptz, received_at timestamptz,
  sender_type text, automatic boolean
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
      -- Publiée sans relecture : ses seuls créneaux à venir, jamais la phrase du message.
      when published.automatic then app_private.information_agent_visit_slots_text(
        fact.proposed_value, coalesce(sale.sale_procedure ->> 'sale_timezone', 'Europe/Paris'))
      -- Une visite lue dans une pièce : type connu (ni procès-verbal descriptif ni bail) et page hors des annexes.
      when origin.from_piece and (
        app_private.sale_lawyer_piece_type(extraction.document_kind) is null
        or not app_private.information_agent_auto_publication_outside_annexes(
          extraction.metadata -> 'reading', fact.source_page, fact.evidence_excerpt)
      ) then null
      else nullif(app_private.information_agent_visit_display_text(fact.display_value), '')
    end as value,
    (coalesce(message.received_at, message.created_at) at time zone 'Europe/Paris')::date as received_on,
    case_row.recipient_kind = 'source_lawyer' and sender.contacted as from_lawyer,
    case when origin.from_piece then app_private.sale_lawyer_piece_type(extraction.document_kind) end as document_type,
    case when origin.from_piece then fact.source_page end as page_number,
    fact.reviewed_by, fact.reviewed_at,
    coalesce(message.received_at, message.created_at) as received_at,
    case
      when not sender.contacted then null
      when case_row.recipient_kind = 'source_lawyer' then 'lawyer'
      else recipient.recipient_type
    end as sender_type,
    published.automatic
  from public.information_agent_fact_candidates fact
  join public.information_agent_messages message on message.id = fact.message_id
  join public.information_agent_cases case_row on case_row.id = fact.case_id
  join public.auction_sales sale on sale.id = fact.sale_id
  left join public.information_agent_case_recipients(array(
    select listed.case_id from public.information_agent_fact_candidates listed where listed.id = any (p_fact_ids)
  )) recipient on recipient.case_id = case_row.id
  left join public.information_agent_evidence_assets asset on asset.id = fact.evidence_asset_id
  left join public.information_agent_evidence_extractions extraction on extraction.asset_id = asset.id
  -- Le corps du message relu par l'analyse est une pièce technique, pas une pièce de la vente. Une page sans pièce :
  -- la pièce a été supprimée depuis.
  cross join lateral (
    select (asset.id is not null or fact.source_page is not null)
      and coalesce(asset.metadata ->> 'evidence_kind', '') <> 'email_body' as from_piece
  ) origin
  -- Le professionnel contacté, authentifié ; un dépôt sur le lien du dossier ne prouve pas son auteur.
  cross join lateral (
    select coalesce(message.metadata ->> 'channel', '') <> 'portal'
      and app_private.information_agent_contacted_sender(message.metadata)
      and coalesce(message.metadata #>> '{sender_authentication,dkim}', '') = 'pass'
      and coalesce(message.metadata #>> '{sender_authentication,dmarc}', '') = 'pass' as contacted
  ) sender
  cross join lateral (
    select fact.fact_key = 'visit_information' and fact.status = 'accepted' and fact.reviewed_by is null
      and exists (
        select 1 from public.information_agent_fact_publications publication
        where publication.fact_id = fact.id and publication.actor_kind = 'auto'
      ) as automatic
  ) published
  where fact.id = any (p_fact_ids)
    and fact.fact_key in ('visit_information', 'energy_diagnostics')
    and message.direction = 'inbound'
    and not (published.automatic and app_private.information_agent_visit_outdated(fact.id))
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
    -- Même règle que la publication automatique : adresse, identité et structure.
    and pg_catalog.cardinality(public.information_agent_opposed_cases(array[case_row.id])) = 0;
$function$;

revoke all on function app_private.information_agent_reply_facts_display(uuid[])
  from public, anon, authenticated, service_role;

drop function public.get_sale_accepted_reply_facts(uuid);
drop function app_private.get_sale_accepted_reply_facts(uuid);
create or replace function app_private.get_sale_accepted_reply_facts(p_sale_id uuid)
returns table (
  fact_key text, value text, received_on date, from_lawyer boolean, document_type text, page_number integer,
  sender_type text
)
language sql
stable
security definer
set search_path = ''
as $function$
  select distinct on (shown.fact_key, case when shown.automatic then shown.fact_id end)
    shown.fact_key, shown.value, shown.received_on, shown.from_lawyer, shown.document_type, shown.page_number,
    shown.sender_type
  from app_private.information_agent_reply_facts_display(array(
    select fact.id
    from public.information_agent_fact_candidates fact
    where fact.sale_id = p_sale_id
      and app_private.auction_sale_is_publicly_visible(p_sale_id)
      and ((select public.has_analysis_access()) or app_private.current_user_unlocked_sale(p_sale_id))
      and fact.status = 'accepted'
      and (fact.reviewed_by is not null or fact.fact_key = 'visit_information')
      and fact.fact_key in ('visit_information', 'energy_diagnostics')
  )) shown
  where shown.value is not null and (shown.automatic or shown.reviewed_by is not null)
  order by shown.fact_key, case when shown.automatic then shown.fact_id end, shown.received_at desc, shown.reviewed_at desc, shown.fact_id;
$function$;

comment on function app_private.get_sale_accepted_reply_facts(uuid) is
  'Visite et classe de DPE ou de GES reçues par l''agent d''information, sans opposition : dernière valeur lisible de chaque champ acceptée par une personne (adresses e-mail, liens et numéros masqués), et chaque visite publiée sans relecture, réduite à ses créneaux à venir ; jour de réception, qualité du professionnel contacté et authentifié et, pour une valeur lue dans une pièce, le type de la pièce et la page. Seulement pour un compte qui reçoit déjà les pièces de la vente (offre Analyse, vente débloquée). Ni extrait, ni adresse, ni nom d''expéditeur.';

revoke all on function app_private.get_sale_accepted_reply_facts(uuid) from public, anon, authenticated;
grant execute on function app_private.get_sale_accepted_reply_facts(uuid) to authenticated, service_role;

create or replace function public.get_sale_accepted_reply_facts(p_sale_id uuid)
returns table (
  fact_key text, value text, received_on date, from_lawyer boolean, document_type text, page_number integer,
  sender_type text
)
language sql
stable
set search_path = ''
as $function$
  select accepted.fact_key, accepted.value, accepted.received_on, accepted.from_lawyer, accepted.document_type,
    accepted.page_number, accepted.sender_type
  from app_private.get_sale_accepted_reply_facts(p_sale_id) accepted;
$function$;

revoke all on function public.get_sale_accepted_reply_facts(uuid) from public, anon;
grant execute on function public.get_sale_accepted_reply_facts(uuid) to authenticated, service_role;

comment on function public.get_sale_accepted_reply_facts(uuid) is
  'Visite et DPE reçus par l''agent d''information, acceptés par une personne ou publiés sans relecture (visite), pour la fiche des abonnés. Vide pour un compte qui ne reçoit pas les pièces de la vente ; jamais exécutable par anon.';

drop function public.preview_information_agent_reply_facts(uuid[]);
create or replace function public.preview_information_agent_reply_facts(p_fact_ids uuid[])
returns table (
  fact_id uuid, fact_key text, value text, received_on date, from_lawyer boolean, document_type text,
  page_number integer, sender_type text
)
language sql
stable
security definer
set search_path = ''
as $function$
  select shown.fact_id, shown.fact_key, shown.value, shown.received_on, shown.from_lawyer, shown.document_type,
    shown.page_number, shown.sender_type
  from app_private.information_agent_reply_facts_display(p_fact_ids) shown;
$function$;

revoke all on function public.preview_information_agent_reply_facts(uuid[]) from public, anon, authenticated;
grant execute on function public.preview_information_agent_reply_facts(uuid[]) to service_role;

comment on function public.preview_information_agent_reply_facts(uuid[]) is
  'Administration : texte exact que la fiche des abonnés afficherait pour une visite ou un DPE à relire (mêmes règles et mêmes masques que get_sale_accepted_reply_facts). Exécutable par service_role seulement.';

drop function public.list_sale_accepted_reply_facts();
create or replace function public.list_sale_accepted_reply_facts()
returns table (
  fact_id uuid, sale_id uuid, fact_key text, value text, received_on date, from_lawyer boolean, document_type text,
  page_number integer, reviewed_at timestamptz, sender_type text
)
language sql
stable
security definer
set search_path = ''
as $function$
  select latest.fact_id, latest.sale_id, latest.fact_key, latest.value, latest.received_on, latest.from_lawyer,
    latest.document_type, latest.page_number, latest.reviewed_at, latest.sender_type
  from (
    select distinct on (shown.sale_id, shown.fact_key, case when shown.automatic then shown.fact_id end) shown.*
    from app_private.information_agent_reply_facts_display(array(
      select fact.id
      from public.information_agent_fact_candidates fact
      where fact.status = 'accepted'
        and (fact.reviewed_by is not null or fact.fact_key = 'visit_information')
        and fact.fact_key in ('visit_information', 'energy_diagnostics')
        and app_private.auction_sale_is_publicly_visible(fact.sale_id)
    )) shown
    where shown.value is not null and (shown.automatic or shown.reviewed_by is not null)
    order by shown.sale_id, shown.fact_key, case when shown.automatic then shown.fact_id end, shown.received_at desc, shown.reviewed_at desc, shown.fact_id
  ) latest
  order by latest.reviewed_at desc, latest.fact_id;
$function$;

revoke all on function public.list_sale_accepted_reply_facts() from public, anon, authenticated;
grant execute on function public.list_sale_accepted_reply_facts() to service_role;

comment on function public.list_sale_accepted_reply_facts() is
  'Administration : visites et DPE affichés sur les fiches du catalogue public, à retirer au besoin (withdraw_sale_accepted_reply_fact). Exécutable par service_role seulement.';

notify pgrst, 'reload schema';

commit;

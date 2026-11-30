begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 20261212100300 : une valeur lue sur une page exclue d'une pièce ne bloque plus une valeur publiable de la même
-- pièce (30/11/2026, lot du filtre des pages, décision du propriétaire).
--
-- Un cahier des conditions de vente porte en annexe le procès-verbal de description, le bail et les diagnostics :
-- les règles par motifs du worker y lisent une autre surface, un autre nombre de pièces ou une autre occupation. Ces
-- pages ne sont jamais publiables (app_private.information_agent_auto_publication_outside_annexes, 20261212100200),
-- mais leurs valeurs bloquaient toute valeur du cahier (motif other_value_in_reply) : aucune surface d'un cahier
-- annexé n'était publiable. Désormais, pour l'autre valeur dans la pièce (extracted_facts et metadata.rule_signals,
-- dont le worker garde la page) et pour l'autre fait du message (fait de la MÊME pièce), une valeur lue sur une page
-- exclue de cette pièce ne compte pas. Une valeur d'une page admissible, sans page connue, d'une autre pièce, du corps,
-- ou d'une lecture des annexes absente compte toujours : une vraie contradiction bloque.
--
--   1 ter. app_private.information_agent_auto_publication_excluded_page(lecture, page) : vrai seulement si la lecture
--      des annexes est présente (first_annex_page), la page un entier, et la page refusée par outside_annexes (à ou
--      après le premier titre d'annexes, à ou après une page de procès-verbal ou de bail, occupant nommé). Même règle
--      que pageExcludedFromPiece (moteur TypeScript) et page_excluded_from_piece (worker Python), mêmes cas de test.
--   2. app_private.information_agent_auto_publication_source_blocks : définition complète de 20261212100200, deux
--      conditions ajoutées (ci-dessus), rien d'autre ne change.
--
-- Verrous : création et remplacement de fonctions. Aucun verrou de table, aucune donnée réécrite.
-- Retour arrière : recréer source_blocks dans sa définition de 20261212100200, puis
--   drop function if exists app_private.information_agent_auto_publication_excluded_page(jsonb, jsonb);

-- 1 ter. Page exclue d'une pièce ------------------------------------------------------------------------------------
create or replace function app_private.information_agent_auto_publication_excluded_page(
  p_reading jsonb,
  p_page jsonb
)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    pg_catalog.jsonb_typeof(p_reading) = 'object'
    and p_reading ? 'first_annex_page'
    and pg_catalog.jsonb_typeof(p_page) = 'number'
    and (p_page)::numeric = pg_catalog.trunc((p_page)::numeric)
    and (p_page)::numeric between 1 and 1000
    and not app_private.information_agent_auto_publication_outside_annexes(p_reading, (p_page)::numeric::integer, ''),
    false
  );
$$;

revoke all on function app_private.information_agent_auto_publication_excluded_page(jsonb, jsonb)
  from public, anon, authenticated, service_role;

-- 2. Conditions de la source d'un fait -------------------------------------------------------------------------------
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
      select extraction.status, extraction.document_kind, extraction.metadata, extraction.extracted_facts
      into v_extraction
      from public.information_agent_evidence_extractions extraction
      where extraction.asset_id = v_asset.id;
      if not found then
        v_reasons := v_reasons || 'attachment_unreadable'::text;
      else
        v_reading := v_extraction.metadata -> 'reading';
        -- Pièce lue en entier par l'IA, page source comprise.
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
        -- Page source hors d'une annexe procès-verbal ou bail (fonction 1 bis) ; refus dans le doute.
        if not app_private.information_agent_auto_publication_outside_annexes(
          v_extraction.metadata -> 'reading', v_fact.source_page, v_fact.evidence_excerpt
        ) then
          v_reasons := v_reasons || 'source_page_in_pv_or_lease'::text;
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
        -- sauf une valeur lue sur une page exclue de la pièce (annexe, procès-verbal, bail, occupant nommé : 1 ter).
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
              and not app_private.information_agent_auto_publication_excluded_page(v_reading, item -> 'source_page')
          )
        ) then
          v_reasons := v_reasons || 'other_value_in_reply'::text;
        end if;
      end if;
    end if;
  end if;

  -- Aucun autre fait du message pour ce champ (corps et pièces, tout statut), QUELLE QUE SOIT sa valeur : la réponse
  -- dit deux fois le champ, relecture humaine (même règle que le moteur), sauf un fait de la même pièce lu sur une de
  -- ses pages exclues (1 ter) ; ni d'autre valeur dans un fait en attente d'un autre message de la vente.
  if exists (
    select 1
    from public.information_agent_fact_candidates other
    where other.message_id = v_fact.message_id
      and other.fact_key = v_fact.fact_key
      and other.id <> v_fact.id
      and not (
        other.evidence_asset_id is not distinct from v_fact.evidence_asset_id
        and app_private.information_agent_auto_publication_excluded_page(
          v_reading, pg_catalog.to_jsonb(other.source_page)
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

revoke all on function app_private.information_agent_auto_publication_source_blocks(uuid)
  from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';

commit;

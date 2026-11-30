begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 20261212100300 : autre valeur d'une pièce lue sur une page de procès-verbal, de bail ou d'occupant nommé, et pages
-- de l'échantillon de contrôle du filtre des pages (30/11/2026, lot du filtre des pages, décisions du propriétaire
-- après la revue de sécurité).
--
-- Un cahier des conditions de vente porte en annexe le procès-verbal de description et le bail : les règles par motifs
-- du worker y lisent une autre surface ou un autre nombre de pièces. Ces pages ne sont jamais publiables
-- (app_private.information_agent_auto_publication_outside_annexes, 20261212100200), mais leurs valeurs bloquaient
-- toute valeur du cahier (motif other_value_in_reply). Désormais :
--   * champs numériques (surface, terrain, pièces, mise à prix) : une autre valeur lue sur une page de procès-verbal ou
--     de bail (reading.pv_or_lease_pages) ou d'occupant nommé (reading.named_occupant_pages) de la MÊME pièce ne
--     compte pas, ni dans la pièce (extracted_facts, metadata.rule_signals, dont le worker garde la page), ni comme
--     autre fait du message ; une autre page d'annexe (attestation Carrez des diagnostics), une page admissible, une
--     valeur sans page, une autre pièce, le corps ou une lecture des annexes absente comptent toujours ;
--   * occupation : toute autre valeur de la pièce bloque, quelle que soit sa page (une page qui nomme le locataire est
--     exclue de la publication, mais sa valeur « loué » contredit toujours un « libre » lu ailleurs) ;
--   * page de l'échantillon de contrôle du filtre des pages (reading.page_filter.sample) : jamais publiée, motif
--     source_page_in_control_sample (l'échantillon mesure le filtre, il ne fait pas foi) ; une lecture filtrée dont
--     l'échantillon est illisible : refus aussi.
--
--   1 ter. app_private.information_agent_auto_publication_excluded_page(lecture, page, champ) : vrai seulement pour un
--      champ numérique, une lecture des annexes présente et lisible, une page entière (« 2.0 » vaut 2, comme dans le
--      moteur TypeScript et le worker Python) listée dans pv_or_lease_pages ou named_occupant_pages. Même règle que
--      pageExcludedFromPiece (TypeScript) et page_excluded_from_piece (Python), mêmes cas de test. Lue par les seuls
--      deux contrôles « autre valeur » de source_blocks (invariant).
--   2. app_private.information_agent_auto_publication_source_blocks : définition complète de 20261212100200, trois
--      conditions ajoutées (ci-dessus), rien d'autre ne change.
--   5. Journal des décisions : le motif source_page_in_control_sample admis (liste de 20261212100200, plus ce code).
--
-- Verrous : création et remplacement de fonctions ; contrainte des motifs du journal des décisions remplacée (verrou
-- bref de information_agent_auto_publication_decisions, contrainte validée sur ses lignes). Aucune donnée réécrite.
-- Retour arrière : recréer source_blocks et la contrainte dans leur définition de 20261212100200, puis
--   drop function if exists app_private.information_agent_auto_publication_excluded_page(jsonb, jsonb, text);

-- 1 ter. Page exclue d'une pièce pour une autre valeur ---------------------------------------------------------------
create or replace function app_private.information_agent_auto_publication_excluded_page(
  p_reading jsonb,
  p_page jsonb,
  p_fact_key text
)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    p_fact_key in ('surface_m2', 'land_surface_m2', 'rooms_count', 'starting_price_eur')
    and pg_catalog.jsonb_typeof(p_reading) = 'object'
    and p_reading ? 'first_annex_page'
    and pg_catalog.jsonb_typeof(p_reading -> 'pv_or_lease_pages') = 'array'
    and pg_catalog.jsonb_typeof(p_reading -> 'named_occupant_pages') = 'array'
    and pg_catalog.jsonb_typeof(p_page) = 'number'
    and (p_page)::numeric = pg_catalog.trunc((p_page)::numeric)
    and (p_page)::numeric between 1 and 1000
    and (
      (p_reading -> 'pv_or_lease_pages') @> pg_catalog.jsonb_build_array(p_page)
      or (p_reading -> 'named_occupant_pages') @> pg_catalog.jsonb_build_array(p_page)
    ),
    false
  );
$$;

revoke all on function app_private.information_agent_auto_publication_excluded_page(jsonb, jsonb, text)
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
        -- Page source hors d'une annexe procès-verbal ou bail (fonction 1 bis) ; refus dans le doute.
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
          v_reading, pg_catalog.to_jsonb(other.source_page), v_fact.fact_key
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

-- 5. Journal des décisions du moteur : motif source_page_in_control_sample ---------------------------------------------
alter table public.information_agent_auto_publication_decisions
  drop constraint if exists information_agent_auto_publication_decisions_reasons_check;
alter table public.information_agent_auto_publication_decisions
  -- Codes de motifs (même liste que AUTO_PUBLICATION_REASON_LABELS, test de concordance) ; les codes du moteur v1
  -- restent admis pour les lignes déjà écrites.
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
      'attachment_kind_excluded', 'source_page_in_pv_or_lease', 'source_page_in_control_sample'
    ]::text[]
  );

notify pgrst, 'reload schema';

commit;

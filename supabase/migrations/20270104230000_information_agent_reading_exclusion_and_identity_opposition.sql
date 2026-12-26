begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- 20270104230000 : pièces jointes d'une vente exclue de la lecture automatique, et opposition du professionnel par
-- identité, dans la publication automatique de l'agent d'information.
--
--   1. public.sales_excluded_from_document_reading(ventes) : les ventes exclues parmi celles demandées
--      (public.document_reading_exclusions, tout motif). Lue par le worker des pièces jointes avant toute lecture, par
--      l'arbitre avant tout appel du modèle, par le moteur TypeScript et par source_blocks. Une vente introuvable est
--      rendue comme exclue.
--   2. public.information_agent_opposed_cases(dossiers) : les dossiers dont le destinataire est opposé, par son
--      adresse, par son identité ou par sa structure. Lue par le moteur TypeScript, le test à blanc et source_blocks.
--   3. app_private.information_agent_auto_publication_source_blocks : définition complète de 20261212100300, deux
--      conditions ajoutées (1 pour un fait d'une pièce jointe, 2 pour tout fait), rien d'autre ne change. Lue par la
--      liste des faits à juger ET par la RPC de publication : une opposition arrivée entre les deux est vue.
--   4. Journal des décisions : motif attachment_reading_excluded admis.
--   5. app_private.information_agent_reply_facts_display (règle d'affichage de get_sale_accepted_reply_facts) et
--      app_private.get_sale_lawyer_pieces : définitions complètes de 20270102100000, l'opposition de la structure
--      ajoutée par 2. Une vente exclue (1) n'affiche plus la mention des pièces ; une information acceptée par une
--      personne reste affichée.
--   6. public.publish_information_agent_fact_auto : définition complète de 20261212100200, une seule différence : la vente
--      est verrouillée avant les contrôles, plus après.
--
-- Ordre : À APPLIQUER AVANT LE CODE. Sans 1, le worker s'arrête en erreur avant de prendre une pièce (aucun essai perdu)
-- et reprend une fois la migration appliquée ; sans 1 et 2, l'arbitre et le moteur ne jugent et ne publient rien. Le code
-- précédent fonctionne sur cette base.
-- Verrous : création et remplacement de fonctions ; contrainte des motifs du journal remplacée (verrou bref). Aucune
-- ligne écrite.
-- Retour arrière : remettre d'abord le code précédent. Laisser la contrainte élargie (4 : la remettre échouerait dès
--   qu'une décision porte attachment_reading_excluded) et ne recréer que les fonctions : source_blocks de 20261212100300,
--   publish_information_agent_fact_auto de 20261212100200, information_agent_reply_facts_display et
--   get_sale_lawyer_pieces de 20270102100000 ; puis
--   drop function if exists public.sales_excluded_from_document_reading(uuid[]);
--   drop function if exists public.information_agent_opposed_cases(uuid[]);

-- 1. Ventes exclues de la lecture des pièces ------------------------------------------------------------------------
-- Correspondance URL <-> vente : la même que _sale_has_url_sql (services/data-pipeline/src/
-- document_reading_exclusions.py), app_private.sale_has_opposition (motif « opposition » seul) et saleReadingSource
-- (src/lib/dossier-question.server.ts) ; à changer ensemble.
create or replace function public.sales_excluded_from_document_reading(p_sale_ids uuid[])
returns uuid[]
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(pg_catalog.array_agg(distinct wanted.id), '{}'::uuid[])
  from pg_catalog.unnest(p_sale_ids) as wanted(id)
  left join public.auction_sales sale on sale.id = wanted.id
  where sale.id is null
    or exists (
      select 1
      from public.document_reading_exclusions exclusion
      where exclusion.source_url = any(
        array[sale.source_url]
        || array(
          select pg_catalog.jsonb_array_elements_text(
            case when pg_catalog.jsonb_typeof(sale.source_urls) = 'array' then sale.source_urls else '[]'::jsonb end
          )
        )
      )
    );
$$;

revoke all on function public.sales_excluded_from_document_reading(uuid[]) from public, anon, authenticated;
grant execute on function public.sales_excluded_from_document_reading(uuid[]) to service_role;

comment on function public.sales_excluded_from_document_reading(uuid[]) is
  'Ventes exclues de la lecture automatique des pièces parmi celles demandées (tout motif ; URL de la vente ou URL reprise d''un doublon). Une vente introuvable est rendue comme exclue. Rôle de service seul.';

-- 2. Dossiers dont le destinataire est opposé -----------------------------------------------------------------------
-- Mêmes contrôles qu'avant un envoi (assertInformationAgentContactAllowed) : l'adresse au registre, toute portée ; les
-- clés d'identité de la demande et du registre pour cette vente ; la structure, par le domaine de l'adresse et ses
-- domaines parents (informationAgentStructureCheckKeys). Les domaines partagés ne sont pas écartés ici : aucune clé n'y
-- est enregistrée, et une clé qui y serait malgré tout renvoie à la relecture.
create or replace function public.information_agent_opposed_cases(p_case_ids uuid[])
returns uuid[]
language sql
stable
security invoker
set search_path = ''
as $$
  select coalesce(pg_catalog.array_agg(distinct wanted.id), '{}'::uuid[])
  from pg_catalog.unnest(p_case_ids) as wanted(id)
  left join public.information_agent_cases case_row on case_row.id = wanted.id
  where case_row.id is null
    or exists (
      select 1
      from public.information_agent_contacts contact
      where contact.normalized_email = case_row.normalized_recipient_email
        and (
          contact.opposition_status = 'opposed'
          or (
            contact.scope_sale_id = case_row.sale_id
            and app_private.information_agent_identity_is_blocked(contact.identity_keys)
          )
        )
    )
    or exists (
      select 1
      from public.information_agent_missions mission
      where mission.case_id = case_row.id
        and app_private.information_agent_identity_is_blocked(mission.recipient_identity_keys)
    )
    or app_private.information_agent_identity_is_blocked(
      array(
        select 'structure|domain|' || pg_catalog.array_to_string(domain.labels[first_label:], '.')
        from (
          select pg_catalog.string_to_array(
            pg_catalog.split_part(case_row.normalized_recipient_email, '@', 2), '.'
          ) as labels
        ) domain
        cross join lateral pg_catalog.generate_series(1, pg_catalog.cardinality(domain.labels) - 1) as first_label
      )
    );
$$;

revoke all on function public.information_agent_opposed_cases(uuid[]) from public, anon, authenticated;
grant execute on function public.information_agent_opposed_cases(uuid[]) to service_role;

comment on function public.information_agent_opposed_cases(uuid[]) is
  'Dossiers de l''agent d''information dont le destinataire est opposé, parmi ceux demandés : par son adresse, par une clé d''identité de la demande ou du registre, ou par sa structure (domaine de l''adresse et domaines parents). Un dossier introuvable est rendu comme opposé. Rôle de service seul.';

-- 3. Conditions de la source d'un fait ------------------------------------------------------------------------------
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

-- 4. Journal des décisions du moteur : motif attachment_reading_excluded ---------------------------------------------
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
      'attachment_kind_excluded', 'source_page_in_pv_or_lease', 'source_page_in_control_sample',
      'attachment_reading_excluded'
    ]::text[]
  );

-- 5. Affichage sur la fiche des abonnés -------------------------------------------------------------------------------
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
    )
    -- Même règle que la publication automatique : adresse, identité et structure.
    and pg_catalog.cardinality(public.information_agent_opposed_cases(array[case_row.id])) = 0;
$function$;

revoke all on function app_private.information_agent_reply_facts_display(uuid[])
  from public, anon, authenticated, service_role;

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
      -- Même règle que la publication automatique (adresse, identité, structure) ; vente exclue de la lecture des
      -- pièces, lue une fois : aucune mention, le type de la pièce vient de cette lecture.
      and pg_catalog.cardinality(public.information_agent_opposed_cases(array[case_row.id])) = 0
      and (select pg_catalog.cardinality(public.sales_excluded_from_document_reading(array[p_sale_id]))) = 0
    order by asset.sha256, coalesce(message.received_at, message.created_at), asset.id
  ) piece
  order by piece.received_on, piece.document_type nulls last, piece.page_count nulls last;
$function$;

revoke all on function app_private.get_sale_lawyer_pieces(uuid) from public, anon, authenticated;
grant execute on function app_private.get_sale_lawyer_pieces(uuid) to authenticated, service_role;

-- 6. Publication automatique : la vente verrouillée avant les contrôles ----------------------------------------------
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
    if (v_message.metadata ->> 'sender_matches_recipient') is distinct from 'true' then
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

  select case_row.recipient_kind, case_row.status, case_row.metadata, case_row.normalized_recipient_email,
    case_row.sent_at
  into v_case
  from public.information_agent_cases case_row
  where case_row.id = v_fact.case_id;
  if not found then
    v_reasons := v_reasons || 'input_unreadable'::text;
  else
    if v_case.recipient_kind is distinct from 'source_lawyer' then
      v_reasons := v_reasons || 'recipient_not_lawyer'::text;
    end if;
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
      review_notes = null, updated_at = pg_catalog.statement_timestamp()
  where fact.id = v_fact.id;

  perform app_private.apply_information_agent_fact(v_fact.id, 'auto', null, p_policy_version);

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

revoke all on function public.publish_information_agent_fact_auto(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.publish_information_agent_fact_auto(uuid, text, text, text)
  to service_role;

notify pgrst, 'reload schema';

commit;

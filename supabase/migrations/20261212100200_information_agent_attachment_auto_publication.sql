begin;

set local lock_timeout = '5s';
set local statement_timeout = '60s';

-- Agent d'information : publication automatique des informations tirées des PIÈCES JOINTES des avocats, et de deux
-- champs de plus (mise à prix, occupation). Décision du propriétaire du 29/11/2026 : le contenu des pièces jointes
-- est lu en entier par l'IA (worker Python, lecture par fenêtres) et Claude Haiku peut publier seul ce qui en est tiré,
-- à toutes les conditions ci-dessous, redites ici en base (la base fait foi) et dans le moteur TypeScript
-- (src/lib/information-agent/auto-publication-policy.ts).
--
--   Conditions d'un fait d'une pièce jointe (en plus de celles d'un fait du corps, inchangées : expéditeur = adresse
--   contactée, DKIM et DMARC « pass », avocat poursuivant, aucune opposition, délai de 30 jours, plafonds 10 par jour
--   et 2 par dossier) :
--     * pièce d'une réponse par e-mail (ni la lecture du corps par l'IA seule, ni un dépôt du portail) ;
--     * pièce lue EN ENTIER par l'IA : analyse terminée, metadata.reading.complete vrai, page source du fait dans
--       metadata.reading.model_pages ;
--     * fait lu par l'IA, citation retrouvée sur la page (extraction_method « semantic… », extrait non vide), jamais
--       un fait des seules règles ;
--     * aucune autre valeur pour ce champ dans la pièce (extracted_facts, règles et IA), aucun autre fait pour ce
--       champ dans la réponse (corps et pièces, quelle que soit sa valeur : règle prudente du moteur, gardée), aucune
--       autre valeur en attente pour la vente ; fait en attente (ni conflit ni traité) ; case vide sur la fiche ;
--     * pièce d'un type de la liste fermée (cahier des conditions de vente, conditions de vente : un type nul ou
--       autre est refusé ; motif attachment_kind_excluded) ; aucune consigne adressée à un modèle repérée dans la pièce
--       (reading.prompt_injection_seen faux) ;
--     * page source hors d'une annexe procès-verbal ou bail (CPCE, art. R. 322-10 et R. 322-2 : le procès-verbal de
--       description est annexé au cahier ; revue juridique du 29/11/2026), trois garde-fous lus par le worker sur le
--       texte brut de chaque page : page avant le premier titre d'annexes (reading.first_annex_page, nul sans
--       titre) ; aucune page à ou avant elle qui porte un titre de procès-verbal ou de bail ou le vocabulaire du corps
--       d'un procès-verbal (reading.pv_or_lease_pages : une telle page est exclue avec toutes les suivantes) ; aucun
--       occupant nommé sur la page (reading.named_occupant_pages). Une citation qui porte le vocabulaire d'un bail
--       (preneur, bailleur, locataire ou occupant nommé), une page source inconnue ou une lecture des annexes absente
--       bloquent aussi : motif source_page_in_pv_or_lease. « Bail » et « loué » seuls ne bloquent pas (clause
--       d'occupation du cahier) ;
--     * fait sans motif de relecture de la lecture (metadata.review_reasons vide ; motif statement_review_reason) ;
--     * aucune valeur contraire lue par les règles et gardée hors des faits (metadata.rule_signals : occupation et type
--       de bien d'un cahier).
--   Le détecteur de « particulier nommé » s'applique à la seule citation : il est dans le moteur TypeScript ; Haiku
--   refuse aussi un passage qui concerne un particulier nommé (motif private_person_involved du verdict).
--   Champs publiables (corps et pièces) : surface, terrain, nombre de pièces, mise à prix (starting_price_eur) et
--   occupation (occupancy_status : vacant, occupied ou rented, les valeurs que le registre tient ; jamais qui occupe
--   ni une occupation inconnue). Toujours case vide seulement : mise à prix nulle, occupation nulle ou « unknown ».
--   Mise à prix de 1 à 100 000 000 € ; type de bien connu de la fiche (sinon implausible_value).
--
--   0. app_private.information_agent_auto_publication_closed_lists() : les listes fermées (champs, occupations, types
--      de pièce, types de bien, bornes de la mise à prix), une seule définition en base, lue par les fonctions
--      ci-dessous. Mêmes listes que AUTO_PUBLICATION_CLOSED_LISTS (TypeScript et Python, test de concordance).
--
--   1. app_private.information_agent_auto_publication_judged_value(clé, valeur proposée) : la valeur jugée d'un fait
--      (nombre des quatre champs numériques, mise à prix dans ses bornes, texte de l'occupation de la liste fermée ;
--      nulle sinon). Même lecture que judgedValue (auto-publication-policy.ts) et le worker Python.
--   2. app_private.information_agent_auto_publication_source_blocks(fait) : champ de la liste fermée, valeur
--      lisible, source du fait (corps, ou pièce jointe aux conditions ci-dessus) et autres valeurs. Lue par la liste
--      des faits à juger et par la RPC de publication : une seule définition des conditions de la source.
--      app_private.information_agent_auto_publication_distinct_reasons(motifs) : chaque motif une fois, dans l'ordre.
--   3. app_private.information_agent_auto_publication_sale_blocks : mise à prix et occupation (case vide), type de
--      bien inconnu (implausible_value, comme le moteur).
--   4. Verdicts de Haiku : cinq champs ; « value » (nombre) devient nulle pour l'occupation, jugée par « value_text »
--      (contrainte information_agent_auto_publication_arbitrations_value_shape) ; motif private_person_involved
--      ajouté à la liste fermée. La RPC d'inscription reçoit p_value_text (dernier paramètre, nul par défaut) et admet
--      un fait d'une pièce jointe ; la liste des faits à juger rend aussi value_text, la pièce et la page source. Pour
--      une version de prompt v1 (code d'avant), elle ne rend que les trois champs du corps d'avant (surface, terrain,
--      pièces, faits sans pièce) : ce code ne connaît ni les nouveaux champs ni les pièces.
--   5. Journal des décisions du moteur : cinq champs éligibles, motifs attachment_kind_excluded et
--      source_page_in_pv_or_lease.
--   6. Pont : une publication automatique d'un fait d'une pièce jointe de la réponse est admise (origine
--      email_attachment).
--   7. app_private.accept_information_agent_claim_automatically : admet l'origine email_attachment (pièce jointe,
--      seulement pour un fait qui en a une), une valeur texte (occupation), et un champ que le registre ne tient pas
--      (seulement la mise à prix, sale.starting_price_eur : décision enregistrée, rien n'est tenu, comme la décision
--      d'un administrateur). Accord du propriétaire du 29/11/2026 pour retoucher son corps (empreinte
--      AUTO_DECIDE_BODY_SHA256 mise à jour).
--   8. public.publish_information_agent_fact_auto : mêmes contrôles qu'avant, avec la source du fait (2) au lieu du
--      refus de toute pièce jointe, et un verdict comparé à la valeur jugée. Mise à prix : le noyau
--      app_private.apply_information_agent_fact l'écrit sur la fiche (champ hors registre, journal des publications
--      avec la valeur précédente), le pont crée l'observation, la décision automatique l'enregistre ; le retrait passe
--      par le chemin existant (withdraw_auction_fact_claim). Toujours un seul appel du noyau avec 'auto'.
--
-- Le mode reste ce qu'il est : aucune ligne du réglage n'est écrite.
--
-- Verrous : ACCESS EXCLUSIVE bref sur la table des verdicts (colonne ajoutée, nulle, sans défaut ; contraintes
-- CHECK) et sur le journal des décisions du moteur (contraintes CHECK), avec parcours de leurs lignes, peu
-- nombreuses ; remplacement et création de fonctions. Aucun verrou sur auction_sales. À appliquer hors import.
--
-- Ordre de déploiement : appliquer la migration AVANT le code (le moteur lit value_text, le worker appelle la RPC
-- d'inscription avec p_value_text et lit les nouvelles colonnes de la liste). Le code d'avant fonctionne encore sur
-- cette base (mêmes noms, paramètre ajouté nul par défaut) : sa version de prompt (v1) ne reçoit de la liste que les
-- trois champs du corps qu'il connaît ; il ne voit ni les nouveaux champs ni les faits d'une pièce.
--
-- Retour arrière : arrêt d'urgence d'abord, puis le code d'avant, puis, dans une transaction : recréer
-- app_private.bridge_accepted_information_agent_fact_claim, app_private.accept_information_agent_claim_automatically,
-- public.publish_information_agent_fact_auto, app_private.information_agent_auto_publication_sale_blocks,
-- public.record_information_agent_auto_publication_arbitration (9 paramètres) et
-- public.list_information_agent_facts_to_arbitrate (sans value_text, evidence_asset_id ni source_page) dans leur
-- définition de 20261211100000 ; remettre la contrainte des motifs des verdicts de 20261211100000 seulement après le
-- retrait des verdicts private_person_involved, et les contraintes du journal des décisions de 20261211100000 seulement
-- après le retrait des décisions qui ne les respectent pas (journal en ajout seul : en pratique, garder les
-- nouvelles) ; garder la colonne value_text et les verdicts (en ajout seul) ; supprimer
-- app_private.information_agent_auto_publication_source_blocks(uuid),
-- app_private.information_agent_auto_publication_distinct_reasons(text[]),
-- app_private.information_agent_auto_publication_judged_value(text, jsonb) et
-- app_private.information_agent_auto_publication_closed_lists() et
-- app_private.information_agent_auto_publication_outside_annexes(jsonb, integer, text). Les publications déjà faites
-- se retirent
-- une à une (« Retirer »).

-- 0. Listes fermées --------------------------------------------------------------------------------------------------
-- Seule définition en base des listes fermées de la publication automatique : champs éligibles, occupations que le
-- registre tient, types de pièce publiables, types de bien connus et bornes de la mise à prix (euros, incluses).
-- Mêmes listes que AUTO_PUBLICATION_CLOSED_LISTS (auto-publication-policy.ts) et le worker Python
-- (information_agent_auto_publication_lists.py) : test de concordance, qui lit ce texte. Les contraintes des tables
-- (journal des décisions, verdicts) gardent leur liste écrite, comparée par les tests existants.
create or replace function app_private.information_agent_auto_publication_closed_lists()
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'fields', pg_catalog.jsonb_build_array(
      'surface_m2', 'land_surface_m2', 'rooms_count', 'starting_price_eur', 'occupancy_status'
    ),
    'occupancy_values', pg_catalog.jsonb_build_array('vacant', 'occupied', 'rented'),
    'document_kinds', pg_catalog.jsonb_build_array('cahier_conditions_vente', 'conditions_vente'),
    'property_types', pg_catalog.jsonb_build_array(
      'house', 'apartment', 'building', 'commercial', 'mixed', 'land', 'parking', 'other'
    ),
    'starting_price_eur', pg_catalog.jsonb_build_array(1, 100000000)
  );
$$;

revoke all on function app_private.information_agent_auto_publication_closed_lists()
  from public, anon, authenticated, service_role;

-- 1 bis. Page source hors des annexes procès-verbal ou bail ----------------------------------------------------------
-- Vrai seulement si la page source est connue, avant le premier titre d'annexes (first_annex_page, présent, nul ou
-- plus grand), si aucune page de pv_or_lease_pages n'est à ou avant elle, si elle n'est pas dans named_occupant_pages
-- et si la citation ne porte pas le vocabulaire d'un bail. Toute lecture absente ou illisible (numéro de page qui n'est
-- pas un entier compris) : faux. Même règle que
-- source_page_in_pv_or_lease (worker Python, information_agent_evidence_annexes.py) et sourcePageInPvOrLease (moteur
-- TypeScript), mêmes cas de test.
create or replace function app_private.information_agent_auto_publication_outside_annexes(
  p_reading jsonb,
  p_source_page integer,
  p_quote text
)
returns boolean
language sql
immutable
set search_path = ''
as $$
  select coalesce(
    p_source_page is not null
    and pg_catalog.jsonb_typeof(p_reading) = 'object'
    and p_reading ? 'first_annex_page'
    and case pg_catalog.jsonb_typeof(p_reading -> 'first_annex_page')
      when 'null' then true
      when 'number' then (p_reading -> 'first_annex_page')::numeric > p_source_page
        and (p_reading -> 'first_annex_page')::numeric = pg_catalog.trunc((p_reading -> 'first_annex_page')::numeric)
      else false
    end
    and pg_catalog.jsonb_typeof(p_reading -> 'pv_or_lease_pages') = 'array'
    and pg_catalog.jsonb_typeof(p_reading -> 'named_occupant_pages') = 'array'
    and not exists (
      select 1
      from pg_catalog.jsonb_array_elements(
        case when pg_catalog.jsonb_typeof(p_reading -> 'pv_or_lease_pages') = 'array'
          then p_reading -> 'pv_or_lease_pages' else '[]'::jsonb end
      ) annex
      where case
        when pg_catalog.jsonb_typeof(annex) = 'number' and (annex)::numeric = pg_catalog.trunc((annex)::numeric)
          then (annex)::numeric <= p_source_page else true
      end
    )
    and not exists (
      select 1
      from pg_catalog.jsonb_array_elements(
        case when pg_catalog.jsonb_typeof(p_reading -> 'named_occupant_pages') = 'array'
          then p_reading -> 'named_occupant_pages' else '[]'::jsonb end
      ) named
      where case
        when pg_catalog.jsonb_typeof(named) = 'number' and (named)::numeric = pg_catalog.trunc((named)::numeric)
          then (named)::numeric = p_source_page else true
      end
    )
    and coalesce(p_quote, '') !~* '\m(preneur|bailleur)s?\M'
    and coalesce(p_quote, '')
      !~ '([Ll]ocataire|[Oo]ccupant|[Oo]ccupée?|[Ll]ouée?)s?[^.;]{0,40}?(M\.|Mme|Mlle|Monsieur|Madame|Mademoiselle)\s+[A-ZÀ-ÖØ-Ý]',
    false
  );
$$;

revoke all on function app_private.information_agent_auto_publication_outside_annexes(jsonb, integer, text)
  from public, anon, authenticated, service_role;

-- 1. Valeur jugée d'un fait -------------------------------------------------------------------------------------------
-- Mise à prix hors de ses bornes : illisible (nulle), donc jamais jugée ni publiée (motif implausible_value).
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
  end;
$$;

revoke all on function app_private.information_agent_auto_publication_judged_value(text, jsonb)
  from public, anon, authenticated, service_role;

-- Chaque motif une fois, dans l'ordre où il a été trouvé.
create or replace function app_private.information_agent_auto_publication_distinct_reasons(p_reasons text[])
returns text[]
language sql
immutable
set search_path = ''
as $$
  select coalesce(pg_catalog.array_agg(item.reason order by item.first_position), '{}'::text[])
  from (
    select reasons.reason, min(reasons.position) as first_position
    from pg_catalog.unnest(coalesce(p_reasons, '{}'::text[])) with ordinality as reasons(reason, position)
    group by reasons.reason
  ) item;
$$;

revoke all on function app_private.information_agent_auto_publication_distinct_reasons(text[])
  from public, anon, authenticated, service_role;

-- 2. Conditions de la source d'un fait ---------------------------------------------------------------------------------
-- Motifs du moteur : field_not_eligible (hors des cinq champs), implausible_value (valeur illisible), input_unreadable
-- (pièce introuvable ou d'un autre message), semantic_only_body (lecture du corps par l'IA seule), not_email_reply
-- (dépôt du portail), attachment_unreadable (pièce pas lue en entier par l'IA, ou page source non lue par l'IA),
-- semantic_not_confirmed (fait des seules règles, ou sans citation), attachment_kind_excluded (type de pièce hors de
-- la liste fermée, nul compris), source_page_in_pv_or_lease (page source dans une annexe procès-verbal ou bail, ou
-- vocabulaire d'un bail dans la citation, ou dans le doute), possible_manipulation
-- (consigne adressée à un modèle repérée dans la pièce), statement_review_reason (motif de relecture de la lecture
-- sur le fait), other_value_in_reply (autre valeur dans la pièce, faits ou valeurs des règles gardées hors des faits,
-- ou autre fait du message pour ce champ), other_value_for_sale (autre valeur dans un fait en attente d'un autre
-- message de la vente).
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
        -- valeurs des règles gardées hors des faits (metadata.rule_signals : occupation, type de bien d'un cahier).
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
          )
        ) then
          v_reasons := v_reasons || 'other_value_in_reply'::text;
        end if;
      end if;
    end if;
  end if;

  -- Aucun autre fait du message pour ce champ (corps et pièces, tout statut), QUELLE QUE SOIT sa valeur : la réponse
  -- dit deux fois le champ, relecture humaine (même règle que le moteur) ; ni d'autre valeur dans un fait en attente
  -- d'un autre message de la vente.
  if exists (
    select 1
    from public.information_agent_fact_candidates other
    where other.message_id = v_fact.message_id
      and other.fact_key = v_fact.fact_key
      and other.id <> v_fact.id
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

-- 3. Motifs de la vente : mise à prix et occupation ------------------------------------------------------------------
-- Définition de 20261211100000, avec les deux nouveaux champs : case vide seulement (mise à prix nulle ; occupation
-- nulle ou « unknown », que la fiche n'affiche pas) ; et un type de bien inconnu (nul, « unknown » ou hors de la
-- liste fermée) refusé, comme le moteur (implausible_value).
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
    or (p_fact_key = 'land_surface_m2' and v_sale.land_surface_m2 is not null)
    or (p_fact_key = 'rooms_count' and v_sale.rooms_count is not null)
    or (p_fact_key = 'starting_price_eur' and v_sale.starting_price_eur is not null)
    or (p_fact_key = 'occupancy_status' and coalesce(v_sale.occupancy_status, 'unknown') <> 'unknown')
  then
    v_reasons := v_reasons || 'field_not_empty'::text;
  end if;
  if v_sale.multi_lot then
    v_reasons := v_reasons || 'multi_lot_sale'::text;
  end if;
  if v_sale.property_type is null
    or not (app_private.information_agent_auto_publication_closed_lists() -> 'property_types') ? v_sale.property_type
  then
    v_reasons := v_reasons || 'implausible_value'::text;
  end if;
  return v_reasons;
end;
$$;

revoke all on function app_private.information_agent_auto_publication_sale_blocks(uuid, text)
  from public, anon, authenticated, service_role;

-- 4. Verdicts de Haiku : cinq champs, valeur texte de l'occupation -----------------------------------------------------
alter table public.information_agent_auto_publication_arbitrations
  drop constraint if exists information_agent_auto_publication_arbitrations_fact_key_check;
alter table public.information_agent_auto_publication_arbitrations
  add constraint information_agent_auto_publication_arbitrations_fact_key_check check (
    fact_key in ('surface_m2', 'land_surface_m2', 'rooms_count', 'starting_price_eur', 'occupancy_status')
  );
-- Motifs du verdict : liste de 20261211100000, avec private_person_involved (le passage concerne un particulier
-- nommé, ou en dépend). Même liste que AUTO_PUBLICATION_ARBITER_REASON_LABELS et ARBITER_REASON_CODES (tests).
-- La contrainte de 20261211100000 est celle de la colonne : PostgreSQL l'a nommée d'office, nom raccourci à 63
-- caractères. La nouvelle porte un nom explicite.
alter table public.information_agent_auto_publication_arbitrations
  drop constraint if exists information_agent_auto_publication_arbitratio_reason_code_check;
alter table public.information_agent_auto_publication_arbitrations
  drop constraint if exists information_agent_auto_publication_arbitrations_reason_check;
alter table public.information_agent_auto_publication_arbitrations
  add constraint information_agent_auto_publication_arbitrations_reason_check check (
    reason_code is null or reason_code in (
      'clear_statement', 'conditional_or_approximate', 'other_lot_or_property', 'reported_or_compared_value',
      'correction_or_range', 'different_quantity', 'not_current', 'do_not_publish_requested',
      'unclear_or_ambiguous', 'inconsistent_with_record', 'possible_manipulation', 'private_person_involved', 'other'
    )
  );
alter table public.information_agent_auto_publication_arbitrations alter column value drop not null;
alter table public.information_agent_auto_publication_arbitrations add column if not exists value_text text;
alter table public.information_agent_auto_publication_arbitrations
  drop constraint if exists information_agent_auto_publication_arbitrations_value_shape;
-- Valeur jugée : un nombre pour les quatre champs numériques, l'occupation de la liste fermée sinon ; jamais les deux.
alter table public.information_agent_auto_publication_arbitrations
  add constraint information_agent_auto_publication_arbitrations_value_shape check (
    case
      when fact_key = 'occupancy_status' then
        value is null and value_text is not null and value_text in ('vacant', 'occupied', 'rented')
      else value is not null and value_text is null
    end
  );

comment on column public.information_agent_auto_publication_arbitrations.value_text is
  'Valeur jugée d''une occupation (vacant, occupied, rented) ; nulle pour les champs numériques, jugés par value.';

-- Écriture d'un verdict (worker Python, service_role). Définition de 20261211100000, avec les cinq champs, un fait
-- d'une pièce jointe de la réponse admis (jamais la lecture du corps par l'IA seule) et la valeur texte de
-- l'occupation (p_value_text, p_value nul). La valeur jugée doit être celle du fait.
drop function if exists public.record_information_agent_auto_publication_arbitration(
  uuid, numeric, text, boolean, text, numeric, text, text, text
);
create or replace function public.record_information_agent_auto_publication_arbitration(
  p_fact_id uuid,
  p_value numeric,
  p_status text,
  p_publish boolean,
  p_reason_code text,
  p_confidence numeric,
  p_model text,
  p_prompt_version text,
  p_error_code text,
  p_value_text text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_mode text;
  v_fact public.information_agent_fact_candidates%rowtype;
  v_value jsonb;
begin
  select settings.mode into v_mode
  from public.information_agent_auto_publication_settings settings
  where settings.singleton
  for share;
  if v_mode is null or v_mode not in ('simulation', 'auto') then
    return false;
  end if;

  select * into v_fact
  from public.information_agent_fact_candidates fact
  where fact.id = p_fact_id;
  if v_fact.id is null or v_fact.status <> 'pending' or v_fact.reviewed_by is not null then
    return false;
  end if;
  if not (app_private.information_agent_auto_publication_closed_lists() -> 'fields') ? v_fact.fact_key
    or (
      v_fact.evidence_asset_id is not null and not exists (
        select 1
        from public.information_agent_evidence_assets asset
        where asset.id = v_fact.evidence_asset_id
          and asset.message_id = v_fact.message_id
          and coalesce(asset.metadata ->> 'evidence_kind', '') <> 'email_body'
      )
    )
  then
    raise exception using errcode = '22023',
      message = 'Only a pending fact of the closed list, from the body or an attachment of the reply, can be arbitrated.';
  end if;
  v_value := app_private.information_agent_auto_publication_judged_value(v_fact.fact_key, v_fact.proposed_value);
  if v_value is null
    or (pg_catalog.jsonb_typeof(v_value) = 'number'
      and (p_value is null or p_value_text is not null or p_value <> (v_value #>> '{}')::numeric))
    or (pg_catalog.jsonb_typeof(v_value) = 'string'
      and (p_value is not null or p_value_text is null or p_value_text <> v_value #>> '{}'))
  then
    raise exception using errcode = '22023', message = 'The verdict does not match the value of the fact.';
  end if;

  begin
    insert into public.information_agent_auto_publication_arbitrations (
      fact_id, case_id, message_id, sale_id, fact_key, value, value_text, status, publish, reason_code, confidence,
      model, prompt_version, error_code
    ) values (
      v_fact.id, v_fact.case_id, v_fact.message_id, v_fact.sale_id, v_fact.fact_key,
      case when pg_catalog.jsonb_typeof(v_value) = 'number' then (v_value #>> '{}')::numeric end,
      case when pg_catalog.jsonb_typeof(v_value) = 'string' then v_value #>> '{}' end,
      p_status, coalesce(p_publish, false), p_reason_code, p_confidence, p_model, p_prompt_version, p_error_code
    );
  exception when foreign_key_violation then
    return false;
  end;
  return true;
end;
$$;

revoke all on function public.record_information_agent_auto_publication_arbitration(
  uuid, numeric, text, boolean, text, numeric, text, text, text, text
) from public, anon, authenticated;
grant execute on function public.record_information_agent_auto_publication_arbitration(
  uuid, numeric, text, boolean, text, numeric, text, text, text, text
) to service_role;

-- Faits à juger par Haiku. Définition de 20261211100000, avec les cinq champs et les faits d'une pièce jointe : les
-- conditions de la source (2) remplacent le refus de toute pièce, et la liste rend aussi la valeur texte de
-- l'occupation, la pièce et la page source (que le worker lit pour remettre la page au modèle). Le code d'avant
-- (prompt v1) ne connaît que les trois champs du corps : pour cette version, la liste ne rend qu'eux, sans pièce.
drop function if exists public.list_information_agent_facts_to_arbitrate(text, integer);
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
    and fact.created_at >= pg_catalog.statement_timestamp() - interval '45 days'
    and judged.value is not null
    -- Minimisation : rien n'est envoyé à Haiku pour une réponse qui ne peut pas être publiée.
    and message.direction = 'inbound'
    and (message.metadata ->> 'imported_manually') = 'false'
    and coalesce(message.metadata ->> 'channel', 'email') = 'email'
    and (message.metadata ->> 'sender_matches_recipient') = 'true'
    and (message.metadata #>> '{sender_authentication,dkim}') = 'pass'
    and (message.metadata #>> '{sender_authentication,dmarc}') = 'pass'
    and case_row.recipient_kind = 'source_lawyer'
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
    ) < 3
  order by fact.created_at asc, fact.id asc
  limit p_limit;
end;
$$;

revoke all on function public.list_information_agent_facts_to_arbitrate(text, integer)
  from public, anon, authenticated;
grant execute on function public.list_information_agent_facts_to_arbitrate(text, integer)
  to service_role;

-- 5. Journal des décisions du moteur : cinq champs, motifs attachment_kind_excluded et source_page_in_pv_or_lease -------
alter table public.information_agent_auto_publication_decisions
  drop constraint if exists information_agent_auto_publication_decisions_eligible_check;
alter table public.information_agent_auto_publication_decisions
  drop constraint if exists information_agent_auto_publication_decisions_reasons_check;
alter table public.information_agent_auto_publication_decisions
  -- Liste fermée des champs éligibles : même liste que AUTO_PUBLICATION_ELIGIBLE_FIELDS (test de concordance).
  add constraint information_agent_auto_publication_decisions_eligible_check check (
    outcome not in ('would_publish', 'published')
    or fact_key in ('surface_m2', 'land_surface_m2', 'rooms_count', 'starting_price_eur', 'occupancy_status')
  ),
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
      'attachment_kind_excluded', 'source_page_in_pv_or_lease'
    ]::text[]
  );

-- 6. Pont vers auction_fact_claims ---------------------------------------------------------------------------------
-- Définition de 20261211100000, avec un seul changement : une publication 'auto' d'un fait d'une pièce jointe de la
-- réponse par e-mail est admise (jamais la lecture du corps par l'IA seule ni un dépôt du portail) ; son observation
-- porte l'origine email_attachment (classée lawyer_email par le registre).
create or replace function app_private.bridge_accepted_information_agent_fact_claim()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_sale public.auction_sales%rowtype;
  v_field_key text;
  v_held boolean;
  v_value_text text;
  v_value_numeric numeric;
  v_value_integer integer;
  v_value_date date;
  v_value_jsonb jsonb;
  v_existing_claim_id uuid;
  v_actor_kind text;
  v_policy_version text;
  v_auto_source_id uuid;
begin
  if new.status <> 'accepted' or old.status = 'accepted' then
    return new;
  end if;

  -- Binary evidence and free-form visit/address suggestions are accepted by
  -- the existing workflow but do not have a comparable canonical scalar in
  -- auction_sales. They remain represented by the reviewed candidate and its
  -- evidence trail; they must not be mislabelled as a fiche fact claim.
  -- Même correspondance que app_private.information_agent_fact_registry_field (le test de concordance de
  -- l'application compare les deux copies à la sienne).
  v_field_key := case new.fact_key
    when 'surface_m2' then 'property.surface_m2'
    when 'land_surface_m2' then 'property.land_surface_m2'
    when 'rooms_count' then 'property.rooms_count'
    when 'occupancy_status' then 'property.occupancy_status'
    when 'starting_price_eur' then 'sale.starting_price_eur'
    when 'sale_date' then 'sale.sale_date'
    when 'property_type' then 'property.property_type'
    else null
  end;
  if v_field_key is null then
    return new;
  end if;
  -- Champ tenu par le registre : la fiche ne porte pas encore la valeur, la décision de l'administrateur et la
  -- projection l'y mettront.
  v_held := app_private.information_agent_fact_held_by_registry(new.fact_key);

  -- Auteur réel de la publication, lu au journal écrit par le noyau dans la même transaction. Sans
  -- ligne (écriture directe du statut), le pont garde son exigence d'un relecteur administrateur.
  select publication.actor_kind, publication.policy_version
  into v_actor_kind, v_policy_version
  from public.information_agent_fact_publications publication
  where publication.fact_id = new.id
  order by publication.published_at desc, publication.id desc
  limit 1;
  v_actor_kind := coalesce(v_actor_kind, 'admin');

  select sale.* into v_sale
  from public.auction_sales sale
  where sale.id = new.sale_id
  for update;

  if v_sale.id is null then
    raise exception using
      errcode = 'P0002',
      message = 'Cannot bridge an information-agent fact without its sale.';
  end if;

  if v_actor_kind = 'auto' then
    -- Publication automatique (étape 6, 27/11/2026 ; pièces jointes, 29/11/2026) : seulement un fait du corps d'une
    -- réponse par e-mail, ou d'une pièce jointe de cette réponse (jamais la lecture du corps par l'IA seule ni un
    -- dépôt du portail), sans relecteur, avec la version de la règle qui l'a publié. L'observation porte l'origine
    -- « réponse d'un professionnel par e-mail » (professional_email) pour le corps, « pièce jointe »
    -- (email_attachment) pour une pièce, classées lawyer_email par le registre, sans auteur humain.
    if new.reviewed_by is not null or v_policy_version is null or (
      new.evidence_asset_id is not null and not exists (
        select 1
        from public.information_agent_evidence_assets asset
        where asset.id = new.evidence_asset_id
          and asset.message_id = new.message_id
          and coalesce(asset.metadata ->> 'evidence_kind', '') <> 'email_body'
          and coalesce(asset.provider_attachment_id, '') not like 'portal:%'
      )
    ) then
      raise exception using
        errcode = '55000',
        message = 'An automatic information-agent publication needs a fact of the body or of an attachment of an email reply, no reviewer and a policy version.';
    end if;
    -- Pointeur de provenance d'une observation sans auteur humain : la source « publication automatique de
    -- l'agent » (même usage que la source du pont du catalogue).
    select source_row.id into v_auto_source_id
    from public.data_sources source_row
    where source_row.name = 'immojudis_information_agent_auto_publication';
    if v_auto_source_id is null then
      raise exception using
        errcode = '55000',
        message = 'The automatic publication provenance source is missing.';
    end if;
  elsif new.reviewed_by is null then
    raise exception using
      errcode = '42501',
      message = 'Accepted information-agent facts require a reviewer identity.';
  end if;

  if v_actor_kind = 'admin' and not exists (
    select 1
    from public.user_profiles profile
    where profile.user_id = new.reviewed_by
      and profile.user_role = 'admin'
  ) then
    raise exception using
      errcode = '42501',
      message = 'Accepted information-agent facts require an administrator reviewer.';
  end if;

  v_value_text := nullif(btrim(new.proposed_value->>'value'), '');
  if v_value_text is null then
    raise exception using
      errcode = '23514',
      message = 'Accepted information-agent facts require a scalar value.';
  end if;

  -- Recheck the post-review canonical value of a field that the registry does
  -- not hold. The checks intentionally use IS DISTINCT FROM so that NULL never
  -- counts as an accepted match.
  if new.fact_key = 'surface_m2' then
    v_value_numeric := v_value_text::numeric;
    if v_value_numeric <= 0 or v_value_numeric > 1000000
      or (not v_held and (
        v_sale.surface_m2 is distinct from v_value_numeric
        or v_sale.app_surface_m2 is distinct from v_value_numeric
      )) then
      raise exception using
        errcode = '55000',
        message = 'Accepted information-agent surface does not match the canonical sale.';
    end if;
    v_value_jsonb := to_jsonb(v_value_numeric);
  elsif new.fact_key = 'land_surface_m2' then
    v_value_numeric := v_value_text::numeric;
    if v_value_numeric <= 0 or v_value_numeric > 100000000
      or (not v_held and v_sale.land_surface_m2 is distinct from v_value_numeric) then
      raise exception using
        errcode = '55000',
        message = 'Accepted information-agent land surface does not match the canonical sale.';
    end if;
    v_value_jsonb := to_jsonb(v_value_numeric);
  elsif new.fact_key = 'rooms_count' then
    v_value_integer := v_value_text::integer;
    if v_value_integer < 1 or v_value_integer > 100
      or (not v_held and v_sale.rooms_count is distinct from v_value_integer) then
      raise exception using
        errcode = '55000',
        message = 'Accepted information-agent room count does not match the canonical sale.';
    end if;
    v_value_jsonb := to_jsonb(v_value_integer);
  elsif new.fact_key = 'occupancy_status' then
    if not v_held and v_sale.occupancy_status is distinct from v_value_text then
      raise exception using
        errcode = '55000',
        message = 'Accepted information-agent occupancy does not match the canonical sale.';
    end if;
    v_value_jsonb := to_jsonb(v_value_text);
  elsif new.fact_key = 'starting_price_eur' then
    v_value_numeric := v_value_text::numeric;
    if v_value_numeric <= 0 or v_value_numeric > 1000000000
      or v_sale.starting_price_eur is distinct from v_value_numeric then
      raise exception using
        errcode = '55000',
        message = 'Accepted information-agent price does not match the canonical sale.';
    end if;
    v_value_jsonb := to_jsonb(v_value_numeric);
  elsif new.fact_key = 'sale_date' then
    v_value_date := v_value_text::date;
    if v_sale.sale_date is null
      or v_sale.sale_date::date is distinct from v_value_date then
      raise exception using
        errcode = '55000',
        message = 'Accepted information-agent sale date does not match the canonical sale.';
    end if;
    v_value_jsonb := to_jsonb(v_sale.sale_date);
  elsif new.fact_key = 'property_type' then
    if v_sale.property_type is distinct from v_value_text then
      raise exception using
        errcode = '55000',
        message = 'Accepted information-agent property type does not match the canonical sale.';
    end if;
    v_value_jsonb := to_jsonb(v_value_text);
  end if;

  -- Champ tenu : l'observation doit porter une valeur que le registre peut tenir (sinon sa décision serait
  -- refusée et la réponse acceptée ne s'afficherait jamais).
  if v_held and app_private.sale_field_claim_value(v_field_key, v_value_jsonb) is null then
    raise exception using
      errcode = '23514',
      message = 'Accepted information-agent value cannot be held by the fact registry.';
  end if;

  -- A retry or a duplicate status write must never create a second accepted
  -- observation for the same reviewed response.
  select claim.id into v_existing_claim_id
  from public.auction_fact_claims claim
  where claim.evidence_locator->>'information_agent_fact_id' = new.id::text
  limit 1;
  if v_existing_claim_id is not null then
    return new;
  end if;

  insert into public.auction_fact_claims (
    auction_sale_id,
    field_key,
    value_jsonb,
    claim_status,
    evidence_kind,
    evidence_locator,
    confidence_score,
    extractor_name,
    extractor_version,
    captured_at,
    created_by,
    resolution_actor_type,
    resolution_actor_id,
    resolution_note,
    resolved_at,
    source_id
  ) values (
    new.sale_id,
    v_field_key,
    v_value_jsonb,
    'accepted',
    case
      when new.evidence_asset_id is null then
        case when v_actor_kind = 'admin' then 'manual_review' else 'professional_email' end
      when exists (
        select 1
        from public.information_agent_evidence_assets asset
        where asset.id = new.evidence_asset_id
          and asset.provider_attachment_id like 'portal:%'
      ) then 'portal_upload'
      else 'email_attachment'
    end,
    jsonb_build_object(
      'information_agent_fact_id', new.id,
      'case_id', new.case_id,
      'message_id', new.message_id,
      'evidence_asset_id', new.evidence_asset_id,
      'fact_key', new.fact_key,
      'source_page', new.source_page,
      'source_locator', left(new.source_locator, 300)
    ),
    greatest(least(new.confidence, 1), 0),
    'information_agent',
    coalesce(nullif(btrim(new.extraction_method), ''), 'reviewed_v1'),
    coalesce(new.created_at, statement_timestamp()),
    case when v_actor_kind = 'admin' then new.reviewed_by end,
    case when v_actor_kind = 'admin' then 'human' else 'agent' end,
    case when v_actor_kind = 'admin' then new.reviewed_by end,
    case
      when v_actor_kind = 'admin' then coalesce(
        nullif(btrim(new.review_notes), ''),
        'Réponse reçue et validée par un administrateur.'
      )
      else 'Réponse reçue et publiée automatiquement, sans relecture humaine (politique '
        || coalesce(v_policy_version, 'inconnue') || ').'
    end,
    coalesce(new.reviewed_at, statement_timestamp()),
    v_auto_source_id
  );

  return new;
end;
$function$;


revoke all on function app_private.bridge_accepted_information_agent_fact_claim()
from public, anon, authenticated;

comment on function app_private.bridge_accepted_information_agent_fact_claim() is
  'Pont d''un fait accepté de l''agent d''information vers une observation acceptée de auction_fact_claims. Auteur lu au journal des publications : administrateur relecteur, ou publication automatique (fait du corps ou d''une pièce jointe d''une réponse par e-mail, sans relecteur, version de règle ; origine professional_email ou email_attachment).';

-- 7. Décision automatique du registre --------------------------------------------------------------------------------
-- Définition de 20261211100000, avec trois changements (accord du propriétaire du 29/11/2026) : l'origine
-- email_attachment est admise pour un fait d'une pièce jointe (professional_email reste celle d'un fait du corps) ;
-- la valeur de l'observation est comparée à la valeur jugée du fait (nombre, ou occupation) ; un champ que le registre
-- ne tient pas (mise à prix) reçoit sa décision sans être tenu, comme la décision d'un administrateur. Toujours
-- aucune lecture du jeton, auteur « system », une seule écriture, après le contrôle des déclencheurs.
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

  -- Le fait a été publié automatiquement, avec cette version, pour l'avocat poursuivant.
  select publication.recipient_kind, publication.response_received_at
  into v_publication
  from public.information_agent_fact_publications publication
  where publication.fact_id = v_fact_id
    and publication.actor_kind = 'auto'
    and publication.policy_version = p_policy_version
  order by publication.published_at desc, publication.id desc
  limit 1;
  if not found or v_publication.recipient_kind is distinct from 'source_lawyer' then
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
  if v_claim.field_key = 'property.surface_m2' and v_sale.land then
    raise exception using errcode = '55000', message = 'field_not_applicable';
  end if;

  insert into public.auction_fact_claim_decisions (
    claim_id, sale_id, field_key, decision, lot_attachment, actor_kind, actor_id, information_agent_fact_id,
    recipient_kind, received_at, publication_mode, policy_version
  ) values (
    p_claim_id, v_claim.auction_sale_id, v_claim.field_key, 'accepted', 'single_lot', 'system', null, v_fact_id,
    'source_lawyer', v_publication.response_received_at, 'auto', p_policy_version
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

comment on function app_private.accept_information_agent_claim_automatically(uuid, text) is
  'Registre des pièces : seule décision automatique (acceptation, auteur system, version de règle), pour une observation du pont de l''agent publiée automatiquement (corps ou pièce jointe d''une réponse par e-mail), jamais décidée, sur une vente à un seul lot ; projection de toute la vente (un champ hors registre, la mise à prix, est enregistré sans être tenu). Appelée seulement par public.publish_information_agent_fact_auto. Aucun droit pour aucun rôle de l''API.';

revoke all on function app_private.accept_information_agent_claim_automatically(uuid, text)
  from public, anon, authenticated, service_role;

-- 8. Publication automatique : le seul chemin d'écriture 'auto' -----------------------------------------------------
-- Définition de 20261211100000, avec la source du fait (2) au lieu du refus de toute pièce jointe, la valeur jugée
-- comparée au verdict, et chaque motif écrit une fois.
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

comment on function public.publish_information_agent_fact_auto(uuid, text, text, text) is
  'Agent d''information, étape 6 (pièces jointes et cinq champs : 29/11/2026) : seul chemin de publication automatique (auteur auto). Mode relu sous verrou partagé (rien hors du mode auto), fait déjà publié rendu sans écriture, contrôles de sécurité redits en base (dont source du fait : corps, ou pièce jointe lue en entier par l''IA avec citation ; aucune autre valeur pour le champ ; analyses du message finies, délai de 30 jours, autres messages du dossier, verdict de la version courante du prompt), plafonds exacts (10 par jour, 2 par dossier), puis fait accepté, noyau, observation, décision automatique du registre et décision « published », dans une seule transaction. Service_role seul ; appelée par src/lib/information-agent/auto-publication-store.ts.';

revoke all on function public.publish_information_agent_fact_auto(uuid, text, text, text)
  from public, anon, authenticated;
grant execute on function public.publish_information_agent_fact_auto(uuid, text, text, text)
  to service_role;

notify pgrst, 'reload schema';

commit;

begin;

set local lock_timeout = '2s';

-- Nouvelle date d'une vente reportée, en dernière colonne (postponed_new_date) des vues du catalogue que lisent un compte
-- connecté et le serveur : v_auction_sales_app, v_auction_sales_discovery, leurs vues de recherche _search, et
-- v_auction_sales_unlocked (vente débloquée). Le site écrit alors « Vente reportée au … » au lieu de « nouvelle date à
-- confirmer ».
--
-- La date d'une vente reportée est souvent l'ancienne, même encore à venir. Elle n'est la nouvelle que si l'annonce ou une
-- réponse acceptée l'a dit : raw_payload.sale_date_role = 'new_hearing'. La colonne est vide dans tous les autres cas, et ne dit
-- pas si la date est passée : le site en juge au jour du lieu de la vente. Rien d'autre de raw_payload n'est servi.
--
-- Chaque vue est écrite en entier depuis sa dernière définition : 20270103200100, et 20261124100000 pour la vente débloquée.
-- Seule la colonne s'ajoute : lignes, ordre, options et droits ne changent pas. create or replace view refuse une liste de
-- colonnes qui ne serait plus celle attendue. La recherche publique, le résumé public et les autres lectures ne changent pas.
--
-- ORDRE : avant la mise en ligne du code qui demande la colonne. Le code d'avant ignore cette colonne ; mais un rapport
-- enregistré dont l'empreinte date des formats v1 ou v2 (src/lib/property-report/source-integrity.ts) paraît à actualiser
-- jusqu'à cette mise en ligne, sans que rien ne soit écrit. Le rapport d'une vente dont la nouvelle date est connue le devient
-- pour de bon, format v3 compris : c'est voulu, la date est un fait nouveau.
--
-- Verrous : ceux des vues, quelques millisecondes ; aucune ligne n'est lue ni écrite. Les vues de recherche sont verrouillées
-- d'abord, comme une lecture de la recherche (sinon, interblocage possible). Verrou attendu plus de 2 s : relancer.
--
-- RETOUR ARRIÈRE : remettre d'abord en ligne le code d'avant. La colonne peut rester ; la retirer demande de supprimer les cinq
-- vues puis de les recréer depuis les deux migrations citées, avec leurs droits.
-- La définition gardée dans app_private.catalogue_view_backups (20261110120000) n'a pas cette colonne. Tant qu'elle n'est pas
-- complétée, set_catalogue_raw_columns_hidden(false) n'échoue pas : elle garde la définition courante de la vue, prédicat de
-- garde compris. Remasquer ensuite les colonnes (true) s'arrête sur une erreur : compléter la définition gardée avant.

create function app_private.postponed_new_date(p_status text, p_sale_date timestamptz, p_raw jsonb)
returns timestamptz
language sql
immutable
parallel safe
security invoker
set search_path = ''
as $$
  select case
    when p_status = 'postponed' and p_raw ->> 'sale_date_role' = 'new_hearing' then p_sale_date
  end;
$$;

comment on function app_private.postponed_new_date(text, timestamptz, jsonb) is
  'Date de la nouvelle audience d''une vente reportée, si elle est connue ; vide sinon.';

revoke all on function app_private.postponed_new_date(text, timestamptz, jsonb) from public, anon;
grant execute on function app_private.postponed_new_date(text, timestamptz, jsonb) to authenticated, service_role;

-- Leurs options actuelles, donc aucun changement : pour les verrous (voir plus haut).
alter view public.v_auction_sales_app_search set (security_invoker = true);
alter view public.v_auction_sales_discovery_search set (security_invoker = false, security_barrier = true);

create or replace view public.v_auction_sales_app
with (security_invoker = false, security_barrier = true) as
SELECT s.id,
    s.title,
    s.city,
    s.department,
    s.postal_code,
    s.address,
    s.tribunal,
    s.tribunal_code,
    t.canonical_name AS tribunal_name,
    t.city AS tribunal_city,
    s.property_type,
    s.starting_price_eur,
    s.sale_date,
    s.latitude,
    s.longitude,
    s.occupancy_status,
    s.surface_m2,
    s.habitable_surface_m2,
    s.carrez_surface_m2,
    s.land_surface_m2,
    s.app_surface_m2,
    s.app_surface_kind,
    s.surface_scope,
    s.surface_source,
    s.surface_confidence,
    s.surface_evidence,
    s.rooms_count,
    s.bedrooms_count,
    s.bathrooms_count,
    s.parking_count,
    s.has_garden,
    s.has_terrace,
    s.has_garage,
    s.has_pool,
    s.has_air_conditioning,
    s.has_double_glazing,
    s.investment_score,
    s.investment_summary,
    s.score_version,
    s.score_confidence,
    COALESCE(sf.score_factors, NULLIF(s.score_factors, '[]'::jsonb), '[]'::jsonb) AS score_factors,
    s.risk_notes,
    COALESCE(r.risks, '[]'::jsonb) AS risks,
    s.source_name,
    s.primary_source,
    s.source_url,
    s.source_urls,
    s.dedupe_confidence,
    s.documents,
    COALESCE(d.documents_rich, '[]'::jsonb) AS documents_rich,
    s.status,
    s.quality_flags,
    s.created_at,
    s.updated_at,
    app_private.sale_document_photo_media(COALESCE(m.media, '[]'::jsonb), s.id) AS media,
    s.raw_payload -> 'source_blocks'::text AS source_blocks,
    s.description,
    NULLIF(s.raw_payload ->> 'source_description'::text, ''::text) AS source_description,
    NULLIF(s.raw_payload ->> 'llm_display_description'::text, ''::text) AS llm_display_description,
    NULLIF(s.raw_payload ->> 'llm_display_description'::text, ''::text) AS about_description,
    s.visit_dates,
    s.lawyer_name,
    s.lawyer_contact,
    s.adjudication_price_eur,
    COALESCE(sb.source_blocks_by_source, '{}'::jsonb) AS source_blocks_by_source,
    s.sale_venue_type,
    s.sale_legal_framework,
    s.sale_verification_status,
    s.sale_procedure,
    COALESCE(s.raw_payload -> 'source_checks'::text, '{}'::jsonb) AS source_checks,
    COALESCE(s.raw_payload -> 'source_conflicts'::text, '[]'::jsonb) AS source_conflicts,
        CASE
            WHEN (s.raw_payload ->> 'source_content_changed'::text) = 'true'::text THEN 'pending'::text
            WHEN NULLIF(s.raw_payload ->> 'llm_display_description'::text, ''::text) IS NOT NULL THEN 'complete'::text
            ELSE COALESCE(s.raw_payload ->> 'llm_display_status'::text, 'pending'::text)
        END AS analysis_status,
    app_private.auction_sale_source_presence_json(s.id) AS source_presence,
    app_private.sale_location_precision(s.raw_payload) AS location_precision,
        CASE
            WHEN s.source_name = 'notaires'::text THEN app_private.public_sale_conditions(s.raw_payload)
            ELSE NULL::jsonb
        END AS sale_conditions,
    s.catalogue_partial_rights AS partial_rights,
    app_private.postponed_new_date(s.status, s.sale_date, s.raw_payload) AS postponed_new_date
   FROM public.auction_sales s
     LEFT JOIN public.tribunals t ON t.code = s.tribunal_code
     LEFT JOIN LATERAL ( SELECT jsonb_object_agg(blocks.source_key, blocks.source_blocks) AS source_blocks_by_source
           FROM ( SELECT COALESCE(NULLIF(s.source_name, ''::text), 'source'::text) || ':primary'::text AS source_key,
                    s.raw_payload -> 'source_blocks'::text AS source_blocks
                  WHERE jsonb_typeof(s.raw_payload -> 'source_blocks'::text) = 'object'::text
                UNION ALL
                 SELECT (COALESCE(NULLIF(observation.value ->> 'source_name'::text, ''::text), 'source'::text) || ':'::text) || observation.ordinality::text AS source_key,
                    (observation.value -> 'raw_payload'::text) -> 'source_blocks'::text AS source_blocks
                   FROM jsonb_array_elements(
                        CASE
                            WHEN jsonb_typeof(s.observations) = 'array'::text THEN s.observations
                            ELSE '[]'::jsonb
                        END) WITH ORDINALITY observation(value, ordinality)
                  WHERE jsonb_typeof((observation.value -> 'raw_payload'::text) -> 'source_blocks'::text) = 'object'::text) blocks) sb ON true
     LEFT JOIN LATERAL ( SELECT jsonb_agg(jsonb_build_object('risk_type', ar.risk_type, 'risk_label', ar.risk_label, 'severity', ar.severity, 'evidence', ar.evidence, 'evidence_json', ar.evidence_json, 'confidence', ar.confidence, 'detector', ar.detector, 'detector_version', ar.detector_version, 'score_impact', ar.score_impact, 'updated_at', ar.updated_at, 'occurrences', COALESCE(ro.occurrences, '[]'::jsonb)) ORDER BY ar.severity DESC NULLS LAST, ar.risk_label) AS risks
           FROM public.auction_risks ar
             LEFT JOIN LATERAL ( SELECT jsonb_agg(jsonb_build_object('document_url', aro.document_url, 'document_label', aro.document_label, 'document_type', aro.document_type, 'page_number', aro.page_number, 'excerpt', aro.excerpt, 'confidence', aro.confidence, 'detector', aro.detector, 'detector_version', aro.detector_version, 'matched_terms', aro.matched_terms, 'score_impact', aro.score_impact, 'updated_at', aro.updated_at) ORDER BY aro.confidence DESC NULLS LAST, aro.page_number) AS occurrences
                   FROM public.auction_risk_occurrences aro
                  WHERE aro.source_url = ar.source_url AND aro.risk_label = ar.risk_label AND aro.is_negated = false) ro ON true
          WHERE ar.source_url = s.source_url) r ON true
     LEFT JOIN LATERAL ( SELECT jsonb_agg(jsonb_build_object('factor_order', asf.factor_order, 'factor_key', asf.factor_key, 'label', asf.label, 'reason', asf.reason, 'delta', asf.delta, 'weight', asf.weight, 'raw_value', asf.raw_value, 'normalized_value', asf.normalized_value, 'confidence', asf.confidence, 'evidence', asf.evidence, 'evidence_refs', asf.evidence_refs) ORDER BY asf.factor_order, asf.factor_key) AS score_factors
           FROM public.auction_score_factors asf
          WHERE asf.source_url = s.source_url) sf ON true
     LEFT JOIN LATERAL ( SELECT jsonb_agg(jsonb_build_object('label', ad.label, 'url', ad.document_url, 'type', ad.document_type, 'document_type', ad.document_type, 'download_status', ad.download_status, 'extraction_status', ad.extraction_status, 'docling_status', ad.docling_status, 'text_chars', ad.text_chars, 'updated_at', ad.updated_at) ORDER BY ad.document_type, ad.label) AS documents_rich
           FROM public.auction_documents ad
          WHERE ad.source_url = s.source_url) d ON true
     LEFT JOIN LATERAL ( SELECT jsonb_agg(jsonb_build_object('type', 'image', 'url', deduped_media.image_url, 'source', deduped_media.image_source) ORDER BY deduped_media.source_rank, deduped_media.image_url) AS media
           FROM ( SELECT DISTINCT ON (source_media.image_url) source_media.image_url,
                    source_media.image_source,
                    source_media.source_rank
                   FROM ( SELECT NULLIF(s.raw_payload ->> 'raw_image_url'::text, ''::text) AS image_url,
                            s.source_name AS image_source,
                            0 AS source_rank
                        UNION ALL
                         SELECT NULLIF(source_image.value, ''::text) AS image_url,
                            s.source_name AS image_source,
                            1 AS source_rank
                           FROM jsonb_array_elements_text(
                                CASE
                                    WHEN jsonb_typeof(s.raw_payload -> 'source_images'::text) = 'array'::text THEN s.raw_payload -> 'source_images'::text
                                    ELSE '[]'::jsonb
                                END) source_image(value)
                        UNION ALL
                         SELECT NULLIF((observation.value -> 'raw_payload'::text) ->> 'raw_image_url'::text, ''::text) AS image_url,
                            COALESCE(observation.value ->> 'source_name'::text, s.source_name) AS image_source,
                            2 AS source_rank
                           FROM jsonb_array_elements(
                                CASE
                                    WHEN jsonb_typeof(s.observations) = 'array'::text THEN s.observations
                                    ELSE '[]'::jsonb
                                END) observation(value)
                        UNION ALL
                         SELECT NULLIF(observation_image.value, ''::text) AS image_url,
                            COALESCE(observation.value ->> 'source_name'::text, s.source_name) AS image_source,
                            3 AS source_rank
                           FROM jsonb_array_elements(
                                CASE
                                    WHEN jsonb_typeof(s.observations) = 'array'::text THEN s.observations
                                    ELSE '[]'::jsonb
                                END) observation(value)
                             CROSS JOIN LATERAL jsonb_array_elements_text(
                                CASE
                                    WHEN jsonb_typeof((observation.value -> 'raw_payload'::text) -> 'source_images'::text) = 'array'::text THEN (observation.value -> 'raw_payload'::text) -> 'source_images'::text
                                    ELSE '[]'::jsonb
                                END) observation_image(value)) source_media
                  WHERE source_media.image_url IS NOT NULL AND source_media.image_url ~* '^https?://'::text AND source_media.image_url !~* '\.(pdf|docx?|svg)([?#].*)?$'::text AND source_media.image_url !~* '(^|[/_.-])(avatar|brand|favicon|icon|icone|logo|placeholder|profile|sprite|user)([/_.-]|$)|(^|[/_.-])default([_.-][^/?#]*)?([?#].*)?$'::text
                  ORDER BY source_media.image_url, source_media.source_rank) deduped_media) m ON true
  WHERE (( SELECT COALESCE(( SELECT r_1.rolbypassrls OR r_1.rolsuper
                   FROM pg_roles r_1
                  WHERE r_1.rolname = CURRENT_USER), false) AS "coalesce") OR ( SELECT public.is_admin() AS is_admin) OR ( SELECT public.has_analysis_access() AS has_analysis_access) AND public.catalogue_readiness_allows_premium(s.premium_readiness_status, s.premium_readiness_override, s.premium_readiness_override_expires_at) AND COALESCE(s.status, 'unknown'::text) <> 'quarantined'::text AND NOT s.catalogue_quarantined) AND (s.status = ANY (ARRAY['upcoming'::text, 'unknown'::text, 'postponed'::text])) AND app_private.sale_catalogue_projection_is_live(s.catalogue_expiry_materialized, s.catalogue_expiry_deadline, s.sale_date, s.catalogue_expiry_fallback, s.catalogue_state_observed_at, s.catalogue_state_end_estimate) AND NOT s.catalogue_quarantined;

create or replace view public.v_auction_sales_app_search
with (security_invoker = true) as
select
  sale_view.id,
  sale_view.title,
  sale_view.city,
  sale_view.department,
  sale_view.postal_code,
  sale_view.address,
  sale_view.tribunal,
  sale_view.tribunal_code,
  sale_view.tribunal_name,
  sale_view.tribunal_city,
  sale_view.property_type,
  sale_view.starting_price_eur,
  sale_view.sale_date,
  sale_view.latitude,
  sale_view.longitude,
  sale_view.occupancy_status,
  sale_view.surface_m2,
  sale_view.habitable_surface_m2,
  sale_view.carrez_surface_m2,
  sale_view.land_surface_m2,
  sale_view.app_surface_m2,
  sale_view.app_surface_kind,
  sale_view.surface_scope,
  sale_view.surface_source,
  sale_view.surface_confidence,
  sale_view.surface_evidence,
  sale_view.rooms_count,
  sale_view.bedrooms_count,
  sale_view.bathrooms_count,
  sale_view.parking_count,
  sale_view.has_garden,
  sale_view.has_terrace,
  sale_view.has_garage,
  sale_view.has_pool,
  sale_view.has_air_conditioning,
  sale_view.has_double_glazing,
  sale_view.investment_score,
  sale_view.investment_summary,
  sale_view.score_version,
  sale_view.score_confidence,
  sale_view.score_factors,
  sale_view.risk_notes,
  sale_view.risks,
  sale_view.source_name,
  sale_view.primary_source,
  sale_view.source_url,
  sale_view.source_urls,
  sale_view.dedupe_confidence,
  sale_view.documents,
  sale_view.documents_rich,
  sale_view.status,
  sale_view.quality_flags,
  sale_view.created_at,
  sale_view.updated_at,
  sale_view.media,
  sale_view.source_blocks,
  sale_view.description,
  sale_view.source_description,
  sale_view.llm_display_description,
  sale_view.about_description,
  sale_view.visit_dates,
  sale_view.lawyer_name,
  sale_view.lawyer_contact,
  sale_view.adjudication_price_eur,
  sale_view.source_blocks_by_source,
  sale_view.sale_venue_type,
  sale_view.sale_legal_framework,
  sale_view.sale_verification_status,
  sale_view.sale_procedure,
  sale_view.source_checks,
  sale_view.source_conflicts,
  sale_view.analysis_status,
  sale_view.source_presence,
  case
    when sale_view.latitude is null or sale_view.longitude is null then 1
    else 0
  end as coordinates_rank,
  app_private.sale_completeness_tier(sale_view.id) as completeness_tier,
  sale_view.partial_rights,
  sale_view.postponed_new_date
from public.v_auction_sales_app sale_view;

create or replace view public.v_auction_sales_discovery
with (security_invoker = false, security_barrier = true) as
select
  s.id,
  s.title,
  s.description,
  nullif(s.raw_payload ->> 'source_description', '') as source_description,
  null::text as llm_display_description,
  null::text as about_description,
  s.city,
  s.department,
  s.postal_code,
  s.address,
  s.tribunal,
  s.tribunal_code,
  t.canonical_name as tribunal_name,
  t.city as tribunal_city,
  s.property_type,
  s.starting_price_eur,
  s.sale_date,
  s.visit_dates,
  s.lawyer_name,
  s.lawyer_contact,
  null::numeric as adjudication_price_eur,
  s.latitude,
  s.longitude,
  s.occupancy_status,
  s.surface_m2,
  s.habitable_surface_m2,
  s.carrez_surface_m2,
  s.land_surface_m2,
  s.app_surface_m2,
  s.app_surface_kind,
  s.surface_scope,
  s.surface_source,
  null::double precision as surface_confidence,
  null::text as surface_evidence,
  s.rooms_count,
  s.bedrooms_count,
  s.bathrooms_count,
  s.parking_count,
  s.has_garden,
  s.has_terrace,
  s.has_garage,
  s.has_pool,
  s.has_air_conditioning,
  s.has_double_glazing,
  null::double precision as investment_score,
  null::text as investment_summary,
  null::text as score_version,
  null::double precision as score_confidence,
  '[]'::jsonb as score_factors,
  null::text as risk_notes,
  '[]'::jsonb as risks,
  null::text as source_name,
  null::text as primary_source,
  null::text as source_url,
  '[]'::jsonb as source_urls,
  null::text as dedupe_confidence,
  '[]'::jsonb as documents,
  '[]'::jsonb as documents_rich,
  s.status,
  app_private.public_position_quality_flags(s.quality_flags) as quality_flags,
  s.created_at,
  s.updated_at,
  app_private.sale_document_photo_media(coalesce(m.media, '[]'::jsonb), s.id) as media,
  jsonb_build_object('sale_procedure', app_private.sale_procedure_without_listing_source(s.sale_procedure, false)) as source_blocks,
  '{}'::jsonb as source_blocks_by_source,
  s.sale_venue_type,
  s.sale_legal_framework,
  s.sale_verification_status,
  app_private.sale_procedure_without_listing_source(s.sale_procedure, false) as sale_procedure,
  app_private.source_checks_without_listing_source(s.raw_payload -> 'source_checks') as source_checks,
  app_private.source_conflicts_without_listing_source(s.raw_payload -> 'source_conflicts') as source_conflicts,
  case
    when (s.raw_payload ->> 'source_content_changed') = 'true' then 'pending'
    when nullif(s.raw_payload ->> 'llm_display_description', '') is not null then 'complete'
    else coalesce(s.raw_payload ->> 'llm_display_status', 'pending')
  end as analysis_status,
  app_private.source_presence_without_listing_source(app_private.auction_sale_source_presence_json(s.id))
    as source_presence,
  coalesce(dc.document_count, 0) as document_count,
  app_private.sale_location_precision(s.raw_payload) as location_precision,
  s.catalogue_partial_rights as partial_rights,
  app_private.postponed_new_date(s.status, s.sale_date, s.raw_payload) as postponed_new_date
from public.auction_sales s
left join public.tribunals t on t.code = s.tribunal_code
left join lateral (
  select count(*)::integer as document_count
    from public.auction_documents ad
   where ad.source_url = s.source_url
) dc on true
left join lateral (
  select jsonb_agg(
           jsonb_build_object('type', 'image', 'url', deduped.image_url)
           order by deduped.source_rank, deduped.image_url
         ) as media
    from (
      select distinct on (images.image_url) images.image_url, images.source_rank
        from (
          select nullif(s.raw_payload ->> 'raw_image_url', '') as image_url, 0 as source_rank
          union all
          select nullif(image.value, ''), 1
            from jsonb_array_elements_text(
              case when jsonb_typeof(s.raw_payload -> 'source_images') = 'array'
                   then s.raw_payload -> 'source_images' else '[]'::jsonb end
            ) as image(value)
        ) images
       where images.image_url is not null
         and images.image_url ~* '^https?://'
         and images.image_url !~* '\.(pdf|docx?|svg)([?#].*)?$'
         and images.image_url !~* '(^|[/_.-])(avatar|brand|favicon|icon|icone|logo|placeholder|profile|sprite|user)([/_.-]|$)|(^|[/_.-])default([_.-][^/?#]*)?([?#].*)?$'
       order by images.image_url, images.source_rank
    ) deduped
) m on true
where s.status = any (array['upcoming', 'unknown', 'postponed'])
  and app_private.sale_catalogue_projection_is_live(
    s.catalogue_expiry_materialized, s.catalogue_expiry_deadline, s.sale_date,
    s.catalogue_expiry_fallback, s.catalogue_state_observed_at, s.catalogue_state_end_estimate
  )
  and not s.catalogue_quarantined;

create or replace view public.v_auction_sales_discovery_search
with (security_invoker = false, security_barrier = true) as
select
  sale_view.id,
  sale_view.title,
  sale_view.description,
  sale_view.source_description,
  sale_view.llm_display_description,
  sale_view.about_description,
  sale_view.city,
  sale_view.department,
  sale_view.postal_code,
  sale_view.address,
  sale_view.tribunal,
  sale_view.tribunal_code,
  sale_view.tribunal_name,
  sale_view.tribunal_city,
  sale_view.property_type,
  sale_view.starting_price_eur,
  sale_view.sale_date,
  sale_view.visit_dates,
  sale_view.lawyer_name,
  sale_view.lawyer_contact,
  sale_view.adjudication_price_eur,
  sale_view.latitude,
  sale_view.longitude,
  sale_view.occupancy_status,
  sale_view.surface_m2,
  sale_view.habitable_surface_m2,
  sale_view.carrez_surface_m2,
  sale_view.land_surface_m2,
  sale_view.app_surface_m2,
  sale_view.app_surface_kind,
  sale_view.surface_scope,
  sale_view.surface_source,
  sale_view.surface_confidence,
  sale_view.surface_evidence,
  sale_view.rooms_count,
  sale_view.bedrooms_count,
  sale_view.bathrooms_count,
  sale_view.parking_count,
  sale_view.has_garden,
  sale_view.has_terrace,
  sale_view.has_garage,
  sale_view.has_pool,
  sale_view.has_air_conditioning,
  sale_view.has_double_glazing,
  sale_view.investment_score,
  sale_view.investment_summary,
  sale_view.score_version,
  sale_view.score_confidence,
  sale_view.score_factors,
  sale_view.risk_notes,
  sale_view.risks,
  sale_view.source_name,
  sale_view.primary_source,
  sale_view.source_url,
  sale_view.source_urls,
  sale_view.dedupe_confidence,
  sale_view.documents,
  sale_view.documents_rich,
  sale_view.status,
  sale_view.quality_flags,
  sale_view.created_at,
  sale_view.updated_at,
  sale_view.media,
  sale_view.source_blocks,
  sale_view.source_blocks_by_source,
  sale_view.sale_venue_type,
  sale_view.sale_legal_framework,
  sale_view.sale_verification_status,
  sale_view.sale_procedure,
  sale_view.source_checks,
  sale_view.source_conflicts,
  sale_view.analysis_status,
  sale_view.source_presence,
  case
    when sale_view.latitude is null or sale_view.longitude is null then 1
    else 0
  end as coordinates_rank,
  app_private.sale_completeness_tier(sale_view.id) as completeness_tier,
  sale_view.partial_rights,
  sale_view.postponed_new_date
from public.v_auction_sales_discovery sale_view;

create or replace view public.v_auction_sales_unlocked
with (security_invoker = false, security_barrier = true) as
select
  s.id,
  s.title,
  s.description,
  nullif(s.raw_payload ->> 'source_description', '') as source_description,
  null::text as llm_display_description,
  null::text as about_description,
  s.city,
  s.department,
  s.postal_code,
  s.address,
  s.tribunal,
  s.tribunal_code,
  t.canonical_name as tribunal_name,
  t.city as tribunal_city,
  s.property_type,
  s.starting_price_eur,
  s.sale_date,
  s.visit_dates,
  s.lawyer_name,
  s.lawyer_contact,
  null::numeric as adjudication_price_eur,
  s.latitude,
  s.longitude,
  s.occupancy_status,
  s.surface_m2,
  s.habitable_surface_m2,
  s.carrez_surface_m2,
  s.land_surface_m2,
  s.app_surface_m2,
  s.app_surface_kind,
  s.surface_scope,
  s.surface_source,
  null::double precision as surface_confidence,
  null::text as surface_evidence,
  s.rooms_count,
  s.bedrooms_count,
  s.bathrooms_count,
  s.parking_count,
  s.has_garden,
  s.has_terrace,
  s.has_garage,
  s.has_pool,
  s.has_air_conditioning,
  s.has_double_glazing,
  null::double precision as investment_score,
  null::text as investment_summary,
  null::text as score_version,
  null::double precision as score_confidence,
  '[]'::jsonb as score_factors,
  null::text as risk_notes,
  '[]'::jsonb as risks,
  null::text as source_name,
  null::text as primary_source,
  null::text as source_url,
  '[]'::jsonb as source_urls,
  null::text as dedupe_confidence,
  coalesce(s.documents, '[]'::jsonb) as documents,
  coalesce(d.documents_rich, '[]'::jsonb) as documents_rich,
  s.status,
  app_private.public_position_quality_flags(s.quality_flags) as quality_flags,
  s.created_at,
  s.updated_at,
  app_private.sale_document_photo_media(coalesce(m.media, '[]'::jsonb), s.id) as media,
  app_private.unlocked_ceiling_blocks(s.raw_payload -> 'source_blocks') as source_blocks,
  app_private.unlocked_ceiling_blocks_by_source(s.raw_payload -> 'source_blocks', s.observations)
    as source_blocks_by_source,
  s.sale_venue_type,
  s.sale_legal_framework,
  s.sale_verification_status,
  app_private.sale_procedure_without_listing_source(s.sale_procedure, true) as sale_procedure,
  app_private.source_checks_without_listing_source(s.raw_payload -> 'source_checks') as source_checks,
  app_private.source_conflicts_without_listing_source(s.raw_payload -> 'source_conflicts') as source_conflicts,
  case
    when (s.raw_payload ->> 'source_content_changed') = 'true' then 'pending'
    when nullif(s.raw_payload ->> 'llm_display_description', '') is not null then 'complete'
    else coalesce(s.raw_payload ->> 'llm_display_status', 'pending')
  end as analysis_status,
  app_private.source_presence_without_listing_source(app_private.auction_sale_source_presence_json(s.id))
    as source_presence,
  coalesce(dc.document_count, 0) as document_count,
  app_private.sale_location_precision(s.raw_payload) as location_precision,
  case when s.source_name = 'notaires' then app_private.public_sale_conditions(s.raw_payload) else null::jsonb end
    as sale_conditions,
  app_private.postponed_new_date(s.status, s.sale_date, s.raw_payload) as postponed_new_date
from public.user_sale_unlocks unlock_row
join public.auction_sales s on s.id = unlock_row.sale_id
left join public.tribunals t on t.code = s.tribunal_code
left join lateral (
  select count(*)::integer as document_count
    from public.auction_documents ad
   where ad.source_url = s.source_url
) dc on true
left join lateral (
  select jsonb_agg(
           jsonb_build_object('type', 'image', 'url', deduped.image_url)
           order by deduped.source_rank, deduped.image_url
         ) as media
    from (
      select distinct on (images.image_url) images.image_url, images.source_rank
        from (
          select nullif(s.raw_payload ->> 'raw_image_url', '') as image_url, 0 as source_rank
          union all
          select nullif(image.value, ''), 1
            from jsonb_array_elements_text(
              case when jsonb_typeof(s.raw_payload -> 'source_images') = 'array'
                   then s.raw_payload -> 'source_images' else '[]'::jsonb end
            ) as image(value)
        ) images
       where images.image_url is not null
         and images.image_url ~* '^https?://'
         and images.image_url !~* '\.(pdf|docx?|svg)([?#].*)?$'
         and images.image_url !~* '(^|[/_.-])(avatar|brand|favicon|icon|icone|logo|placeholder|profile|sprite|user)([/_.-]|$)|(^|[/_.-])default([_.-][^/?#]*)?([?#].*)?$'
       order by images.image_url, images.source_rank
    ) deduped
) m on true
-- Official documents, with the same projection as v_auction_sales_app.
left join lateral (
  select jsonb_agg(
    jsonb_build_object(
      'label', ad.label,
      'url', ad.document_url,
      'type', ad.document_type,
      'document_type', ad.document_type,
      'download_status', ad.download_status,
      'extraction_status', ad.extraction_status,
      'docling_status', ad.docling_status,
      'text_chars', ad.text_chars,
      'updated_at', ad.updated_at
    )
    order by ad.document_type, ad.label
  ) as documents_rich
  from public.auction_documents ad
  where ad.source_url = s.source_url
) d on true
where unlock_row.user_id = (select auth.uid())
  and app_private.current_user_unlocked_sale(s.id);

-- Leurs droits actuels, redits : fermées à un visiteur sans compte.
revoke all on table
  public.v_auction_sales_app, public.v_auction_sales_app_search,
  public.v_auction_sales_discovery, public.v_auction_sales_discovery_search
  from public, anon;
grant select on table
  public.v_auction_sales_app, public.v_auction_sales_app_search,
  public.v_auction_sales_discovery, public.v_auction_sales_discovery_search
  to authenticated;
revoke all on table public.v_auction_sales_unlocked from public, anon;
grant select on table public.v_auction_sales_unlocked to authenticated;

notify pgrst, 'reload schema';

commit;

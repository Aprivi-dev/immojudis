begin;

set local lock_timeout = '2s';

-- Droits partiels dans la recherche, 2/2 : la colonne catalogue_partial_rights (20270103200000) est servie sous le
-- nom partial_rights, en dernière colonne :
--   * v_auction_sales_app et v_auction_sales_discovery (fiche, points de la carte), puis leurs vues de recherche
--     v_auction_sales_app_search et v_auction_sales_discovery_search (liste, filtres, alertes, export,
--     statistiques) ;
--   * search_auction_sales_preview_v3 et _v4, publiques et internes (visiteurs).
-- Un booléen seulement : ni code, ni extrait de l'annonce. Le filtrage, l'ordre et les droits ne changent pas.
-- v_auction_sales_unlocked ne change pas : seule la fiche la lit, qui a déjà sa propre lecture.
--
-- Chaque objet est écrit en entier (une migration n'exécute pas de SQL assemblé), depuis sa dernière définition :
--   * v_auction_sales_app : texte rendu par pg_get_viewdef après toutes les migrations précédentes, dont plusieurs
--     l'ont réécrite sur place. Elle reste une vue definer gardée (20261110120000) ;
--   * v_auction_sales_discovery : 20261124100000 ; vues de recherche : 20261024100000 ;
--   * v3 : 20261228100000 et 20261024100000 (publique) ; v4 : 20270103180000.
--
-- Une colonne de plus change le type de retour des fonctions : elles sont supprimées puis recréées dans cette
-- transaction. Garde : seuls les corps attendus (md5 de pg_proc.prosrc) sont remplacés ; un autre corps, ou cette
-- migration déjà appliquée, la fait échouer sans effet. Pour les vues, create or replace view refuse de lui-même
-- une liste de colonnes qui ne serait plus celle attendue.
--
-- À APPLIQUER SEULEMENT QUAND LE CODE EN LIGNE IGNORE DÉJÀ partial_rights À FAUX dans l'empreinte des rapports
-- (factOnlyWhenTrueColumns, src/lib/property-report/source-integrity.ts). Cette empreinte couvre toute la ligne de
-- v_auction_sales_app : sans ce code, tous les rapports enregistrés et leurs liens partagés deviendraient périmés. Le
-- reste du code en ligne avant elle est compatible : mêmes noms, mêmes paramètres, une colonne de plus qu'il ignore.
--
-- Verrous : ceux des vues et des fonctions, quelques millisecondes ; aucune ligne n'est lue ni écrite. Une lecture de la
-- recherche verrouille la vue _search, puis la vue qu'elle lit : la migration prend ses verrous dans cet ordre (sinon,
-- interblocage possible). Les lectures attendent derrière un verrou attendu, d'où lock_timeout à 2 s ; relancer.
--
-- La vue gagne une colonne : la définition sauvegardée pour le retour arrière de 20261110120000
-- (app_private.catalogue_view_backups) ne peut plus être rétablie telle quelle. Une migration n'écrit pas de lignes :
-- supabase/repairs/20270103200200_fill_sale_partial_rights.sql la remet à niveau avec les ventes déjà en base.

do $guard$
declare
  found_md5 text;
  expected record;
begin
  for expected in
    select * from (values
      ('app_private.search_auction_sales_preview_v3(text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer, text, numeric, text[], double precision, double precision, double precision, double precision, text, integer, integer, text)',
        'a688a47d4594f83d153d0953fe78477e'),
      ('app_private.search_auction_sales_preview_v4(text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer, text, numeric, text[], double precision, double precision, double precision, double precision, text, integer, integer, text, date, date, boolean)',
        'd3978063ccf0080f9d77c633dfe3228a'),
      ('public.search_auction_sales_preview_v3(text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer, text, numeric, text[], double precision, double precision, double precision, double precision, text, integer, integer, text)',
        'bc8583607a35c49bc5515ca9a173a298'),
      ('public.search_auction_sales_preview_v4(text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer, text, numeric, text[], double precision, double precision, double precision, double precision, text, integer, integer, text, date, date, boolean)',
        '9d1298b7c78300980dcb1a49f1aa02bc')
    ) as t(signature, body_md5)
  loop
    select md5(procedure_row.prosrc) into found_md5
      from pg_catalog.pg_proc procedure_row
     where procedure_row.oid = pg_catalog.to_regprocedure(expected.signature);
    if found_md5 is distinct from expected.body_md5 then
      raise exception using
        errcode = '55000',
        message = format(
          'Unexpected body for %s (md5 %s); partial rights were not exposed.', expected.signature, found_md5
        );
    end if;
  end loop;
  if (
    select count(*) from pg_catalog.pg_proc procedure_row
     where procedure_row.proname in ('search_auction_sales_preview_v3', 'search_auction_sales_preview_v4')
       and 'partial_rights' = any (procedure_row.proargnames)
  ) > 0 then
    raise exception using errcode = '55000', message = 'Partial rights are already exposed.';
  end if;
end;
$guard$;

-- Verrous des vues de recherche d'abord (voir l'en-tête) : leurs options actuelles, donc aucun changement.
alter view public.v_auction_sales_app_search set (security_invoker = true);
alter view public.v_auction_sales_discovery_search set (security_invoker = false, security_barrier = true);

-- Vues de l'offre Analyse ------------------------------------------------------------------------------------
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
    s.catalogue_partial_rights AS partial_rights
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
  sale_view.partial_rights
from public.v_auction_sales_app sale_view;

-- Vues du compte Découverte ----------------------------------------------------------------------------------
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
  s.catalogue_partial_rights as partial_rights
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
  sale_view.partial_rights
from public.v_auction_sales_discovery sale_view;

revoke all on table
  public.v_auction_sales_app, public.v_auction_sales_app_search,
  public.v_auction_sales_discovery, public.v_auction_sales_discovery_search
  from public, anon;
grant select on table
  public.v_auction_sales_app, public.v_auction_sales_app_search,
  public.v_auction_sales_discovery, public.v_auction_sales_discovery_search
  to authenticated;

-- Recherche publique -----------------------------------------------------------------------------------------
drop function public.search_auction_sales_preview_v3(
  text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer,
  text, numeric, text[], double precision, double precision, double precision, double precision,
  text, integer, integer, text
);
drop function public.search_auction_sales_preview_v4(
  text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer,
  text, numeric, text[], double precision, double precision, double precision, double precision,
  text, integer, integer, text, date, date, boolean
);
drop function app_private.search_auction_sales_preview_v3(
  text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer,
  text, numeric, text[], double precision, double precision, double precision, double precision,
  text, integer, integer, text
);
drop function app_private.search_auction_sales_preview_v4(
  text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer,
  text, numeric, text[], double precision, double precision, double precision, double precision,
  text, integer, integer, text, date, date, boolean
);

create function app_private.search_auction_sales_preview_v3(
  p_departments text[] default null::text[],
  p_city text default null::text,
  p_postal_code text default null::text,
  p_tribunal text default null::text,
  p_keywords text[] default null::text[],
  p_property_types text[] default null::text[],
  p_min_price numeric default null::numeric,
  p_max_price numeric default null::numeric,
  p_min_surface numeric default null::numeric,
  p_max_surface numeric default null::numeric,
  p_min_bedrooms integer default null::integer,
  p_min_bathrooms integer default null::integer,
  p_occupancy_status text default null::text,
  p_min_score numeric default null::numeric,
  p_statuses text[] default null::text[],
  p_north double precision default null::double precision,
  p_south double precision default null::double precision,
  p_east double precision default null::double precision,
  p_west double precision default null::double precision,
  p_sort text default 'score_desc'::text,
  p_limit integer default 24,
  p_offset integer default 0,
  p_sale_venue_type text default null::text
)
returns table(
  id uuid,
  starting_price_eur numeric,
  total_count bigint,
  sale_venue_type text,
  sale_verification_status text,
  city text,
  department text,
  property_type text,
  sale_date timestamp with time zone,
  app_surface_m2 numeric,
  app_surface_kind text,
  rooms_count integer,
  bedrooms_count integer,
  bathrooms_count integer,
  latitude double precision,
  longitude double precision,
  thumbnail_url text,
  completeness_tier smallint,
  partial_rights boolean
)
language plpgsql
stable
security definer
set search_path to ''
as $function$
begin
  if coalesce(cardinality(p_departments), 0) > 220
    or coalesce(cardinality(p_keywords), 0) > 5
    or coalesce(cardinality(p_property_types), 0) > 8
    or coalesce(cardinality(p_statuses), 0) > 4
    or coalesce((select max(length(item.value)) from unnest(p_departments) as item(value)), 0) > 80
    or coalesce((select max(length(item.value)) from unnest(p_keywords) as item(value)), 0) > 80
    or coalesce((select max(length(item.value)) from unnest(p_property_types) as item(value)), 0) > 80
    or coalesce((select max(length(item.value)) from unnest(p_statuses) as item(value)), 0) > 40
    or length(coalesce(p_city, '')) > 120
    or length(coalesce(p_postal_code, '')) > 16
    or length(coalesce(p_tribunal, '')) > 160
    or length(coalesce(p_sort, '')) > 32
    or coalesce(p_limit, 24) < 1
    or coalesce(p_limit, 24) > 100
    or coalesce(p_offset, 0) < 0
    or coalesce(p_offset, 0) > 10000 then
    raise exception using errcode = '22023', message = 'Invalid or oversized preview search parameters.';
  end if;

  if (
    p_occupancy_status is not null
    or p_min_score is not null
    or p_north is not null
    or p_south is not null
    or p_east is not null
    or p_west is not null
  ) then
    raise exception using errcode = '42501', message = 'Protected filters are not available in the public preview.';
  end if;

  if p_sale_venue_type is not null and p_sale_venue_type not in ('tribunal', 'notary', 'state', 'unknown') then
    raise exception using errcode = '22023', message = 'Invalid sale type.';
  end if;

  return query
  with filtered as (
    select
      case
        when s.latitude is null or s.longitude is null then 1
        else 0
      end as coordinates_rank,
      s.id,
      s.starting_price_eur,
      s.sale_date,
      s.app_surface_m2,
      s.sale_venue_type,
      s.sale_verification_status,
      s.city,
      s.department,
      s.property_type,
      s.app_surface_kind,
      s.rooms_count,
      s.bedrooms_count,
      s.bathrooms_count,
      round(s.latitude::numeric, 2)::double precision as latitude,
      round(s.longitude::numeric, 2)::double precision as longitude,
      s.catalogue_thumbnail_url as thumbnail_url,
      -- Pas encore évaluée = palier bas.  Seul le palier est lu, jamais le score.
      coalesce(completeness.tier, 0)::smallint as completeness_tier,
      s.catalogue_partial_rights as partial_rights
    from public.auction_sales s
    left join public.tribunals t on t.code = s.tribunal_code
    left join public.auction_sale_listing_completeness completeness on completeness.sale_id = s.id
    where coalesce(s.status, 'unknown') in ('upcoming', 'unknown', 'postponed')
      -- Même règle que app_private.sale_catalogue_projection_is_live, en colonnes seules : ni raw_payload ni détoastage.
      and (
        case
          when s.catalogue_expiry_materialized and s.catalogue_expiry_deadline is not null
            then s.catalogue_expiry_deadline > current_timestamp
          else app_private.sale_catalogue_projection_is_live(s.catalogue_expiry_materialized, s.catalogue_expiry_deadline, s.sale_date, s.catalogue_expiry_fallback, s.catalogue_state_observed_at, s.catalogue_state_end_estimate)
        end
      )
      and not s.catalogue_quarantined
      and (
        p_sale_venue_type is null
        or s.sale_venue_type = p_sale_venue_type
        or (p_sale_venue_type = 'unknown' and s.sale_venue_type = 'online')
      )
      and (
        p_departments is null
        or extensions.unaccent(lower(coalesce(s.department, ''))) = any (
          select extensions.unaccent(lower(department.value))
          from unnest(p_departments) as department(value)
        )
      )
      and (
        p_city is null
        or extensions.unaccent(lower(coalesce(s.city, '')))
          like '%' || extensions.unaccent(lower(p_city)) || '%'
      )
      and (p_postal_code is null or s.postal_code = p_postal_code)
      and (
        p_tribunal is null
        or extensions.unaccent(lower(concat_ws(
          ' ',
          s.tribunal,
          s.tribunal_code,
          t.canonical_name,
          t.city
        ))) like '%' || extensions.unaccent(lower(p_tribunal)) || '%'
      )
      and (
        p_keywords is null
        or not exists (
          select 1
          from unnest(p_keywords) as keyword(value)
          where position(
            extensions.unaccent(lower(keyword.value))
            in extensions.unaccent(lower(concat_ws(
              ' ',
              s.city,
              s.department,
              s.postal_code,
              s.tribunal,
              s.tribunal_code,
              t.canonical_name,
              t.city
            )))
          ) = 0
        )
      )
      and (p_property_types is null or s.property_type = any (p_property_types))
      and (p_min_price is null or s.starting_price_eur >= p_min_price)
      and (p_max_price is null or s.starting_price_eur <= p_max_price)
      and (p_min_surface is null or s.app_surface_m2 >= p_min_surface)
      and (p_max_surface is null or s.app_surface_m2 <= p_max_surface)
      and (p_min_bedrooms is null or s.bedrooms_count >= p_min_bedrooms)
      and (p_min_bathrooms is null or s.bathrooms_count >= p_min_bathrooms)
      and (p_occupancy_status is null or s.occupancy_status = p_occupancy_status)
      and (p_min_score is null or s.investment_score >= p_min_score)
      and (p_statuses is null or s.status = any (p_statuses))
      and (p_north is null or s.latitude <= p_north)
      and (p_south is null or s.latitude >= p_south)
      and (p_east is null or s.longitude <= p_east)
      and (p_west is null or s.longitude >= p_west)
  ),
  counted as (
    select
      filtered.*,
      count(*) over () as total_count
    from filtered
  )
  select
    counted.id,
    counted.starting_price_eur,
    counted.total_count,
    counted.sale_venue_type,
    counted.sale_verification_status,
    counted.city,
    counted.department,
    counted.property_type,
    counted.sale_date::timestamptz,
    counted.app_surface_m2::numeric,
    counted.app_surface_kind,
    counted.rooms_count,
    counted.bedrooms_count,
    counted.bathrooms_count,
    counted.latitude,
    counted.longitude,
    counted.thumbnail_url,
    counted.completeness_tier,
    counted.partial_rights
  from counted
  order by
    -- Tri par défaut (tout p_sort inconnu ou nul, dont 'completeness_desc' et 'score_desc') : ventes
    -- localisées d'abord, palier de complétude décroissant, date de vente croissante (ci-dessous),
    -- identifiant. Un tri choisi (date, prix, surface) range selon ce seul critère, valeurs absentes
    -- en dernier, puis par identifiant : la position sur la carte n'y compte pas.
    case when coalesce(p_sort, '') not in ('date_asc', 'date_desc', 'price_asc', 'price_desc', 'surface_desc')
      then counted.coordinates_rank end,
    case when coalesce(p_sort, '') not in ('date_asc', 'date_desc', 'price_asc', 'price_desc', 'surface_desc')
      then counted.completeness_tier end desc nulls last,
    case when p_sort = 'date_asc' then counted.sale_date end asc nulls last,
    case when p_sort = 'date_desc' then counted.sale_date end desc nulls last,
    case when p_sort = 'price_asc' then counted.starting_price_eur end asc nulls last,
    case when p_sort = 'price_desc' then counted.starting_price_eur end desc nulls last,
    case when p_sort = 'surface_desc' then counted.app_surface_m2 end desc nulls last,
    case when coalesce(p_sort, '') not in ('date_asc', 'date_desc', 'price_asc', 'price_desc', 'surface_desc')
      then counted.sale_date end asc nulls last,
    counted.id
  limit least(greatest(coalesce(p_limit, 24), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0);
end;
$function$;

create function app_private.search_auction_sales_preview_v4(
  p_departments text[] default null::text[],
  p_city text default null::text,
  p_postal_code text default null::text,
  p_tribunal text default null::text,
  p_keywords text[] default null::text[],
  p_property_types text[] default null::text[],
  p_min_price numeric default null::numeric,
  p_max_price numeric default null::numeric,
  p_min_surface numeric default null::numeric,
  p_max_surface numeric default null::numeric,
  p_min_bedrooms integer default null::integer,
  p_min_bathrooms integer default null::integer,
  p_occupancy_status text default null::text,
  p_min_score numeric default null::numeric,
  p_statuses text[] default null::text[],
  p_north double precision default null::double precision,
  p_south double precision default null::double precision,
  p_east double precision default null::double precision,
  p_west double precision default null::double precision,
  p_sort text default 'score_desc'::text,
  p_limit integer default 24,
  p_offset integer default 0,
  p_sale_venue_type text default null::text,
  p_min_sale_date date default null::date,
  p_max_sale_date date default null::date,
  p_pepite_only boolean default false
)
returns table(
  id uuid,
  starting_price_eur numeric,
  total_count bigint,
  sale_venue_type text,
  sale_verification_status text,
  city text,
  department text,
  property_type text,
  sale_date timestamp with time zone,
  app_surface_m2 numeric,
  app_surface_kind text,
  rooms_count integer,
  bedrooms_count integer,
  bathrooms_count integer,
  latitude double precision,
  longitude double precision,
  thumbnail_url text,
  completeness_tier smallint,
  partial_rights boolean
)
language plpgsql
stable
security definer
set search_path to ''
as $function$
declare
  -- Nul : pas de filtre. Sinon, les pépites publiables maintenant (vide hors du mode « on »).
  v_pepite_ids uuid[];
begin
  if coalesce(cardinality(p_departments), 0) > 220
    or coalesce(cardinality(p_keywords), 0) > 5
    or coalesce(cardinality(p_property_types), 0) > 8
    or coalesce(cardinality(p_statuses), 0) > 4
    or coalesce((select max(length(item.value)) from unnest(p_departments) as item(value)), 0) > 80
    or coalesce((select max(length(item.value)) from unnest(p_keywords) as item(value)), 0) > 80
    or coalesce((select max(length(item.value)) from unnest(p_property_types) as item(value)), 0) > 80
    or coalesce((select max(length(item.value)) from unnest(p_statuses) as item(value)), 0) > 40
    or length(coalesce(p_city, '')) > 120
    or length(coalesce(p_postal_code, '')) > 16
    or length(coalesce(p_tribunal, '')) > 160
    or length(coalesce(p_sort, '')) > 32
    or coalesce(p_limit, 24) < 1
    or coalesce(p_limit, 24) > 100
    or coalesce(p_offset, 0) < 0
    or coalesce(p_offset, 0) > 10000 then
    raise exception using errcode = '22023', message = 'Invalid or oversized preview search parameters.';
  end if;

  if (
    p_occupancy_status is not null
    or p_min_score is not null
    or p_north is not null
    or p_south is not null
    or p_east is not null
    or p_west is not null
  ) then
    raise exception using errcode = '42501', message = 'Protected filters are not available in the public preview.';
  end if;

  if p_sale_venue_type is not null and p_sale_venue_type not in ('tribunal', 'notary', 'state', 'unknown') then
    raise exception using errcode = '22023', message = 'Invalid sale type.';
  end if;

  if p_min_sale_date > p_max_sale_date then
    raise exception using errcode = '22023', message = 'Invalid sale date range.';
  end if;

  if p_pepite_only then
    v_pepite_ids := array(select app_private.list_public_pepite_sale_ids());
  end if;

  return query
  with filtered as (
    select
      case
        when s.latitude is null or s.longitude is null then 1
        else 0
      end as coordinates_rank,
      s.id,
      s.starting_price_eur,
      s.sale_date,
      s.app_surface_m2,
      s.sale_venue_type,
      s.sale_verification_status,
      s.city,
      s.department,
      s.property_type,
      s.app_surface_kind,
      s.rooms_count,
      s.bedrooms_count,
      s.bathrooms_count,
      round(s.latitude::numeric, 2)::double precision as latitude,
      round(s.longitude::numeric, 2)::double precision as longitude,
      s.catalogue_thumbnail_url as thumbnail_url,
      -- Pas encore évaluée = palier bas.  Seul le palier est lu, jamais le score.
      coalesce(completeness.tier, 0)::smallint as completeness_tier,
      s.catalogue_partial_rights as partial_rights
    from public.auction_sales s
    left join public.tribunals t on t.code = s.tribunal_code
    left join public.auction_sale_listing_completeness completeness on completeness.sale_id = s.id
    where coalesce(s.status, 'unknown') in ('upcoming', 'unknown', 'postponed')
      -- Même règle que app_private.sale_catalogue_projection_is_live, en colonnes seules : ni raw_payload ni détoastage.
      and (
        case
          when s.catalogue_expiry_materialized and s.catalogue_expiry_deadline is not null
            then s.catalogue_expiry_deadline > current_timestamp
          else app_private.sale_catalogue_projection_is_live(s.catalogue_expiry_materialized, s.catalogue_expiry_deadline, s.sale_date, s.catalogue_expiry_fallback, s.catalogue_state_observed_at, s.catalogue_state_end_estimate)
        end
      )
      and not s.catalogue_quarantined
      and (v_pepite_ids is null or s.id = any (v_pepite_ids))
      and (
        p_sale_venue_type is null
        or s.sale_venue_type = p_sale_venue_type
        or (p_sale_venue_type = 'unknown' and s.sale_venue_type = 'online')
      )
      and (
        p_departments is null
        or extensions.unaccent(lower(coalesce(s.department, ''))) = any (
          select extensions.unaccent(lower(department.value))
          from unnest(p_departments) as department(value)
        )
      )
      and (
        p_city is null
        or extensions.unaccent(lower(coalesce(s.city, '')))
          like '%' || extensions.unaccent(lower(p_city)) || '%'
      )
      and (p_postal_code is null or s.postal_code = p_postal_code)
      and (
        p_tribunal is null
        or extensions.unaccent(lower(concat_ws(
          ' ',
          s.tribunal,
          s.tribunal_code,
          t.canonical_name,
          t.city
        ))) like '%' || extensions.unaccent(lower(p_tribunal)) || '%'
      )
      and (
        p_keywords is null
        or not exists (
          select 1
          from unnest(p_keywords) as keyword(value)
          where position(
            extensions.unaccent(lower(keyword.value))
            in extensions.unaccent(lower(concat_ws(
              ' ',
              s.city,
              s.department,
              s.postal_code,
              s.tribunal,
              s.tribunal_code,
              t.canonical_name,
              t.city
            )))
          ) = 0
        )
      )
      and (p_property_types is null or s.property_type = any (p_property_types))
      and (p_min_sale_date is null or s.sale_date >= (p_min_sale_date::timestamp at time zone 'Europe/Paris'))
      and (p_max_sale_date is null or s.sale_date < ((p_max_sale_date + 1)::timestamp at time zone 'Europe/Paris'))
      and (p_min_price is null or s.starting_price_eur >= p_min_price)
      and (p_max_price is null or s.starting_price_eur <= p_max_price)
      and (p_min_surface is null or s.app_surface_m2 >= p_min_surface)
      and (p_max_surface is null or s.app_surface_m2 <= p_max_surface)
      and (p_min_bedrooms is null or s.bedrooms_count >= p_min_bedrooms)
      and (p_min_bathrooms is null or s.bathrooms_count >= p_min_bathrooms)
      and (p_occupancy_status is null or s.occupancy_status = p_occupancy_status)
      and (p_min_score is null or s.investment_score >= p_min_score)
      and (p_statuses is null or s.status = any (p_statuses))
      and (p_north is null or s.latitude <= p_north)
      and (p_south is null or s.latitude >= p_south)
      and (p_east is null or s.longitude <= p_east)
      and (p_west is null or s.longitude >= p_west)
  ),
  counted as (
    select
      filtered.*,
      count(*) over () as total_count
    from filtered
  )
  select
    counted.id,
    counted.starting_price_eur,
    counted.total_count,
    counted.sale_venue_type,
    counted.sale_verification_status,
    counted.city,
    counted.department,
    counted.property_type,
    counted.sale_date::timestamptz,
    counted.app_surface_m2::numeric,
    counted.app_surface_kind,
    counted.rooms_count,
    counted.bedrooms_count,
    counted.bathrooms_count,
    counted.latitude,
    counted.longitude,
    counted.thumbnail_url,
    counted.completeness_tier,
    counted.partial_rights
  from counted
  order by
    -- Tri par défaut (tout p_sort inconnu ou nul, dont 'completeness_desc' et 'score_desc') : ventes
    -- localisées d'abord, palier de complétude décroissant, date de vente croissante (ci-dessous),
    -- identifiant. Un tri choisi (date, prix, surface) range selon ce seul critère, valeurs absentes
    -- en dernier, puis par identifiant : la position sur la carte n'y compte pas.
    case when coalesce(p_sort, '') not in ('date_asc', 'date_desc', 'price_asc', 'price_desc', 'surface_desc')
      then counted.coordinates_rank end,
    case when coalesce(p_sort, '') not in ('date_asc', 'date_desc', 'price_asc', 'price_desc', 'surface_desc')
      then counted.completeness_tier end desc nulls last,
    case when p_sort = 'date_asc' then counted.sale_date end asc nulls last,
    case when p_sort = 'date_desc' then counted.sale_date end desc nulls last,
    case when p_sort = 'price_asc' then counted.starting_price_eur end asc nulls last,
    case when p_sort = 'price_desc' then counted.starting_price_eur end desc nulls last,
    case when p_sort = 'surface_desc' then counted.app_surface_m2 end desc nulls last,
    case when coalesce(p_sort, '') not in ('date_asc', 'date_desc', 'price_asc', 'price_desc', 'surface_desc')
      then counted.sale_date end asc nulls last,
    counted.id
  limit least(greatest(coalesce(p_limit, 24), 1), 100)
  offset greatest(coalesce(p_offset, 0), 0);
end;
$function$;

create function public.search_auction_sales_preview_v3(
  p_departments text[] default null,
  p_city text default null,
  p_postal_code text default null,
  p_tribunal text default null,
  p_keywords text[] default null,
  p_property_types text[] default null,
  p_min_price numeric default null,
  p_max_price numeric default null,
  p_min_surface numeric default null,
  p_max_surface numeric default null,
  p_min_bedrooms integer default null,
  p_min_bathrooms integer default null,
  p_occupancy_status text default null,
  p_min_score numeric default null,
  p_statuses text[] default null,
  p_north double precision default null,
  p_south double precision default null,
  p_east double precision default null,
  p_west double precision default null,
  p_sort text default 'score_desc',
  p_limit integer default 24,
  p_offset integer default 0,
  p_sale_venue_type text default null
)
returns table (
  id uuid,
  starting_price_eur numeric,
  total_count bigint,
  sale_venue_type text,
  sale_verification_status text,
  city text,
  department text,
  property_type text,
  sale_date timestamptz,
  app_surface_m2 numeric,
  app_surface_kind text,
  rooms_count integer,
  bedrooms_count integer,
  bathrooms_count integer,
  latitude double precision,
  longitude double precision,
  thumbnail_url text,
  completeness_tier smallint,
  partial_rights boolean
)
language sql
stable
security invoker
set search_path = ''
as $$
  select *
  from app_private.search_auction_sales_preview_v3(
    p_departments => p_departments,
    p_city => p_city,
    p_postal_code => p_postal_code,
    p_tribunal => p_tribunal,
    p_keywords => p_keywords,
    p_property_types => p_property_types,
    p_min_price => p_min_price,
    p_max_price => p_max_price,
    p_min_surface => p_min_surface,
    p_max_surface => p_max_surface,
    p_min_bedrooms => p_min_bedrooms,
    p_min_bathrooms => p_min_bathrooms,
    p_occupancy_status => p_occupancy_status,
    p_min_score => p_min_score,
    p_statuses => p_statuses,
    p_north => p_north,
    p_south => p_south,
    p_east => p_east,
    p_west => p_west,
    p_sort => p_sort,
    p_limit => p_limit,
    p_offset => p_offset,
    p_sale_venue_type => p_sale_venue_type
  );
$$;

create function public.search_auction_sales_preview_v4(
  p_departments text[] default null,
  p_city text default null,
  p_postal_code text default null,
  p_tribunal text default null,
  p_keywords text[] default null,
  p_property_types text[] default null,
  p_min_price numeric default null,
  p_max_price numeric default null,
  p_min_surface numeric default null,
  p_max_surface numeric default null,
  p_min_bedrooms integer default null,
  p_min_bathrooms integer default null,
  p_occupancy_status text default null,
  p_min_score numeric default null,
  p_statuses text[] default null,
  p_north double precision default null,
  p_south double precision default null,
  p_east double precision default null,
  p_west double precision default null,
  p_sort text default 'score_desc',
  p_limit integer default 24,
  p_offset integer default 0,
  p_sale_venue_type text default null,
  p_min_sale_date date default null,
  p_max_sale_date date default null,
  p_pepite_only boolean default false
)
returns table (
  id uuid,
  starting_price_eur numeric,
  total_count bigint,
  sale_venue_type text,
  sale_verification_status text,
  city text,
  department text,
  property_type text,
  sale_date timestamptz,
  app_surface_m2 numeric,
  app_surface_kind text,
  rooms_count integer,
  bedrooms_count integer,
  bathrooms_count integer,
  latitude double precision,
  longitude double precision,
  thumbnail_url text,
  completeness_tier smallint,
  partial_rights boolean
)
language sql
stable
security invoker
set search_path = ''
as $$
  select *
  from app_private.search_auction_sales_preview_v4(
    p_departments => p_departments,
    p_city => p_city,
    p_postal_code => p_postal_code,
    p_tribunal => p_tribunal,
    p_keywords => p_keywords,
    p_property_types => p_property_types,
    p_min_price => p_min_price,
    p_max_price => p_max_price,
    p_min_surface => p_min_surface,
    p_max_surface => p_max_surface,
    p_min_bedrooms => p_min_bedrooms,
    p_min_bathrooms => p_min_bathrooms,
    p_occupancy_status => p_occupancy_status,
    p_min_score => p_min_score,
    p_statuses => p_statuses,
    p_north => p_north,
    p_south => p_south,
    p_east => p_east,
    p_west => p_west,
    p_sort => p_sort,
    p_limit => p_limit,
    p_offset => p_offset,
    p_sale_venue_type => p_sale_venue_type,
    p_min_sale_date => p_min_sale_date,
    p_max_sale_date => p_max_sale_date,
    p_pepite_only => p_pepite_only
  );
$$;

revoke all on function app_private.search_auction_sales_preview_v3(
  text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer,
  text, numeric, text[], double precision, double precision, double precision, double precision,
  text, integer, integer, text
) from public, anon, authenticated;
revoke all on function app_private.search_auction_sales_preview_v4(
  text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer,
  text, numeric, text[], double precision, double precision, double precision, double precision,
  text, integer, integer, text, date, date, boolean
) from public, anon, authenticated;
revoke all on function public.search_auction_sales_preview_v3(
  text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer,
  text, numeric, text[], double precision, double precision, double precision, double precision,
  text, integer, integer, text
) from public, anon, authenticated;
revoke all on function public.search_auction_sales_preview_v4(
  text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer,
  text, numeric, text[], double precision, double precision, double precision, double precision,
  text, integer, integer, text, date, date, boolean
) from public, anon, authenticated;
-- Recherche des visiteurs : la fonction publique, SECURITY INVOKER, appelle l'interne avec leurs droits.
grant execute on function app_private.search_auction_sales_preview_v3(
  text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer,
  text, numeric, text[], double precision, double precision, double precision, double precision,
  text, integer, integer, text
) to anon, authenticated, service_role;
grant execute on function app_private.search_auction_sales_preview_v4(
  text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer,
  text, numeric, text[], double precision, double precision, double precision, double precision,
  text, integer, integer, text, date, date, boolean
) to anon, authenticated, service_role;
grant execute on function public.search_auction_sales_preview_v3(
  text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer,
  text, numeric, text[], double precision, double precision, double precision, double precision,
  text, integer, integer, text
) to anon, authenticated, service_role;
grant execute on function public.search_auction_sales_preview_v4(
  text[], text, text, text, text[], text[], numeric, numeric, numeric, numeric, integer, integer,
  text, numeric, text[], double precision, double precision, double precision, double precision,
  text, integer, integer, text, date, date, boolean
) to anon, authenticated, service_role;

notify pgrst, 'reload schema';

commit;

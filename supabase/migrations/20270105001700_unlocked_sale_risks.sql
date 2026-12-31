begin;

set local lock_timeout = '2s';

-- Les points détectés (risks) d'une vente débloquée sont servis au compte qui l'a débloquée (décision du propriétaire du
-- 31/12/2026) : v_auction_sales_unlocked rend la liste de v_auction_sales_app, sans la source de l'annonce. Restent vides le
-- score et ses facteurs, risk_notes, le nom et les adresses de la source. Les vues d'une vente non débloquée
-- (v_auction_sales_discovery, sa recherche) et des visiteurs ne changent pas ; les tables restent fermées (20270104234740).
--
-- Un point lu dans le texte de l'annonce peut porter l'adresse de cette annonce. La projection est fermée par défaut, avec sa
-- jumelle TypeScript risksWithoutListingSource (src/lib/property-report/entitlements.ts, test de parité
-- src/lib/property-report/risks-without-listing-source.test.ts) :
--   * un point, sa preuve (evidence_json) et chaque relevé (occurrences) ne gardent que les clés listées, celles que
--     l'application lit : ni score_impact (part du score), ni detector, ni une clé inconnue ;
--   * l'adresse et le libellé ne restent que si document_type est un type de pièce connu (les pièces sont ouvertes à une vente
--     débloquée) : une ligne source_listing, sans type ou d'un type inconnu les perd, et ses textes perdent les adresses web
--     et les noms des sites d'annonces (text_without_listing_source). Le type fait foi : le pipeline (asset_normalization.py) écrit source_kind = 'pdf' quand il ne le connaît pas.
--
-- La vue est écrite en entier depuis sa dernière définition (20270104234500) ; seule la colonne risks change : mêmes colonnes,
-- ordre, options, commentaire et droits.
--
-- ORDRE : avant la mise en ligne du code qui montre la liste. Le code d'avant marche avec cette vue.
-- RETOUR ARRIÈRE : remettre la définition de la vue de 20270104234500.

-- Un texte sans ce qui nomme la source : adresses web, avec ou sans protocole (.fr et .com, ceux des sites d'annonces), puis noms
-- qui ne sont pas aussi des mots courants (src/lib/source-names.ts). Mêmes expressions que LISTING_SOURCE_PATTERNS. Une espace
-- remplace chaque passage : ce qui l'entoure ne se recolle jamais en une adresse.
create or replace function app_private.text_without_listing_source(p_text text)
returns text
language sql
immutable
parallel safe
security invoker
set search_path = ''
as $$
  select pg_catalog.regexp_replace(
    pg_catalog.regexp_replace(
      pg_catalog.regexp_replace(
        p_text,
        '(?:(?<![a-z0-9\u00c0-\u00ff])sources?[ \u00a0]*:[ \u00a0]*)?(?:(?:https?://|www\.)[a-z0-9\u00c0-\u00ff/?#&=%._~:+,;@!$*-]*[a-z0-9\u00c0-\u00ff/]|(?:[a-z0-9][a-z0-9@_-]*\.)+(?:fr|com)(?![a-z0-9\u00c0-\u00ff@_-])(?:/(?:[a-z0-9\u00c0-\u00ff/?#&=%._~:+,;@!$*-]*[a-z0-9\u00c0-\u00ff/])?|[?#][a-z0-9\u00c0-\u00ff/?#&=%._~:+,;@!$*-]*[a-z0-9\u00c0-\u00ff/])?)',
        ' ', 'gi'
      ),
      '(?:(?<![a-z0-9\u00c0-\u00ff])sources?[ \u00a0]*:[ \u00a0]*)?(?<![a-z0-9\u00c0-\u00ff])(?:AGRASC|Avoventes|Info-Ench[eèÈ]res|Licitor|Immobilier\.notaires|Vench)(?![a-z0-9\u00c0-\u00ff])',
      ' ', 'gi'
    ),
    ' {2,}', ' ', 'g'
  );
$$;

-- Une preuve : evidence_json d'un point, ou un de ses relevés.
create or replace function app_private.risk_proof_without_listing_source(p_proof jsonb)
returns jsonb
language sql
immutable
parallel safe
security invoker
set search_path = ''
as $$
  select case
    when kept.proof ->> 'document_type' in (
      'annonce_vente', 'bail', 'cadastre', 'cahier_conditions', 'cahier_conditions_vente', 'conditions_vente',
      'copropriete', 'diagnostics', 'diagnostics_techniques', 'document', 'other', 'pdf', 'procedure_saisie',
      'proces_verbal', 'pv_descriptif', 'pv_huissier', 'pv_notaire', 'titre_propriete', 'urbanisme'
    ) then kept.proof
    else (
      select coalesce(
        pg_catalog.jsonb_object_agg(
          entry.key,
          case pg_catalog.jsonb_typeof(entry.value)
            when 'string' then pg_catalog.to_jsonb(app_private.text_without_listing_source(entry.value #>> '{}'))
            -- Une liste de textes ou de nombres (matched_terms) ; un objet ou une liste imbriquée devient null.
            when 'array' then (
              select coalesce(
                pg_catalog.jsonb_agg(
                  case pg_catalog.jsonb_typeof(item.value)
                    when 'string' then pg_catalog.to_jsonb(app_private.text_without_listing_source(item.value #>> '{}'))
                    when 'object' then 'null'::jsonb
                    when 'array' then 'null'::jsonb
                    else item.value
                  end
                  order by item.ordinality
                ),
                '[]'::jsonb
              )
              from pg_catalog.jsonb_array_elements(entry.value) with ordinality as item(value, ordinality)
            )
            when 'object' then 'null'::jsonb
            else entry.value
          end
        ),
        '{}'::jsonb
      )
      from pg_catalog.jsonb_each(kept.proof - array['document_url', 'document_label']) as entry(key, value)
    )
  end
  from (
    select coalesce(pg_catalog.jsonb_object_agg(entry.key, entry.value), '{}'::jsonb) as proof
    from pg_catalog.jsonb_each(
      case when pg_catalog.jsonb_typeof(p_proof) = 'object' then p_proof else '{}'::jsonb end
    ) as entry(key, value)
    where entry.key in (
      'confidence', 'confidence_note', 'decision', 'document_context', 'document_label', 'document_type', 'document_url',
      'excerpt', 'fact', 'matched_terms', 'next_action', 'page_number', 'question', 'reasoning', 'risk_status',
      'source_kind', 'source_status', 'status', 'updated_at', 'verification_priority', 'why_it_matters'
    )
  ) as kept;
$$;

create or replace function app_private.risks_without_listing_source(p_risks jsonb)
returns jsonb
language sql
immutable
parallel safe
security invoker
set search_path = ''
as $$
  select coalesce(
    pg_catalog.jsonb_agg(
      pg_catalog.jsonb_build_object(
        'risk_type', risk.value -> 'risk_type',
        'risk_label', risk.value -> 'risk_label',
        'severity', risk.value -> 'severity',
        'confidence', risk.value -> 'confidence',
        -- Le constat est l'extrait de la preuve retenue : même règle qu'elle.
        'evidence', app_private.risk_proof_without_listing_source(
          pg_catalog.jsonb_build_object(
            'document_type', risk.value -> 'evidence_json' -> 'document_type', 'excerpt', risk.value -> 'evidence'
          )
        ) -> 'excerpt',
        'evidence_json', app_private.risk_proof_without_listing_source(risk.value -> 'evidence_json'),
        'occurrences', (
          select coalesce(
            pg_catalog.jsonb_agg(
              app_private.risk_proof_without_listing_source(occurrence.value) order by occurrence.ordinality
            ),
            '[]'::jsonb
          )
          from pg_catalog.jsonb_array_elements(
            case
              when pg_catalog.jsonb_typeof(risk.value -> 'occurrences') = 'array' then risk.value -> 'occurrences'
              else '[]'::jsonb
            end
          ) with ordinality as occurrence(value, ordinality)
        )
      )
      order by risk.ordinality
    ),
    '[]'::jsonb
  )
  from pg_catalog.jsonb_array_elements(
    case when pg_catalog.jsonb_typeof(p_risks) = 'array' then p_risks else '[]'::jsonb end
  ) with ordinality as risk(value, ordinality)
  where pg_catalog.jsonb_typeof(risk.value) = 'object';
$$;

revoke all on function app_private.text_without_listing_source(text) from public, anon;
revoke all on function app_private.risk_proof_without_listing_source(jsonb) from public, anon;
revoke all on function app_private.risks_without_listing_source(jsonb) from public, anon;
-- Exécutées avec les droits de l'appelant par la vue (security definer) ci-dessous.
grant execute on function app_private.text_without_listing_source(text) to authenticated, service_role;
grant execute on function app_private.risk_proof_without_listing_source(jsonb) to authenticated, service_role;
grant execute on function app_private.risks_without_listing_source(jsonb) to authenticated, service_role;

comment on function app_private.risks_without_listing_source(jsonb) is
  'risks sans la source de l''annonce, pour une vente débloquée : clés lues par l''application seulement, adresse et libellé gardés pour une pièce de type connu, textes des autres lignes sans adresse web ni nom de site d''annonces. Même règle que risksWithoutListingSource (src/lib/property-report/entitlements.ts).';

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
  app_private.risks_without_listing_source(r.risks) as risks,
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
-- Points détectés, avec la même projection que v_auction_sales_app.
left join lateral (
  select jsonb_agg(
    jsonb_build_object(
      'risk_type', ar.risk_type,
      'risk_label', ar.risk_label,
      'severity', ar.severity,
      'evidence', ar.evidence,
      'evidence_json', ar.evidence_json,
      'confidence', ar.confidence,
      'detector', ar.detector,
      'detector_version', ar.detector_version,
      'score_impact', ar.score_impact,
      'updated_at', ar.updated_at,
      'occurrences', coalesce(ro.occurrences, '[]'::jsonb)
    )
    order by ar.severity desc nulls last, ar.risk_label
  ) as risks
  from public.auction_risks ar
  left join lateral (
    select jsonb_agg(
      jsonb_build_object(
        'document_url', aro.document_url,
        'document_label', aro.document_label,
        'document_type', aro.document_type,
        'page_number', aro.page_number,
        'excerpt', aro.excerpt,
        'confidence', aro.confidence,
        'detector', aro.detector,
        'detector_version', aro.detector_version,
        'matched_terms', aro.matched_terms,
        'score_impact', aro.score_impact,
        'updated_at', aro.updated_at
      )
      order by aro.confidence desc nulls last, aro.page_number
    ) as occurrences
    from public.auction_risk_occurrences aro
    where aro.source_url = ar.source_url and aro.risk_label = ar.risk_label and aro.is_negated = false
  ) ro on true
  where ar.source_url = s.source_url
) r on true
where unlock_row.user_id = (select auth.uid())
  and app_private.current_user_unlocked_sale(s.id);

-- Ses droits actuels, redits : fermée à un visiteur sans compte.
revoke all on table public.v_auction_sales_unlocked from public, anon;
grant select on table public.v_auction_sales_unlocked to authenticated;

notify pgrst, 'reload schema';

commit;

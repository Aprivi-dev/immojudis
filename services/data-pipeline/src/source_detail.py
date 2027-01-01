"""Read one public source detail using the existing adapters and access rules."""
from __future__ import annotations

import importlib
import json
from urllib.parse import urlsplit

from src.config import require_encheres_publiques_access
from src.sources.cessions_etat import cessions_tls_context
from src.sources.common import PoliteHttpClient, RobotsRules, is_allowed_origin_url


def fetch_public_detail(source: str, source_url: str, settings: dict, clients: dict):
    if source == "encheres_publiques":
        # This is shared by quality audits and recurring detail jobs.  Keep the
        # source-specific gate here so neither caller can create an HTTP client
        # and bypass the collector's guard.
        require_encheres_publiques_access(settings)
    module = importlib.import_module('src.sources.' + source)
    endpoint = source_url
    parser = getattr(module, 'parse_' + source + '_detail_html', None)
    base = module.BASE_URL
    redirect_origins: tuple[str, ...] = ()
    public_origins = (base, 'https://www.immo-interactif.fr', 'https://immo-interactif.fr') if source == 'notaires' else (base,)
    if source != 'agrasc' and not is_allowed_origin_url(source_url, public_origins):
        raise ValueError('Unsupported source endpoint')
    if source == 'notaires':
        marker = urlsplit(endpoint).path.rstrip('/').split('/')[-1]
        if not marker.isdigit():
            raise ValueError('Unsupported notarial URL identity')
        endpoint = module._detail_api_url({'external_id': marker})
        def parser(body, url, listing_url=source_url, expected_id=marker):
            data = json.loads(body)
            if isinstance(data, dict) and data.get('id') is not None and str(data['id']) != expected_id:
                raise ValueError('Notarial detail identity does not match requested URL')
            # Même lecture que la collecte : la page Immo-Interactif complète l'API (pièces annoncées).
            page = module.fetch_immo_interactif_page(clients, settings, listing_url, expected_id)
            return module.parse_notaires_detail_json(body, fallback={'source_url': listing_url}, operator_page=page)
    elif source == 'agrasc':
        from src.sources.agrasc_operators import (
            AGORA_ORIGIN,
            parse_agora_operator_detail,
            parse_immo_operator_json,
            parse_trocadero_operator_detail,
        )
        from src.sources.agrasc_urls import (
            AGORA_IMMO_ORIGINS,
            AGORA_MARKETPLACE_ORIGIN,
            TROCADERO_ORIGIN,
            classify_agrasc_operator_url,
        )
        from src.sources.notaires import API_URL, BASE_URL
        kind = classify_agrasc_operator_url(endpoint)
        if kind == "agorastore_seller":
            raise ValueError('Unsupported AGRASC seller catalogue endpoint')
        if kind == "agorastore_product":
            if is_allowed_origin_url(endpoint, (AGORA_MARKETPLACE_ORIGIN,)):
                base = AGORA_MARKETPLACE_ORIGIN
                redirect_origins = (AGORA_ORIGIN,)
            else:
                base = next((origin for origin in AGORA_IMMO_ORIGINS if is_allowed_origin_url(endpoint, (origin,))), AGORA_ORIGIN)
            parser = parse_agora_operator_detail
        elif kind == "immo_interactif":
            marker = urlsplit(endpoint).path.rstrip('/').split('/')[-1]
            if not marker.isdigit():
                raise ValueError('Unsupported operator identity')
            base, endpoint = BASE_URL, f'{API_URL}/{marker}'
            def parser(body, url, expected_id=marker):
                return parse_immo_operator_json(body, expected_id)
        elif kind == "trocadero_offer":
            base, parser = TROCADERO_ORIGIN, parse_trocadero_operator_detail
        else:
            raise ValueError('Unsupported operator: document review required')
    allowed_endpoint_origins = (base, *redirect_origins)
    if not endpoint or not parser or not is_allowed_origin_url(endpoint, allowed_endpoint_origins):
        raise ValueError('Unsupported source endpoint')
    if base not in clients:
        client_kwargs = {
            "base_url": base,
            "user_agent": str(settings["user_agent"]),
            "delay_seconds": float(settings["request_delay_seconds"]),
            "timeout_seconds": 30,
            "tls_context": cessions_tls_context() if source == "cessions_etat" else None,
            "accept": (
                "application/json,text/plain,*/*"
                if source == "notaires" or (source == "agrasc" and "pub-services" in endpoint)
                else "text/html,*/*"
            ),
        }
        if redirect_origins:
            client_kwargs["allowed_redirect_origins"] = redirect_origins
        clients[base] = PoliteHttpClient(**client_kwargs)
        if source == 'licitor':
            rules = RobotsRules.parse(clients[base].get(base + '/robots.txt'), str(settings['user_agent']))
            clients[base].audit_robots = rules
    client = clients[base]
    if source == 'licitor' and not client.audit_robots.can_fetch(endpoint):
        raise ValueError('Robots access refused')
    body = client.get(endpoint)
    raw = parser(body, endpoint)
    if source == 'petites_affiches' and isinstance(raw, dict):
        mismatch = module._detail_identity_mismatch(source_url, raw)
        if mismatch:
            raise ValueError('Petites Affiches detail identity mismatch: review required')
    factual_fields = ('title', 'description', 'address', 'city', 'starting_price_eur', 'sale_date',
                      'surface_m2', 'habitable_surface_m2', 'carrez_surface_m2', 'land_surface_m2', 'documents')
    if not isinstance(raw, dict) or not (
        any(raw.get(field) for field in factual_fields)
        or (raw.get('status') in {'withdrawn', 'cancelled', 'postponed'} and raw.get('raw_text'))
    ):
        raise ValueError('Source detail contains no verifiable facts')
    raw.setdefault('source_url', source_url)
    raw.setdefault('source_name', source)
    # This marker is written only after an actual detail request, identity
    # checks and factual validation. A listing capture cannot supply it.
    if raw.get('source_detail_status') not in {'complete', 'restricted'}:
        raw['source_detail_status'] = 'complete'
    return endpoint, body, raw


def prepare_source_revision(existing, raw: dict):
    """Reconcile a verified detail without losing identity or advancing a DB lease."""
    from src.dedupe import named_internal_contacts
    from src.freshness import SOURCE_EXTRACTION_VERSION, record_source_checks
    from src.known_enrichment import preserve_known_enrichment_payloads
    from src.normalize import normalize_sale
    from src.property_rights import record_property_rights
    from src.publication_identity import carry_hold, conflicting_identity, hold_evidence, merge_revision
    from src.sale_finalization import derive_sale_facts, finalize_sale_for_app
    from src.source_readings import remember_reading

    fetched_url = str(raw.get('source_url') or '')
    if not fetched_url or raw.get('_detail_fetch_failed'):
        raise ValueError('Source detail was not verified')
    known = {fetched_url: existing.to_storage_dict()}
    preserve_known_enrichment_payloads([raw], known)
    record_source_checks([raw], known, capture='source_detail')
    incoming = normalize_sale(raw)
    remember_reading(incoming)
    incoming.last_run_id = existing.last_run_id
    finalize_sale_for_app(incoming, geocode=False)
    old_check = (existing.raw_payload.get('source_checks') or {}).get(fetched_url) or {}
    new_check = (raw.get('source_checks') or {}).get(fetched_url) or {}
    unchanged = bool(old_check.get('fingerprint')) and old_check.get('fingerprint') == new_check.get('fingerprint') and old_check.get('extractor_version') == SOURCE_EXTRACTION_VERSION
    if conflicting_identity(existing, incoming):
        result = existing.model_copy(deep=True)
        result.status = 'quarantined'
        result.quality_flags = sorted(set(result.quality_flags) | {'property_identity_conflict'})
        result.raw_payload['publication_identity_conflict'] = hold_evidence(existing, {
            'source_url': fetched_url, 'reason': 'verified_detail_identity_conflict',
            'incoming_address': incoming.address, 'incoming_lot': incoming.raw_payload.get('lot_number'),
        })
    elif unchanged:
        # Re-fetching the same source must not erase a later documentary or
        # manual qualification merely by normalizing the original card again.
        result = existing.model_copy(deep=True)
        result.raw_payload['source_checks'] = raw['source_checks']
        if raw.get('source_detail_status') in {'complete', 'restricted'}:
            result.raw_payload['source_detail_status'] = raw['source_detail_status']
        # `existing` comes from the database, where the internal registry is not
        # stored (excluded from the model dump): only the re-read detail carries
        # the decoded addresses, and the registry refresh needs them.
        result.internal_contacts = named_internal_contacts(incoming)
        result.internal_contact_readings = incoming.internal_contact_readings
        _adopt_fuller_gallery(result, incoming)
        # Relu à chaque passage : une règle de détection corrigée vaut aussi pour une page inchangée.
        record_property_rights(result)
        if carry_hold(result, existing, incoming):
            result.status = incoming.status
    else:
        result = merge_revision(existing, incoming)
        # Aucune finalisation ne suit : le score et la procédure se calculent ici, sur la vente fusionnée.
        derive_sale_facts(result)
        # The registry follows the freshly read detail, whichever merge branch ran.
        result.internal_contacts = named_internal_contacts(incoming)
    # This version is compared under the existing publication row lock.
    result.updated_at = existing.updated_at
    for key, value in existing.raw_payload.items():
        if key.startswith('qualification_'):
            result.raw_payload.setdefault(key, value)
    if any(key.startswith('qualification_') for key in existing.raw_payload):
        kept = set(existing.quality_flags)
        if not result.raw_payload.get('publication_identity_conflict'):
            kept.discard('property_identity_conflict')
        result.quality_flags = sorted(set(result.quality_flags) | kept)
        if 'occupation_conflict' in result.quality_flags and result.occupancy_status == 'vacant':
            result.occupancy_status = 'unknown'
    return result


def _adopt_fuller_gallery(result, incoming) -> None:
    """Photos are not in the fact fingerprint, so an otherwise unchanged re-read keeps the stored row.

    Immo-Interactif (Notaires) sales were stored with the list card's single photo while their detail
    lists up to 13 (02/11/2026): the detail job re-read them every few hours and dropped the gallery, and
    its fresh check kept the collection from reading the detail itself. A fuller gallery now replaces the
    stored one, with its own first image so the principal photo is not shown twice in two sizes.
    """
    images = incoming.raw_payload.get('source_images')
    stored = result.raw_payload.get('source_images')
    if not isinstance(images, list) or len(images) <= (len(stored) if isinstance(stored, list) else 0):
        return
    result.raw_payload['source_images'] = list(images)
    result.raw_payload['raw_image_url'] = incoming.raw_payload.get('raw_image_url') or images[0]


def publish_source_revision(sale, job: dict, settings: dict) -> bool:
    """Commit a verified existing revision and its owned job atomically.

    A verified past date must reach retention even though new expired listings
    are inadmissible. This path therefore checks both the task lease and the
    existing catalogue version before using the shared table writer.
    """
    from src import base_reads
    from src.storage import supabase_client as storage

    # La portée entoure la transaction : l'écriture ne devient la référence de la garde d'écho qu'une fois validée.
    with base_reads.written_scope(), storage.connect(str(settings['supabase_db_url'])) as db:
        db.execute("set local lock_timeout = '15s'")
        db.execute("set local statement_timeout = '120s'")
        db.execute("select pg_advisory_xact_lock(hashtextextended('immojudis:outcome_catalogue_bridge:v1',0))")
        owned = db.execute("""select id from public.auction_enrichment_jobs
          where id=%s and source_url=%s and job_type='source_detail' and status='running'
            and attempt_count=%s and locked_at=%s and locked_at>=now()-interval '30 minutes' for update""",
          (job['id'], sale.source_url, job['attempt_count'], job['locked_at'])).fetchone()
        if not owned:
            return False
        if not storage._guard_enrichment_revision(db, [sale]):
            exists = db.execute('select 1 from public.auction_sales where source_url=%s', (sale.source_url,)).fetchone()
            db.execute("""update public.auction_enrichment_jobs set status=%s,locked_at=null,
              attempt_count=greatest(0,attempt_count-1),next_attempt_at=now()+interval '5 minutes',
              last_error='Catalogue revision changed during source verification',updated_at=now() where id=%s""",
              ('queued' if exists else 'cancelled', job['id']))
            return False
        db.execute("select set_config('app.pipeline_queue_owner', 'python', true)")
        token = storage._PUBLICATION_CONNECTION.set(db)
        try:
            storage._write_sale_revisions([sale], refresh_last_seen=False)
            db.execute("""update public.auction_enrichment_jobs set status='completed',locked_at=null,
              last_error=null,completed_at=now(),updated_at=now() where id=%s""", (job['id'],))
        finally:
            storage._PUBLICATION_CONNECTION.reset(token)
    return True

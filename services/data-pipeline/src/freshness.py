"""Freshness is independent of a sale's identity and enrichment versions."""
from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime, timedelta
from typing import Any

from src.base_reads import SOURCE_SNAPSHOT_KEY, relayed_fields, was_reread
from src.display_invalidation import (
    OPERATIONAL_CHANGE,
    capture_fingerprints,
    capture_kind,
    classify_source_change,
    merge_capture_fingerprints,
)
from src.normalize import clean_text
from src.robots_refusals import HTTP_CHECK_HOURS, analysis_check_hours, http_check_hours, refused_documents_by_url
from src.sale_local_files import sale_storage_id
from src.timestamps import aware_timestamp

SOURCE_EXTRACTION_VERSION = "source_extraction_20260913_v3"

SOURCE_FACT_FIELDS = (
    "raw_text", "documents", "visit_dates", "occupancy_status", "sale_date", "starting_price_eur",
    "status", "adjudication_price_eur", "source_sale_schedule", "source_blocks", "source_conflicts",
    "source_name", "source_url", "external_id", "lot_number", "address", "city", "postal_code",
    "department", "property_type", "title", "description", "tribunal", "lawyer_name", "lawyer_contact",
    "surface_m2", "habitable_surface_m2", "carrez_surface_m2", "land_surface_m2", "app_surface_m2",
    "app_surface_kind", "surface_scope", "surface_source", "surface_evidence", "rooms_count",
    "bedrooms_count", "bathrooms_count", "parking_count", "has_garden", "has_terrace", "has_garage",
    "has_pool", "has_air_conditioning", "has_double_glazing", "risk_notes", "latitude", "longitude",
)

SOURCE_OPERATIONAL_FIELDS = frozenset({
    "visit_dates", "sale_date", "starting_price_eur", "status",
    "adjudication_price_eur", "source_sale_schedule",
})


def source_evidence_fingerprint(content: dict) -> str:
    # Text is intentionally kept verbatim: changing a price inside prose may
    # also change a legal condition and must not be heuristically stripped.
    evidence = {key: content.get(key) for key in SOURCE_FACT_FIELDS if key not in SOURCE_OPERATIONAL_FIELDS}
    return hashlib.sha256(json.dumps(evidence, sort_keys=True, default=str).encode()).hexdigest()


def timestamp_is_fresh(value: object, *, hours: float = HTTP_CHECK_HOURS, now: datetime | None = None) -> bool:
    checked = aware_timestamp(str(value))
    if checked is None:
        return False
    try:
        age = (now or datetime.now(UTC)) - checked
    except TypeError:  # a naive ``now`` does not compare with an instant
        return False
    return timedelta(0) <= age < timedelta(hours=hours)


# How long an inventory keeps a stored detail whose list card (date, price, interrupted status: see
# ``sources.common.listing_signature``) is unchanged; any change on the card still triggers a re-read.
#
# 72 hours by default (16/11/2026): a postponement changes the date on the card and a withdrawal removes
# the card from the list (``source_absence``) or shows a badge on it, so a daily re-read of a detail whose
# hearing is two months away only fed the enrichment queue. Notaires had 72 hours already (its 10-second
# Crawl-delay cannot re-read about 810 details within two 35-minute runs a day).
DETAIL_REREAD_HOURS = 72
# Sources whose detail page alone says that a sale is withdrawn, cancelled or postponed. Licitor reads
# « Vente non requise / annulée / reportée » on the detail page (``parse_licitor_detail_html``); its list
# card has no status field, and « non requise » is no card badge: 72 hours would hide it for three days.
# (Avoventes also reads these words on the detail page only, but its inventory reads every detail.)
SOURCE_DETAIL_FRESHNESS_HOURS = {"licitor": 24}
# A sale whose hearing is within NEAR_SALE_HORIZON keeps a short window. The inventory runs every 12 hours
# (``autonomous_runner.INVENTORY_CADENCE``), so any window under 12 hours means « re-read at every
# inventory »; the 5-hour source-detail jobs fill in between.
NEAR_SALE_HORIZON = timedelta(days=7)
NEAR_SALE_REREAD_HOURS = 6


def detail_reread_hours(source_name: str, sale_date: datetime | None, now: datetime) -> float:
    """Freshness window of a stored detail for this source and hearing date."""
    if sale_date is not None and timedelta(0) <= sale_date - now <= NEAR_SALE_HORIZON:
        return NEAR_SALE_REREAD_HOURS
    return SOURCE_DETAIL_FRESHNESS_HOURS.get(source_name, DETAIL_REREAD_HOURS)


def detail_is_fresh(row: dict[str, Any], source_url: str) -> bool:
    payload = row.get("raw_payload") or {}
    if payload.get("source_identity_mismatch") or str(row.get("status") or "").casefold() == "quarantined":
        return False
    checks = payload.get("source_checks") or {}
    check = checks.get(source_url) or {}
    if check.get("extractor_version") != SOURCE_EXTRACTION_VERSION:
        return False
    source_name = str(check.get("source_name") or row.get("source_name") or "")
    now = datetime.now(UTC)
    hours = detail_reread_hours(source_name, aware_timestamp(str(row.get("sale_date"))), now)
    return timestamp_is_fresh(check.get("checked_at"), hours=hours, now=now)


def document_fingerprint(documents: list) -> str:
    if not isinstance(documents, list):
        return ""
    # Keep the manifest identity stable while an incremental PDF pass fills
    # per-document hashes one at a time.  Byte changes are checked against
    # the persisted cache proof in ``documents_are_current`` below; putting
    # partial hashes in this manifest key would discard six-document
    # checkpoints when the next batch adds its hashes.
    identities = sorted(
        (str(document.get("url") or ""), str(document.get("label") or ""))
        for document in documents
        if isinstance(document, dict)
    )
    return hashlib.sha256(json.dumps(identities).encode()).hexdigest()


def document_list_changed(incoming: list, known: dict, source_url: str) -> bool:
    """Whether a collection brings a document list the stored sale does not already have.

    The stored row of a sale seen by several sources carries the union of their documents
    (``dedupe._merge_lists``): its list never equals the one of a single source, main or secondary. Compared whole,
    each detail refresh looked like a document change and erased the document reading (05/11/2026: about
    70 sales at each Licitor pass). There, only a document the stored row does not have yet is a change; a document
    removed by its source changes the page fingerprint (``record_source_checks``).
    """
    known_documents = known.get("documents") or []
    known_sources = {str(url) for url in [known.get("source_url"), *(known.get("source_urls") or [])] if url}
    if known_sources - {source_url}:
        known_urls = {str(doc.get("url") or "") for doc in known_documents if isinstance(doc, dict)}
        return any(
            isinstance(doc, dict) and str(doc.get("url") or "") not in known_urls for doc in incoming or []
        )
    return document_fingerprint(incoming or []) != document_fingerprint(known_documents)


def record_source_checks(raw_sales: list, known: dict, *, capture: str = "collection") -> None:
    """Record each capture's proof and invalidate the analysis on a real change.

    ``capture`` is ``source_detail`` for the recurring detail job, which parses
    the detail page alone; a collection merges the list card with it. Only
    captures of the same kind are compared (see ``display_invalidation``).
    """
    for sale in raw_sales:
        url = str(sale.get("source_url") or "")
        previous = (known.get(url, {}).get("raw_payload") or {}).get("source_checks") or {}
        payload = sale
        payload["source_checks"] = dict(previous)
        if not was_reread(sale):
            continue
        snapshot = sale.get(SOURCE_SNAPSHOT_KEY) or {}
        # Un champ repris de la ligne stockée (Vench, page restreinte ou pauvre) n'est pas un fait de la page : s'il
        # entrait dans l'empreinte, tout changement de la base passerait pour un changement de la source.
        relayed = relayed_fields(sale)
        published = sale
        if relayed:
            published = {key: value for key, value in sale.items() if key not in relayed}
            snapshot = {key: value for key, value in snapshot.items() if key not in relayed}
        content = {key: snapshot[key] if key in snapshot else published.get(key) for key in SOURCE_FACT_FIELDS}
        fingerprint = hashlib.sha256(json.dumps(content, sort_keys=True, default=str).encode()).hexdigest()
        evidence_fingerprint = source_evidence_fingerprint(content)
        old = previous.get(url) or {}
        kind = capture_kind(sale, capture)
        fingerprints = capture_fingerprints(published, snapshot, SOURCE_OPERATIONAL_FIELDS)
        check = {
            "checked_at": sale.get("_checkpoint_checked_at") or datetime.now(UTC).isoformat(),
            "source_name": sale.get("source_name"),
            "fingerprint": fingerprint,
            "evidence_fingerprint": evidence_fingerprint,
            "extractor_version": SOURCE_EXTRACTION_VERSION,
            "capture_kind": kind,
            "capture_fingerprints": merge_capture_fingerprints(old, kind, fingerprints),
        }
        # A detail-status marker is proof that the dedicated detail fetch was
        # validated. Listing captures must replace the previous check without
        # inheriting that proof from the stored row.
        if sale.get("source_detail_status") in {"complete", "restricted"}:
            check["detail_status"] = sale["source_detail_status"]
        change = None
        if old.get("fingerprint") != fingerprint:
            change = classify_source_change(old, kind, fingerprints, evidence_fingerprint)
        payload["source_checks"][url] = check
        if change == OPERATIONAL_CHANGE:
            invalidate_analysis(payload, "source_operational_changed", preserve_facts=True)
        elif change is not None:
            invalidate_analysis(payload, "source_content_changed")
        if change is not None:
            payload["source_content_changed_at"] = check["checked_at"]


def is_new_source_change(incoming: Any, existing: Any) -> bool:
    """Whether ``incoming`` carries a source change the stored row has not already absorbed.

    The collection copies ``source_content_changed`` from the stored row while it waits for the LLM stage
    (``known_enrichment.preserve_known_enrichment_payloads``). Taken as a new change, that inherited flag invalidated the document
    facts at every collection (04/11/2026: 99 sales read in the day, then invalidated again by the next pass,
    without any change of the page). A real change is dated when it is detected (``record_source_checks``);
    an inherited flag carries the stored date.
    """
    if not isinstance(incoming, dict) or not incoming.get("source_content_changed"):
        return False
    if not isinstance(existing, dict) or not existing.get("source_content_changed"):
        return True
    if incoming.get("source_content_changed_at") or existing.get("source_content_changed_at"):
        return incoming.get("source_content_changed_at") != existing.get("source_content_changed_at")
    # Rows stored before the date existed: an inherited flag also copies the reason and the operational marker.
    return any(
        incoming.get(key) != existing.get(key)
        for key in ("source_content_change_reason", "source_operational_changed")
    )


def profiles_by_url(profiles: object) -> dict[str, list[dict[str, Any]]] | None:
    """``document_analysis.profiles`` grouped by URL; ``None`` when the list is malformed.

    Les profils suivent la liste des pièces : une URL listée deux fois (vente fusionnée entre sources, étiquettes
    différentes) a deux profils. Comparer leur nombre à celui des URL déclarait la vente jamais à jour (2 579 tâches
    pdf en 24 heures pour une vente, 11/2026) et ses faits jamais extraits. Chaque profil d'une URL se vérifie avec
    ``profiles_confirm_extraction`` : deux profils contradictoires ne peuvent pas tous deux concorder.
    """
    if not isinstance(profiles, list):
        return None
    if any(not isinstance(item, dict) or not clean_text(item.get("url")) for item in profiles):
        return None
    grouped: dict[str, list[dict[str, Any]]] = {}
    for item in profiles:
        grouped.setdefault(clean_text(item.get("url")), []).append(item)
    return grouped


def profiles_confirm_extraction(profiles: list[dict[str, Any]], sha256: str | None) -> bool:
    """Whether every profile of one URL records a complete text extraction of the bytes ``sha256``."""
    return bool(sha256) and all(
        clean_text(profile.get("sha256")) == sha256
        and (clean_text(profile.get("extraction_status")) or "").casefold() == "extracted"
        and profile.get("complete") is True
        and not profile.get("failed_pages")
        for profile in profiles
    )


def documents_are_current(sale: Any) -> bool:
    raw_payload = getattr(sale, "raw_payload", None)
    documents = getattr(sale, "documents", None)
    if not isinstance(raw_payload, dict) or not isinstance(documents, list):
        return False
    analysis = raw_payload.get("document_analysis")
    if not isinstance(analysis, dict):
        return False
    if any(not isinstance(document, dict) or not clean_text(document.get("url")) for document in documents):
        return False
    try:
        failed_documents = int(analysis.get("failed_documents") or 0)
    except (OverflowError, TypeError, ValueError):
        return False
    manifest_hours = analysis_check_hours(analysis)
    if (
        analysis.get("input_fingerprint") != document_fingerprint(documents)
        or not timestamp_is_fresh(analysis.get("checked_at"), hours=manifest_hours)
        or failed_documents != 0
    ):
        return False
    checked_at_by_url = analysis.get("http_checked_at_by_url")
    if any(
        not timestamp_is_fresh(
            checked_at_by_url.get(url) if isinstance(checked_at_by_url, dict) else None,
            hours=http_check_hours(analysis, url),
        )
        for url in refused_documents_by_url(analysis)
    ):
        return False
    modern_manifest = analysis.get("progress_schema_version") == 1
    if modern_manifest and analysis.get("manifest_complete") is not True:
        return False
    if modern_manifest:
        pending_http = analysis.get("http_revalidation_pending_urls")
        if pending_http is not None and (not isinstance(pending_http, list) or pending_http):
            return False
    if not documents:
        return True
    # Un retrait de source posé ou levé depuis la passe : la pièce est à écarter (texte et faits retirés) ou à relire.
    # Import local : pdf_document_selection importe freshness (cycle), et la règle du retrait doit rester la sienne.
    from src.pdf_document_selection import withdrawals_are_recorded

    if not withdrawals_are_recorded(analysis, documents):
        return False

    def _document_url_set(value: object) -> set[str] | None:
        if value is None:
            return set()
        if not isinstance(value, (list, tuple, set)):
            return None
        urls = {clean_text(item) for item in value if clean_text(item)}
        return urls

    # A robots-policy-only result is a bounded, deliberate terminal state:
    # there is no local PDF cache to prove, but retrying the same URL would
    # only recreate the same blocked job. Mixed results still require proof
    # for every non-blocked document below.
    blocked_urls = _document_url_set(analysis.get("blocked_document_urls"))
    skipped_urls = _document_url_set(analysis.get("skipped_document_urls"))
    terminal_urls = _document_url_set(analysis.get("terminal_document_urls"))
    if blocked_urls is None or skipped_urls is None or terminal_urls is None:
        return False
    document_urls = {
        clean_text(document.get("url"))
        for document in documents
    }
    if (
        not blocked_urls.issubset(document_urls)
        or not skipped_urls.issubset(document_urls)
        or not terminal_urls.issubset(document_urls)
    ):
        return False
    excluded_urls = blocked_urls | skipped_urls | terminal_urls
    expected_urls = document_urls - excluded_urls
    if not expected_urls:
        return bool(excluded_urls)

    proof = analysis.get("cache_proof")
    if not isinstance(proof, dict):
        return False
    if (
        proof.get("version") != 1
        or
        proof.get("input_fingerprint") != document_fingerprint(documents)
        or not timestamp_is_fresh(proof.get("verified_at"), hours=manifest_hours)
    ):
        return False
    proof_documents = proof.get("documents")
    if not isinstance(proof_documents, list):
        return False
    if any(not isinstance(item, dict) or not clean_text(item.get("url")) for item in proof_documents):
        return False
    proof_by_url = {
        clean_text(item.get("url")): item
        for item in proof_documents
    }
    proof_urls = set(proof_by_url)
    if (
        len(proof_by_url) != len(proof_documents)
        or not expected_urls.issubset(proof_urls)
        or not (proof_urls - expected_urls).issubset(terminal_urls)
    ):
        return False
    analysis_profiles = profiles_by_url(analysis.get("profiles"))
    if analysis_profiles is None:
        return False
    profile_urls = set(analysis_profiles)
    if not expected_urls.issubset(profile_urls) or not (profile_urls - expected_urls).issubset(excluded_urls):
        return False
    for url in expected_urls:
        item = proof_by_url[url]
        try:
            text_chars = int(item.get("text_chars") or 0)
        except (OverflowError, TypeError, ValueError):
            return False
        if not (
            item.get("extraction_status") == "extracted"
            and item.get("complete") is True
            and not item.get("failed_pages")
            and bool(clean_text(item.get("sha256")))
            and bool(clean_text(item.get("text_sha256")))
            and item.get("text_present") is True
            and text_chars > 0
        ):
            return False
        if not profiles_confirm_extraction(analysis_profiles[url], clean_text(item.get("sha256"))):
            return False
        if modern_manifest and not timestamp_is_fresh(
            item.get("http_checked_at"), hours=http_check_hours(analysis, url)
        ):
            return False
    # The manifest fingerprint remains stable while a partial pass fills the
    # per-document hashes.  If the current sale already carries a hash for a
    # document, compare it directly with the persisted proof so an in-place
    # PDF replacement cannot reuse an otherwise fresh analysis.  Missing
    # current hashes remain compatible with rows loaded from older storage.
    current_hashes = {
        clean_text(document.get("url")): clean_text(document.get("sha256"))
        for document in documents
        if isinstance(document, dict) and clean_text(document.get("url"))
    }
    for url, current_hash in current_hashes.items():
        if not current_hash:
            continue
        persisted_hash = clean_text((proof_by_url.get(url) or {}).get("sha256"))
        if persisted_hash and persisted_hash != current_hash:
            return False
    expected_hashes = {
        url: clean_text(item.get("sha256"))
        for url, item in proof_by_url.items()
        if url in expected_urls
        if clean_text(item.get("sha256"))
    }
    expected_text_hashes = {
        url: clean_text(item.get("text_sha256"))
        for url, item in proof_by_url.items()
        if url in expected_urls
        if clean_text(item.get("text_sha256"))
    }
    if set(expected_hashes) != expected_urls or set(expected_text_hashes) != expected_urls:
        return False

    # The persisted marker proves how the manifest was produced, but a
    # worker must also have the current text cache before it skips extraction.
    # A previous run's JSON profile alone would otherwise recreate the
    # unknown/pending rows when this worker has no local cache.
    return _local_pdf_cache_is_complete(sale, expected_urls, expected_hashes, expected_text_hashes)


def _local_pdf_cache_is_complete(
    sale: Any,
    expected_urls: set[str],
    expected_hashes: dict[str, str],
    expected_text_hashes: dict[str, str],
) -> bool:
    try:
        from src.config import PDF_TEXTS_DIR

        path = PDF_TEXTS_DIR / f"{sale_storage_id(sale)}.json"
        payload = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, TypeError, UnicodeError, ValueError, json.JSONDecodeError):
        return False
    if not isinstance(payload, list):
        return False
    if any(not isinstance(item, dict) or not clean_text(item.get("url")) for item in payload):
        return False
    by_url = {
        clean_text(item.get("url")): item
        for item in payload
    }
    analysis = sale.raw_payload.get("document_analysis") if isinstance(sale.raw_payload, dict) else None
    terminal_urls: set[str] = set()
    if isinstance(analysis, dict):
        raw_terminal_urls = analysis.get("terminal_document_urls")
        if raw_terminal_urls is not None and not isinstance(raw_terminal_urls, (list, tuple, set)):
            return False
        terminal_urls = {clean_text(url) for url in raw_terminal_urls or [] if clean_text(url)}
    cache_urls = set(by_url)
    if (
        len(by_url) != len(payload)
        or not expected_urls.issubset(cache_urls)
        or not (cache_urls - expected_urls).issubset(terminal_urls)
    ):
        return False
    for url in expected_urls:
        item = by_url[url]
        try:
            normalized_text = clean_text(item.get("text")) or ""
            text_chars = int(item.get("text_chars") or len(normalized_text))
        except (OverflowError, TypeError, ValueError):
            return False
        if not (
            normalized_text
            and str(item.get("sha256") or "").strip()
            and item.get("complete") is True
            and not item.get("failed_pages")
            and str(item.get("extraction_status") or "").strip().lower() == "extracted"
            and text_chars > 0
            and str(item.get("sha256")) == expected_hashes.get(str(item.get("url")))
            and hashlib.sha256(normalized_text.encode("utf-8")).hexdigest()
            == str(expected_text_hashes.get(str(item.get("url"))))
        ):
            return False
    return True


_FACT_KEYS = (
    "document_facts_version", "llm_fact_prompt_version", "llm_fact_extraction",
    "llm_fact_coverage", "llm_fact_input_key", "llm_fact_context_manifest", "llm_fact_context_coverage",
)


def settle_source_change_without_documents(sale: Any) -> bool:
    """Clear the source-change flags of a sale without documents.

    Such a sale gets no fact pass that would clear them, so they would stay set (analysis shown as
    pending forever).
    """
    payload = getattr(sale, "raw_payload", None)
    if getattr(sale, "documents", None) or not isinstance(payload, dict) or not payload.get("source_content_changed"):
        return False
    for key in ("source_content_changed", "source_content_change_reason", "source_operational_changed"):
        payload.pop(key, None)
    return True


def invalidate_analysis(payload: dict, reason: str, *, preserve_facts: bool = False) -> None:
    """Retain dated evidence; drop the analysis (and any former AI synthesis) the change made obsolete."""
    previous_content_changed = bool(payload.get("source_content_changed"))
    payload["source_content_changed"] = True
    if preserve_facts:
        payload["source_operational_changed"] = True
        # An operational-only refresh uses source_content_changed as the
        # queue-visible invalidation flag. Keep its origin explicit so a
        # documentary invalidation that was already pending is not taken for
        # an operational one.
        if not previous_content_changed:
            payload["source_content_change_reason"] = reason
    else:
        payload.pop("source_operational_changed", None)
        payload["source_content_change_reason"] = reason
    payload["llm_display_status"] = "pending"
    keys = [
        "llm_prompt_version", "llm_extraction", "llm_due_diligence", "investment_analysis",
        "llm_display_description", "llm_display_prompt_version", "llm_display_model", "llm_display_quality_version",
        "llm_display_origin", "llm_display_description_word_count", "llm_display_source_constraints",
        "llm_display_evidence_check",
    ]
    if not preserve_facts:
        keys.extend(_FACT_KEYS)
    elif isinstance(payload.get("llm_fact_extraction"), dict):
        # Retain validated facts, never an old generated paragraph or financial
        # narrative bundled with an earlier extraction.
        payload["llm_fact_extraction"] = {**payload["llm_fact_extraction"],
                                         "display_description": None, "summary": None, "investor_notes": None}
    for key in keys:
        payload.pop(key, None)

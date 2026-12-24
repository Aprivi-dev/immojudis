from __future__ import annotations

# ruff: noqa: I001

import hashlib
import importlib
import json
import logging
import os
import subprocess
import sys
import tempfile
import time
import unicodedata
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from functools import partial
from pathlib import Path
from typing import Protocol
from urllib.parse import quote, unquote, urljoin, urlparse, urlsplit, urlunsplit

import pymupdf as fitz
import httpx

from src.base_reads import SOURCE_SNAPSHOT_KEY
from src.document_facts_version import DOCUMENT_FACTS_VERSION
from src.config import DOCLING_TEXTS_DIR, DOCUMENTS_DIR, PDF_DOCUMENT_TEXTS_DIR, PDF_TEXTS_DIR, load_settings
from src.document_politeness import (
    DocumentPoliteness,
    DocumentRobotsDisallowed,
    DocumentRobotsUnavailable,
    document_network_failure,
    fetch_robots_document,
    host_unavailability,
    pause_within_deadline,
)
from src.encheres_publiques_guard import (
    EncheresPubliquesAccessNotAuthorized,
    require_encheres_publiques_documents_access as require_ep_documents,
    require_encheres_publiques_url_access as require_ep_url,
)
from src.freshness import invalidate_analysis, timestamp_is_fresh
from src.models import AuctionSale
from src.normalize import clean_text
from src.pdf_document_transport import (
    _PinnedHTTPTransport,
    resolve_public_document_target as _resolve_public_document_target,
)
from src.pdf_document_selection import (
    adaptive_docling_timeout,
    select_documents_for_extraction,
    store_document_analysis_status,
    withdrawn_document_urls,
)
from src.pdf_document_text_cache import read_document_text_cache, write_document_text_cache
from src.pdf_document_types import canonical_document_type, refined_document_type, with_content_document_types
from src.pdf_fact_extraction import enrich_sale_from_pdf_text, write_pdf_text_cache
from src.pdf_failure_diagnostics import format_pdf_failure_diagnostics, pdf_extraction_exception_marker
from src.pdf_partial_tolerance import is_tolerated_partial, previous_reads_by_url
from src.pdf_deadline import PdfDeadlineExceeded, PdfExtractionDeferred, PdfHostTurnBusy, ensure_pdf_deadline
from src.host_turn import HostTurnWaitExceeded
from src.pdf_ocr import (
    OCR_NO_TEXT_METHOD,
    OCR_NO_TEXT_UNVERIFIED_METHOD,
    OCR_PICTURE_NO_TEXT_METHOD,
    deadline_bounded_timeout,
    ensure_pdf_document_ocr_budget as _ensure_pdf_document_ocr_budget,
    extract_page_text_with_ocr_result as _extract_page_text_with_ocr_result_impl,
    log_pdf_document_transition as _log_pdf_document_transition,
    pdf_document_ocr_budget_scope,
    pdf_ocr_document_budget_seconds as _pdf_ocr_document_budget_seconds,
)
from src.pdf_page_analysis import (
    PICTURE_PAGE_STATUS,
    is_objectively_blank_page,
    page_has_substantial_image,
    page_outcome_summary,
    page_requires_retry,
    page_text_confidence,
    profile_pdf_for_docling,
    visual_page_profile,
)
from src.pdf_permanent_failure import PermanentDocumentFailure, ensure_pdf_is_readable, open_pdf_or_fail
from src.sale_local_files import document_filename, sale_storage_id
from src.pdf_word_documents import document_tool_environment, extract_docx_document, extract_legacy_word_document
from src.pdf_pass_outcomes import DocumentWithdrawalUnknown, DocumentWithdrawalUnreadable, documents_no_longer_read
from src.pdf_recorded_texts import recorded_texts_to_keep, refusal_check_dates, robots_refusals_of, settle_robots_refusals
from src.pipeline_usage import QueueJobDeferred
from src.robots_refusals import ROBOTS_DISALLOWED
from src.source_suspension import suspended_host_until
from src.source_withdrawal import (
    WITHDRAWN_DOCUMENT_REASON,
    SourceWithdrawn,
    recorded_withdrawn_skips,
    withdrawal_state_unknown,
    withdrawal_unreadable_since,
    withdrawn_source_of_url,
)
from src.sources.cloud_transport import configured_transport
from src.sources.robots_policy_copies import RobotsFailure
from src.pdf_progress import PDF_TEXT_CACHE_VERSION, checkpoint_partial_pdf_progress, document_url, manifest_is_complete, merge_pdf_cache, restore_pdf_page_caches_from_manifest, stale_complete_document_urls
from src.pdf_fact_scope import _clear_pdf_derived_source_description, _clear_pdf_fact_projections, _pdf_restore_value_before_document, pdf_source_reader

LOGGER = logging.getLogger(__name__)

DOCUMENT_REDIRECT_STATUS_CODES = {301, 302, 303, 307, 308}

MAX_DOCUMENT_REDIRECTS = 5

# Keep a fixed margin for queue finalization after a bounded PDF pass.
PDF_FINALIZATION_MARGIN_SECONDS = 60.0


@dataclass(frozen=True)
class NetworkFailure:
    """Téléchargement d'une pièce en erreur réseau (``pdf_pass_outcomes``).

    ``host_level`` : robots.txt de l'hôte en panne passagère ou refusé (``document_politeness.host_unavailability``),
    preuve que tout l'hôte est indisponible ; sinon, la pièce elle-même a répondu 429 ou 5xx, ou n'a pas répondu
    (``document_politeness.document_network_failure``).
    """

    origin: str  # l'origine en cause : celle dont robots.txt a échoué (redirection comprise), sinon celle de la pièce
    nature: str
    host_level: bool
    # L'échec que porte l'exception (``DocumentRobotsUnavailable.robots_failure``, hôte seulement) ; ``None`` sans
    # copie commune.
    robots_failure: RobotsFailure | None = None


def _network_failure(url: str, error: BaseException) -> NetworkFailure | None:
    if (nature := host_unavailability(error)) is not None and isinstance(error, DocumentRobotsUnavailable):
        return NetworkFailure(error.origin or url, nature, True, error.robots_failure)
    if (nature := document_network_failure(error)) is not None:
        return NetworkFailure(url, nature, False)
    return None


@dataclass
class PdfEnrichmentStats:
    downloaded: int = 0
    errors: int = 0
    raw_text_enriched: int = 0
    document_cache_hits: int = 0
    document_cache_misses: int = 0
    documents_processed: int = 0
    blocked_document_urls: list[str] = field(default_factory=list)
    permanent_document_failures: list[dict[str, str]] = field(default_factory=list)
    # Erreurs réseau de téléchargement, de l'hôte ou de la pièce (comptées aussi dans ``errors``).
    network_failures: list[NetworkFailure] = field(default_factory=list)
    # Pièces dont une requête (redirection comprise) visait une source retirée : écartées, jamais en échec.
    withdrawn_documents: list[dict[str, str]] = field(default_factory=list)
    # Pièces que la passe a retenues pour le téléchargement, quelle qu'en soit l'issue.
    attempted_document_urls: set[str] = field(default_factory=set)
    # Pièces refusées par robots.txt pendant la passe. Celles dont le texte était déjà lu le gardent : elles quittent
    # ``blocked_document_urls`` et ``permanent_document_failures``, qui ne portent que des pièces sans texte.
    robots_refused_urls: set[str] = field(default_factory=set)
    # Baisse du nombre de pièces lues constatée par la passe, toutes causes confondues.
    documents_no_longer_read: int = 0
    sales_with_fewer_documents_read: int = 0


class DocumentDownload(Protocol):
    """Étape de téléchargement d'une passe : rend les fichiers obtenus et note dans ``stats`` le sort des pièces."""

    def __call__(self, sale: AuctionSale, *, stats: PdfEnrichmentStats) -> list[dict[str, object]]: ...


class DocumentSourceWithdrawn(SourceWithdrawn):
    """Requête de pièce (robots.txt, pièce ou saut de redirection) vers l'hôte d'une source retirée : refusée."""

    def __init__(self, source: str) -> None:
        super().__init__(f"Document host belongs to the withdrawn source {source}; no request sent")
        self.source = source


#: Durée de panne de l'interrupteur (depuis sa première lecture ratée, ``source_withdrawal.withdrawal_unreadable_since``)
#: pendant laquelle ces passes sont reportées sans essai. Un report rend l'essai et rafraîchit l'échéance : sans borne,
#: des droits manquants ou une colonne absente reportaient les pièces toutes les 10 minutes, sans fin et sans rien de
#: visible (aucun compteur possible dans ``last_error``, que la prise remet à vide). Au-delà, échec espacé.
WITHDRAWAL_UNKNOWN_DEFERRAL_LIMIT = timedelta(minutes=30)
#: Les deux fins d'un retrait inconnu, que les filets des requêtes laissent passer telles quelles.
WITHDRAWAL_STATE_ERRORS = (DocumentWithdrawalUnknown, DocumentWithdrawalUnreadable)


def _withdrawal_state_error(db_url: str) -> DocumentWithdrawalUnknown | DocumentWithdrawalUnreadable:
    """Fin d'une passe qui rencontre une pièce sur l'hôte d'une source, état du retrait inconnu : report sans essai
    pendant une panne courte de l'interrupteur, échec espacé au-delà."""
    since = withdrawal_unreadable_since(db_url)
    if since is not None and datetime.now(UTC) - since < WITHDRAWAL_UNKNOWN_DEFERRAL_LIMIT:
        return DocumentWithdrawalUnknown()
    return DocumentWithdrawalUnreadable(since)


def enrich_sale_from_pdfs(sale: AuctionSale, *, download: DocumentDownload | None = None) -> PdfEnrichmentStats:
    """Une passe sur les pièces. ``download`` remplace le téléchargement (reprise de textes déjà lus, sans requête)."""
    stats = PdfEnrichmentStats()
    recorded_analysis = sale.raw_payload.get("document_analysis")
    ensure_pdf_deadline(operation="starting document download")
    downloaded_documents = (download or download_documents)(sale, stats=stats)
    # Pièces d'une source retirée : leur texte, même lu avant le retrait, ne sert plus (ni cache, ni point d'étape, ni
    # faits). Celles dont le texte nourrit encore la vente (``_document_text_urls``) sont révoquées ici, avant toute
    # écriture du manifeste ; tant que la vente n'est pas enregistrée, la passe suivante les révoque encore.
    withdrawn_urls = withdrawn_document_urls(sale.documents, stats.withdrawn_documents)
    refused_urls = robots_refusals_of(stats)
    failed_urls = {document_url(item) for item in stats.permanent_document_failures}
    kept = recorded_texts_to_keep(
        sale,
        refused=refused_urls,
        attempted=stats.attempted_document_urls,
        settled={document_url(item) for item in downloaded_documents} | withdrawn_urls | (failed_urls - refused_urls),
        cache_path=PDF_TEXTS_DIR / f"{sale_storage_id(sale)}.json",
        refused_at=refusal_check_dates(stats),
    )
    settle_robots_refusals(stats, refused_urls, kept)
    revoked_withdrawn_urls = withdrawn_urls & _document_text_urls(sale.raw_payload)
    if revoked_withdrawn_urls:
        _revoke_document_texts(sale, revoked_withdrawn_urls)

    def merge_texts(path: Path, current: list[dict[str, object]], **kwargs: object) -> list[dict[str, object]]:
        merged = merge_pdf_cache(path, [*kept.payloads.values(), *current], **kwargs)
        return [payload for payload in merged if document_url(payload) not in withdrawn_urls]

    refused_texts = [payload for url, payload in kept.payloads.items() if url in refused_urls]

    restore_pdf_page_caches_from_manifest(PDF_TEXTS_DIR / f"{sale_storage_id(sale)}.json", downloaded_documents, cache_root=PDF_DOCUMENT_TEXTS_DIR, ocr_enabled=bool(load_settings()["pdf_ocr_enabled"]), ocr_language=str(load_settings()["pdf_ocr_language"]))
    _invalidate_replaced_document_facts(sale, downloaded_documents)
    pdf_texts: list[dict[str, object]] = []
    failed_document_diagnostics: list[dict[str, object]] = []
    for document in select_documents_for_extraction(downloaded_documents, sale=sale, revalidate_urls={str(item.get("url") or "") for item in downloaded_documents}):
        ensure_pdf_deadline(operation="starting document extraction")
        document_started_at = time.monotonic()
        file_path = Path(document["file_path"])
        try:
            cached_payload = (
                read_document_text_cache(
                    document,
                    file_path,
                    cache_root=PDF_DOCUMENT_TEXTS_DIR,
                    ocr_enabled=bool(load_settings()["pdf_ocr_enabled"]),
                )
                if load_settings()["incremental_enrichment"]
                else None
            )
            if cached_payload:
                stats.document_cache_hits += 1
                pdf_texts.append(cached_payload)
                _log_pdf_document_transition(
                    document,
                    status="cache_hit",
                    started_at=document_started_at,
                    pages=int(cached_payload.get("page_count") or 0),
                )
                continue
            stats.document_cache_misses += 1
            payload = extract_attached_document(file_path, document=document)
        except PdfExtractionDeferred as exc:
            _log_pdf_document_transition(
                document,
                status="deferred",
                started_at=document_started_at,
                pages=exc.checkpointed_pages,
                error_type=type(exc).__name__,
            )
            checkpoint_partial_pdf_progress(file_path, document, error=exc, total_pages=exc.total_pages, cache_root=PDF_DOCUMENT_TEXTS_DIR, manifest_path=PDF_TEXTS_DIR / f"{sale_storage_id(sale)}.json", current_texts=pdf_texts, sale=sale, analysis=sale.raw_payload.get("document_analysis"), documents=sale.documents, downloaded_documents=downloaded_documents, ocr_enabled=bool(load_settings()["pdf_ocr_enabled"]), ocr_language=str(load_settings()["pdf_ocr_language"]), merge_cache=merge_texts, write_cache=write_pdf_text_cache, store_status=partial(store_document_analysis_status, withdrawn_documents=stats.withdrawn_documents, robots_refused_urls=stats.robots_refused_urls, unrestored_readings=kept.unrestored))
            raise
        except PermanentDocumentFailure as exc:
            # Unreadable for good (pages, weight, password, corruption): settled like a 404, the job succeeds.
            _log_pdf_document_transition(document, status="permanent_failure", started_at=document_started_at, error_type=exc.reason)
            LOGGER.info("Skipping permanently unusable document %s: %s", file_path, exc.reason)
            stats.permanent_document_failures.append({"url": str(document.get("url") or ""), "reason": exc.reason})
            continue
        except Exception as exc:
            _log_pdf_document_transition(
                document,
                status="failed",
                started_at=document_started_at,
                error_type=type(exc).__name__,
            )
            marker = pdf_extraction_exception_marker(document.get("url"), type(exc).__name__)
            LOGGER.warning("PDF text extraction failed for %s: %s", file_path, format_pdf_failure_diagnostics(marker))
            failed_document_diagnostics.append(marker)
            stats.errors += 1
            continue
        payload.update(
            {
                "label": document.get("label", ""),
                "url": document.get("url", ""),
                "type": document.get("type", "pdf"),
                "document_type": canonical_document_type(
                    document.get("document_type") or document.get("type"),
                    label=document.get("label"),
                    url=document.get("url"),
                ),
                "file_path": str(file_path),
            }
        )
        payload["document_type"] = refined_document_type(payload)  # a generic label is refined from page 1
        if (
            payload.get("complete") is False
            or str(payload.get("extraction_status") or "").lower() in {"incomplete", "failed"}
        ) and not is_tolerated_partial(
            payload,
            previous_reads_by_url(sale.raw_payload.get("document_analysis")).get(str(payload.get("url") or "")),
        ):
            # Keep the partial payload and its successful-page provenance for
            # the next pass, while making the run visibly incomplete to queue
            # and quality callers. A document read except for a few pages that
            # this retry did not recover is settled instead (pdf_partial_tolerance).
            stats.errors += 1
        write_document_text_cache(document, file_path, payload, cache_root=PDF_DOCUMENT_TEXTS_DIR)
        stats.documents_processed += 1
        pdf_texts.append(payload)
        _log_pdf_document_transition(
            document,
            status=("completed" if payload.get("complete") is not False and str(payload.get("extraction_status") or "").lower() not in {"incomplete", "failed"} else "incomplete"),
            started_at=document_started_at,
            pages=int(payload.get("page_count") or 0),
        )
    merged_pdf_texts = with_content_document_types(merge_texts(PDF_TEXTS_DIR / f"{sale_storage_id(sale)}.json", pdf_texts, analysis=sale.raw_payload.get("document_analysis"), documents=sale.documents, downloaded_documents=downloaded_documents, blocked_document_urls=stats.blocked_document_urls, permanent_document_failures=stats.permanent_document_failures))
    terminal_urls = set(stats.blocked_document_urls) | {
        item.get("url") for item in stats.permanent_document_failures if item.get("url")
    }
    # Une pièce jamais lue que robots.txt refuse n'a rien à révoquer : ni les faits des autres pièces ni leur analyse
    # ne tombent avec elle. Un refus seul n'écrit jamais de cache vide : il masquerait en base un texte plus ancien.
    robots_failures = robots_refusals_of(stats)
    never_read = robots_failures - _document_text_urls(sale.raw_payload)
    terminal_urls = {url for url in terminal_urls if document_url(url) not in never_read}
    if merged_pdf_texts or revoked_withdrawn_urls or {document_url(url) for url in terminal_urls} - robots_failures:
        write_pdf_text_cache(sale, merged_pdf_texts)
    elif robots_failures:
        (PDF_TEXTS_DIR / f"{sale_storage_id(sale)}.json").unlink(missing_ok=True)
    if merged_pdf_texts or terminal_urls or revoked_withdrawn_urls:
        if terminal_urls:
            _revoke_document_texts(sale, terminal_urls)
        before = sale.raw_text or ""
        enrich_sale_from_pdf_text(sale, merged_pdf_texts)
        if len(sale.raw_text or "") > len(before):
            stats.raw_text_enriched += 1
    store_document_analysis_status(
        sale,
        downloaded_documents,
        [*refused_texts, *pdf_texts],
        merged_pdf_texts=merged_pdf_texts,
        blocked_document_urls=stats.blocked_document_urls,
        permanent_document_failures=stats.permanent_document_failures,
        failed_document_diagnostics=failed_document_diagnostics,
        withdrawn_documents=stats.withdrawn_documents,
        robots_refused_urls=stats.robots_refused_urls,
        unrestored_readings=kept.unrestored,
    )
    stats.documents_no_longer_read = documents_no_longer_read(recorded_analysis, sale)
    stats.sales_with_fewer_documents_read = int(stats.documents_no_longer_read > 0)
    if sale.documents and manifest_is_complete(sale.raw_payload.get("document_analysis"), sale.documents):
        # Plus rien à relire avec ces règles, même sans texte (pièces toutes écartées ou vides) : sans version, la vente restait à relire à chaque vidage. Une vente sans pièce n'a rien lu : pas de version.
        sale.raw_payload["document_facts_version"] = DOCUMENT_FACTS_VERSION
    return stats


def _revoke_document_texts(sale: AuctionSale, terminal_urls: set[str]) -> None:
    """Révoque le texte des pièces ``terminal_urls`` (bloquées, durablement illisibles, source retirée).

    Revoke a terminal piece even when another PDF remains readable. Unbound projections may depend on the revoked
    text; rebuild them from the retained texts. Explicit proofs from other URLs survive.
    """
    sale.raw_text = clean_text((sale.raw_text or "").split("--- PDF TEXT ENRICHMENT ---", 1)[0])
    declared_urls = {item.get("url") for item in sale.documents if item.get("url")}
    if declared_urls and declared_urls.issubset(terminal_urls):
        _clear_pdf_fact_projections(sale)
    else:
        traces = sale.raw_payload.get("pdf_fact_provenance") or {}
        if not isinstance(traces, dict):
            traces = {}
        affected = {
            key for key, trace in traces.items()
            if isinstance(trace, dict)
            and (not trace.get("document_url") or trace.get("document_url") in terminal_urls)
        }
        if "surface_m2" in affected:
            affected.update({"app_surface_m2", "app_surface_kind"})
        _clear_pdf_fact_projections(sale, fields=affected)
        _clear_pdf_derived_source_description(sale, None)
    # Une trace que ``_clear_pdf_fact_projections`` garde (valeur corrigée depuis, ou valeur d'avant la pièce inconnue)
    # ne désigne plus la pièce révoquée : sinon ``_document_text_urls`` la retrouvait à chaque passe et la révocation
    # (analyse invalidée, faits et synthèse repayés) recommençait sans fin.
    kept = sale.raw_payload.get("pdf_fact_provenance")
    for trace in kept.values() if isinstance(kept, dict) else []:
        if isinstance(trace, dict) and clean_text(trace.get("document_url")) in terminal_urls:
            trace.pop("document_url")
    invalidate_analysis(sale.raw_payload, "document_access_changed")


def _document_text_urls(raw_payload: dict) -> set[str]:
    """URL des pièces dont le texte nourrit encore la vente : preuve du manifeste enregistré (``cache_proof``),
    contexte des faits du modèle (``llm_fact_context_manifest``), traces des faits tirés des pièces
    (``pdf_fact_provenance``).

    Une révocation enregistrée n'en laisse aucune, par construction, et rien n'est révoqué deux fois : le manifeste
    enregistré avec la vente n'a plus de preuve de la pièce, ``invalidate_analysis`` efface le contexte des faits, et
    ``_revoke_document_texts`` efface les traces de la pièce ou, pour celles qu'il garde, leur lien vers elle. Avant
    qu'elle soit enregistrée, au moins une reste : le contexte et les traces ne s'écrivent qu'avec la vente entière,
    et un point d'étape garde la preuve d'une pièce écartée pour retrait (``keep_unrecorded_revocation_proof``).
    """
    analysis = raw_payload.get("document_analysis")
    proof = analysis.get("cache_proof") if isinstance(analysis, dict) else None
    context = raw_payload.get("llm_fact_context_manifest")
    traces = raw_payload.get("pdf_fact_provenance")
    items = [
        *_dict_items(proof.get("documents") if isinstance(proof, dict) else None),
        *_dict_items(context.get("documents") if isinstance(context, dict) else None),
    ]
    urls = {document_url(item) for item in items}
    urls.update(
        clean_text(trace.get("document_url"))
        for trace in (traces.values() if isinstance(traces, dict) else [])
        if isinstance(trace, dict)
    )
    return {url for url in urls if url}


def _dict_items(value: object) -> list[dict]:
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def keep_unrecorded_revocation_proof(analysis: object, recorded_analysis: object) -> object:
    """Manifeste d'un point d'étape (``analysis``) qui garde, pour chaque pièce qu'il écarte pour retrait de sa source,
    la preuve du manifeste enregistré avant la passe (``recorded_analysis``).

    Un point d'étape n'enregistre que le manifeste, pas la révocation faite en mémoire (texte joint, faits, analyse).
    Il effaçait la preuve de la pièce : quand la vente n'en gardait pas d'autre trace (faits anciens sans contexte,
    texte joint seul), la passe suivante ne révoquait plus rien et la révocation n'était jamais enregistrée. Seule
    l'écriture de la vente entière, qui enregistre la révocation, efface désormais cette preuve. Rend ``analysis``
    tel quel s'il n'y a rien à garder, sinon une copie.
    """
    if not isinstance(analysis, dict):
        return analysis
    skipped = set(recorded_withdrawn_skips(analysis))
    recorded = recorded_analysis.get("cache_proof") if isinstance(recorded_analysis, dict) else None
    proof = analysis.get("cache_proof")
    if not skipped or not isinstance(recorded, dict) or not isinstance(proof, dict):
        return analysis
    documents = proof.get("documents") if isinstance(proof.get("documents"), list) else []
    skipped -= {document_url(item) for item in _dict_items(documents)}
    kept = [item for item in _dict_items(recorded.get("documents")) if document_url(item) in skipped]
    if not kept:
        return analysis
    return {**analysis, "cache_proof": {**proof, "documents": [*documents, *kept]}}


def _invalidate_replaced_document_facts(sale: AuctionSale, documents: list[dict]) -> None:
    previous = sale.raw_payload.get("document_analysis") or {}
    hashes = {profile.get("url"): profile.get("sha256") for profile in previous.get("profiles", [])}
    changed = any(hashes.get(doc.get("url")) and doc.get("sha256")
                  and hashes[doc.get("url")] != doc["sha256"] for doc in documents)
    # A failed download or a bounded pass does not prove that a source removed
    # a piece. Only the complete source manifest can establish that absence.
    current_urls = {doc.get("url") for doc in sale.documents if isinstance(doc, dict) and doc.get("url")}
    removed = sale.raw_payload.get("source_detail_status") == "complete" and bool(set(hashes) - current_urls)
    if not changed and not removed:
        return
    built_pdf = sale.surface_source == "pdf" or (sale.raw_payload.get("surface_extraction") or {}).get("source") == "pdf"
    land_pdf = (sale.raw_payload.get("land_surface_extraction") or {}).get("source") == "pdf"
    projection_state = _clear_pdf_fact_projections(sale)
    preserved_projection_fields = projection_state.get("preserved", set())
    invalidate_analysis(sale.raw_payload, "document_manifest_changed" if removed else "document_bytes_changed")
    sale.raw_payload["superseded_document_analysis"] = previous
    snapshot = sale.raw_payload.get(SOURCE_SNAPSHOT_KEY) or {}
    read_source = pdf_source_reader(sale, snapshot)  # la valeur que la collecte a écrite, ou vide (pdf_fact_scope)
    fields = []
    if built_pdf:
        fields += [
            field
            for field in (
                "surface_m2", "habitable_surface_m2", "carrez_surface_m2", "app_surface_m2",
                "app_surface_kind", "surface_scope", "surface_source", "surface_confidence", "surface_evidence",
            )
            if field not in preserved_projection_fields
        ]
    if land_pdf:
        if "land_surface_m2" not in preserved_projection_fields:
            fields += ["land_surface_m2"]
    if sale.raw_payload.get("starting_price_extraction"):
        if "starting_price_eur" not in preserved_projection_fields:
            fields += ["starting_price_eur"]
    if sale.raw_payload.get("pdf_sale_date_extraction"):
        if "sale_date" not in preserved_projection_fields:
            fields += ["sale_date"]
    if sale.raw_payload.get("pdf_visit_dates_extraction"):
        if "visit_dates" not in preserved_projection_fields:
            fields += ["visit_dates"]
    for key in fields:
        # Un champ que la page ne donnait pas (Vench, page restreinte) n'a pas de valeur de source connue : la
        # valeur laissée par ``_clear_pdf_fact_projections`` reste.
        if _pdf_restore_value_before_document(sale, key, snapshot, read_source):
            sale.raw_payload.pop(key, None)
    for key in (
        "surface_extraction",
        "surface_analysis",
        "land_surface_extraction",
        "starting_price_extraction",
        "pdf_sale_date_extraction",
        "pdf_energy_diagnostics",
        "pdf_energy_diagnostics_candidates",
        "pdf_surface_candidates",
        "pdf_land_surface_candidates",
        "pdf_rooms_candidates",
        "pdf_bedrooms_candidates",
        "pdf_occupancy_candidates",
        "pdf_multi_lot_guard",
        "pdf_visit_dates_extraction",
        "pdf_fact_provenance",
    ):
        sale.raw_payload.pop(key, None)
    if "raw_text" in snapshot:
        sale.raw_text = clean_text(snapshot.get("raw_text"))
    else:
        sale.raw_text = clean_text((sale.raw_text or "").split("--- PDF TEXT ENRICHMENT ---", 1)[0])


def download_documents(
    sale: AuctionSale,
    output_root: Path = DOCUMENTS_DIR,
    stats: PdfEnrichmentStats | None = None,
) -> list[dict[str, str]]:
    settings = load_settings()
    require_ep_documents(sale.documents, settings)
    sale_id = sale_storage_id(sale)
    sale_dir = output_root / sale_id
    sale_dir.mkdir(parents=True, exist_ok=True)

    headers = {
        "User-Agent": str(settings["user_agent"]),
        "Accept": "application/pdf,application/octet-stream;q=0.9,*/*;q=0.5",
        "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.6",
        "Referer": sale.source_url,
    }
    # Retrait inconnu (aucune lecture réussie récente de l'interrupteur) et une pièce sur l'hôte d'une source : la passe
    # s'arrête, avant toute requête et toute écriture ; on ne peut ni la lire, ni l'écarter, ni la révoquer.
    db_url = str(settings.get("supabase_db_url") or "")
    if any(withdrawal_state_unknown(item.get("url"), db_url) for item in sale.documents if isinstance(item, dict)):
        raise _withdrawal_state_error(db_url)
    downloaded: list[dict[str, str]] = []
    seen_urls: set[str] = set()
    for document in select_documents_for_extraction(sale.documents, sale=sale, revalidate_urls=stale_complete_document_urls(sale.raw_payload.get("document_analysis"), sale.documents)):
        ensure_pdf_deadline(operation="selecting document")
        url = document.get("url")
        document_type = canonical_document_type(
            document.get("document_type") or document.get("type"),
            label=document.get("label"),
            url=url,
        )
        if not url or document_type == "other" or url in seen_urls:
            continue
        seen_urls.add(url)
        if stats is not None:
            stats.attempted_document_urls.add(document_url(url))
        # Une pièce hébergée par une source retirée n'arrive pas ici : la sélection l'écarte (motif withdrawn_source).
        # Une redirection vers une telle source est refusée à la requête (``_refuse_withdrawn_document_host``).
        resume_at = suspended_host_until(url, str(settings.get("supabase_db_url") or ""))
        if resume_at is not None:
            # Site d'une source suspendue parce qu'il ne répond plus (src/source_suspension.py) : aucune requête ;
            # la tâche attend la reprise sans consommer d'essai.
            raise QueueJobDeferred(
                f"Document host suspended (source unreachable) until {resume_at.isoformat()}", retry_after=resume_at
            )
        try:
            robots_disallowed = _is_robots_disallowed_licitor_document(url)
        except DocumentSourceWithdrawn as exc:
            _record_withdrawn_document(stats, url, exc)
            continue
        if robots_disallowed:
            LOGGER.info("Skipping robots-disallowed Licitor document %s", url)
            if stats is not None:
                stats.blocked_document_urls.append(url)
            continue

        filename = document_filename(document)
        file_path = sale_dir / filename
        if (
            file_path.exists()
            and _document_file_format(
                file_path.read_bytes(),
                url=url,
                content_type=None,
            )
            is None
        ):
            LOGGER.info("Discarding unsupported document cache entry %s", file_path)
            file_path.unlink(missing_ok=True)
        metadata_path = file_path.with_suffix(file_path.suffix + ".http.json")
        try:
            metadata = json.loads(metadata_path.read_text())
        except (OSError, ValueError):
            metadata = {}
        if (
            metadata.get("failure_class") == "permanent"
            and timestamp_is_fresh(metadata.get("checked_at"))
        ):
            reason = str(metadata.get("failure_reason") or "permanent_document_failure")
            LOGGER.info("Skipping cached permanently unusable document %s: %s", url, reason)
            if stats is not None:
                stats.permanent_document_failures.append({"url": url, "reason": reason})
            continue
        request_headers = dict(headers)
        if file_path.exists():
            if metadata.get("etag"):
                request_headers["If-None-Match"] = metadata["etag"]
            if metadata.get("last_modified"):
                request_headers["If-Modified-Since"] = metadata["last_modified"]
        if not file_path.exists() or not timestamp_is_fresh(metadata.get("checked_at")):
            download_error: Exception | None = None
            permanent_failures: list[PermanentDocumentFailure] = []
            try:
                for candidate_url in _document_url_variants(url):
                    ensure_pdf_deadline(operation="starting document request")
                    try:
                        response = _download_document_response(
                            candidate_url,
                            headers=request_headers,
                            timeout_seconds=float(settings["request_timeout_seconds"]),
                        )
                        status_code = int(getattr(response, "status_code", 200))
                        if status_code == 304 and file_path.exists():
                            metadata["checked_at"] = datetime.now(UTC).isoformat()
                            metadata_path.write_text(json.dumps(metadata))
                            download_error = None
                            break
                        if status_code in {401, 403}:
                            raise PermanentDocumentFailure(
                                "access_denied",
                                f"document endpoint returned HTTP {status_code}",
                            )
                        if status_code in {404, 410}:
                            raise PermanentDocumentFailure(
                                "not_found",
                                f"document endpoint returned HTTP {status_code}",
                            )
                        response.raise_for_status()
                        response_headers = getattr(response, "headers", {})
                        content_type = response_headers.get("content-type", "")
                        content = _bounded_document_content(
                            response,
                            max_bytes=int(settings["pdf_max_download_mb"]) * 1024 * 1024,
                        )
                        file_format = _document_file_format(
                            content,
                            url=candidate_url,
                            content_type=content_type,
                        )
                        if file_format is None:
                            raise PermanentDocumentFailure(
                                "unsupported_response",
                                "response is not a supported document "
                                f"(content-type={content_type or 'unknown'})",
                            )
                    except (
                        PdfDeadlineExceeded,
                        EncheresPubliquesAccessNotAuthorized,
                        DocumentSourceWithdrawn,
                        *WITHDRAWAL_STATE_ERRORS,
                    ):
                        raise
                    except PermanentDocumentFailure as exc:
                        permanent_failures.append(exc)
                        download_error = exc
                        if exc.reason == ROBOTS_DISALLOWED:
                            # Interdite sous une écriture de son adresse, la pièce l'est : aucune autre n'est essayée.
                            break
                        continue
                    except Exception as exc:
                        download_error = exc
                        continue
                    if candidate_url != url:
                        LOGGER.info("PDF URL Unicode variant succeeded for %s", url)
                    if file_path.exists():
                        previous = file_path.read_bytes()
                        if previous != content:
                            invalidate_analysis(sale.raw_payload, "document_bytes_changed")
                            archive = sale_dir / "versions"
                            archive.mkdir(exist_ok=True)
                            (archive / (hashlib.sha256(previous).hexdigest() + file_path.suffix)).write_bytes(previous)
                    # One name per process: the manual drain and its preparation processes can download the same
                    # sale as a lane worker; each writes its own file, then replaces the target atomically.
                    temporary = file_path.with_suffix(f"{file_path.suffix}.{os.getpid()}.tmp")
                    temporary.write_bytes(content)
                    temporary.replace(file_path)
                    metadata = {
                        "checked_at": datetime.now(UTC).isoformat(),
                        "etag": response_headers.get("etag"),
                        "last_modified": response_headers.get("last-modified"),
                        "sha256": hashlib.sha256(content).hexdigest(),
                    }
                    metadata_path.write_text(json.dumps(metadata))
                    if stats:
                        stats.downloaded += 1
                    download_error = None
                    break
            except (PdfDeadlineExceeded, EncheresPubliquesAccessNotAuthorized, *WITHDRAWAL_STATE_ERRORS):
                raise
            except DocumentSourceWithdrawn as exc:
                _record_withdrawn_document(stats, url, exc)
                continue
            except Exception as exc:
                download_error = exc
            if download_error is not None:
                reasons = [failure.reason for failure in permanent_failures]
                if ROBOTS_DISALLOWED in reasons or (reasons and len(reasons) == len(_document_url_variants(url))):
                    reason = reasons[-1]
                    LOGGER.info("Skipping permanently unusable document %s: %s", url, reason)
                    metadata_path.write_text(
                        json.dumps(
                            {
                                "checked_at": datetime.now(UTC).isoformat(),
                                "failure_class": "permanent",
                                "failure_reason": reason,
                            }
                        )
                    )
                    if stats is not None:
                        stats.permanent_document_failures.append({"url": url, "reason": reason})
                else:
                    LOGGER.warning("PDF download failed for %s: %s", url, download_error)
                    if stats:
                        stats.errors += 1
                        if (network_failure := _network_failure(url, download_error)) is not None:
                            stats.network_failures.append(network_failure)
                continue
        ensure_pdf_deadline(operation="finalizing downloaded document")
        enriched_document = dict(document)
        file_format = (
            _document_file_format(
                file_path.read_bytes(),
                url=url,
                content_type=None,
            )
            or "unknown"
        )
        enriched_document["type"] = file_format
        enriched_document["file_format"] = file_format
        enriched_document["document_type"] = document_type
        enriched_document["file_path"] = str(file_path)
        enriched_document["sha256"] = hashlib.sha256(file_path.read_bytes()).hexdigest()
        enriched_document["http_checked_at"] = str(metadata.get("checked_at") or "")
        document["sha256"] = enriched_document["sha256"]
        downloaded.append(enriched_document)
    return downloaded


def _record_withdrawn_document(stats: PdfEnrichmentStats | None, url: str, error: DocumentSourceWithdrawn) -> None:
    LOGGER.info("Skipping document %s: a request led to the withdrawn source %s", url, error.source)
    if stats is not None:
        stats.withdrawn_documents.append({"url": url, "reason": WITHDRAWN_DOCUMENT_REASON, "source": error.source})


def _looks_like_pdf_bytes(content: bytes) -> bool:
    return b"%PDF-" in content[:1024]


def _bounded_document_content(response: object, *, max_bytes: int) -> bytes:
    headers = getattr(response, "headers", {}) or {}
    raw_length = headers.get("content-length") if hasattr(headers, "get") else None
    if raw_length:
        try:
            if int(raw_length) > max_bytes:
                raise PermanentDocumentFailure("document_too_large", f"document exceeds the {max_bytes}-byte download limit")
        except ValueError as exc:
            if "exceeds" in str(exc):
                raise
    content = bytes(getattr(response, "content", b""))
    if len(content) > max_bytes:
        raise PermanentDocumentFailure("document_too_large", f"document exceeds the {max_bytes}-byte download limit")
    return content


def _document_file_format(content: bytes, *, url: str, content_type: str | None) -> str | None:
    if _looks_like_pdf_bytes(content):
        return "pdf"
    suffix = Path(urlparse(url).path).suffix.lower()
    normalized_content_type = (content_type or "").split(";", 1)[0].strip().lower()
    if content.startswith(b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1") and (
        suffix == ".doc" or normalized_content_type == "application/msword"
    ):
        return "doc"
    if content.startswith(b"PK\x03\x04") and (
        suffix == ".docx"
        or normalized_content_type == "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    ):
        return "docx"
    return None


def _document_url_variants(url: str) -> list[str]:
    variants = [url]
    for form in ("NFC", "NFD"):
        normalized = _normalize_document_url(url, form=form)
        if normalized not in variants:
            variants.append(normalized)
    return variants


def _normalize_document_url(url: str, *, form: str) -> str:
    parsed = urlsplit(url)
    safe_segment_chars = ":@-._~!$&'()*+,;="
    normalized_segments = [
        quote(unicodedata.normalize(form, unquote(segment)), safe=safe_segment_chars)
        for segment in parsed.path.split("/")
    ]
    normalized_query = unicodedata.normalize(form, parsed.query)
    return urlunsplit(
        (
            parsed.scheme,
            parsed.netloc,
            "/".join(normalized_segments),
            normalized_query,
            parsed.fragment,
        )
    )


# Offline fallback mirroring licitor.com/robots.txt (checked 2026-10-11):
# ``Disallow: /data/pub/`` with ``Allow`` lines for the sale attachments. The
# live robots.txt is authoritative whenever it can be read, and it is enforced
# again on every request by ``DocumentPoliteness``.
LICITOR_ROBOTS_ALLOWED_PREFIXES = (
    "/data/pub/media/annonce/",
    "/data/pub/pic/",
    "/data/pub/jde.pdf",
)


def _is_robots_disallowed_licitor_document(url: str) -> bool:
    parsed = urlparse(url)
    if parsed.netloc.lower() not in {"www.licitor.com", "licitor.com"}:
        return False
    live_verdict = _DOCUMENT_POLITENESS.is_disallowed(url)
    if live_verdict is not None:
        return live_verdict
    path = parsed.path
    if not path.startswith("/data/pub/"):
        return False
    return not path.startswith(LICITOR_ROBOTS_ALLOWED_PREFIXES)


def _download_document_response(
    url: str,
    *,
    headers: dict[str, str],
    timeout_seconds: float,
) -> httpx.Response:
    ensure_pdf_deadline(operation="starting document redirect chain")
    current_url = url
    for redirect_count in range(MAX_DOCUMENT_REDIRECTS + 1):
        # Avant le tour de l'hôte (copie robots en base, attente) : un saut vers une source retirée n'y entre pas.
        _refuse_withdrawn_document_host(current_url)
        require_ep_url(current_url, load_settings())
        ensure_pdf_deadline(operation="following document redirect")
        try:
            # robots.txt, the per-host delay and the cross-process host turn apply to
            # every hop, including redirects to another origin.
            with _DOCUMENT_POLITENESS.turn(current_url):
                ensure_pdf_deadline(operation="starting document HTTP request")
                response = _send_pinned_document_request(
                    current_url,
                    headers=headers,
                    timeout_seconds=timeout_seconds,
                )
        except DocumentRobotsDisallowed as exc:
            raise PermanentDocumentFailure(ROBOTS_DISALLOWED, str(exc)) from exc
        except HostTurnWaitExceeded as exc:
            # Another process kept the host busy: coordination, not a failed download. The claim is released without
            # spending its attempt (src.queued_runner), 30 min later; a busy host is logged as such, not as the cutoff.
            if not exc.deadline_reached:
                raise PdfHostTurnBusy(exc.host, exc.waited) from exc
            raise PdfDeadlineExceeded(
                f"PDF worker deadline reached while waiting for the turn of {exc.host}; retry resumes",
                checkpointed_pages=0,
                total_pages=0,
                new_progress_pages=0,
            ) from exc
        status_code = int(getattr(response, "status_code", 200))
        if status_code not in DOCUMENT_REDIRECT_STATUS_CODES:
            return response
        if redirect_count >= MAX_DOCUMENT_REDIRECTS:
            raise ValueError(f"too many document redirects: {url}")
        location = response.headers.get("location")
        if not location:
            return response
        current_url = urljoin(current_url, location)
    raise ValueError(f"too many document redirects: {url}")


def _send_pinned_document_request(
    url: str,
    *,
    headers: dict[str, str],
    timeout_seconds: float,
) -> httpx.Response:
    requested_timeout = float(timeout_seconds)
    ensure_pdf_deadline(operation="starting document HTTP request")
    _refuse_withdrawn_document_host(url)
    require_ep_url(url, load_settings())
    target = _resolve_public_document_target(url)
    timeout_seconds, deadline_bounded = deadline_bounded_timeout(
        requested_timeout,
        operation="connecting to document host",
    )
    # Hosts that refuse the runner's network (Cessions Etat answers 403, even
    # to robots.txt) go through the same allowlisted relay as their collector.
    relay = configured_transport(url)
    transport = relay if relay is not None else _PinnedHTTPTransport(target)
    try:
        with httpx.Client(
            transport=transport,
            follow_redirects=False,
            timeout=timeout_seconds,
            trust_env=False,
        ) as client:
            with client.stream("GET", url if relay is not None else target.url, headers=headers) as response:
                content = _read_document_stream(response, int(load_settings()["pdf_max_download_mb"]) * 1024 * 1024)
                ensure_pdf_deadline(operation="reading document response")
                response_headers = dict(response.headers)
                response_headers.pop("content-encoding", None)
                response_headers["content-length"] = str(len(content))
                return httpx.Response(response.status_code, headers=response_headers, content=content, request=response.request)
    except httpx.TimeoutException as exc:
        if deadline_bounded:
            raise PdfDeadlineExceeded(
                "PDF worker deadline reached during document download; retry resumes",
                checkpointed_pages=0,
                total_pages=0,
                new_progress_pages=0,
            ) from exc
        raise


def _refuse_withdrawn_document_host(url: str) -> None:
    """Refuse une requête de pièce vers l'hôte d'une source retirée, ou d'une source dont le retrait est inconnu.

    Point de passage de toute requête de pièce : robots.txt, pièce, chaque saut de redirection (avant son tour
    d'hôte). Avant la résolution DNS, sur l'hôte tel que le client le résout (``source_withdrawal.source_of_url``) ;
    la sélection écarte déjà les pièces d'une source retirée, ce contrôle est le filet (redirection, retrait posé
    pendant la passe).
    """
    db_url = str(load_settings().get("supabase_db_url") or "")
    if withdrawal_state_unknown(url, db_url):
        raise _withdrawal_state_error(db_url)
    if (source := withdrawn_source_of_url(url, db_url)) is not None:
        raise DocumentSourceWithdrawn(source)


def _fetch_document_robots(robots_url: str) -> httpx.Response:
    return fetch_robots_document(robots_url, send=_send_pinned_document_request, settings=load_settings())


_DOCUMENT_POLITENESS = DocumentPoliteness(
    user_agent=lambda: str(load_settings()["user_agent"]),
    fetch_robots=_fetch_document_robots,
    sleep=pause_within_deadline,
)


def _read_document_stream(response: httpx.Response, max_bytes: int) -> bytes:
    parts = []
    size = 0
    chunks = iter(response.iter_bytes(chunk_size=64 * 1024))
    while True:
        # A healthy peer can keep a read stream alive indefinitely by sending
        # small chunks.  The transport's read timeout is therefore not enough
        # to enforce the worker cutoff; check the task-local deadline between
        # every chunk as well.
        ensure_pdf_deadline(operation="reading document chunk")
        try:
            chunk = next(chunks)
        except StopIteration:
            break
        ensure_pdf_deadline(operation="received document chunk")
        size += len(chunk)
        if size > max_bytes:
            raise PermanentDocumentFailure("document_too_large", f"document exceeds the {max_bytes}-byte download limit")
        parts.append(chunk)
    return b"".join(parts)


def extract_attached_document(
    file: str | Path,
    document: dict[str, str] | None = None,
) -> dict[str, object]:
    path = Path(file)
    file_format = str((document or {}).get("file_format") or path.suffix.lstrip(".")).lower()
    if file_format == "pdf":
        return extract_pdf_document(path, document=document)
    if file_format == "doc":
        return extract_legacy_word_document(path)
    if file_format == "docx":
        return extract_docx_document(path)
    raise ValueError(f"unsupported attached document format: {file_format or 'unknown'}")


def extract_pdf_document(file: str | Path, document: dict[str, str] | None = None) -> dict[str, object]:
    path = Path(file)
    ensure_pdf_deadline(operation="opening PDF document")
    settings = load_settings()
    max_bytes = int(settings["pdf_max_download_mb"]) * 1024 * 1024
    if path.stat().st_size > max_bytes:
        raise PermanentDocumentFailure("document_too_large", f"document exceeds the {max_bytes}-byte extraction limit")
    pages = extract_pdf_pages(path)
    page_text = clean_text("\n".join(str(page["text"]) for page in pages if page.get("text"))) or ""
    text = page_text
    extraction_method = "pymupdf_pages"
    docling_text = ""
    if str(settings["pdf_extractor"]) == "docling":
        ensure_pdf_deadline(operation="starting Docling extraction")
        timeout = adaptive_docling_timeout(path, document=document, settings=settings)
        ensure_pdf_deadline(operation="starting bounded Docling extraction")
        docling_text = extract_pdf_text_with_docling(path, timeout_seconds=timeout)
        if docling_text:
            extraction_method = "docling"
            if len(docling_text) >= len(page_text):
                text = docling_text
        else:
            LOGGER.warning("Docling returned no text for %s; falling back to PyMuPDF/Tesseract", path)
    if (
        settings["pdf_docling_enabled"]
        and str(settings["pdf_extractor"]) == "auto"
        and len(text) < int(settings["pdf_docling_threshold_chars"])
    ):
        ensure_pdf_deadline(operation="starting automatic Docling extraction")
        docling_text = extract_pdf_text_with_docling(path)
        if len(docling_text) > len(text):
            text = docling_text
            extraction_method = "docling_auto"

    ensure_pdf_deadline(operation="finalizing PDF document")
    sha256 = hashlib.sha256(path.read_bytes()).hexdigest()
    outcome = page_outcome_summary(pages, ocr_enabled=bool(settings["pdf_ocr_enabled"]))
    return {
        "cache_version": PDF_TEXT_CACHE_VERSION,
        "text": text,
        "pages": pages,
        "sha256": sha256,
        "page_count": len(pages),
        "text_chars": len(text),
        "page_text_chars": len(page_text),
        "ocr_pages": sum(1 for page in pages if str(page.get("method") or "").startswith("ocr_")),
        "empty_pages": sum(1 for page in pages if not clean_text(page.get("text"))),
        **outcome,
        "extraction_method": extraction_method,
    }


def extract_pdf_text_with_docling(file: str | Path, timeout_seconds: float | None = None) -> str:
    path = Path(file)
    remaining = ensure_pdf_deadline(operation="reading Docling cache")
    cached = _read_docling_cache(path)
    if cached is not None:
        return cached
    settings = load_settings()
    timeout = float(timeout_seconds if timeout_seconds is not None else settings["pdf_docling_timeout_seconds"] or 0)
    if remaining is not None:
        if timeout <= 0:
            timeout = remaining
        else:
            timeout = min(timeout, remaining)
    if timeout > 0:
        text = _extract_pdf_text_with_docling_subprocess(path, timeout)
        if text:
            _write_docling_cache(path, text)
        return text
    text = _extract_pdf_text_with_docling_direct(path)
    if text:
        _write_docling_cache(path, text)
    return text


def _extract_pdf_text_with_docling_direct(path: Path) -> str:
    try:
        _ensure_docling_available()
    except PdfDeadlineExceeded:
        raise
    except Exception as exc:
        LOGGER.warning("Docling is unavailable: %s", exc)
        return ""
    try:
        settings = load_settings()
        profile = profile_pdf_for_docling(path)
        do_ocr = _should_docling_ocr(path, settings, profile=profile)
        chunk_pages = _docling_chunk_pages(settings, do_ocr)
        if profile["page_count"] > chunk_pages:
            text = _extract_docling_pdf_in_chunks(path, do_ocr, profile, settings)
        else:
            converter = _build_docling_converter(do_ocr, settings)
            text = _convert_docling_pdf(converter, path)
    except PdfDeadlineExceeded:
        raise
    except Exception as exc:
        LOGGER.warning("Docling extraction failed for %s: %s", path, exc)
        return ""
    return text


def _ensure_docling_available() -> None:
    for module_name in (
        "docling.datamodel.base_models",
        "docling.datamodel.pipeline_options",
        "docling.document_converter",
    ):
        importlib.import_module(module_name)


def _build_docling_converter(do_ocr: bool, settings: dict[str, object]) -> object:
    from docling.datamodel.base_models import InputFormat
    from docling.datamodel.pipeline_options import PdfPipelineOptions
    from docling.document_converter import DocumentConverter, PdfFormatOption

    pipeline_options = PdfPipelineOptions(
        do_ocr=do_ocr,
        do_table_structure=False,
        document_timeout=float(settings["pdf_docling_timeout_seconds"] or 0) or None,
        force_backend_text=True,
        generate_page_images=False,
        generate_picture_images=False,
    )
    return DocumentConverter(format_options={InputFormat.PDF: PdfFormatOption(pipeline_options=pipeline_options)})


def _convert_docling_pdf(converter: object, path: Path) -> str:
    result = converter.convert(str(path), raises_on_error=False)
    if not result.input.valid:
        LOGGER.warning("Docling rejected invalid PDF backend input for %s", path)
        return ""
    return clean_text(result.document.export_to_markdown()) or ""


def _extract_docling_pdf_in_chunks(
    path: Path,
    do_ocr: bool,
    profile: dict[str, float | int],
    settings: dict[str, object],
) -> str:
    chunk_pages = _docling_chunk_pages(settings, do_ocr)
    parts: list[str] = []
    converter = _build_docling_converter(do_ocr, settings)
    with tempfile.TemporaryDirectory(prefix="auction-docling-") as tmp_dir:
        tmp_root = Path(tmp_dir)
        for start in range(1, int(profile["page_count"]) + 1, chunk_pages):
            end = min(start + chunk_pages - 1, int(profile["page_count"]))
            chunk_path = _write_pdf_page_chunk(path, tmp_root, start, end)
            text = _convert_docling_pdf(converter, chunk_path)
            if text:
                parts.append(f"--- pages {start}-{end} ---\n{text}")
    return clean_text("\n\n".join(parts)) or ""


def _write_pdf_page_chunk(path: Path, output_dir: Path, start_page: int, end_page: int) -> Path:
    output_path = output_dir / f"{path.stem}-{start_page}-{end_page}.pdf"
    with fitz.open(path) as source, fitz.open() as chunk:
        chunk.insert_pdf(source, from_page=start_page - 1, to_page=end_page - 1)
        chunk.save(output_path, garbage=4, deflate=True, clean=True)
    return output_path


def _docling_chunk_pages(settings: dict[str, object], do_ocr: bool) -> int:
    key = "pdf_docling_ocr_chunk_pages" if do_ocr else "pdf_docling_chunk_pages"
    return max(1, int(settings[key]))


def _extract_pdf_text_with_docling_subprocess(path: Path, timeout: float) -> str:
    ensure_pdf_deadline(operation="preparing Docling subprocess")
    DOCLING_TEXTS_DIR.mkdir(parents=True, exist_ok=True)
    output_path = _docling_cache_path(path).with_suffix(".tmp.txt")
    command = [sys.executable, "-m", "src.pdf_enrichment", "--docling-extract", str(path), str(output_path)]
    timeout, deadline_bounded = deadline_bounded_timeout(
        timeout,
        operation="starting Docling subprocess",
    )
    try:
        result = subprocess.run(
            command,
            cwd=Path(__file__).resolve().parents[1],
            capture_output=True,
            text=True,
            timeout=timeout,
            check=False,
            # Docling ouvre une pièce reçue d'un tiers : environnement en liste blanche, sans aucune clé.
            env=document_tool_environment(),
        )
    except subprocess.TimeoutExpired as exc:
        if deadline_bounded:
            raise PdfDeadlineExceeded(
                "PDF worker deadline reached during Docling extraction; retry resumes",
                checkpointed_pages=0,
                total_pages=0,
                new_progress_pages=0,
            ) from exc
        ensure_pdf_deadline(operation="checking deadline after Docling timeout")
        LOGGER.warning("Docling extraction timed out after %.0fs for %s", timeout, path)
        return ""
    ensure_pdf_deadline(operation="finishing Docling extraction")
    if result.returncode != 0:
        stderr = clean_text(result.stderr)[-1000:] if result.stderr else ""
        LOGGER.warning("Docling extraction subprocess failed for %s: %s", path, stderr)
        return ""
    if not output_path.exists():
        return ""
    text = clean_text(output_path.read_text(encoding="utf-8")) or ""
    output_path.unlink(missing_ok=True)
    return text


def extract_pdf_pages(file: str | Path) -> list[dict[str, object]]:
    pages: list[dict[str, object]] = []
    ensure_pdf_deadline(operation="opening PDF pages")
    settings = load_settings()
    max_pages = int(settings["pdf_max_extract_pages"])
    hard_limit = int(settings.get("pdf_max_total_pages", 300))
    opened = open_pdf_or_fail(file)
    with pdf_document_ocr_budget_scope(_pdf_ocr_document_budget_seconds(settings)), opened as document:
        ensure_pdf_is_readable(document, hard_limit=hard_limit)
        # Long text PDFs are inexpensive. Only OCR consumes the per-pass budget.
        cache_key = hashlib.sha256(Path(file).read_bytes() + str((settings["pdf_ocr_enabled"], settings["pdf_ocr_language"], PDF_TEXT_CACHE_VERSION)).encode()).hexdigest()
        cache_dir = PDF_DOCUMENT_TEXTS_DIR / "pages" / cache_key
        ocr_attempts = 0
        new_progress_pages = 0
        for index, page in enumerate(document, start=1):
            ensure_pdf_deadline(
                operation=f"starting PDF page {index}",
                checkpointed_pages=index - 1,
                total_pages=document.page_count,
                new_progress_pages=new_progress_pages,
            )
            cache_path = cache_dir / f"{index}.json"
            if cache_path.exists():
                try:
                    cached = json.loads(cache_path.read_text(encoding="utf-8"))
                    if (
                        cached.get("page") == index
                        and isinstance(cached.get("text"), str)
                        and not page_requires_retry(cached, ocr_enabled=bool(settings["pdf_ocr_enabled"]))
                    ):
                        pages.append(cached)
                        continue
                except (OSError, ValueError, AttributeError):
                    pass
            raw_text = page.get_text("text") or ""
            if is_objectively_blank_page(page, raw_text):
                pages.append(
                    {
                        "page": index,
                        "text": "",
                        "chars": 0,
                        "raw_text_chars": 0,
                        "method": "blank_page",
                        "confidence": 1.0,
                        "status": "blank_excluded",
                        "retryable": False,
                    }
                )
                cache_dir.mkdir(parents=True, exist_ok=True)
                temporary = cache_path.with_suffix(f".{time.monotonic_ns()}.tmp")
                temporary.write_text(json.dumps(pages[-1], ensure_ascii=False), encoding="utf-8")
                temporary.replace(cache_path)
                new_progress_pages += 1
                continue
            method = "pymupdf_text"
            confidence = page_text_confidence(raw_text, method=method)
            text = raw_text
            status = "extracted" if clean_text(raw_text) else "failed"
            failure_reason = "empty_page_not_proven_blank" if not clean_text(raw_text) else None
            needs_ocr = _should_try_ocr(raw_text, page=page)
            ocr_result: dict[str, object] | None = None
            if needs_ocr:
                ensure_pdf_deadline(
                    operation=f"checking OCR budget for page {index}",
                    checkpointed_pages=index - 1,
                    total_pages=document.page_count,
                    new_progress_pages=new_progress_pages,
                )
                _ensure_pdf_document_ocr_budget(
                    operation=f"checking OCR budget for page {index}",
                    checkpointed_pages=index - 1,
                    total_pages=document.page_count,
                    new_progress_pages=new_progress_pages,
                )
                if ocr_attempts >= max_pages:
                    raise PdfExtractionDeferred(
                        f"OCR pass budget reached; {index - 1}/{document.page_count} pages checkpointed; retry resumes",
                        checkpointed_pages=index - 1,
                        total_pages=document.page_count,
                        new_progress_pages=new_progress_pages,
                    )
                ocr_attempts += 1
                result = ocr_result = _extract_page_text_with_ocr_result(
                    page,
                    fallback=raw_text,
                    checkpointed_pages=index - 1,
                    total_pages=document.page_count,
                    new_progress_pages=new_progress_pages,
                )
                text = str(result["text"])
                method = str(result["method"])
                confidence = float(result["confidence"])
                ocr_failure_reason = str(result["failure_reason"]) if result.get("failure_reason") else None
            cleaned = clean_text(text) or ""
            visual_profile: dict[str, object] = {}
            original_status: str | None = None
            original_failure_reason: str | None = None
            if method == "fallback_text":
                status = "failed"
                failure_reason = "ocr_failed"
            elif method == OCR_NO_TEXT_METHOD and not cleaned:
                status, failure_reason = "visual_blank_excluded", "image_without_text_after_ocr"
            elif method == OCR_NO_TEXT_UNVERIFIED_METHOD and not cleaned:
                # Page qui porte de l'encre, sans texte aux deux premières lectures, et dont la troisième (texte
                # épars) n'a pas pu se faire : pas prouvée sans texte, elle reste à reprendre.
                status, failure_reason = "failed", ocr_failure_reason or "ocr_no_text_unverified"
            elif method == OCR_PICTURE_NO_TEXT_METHOD and not cleaned:
                # Trois lectures (droite, pivotée, texte épars) sans un mot sûr : photographies ou plan. Une nouvelle
                # tentative donnerait le même résultat ; la page est réglée, l'original reste dans le PDF source.
                status, failure_reason = PICTURE_PAGE_STATUS, "picture_without_text_after_ocr"
            elif cleaned:
                status = "extracted"
                failure_reason = None
            else:
                status = "failed"
                failure_reason = failure_reason or "empty_page_not_proven_blank"
            if status == "failed" and not cleaned and method == "fallback_text":
                visual_profile = visual_page_profile(page)
                if visual_profile.get("quasi_empty") is True:
                    original_status = status
                    original_failure_reason = failure_reason
                    status = "visual_blank_excluded"
                    failure_reason = (
                        "decorative_edge_after_ocr"
                        if visual_profile.get("decorative_edge_only") is True
                        else "visual_blank_after_ocr"
                    )
            page_record: dict[str, object] = {
                "page": index,
                "text": cleaned,
                "chars": len(cleaned),
                "raw_text_chars": len(clean_text(raw_text) or ""),
                "method": method,
                "confidence": confidence,
                "status": status,
                "retryable": status == "failed",
                **({"failure_reason": failure_reason} if failure_reason else {}),
                **({"ocr_no_text_unverified": True} if method == OCR_NO_TEXT_UNVERIFIED_METHOD else {}),
            }
            if ocr_result is not None and "sparse_confident_words" in ocr_result:
                page_record["sparse_confident_words"] = ocr_result["sparse_confident_words"]
            if status == PICTURE_PAGE_STATUS:
                page_record["source_page_preserved"] = True
            if visual_profile:
                page_record["visual_analysis"] = visual_profile
            if status == "visual_blank_excluded":
                # Keep the original failed OCR outcome alongside the explicit
                # exclusion. The PDF and its page number/hash remain the
                # source evidence; no rendered image replaces the original.
                page_record.update(
                    {
                        "visual_blank": True,
                        "source_page_preserved": True,
                        "original_status": original_status,
                        "original_failure_reason": original_failure_reason,
                        "original_method": method,
                    }
                )
            pages.append(page_record)
            cache_dir.mkdir(parents=True, exist_ok=True)
            temporary = cache_path.with_suffix(f".{time.monotonic_ns()}.tmp")
            temporary.write_text(json.dumps(pages[-1], ensure_ascii=False), encoding="utf-8")
            temporary.replace(cache_path)
            if status in {"extracted", "visual_blank_excluded", PICTURE_PAGE_STATUS}:
                new_progress_pages += 1
            ensure_pdf_deadline(
                operation=f"checkpointing PDF page {index}",
                checkpointed_pages=index,
                total_pages=document.page_count,
                new_progress_pages=new_progress_pages,
            )
            if needs_ocr and index < document.page_count:
                # After the last page there is nothing left to bound: yielding there would only cost
                # another pass to assemble a document whose every page is already checkpointed.
                _ensure_pdf_document_ocr_budget(
                    operation=f"checkpointing OCR page {index}",
                    checkpointed_pages=index,
                    total_pages=document.page_count,
                    new_progress_pages=new_progress_pages,
                )
    ensure_pdf_deadline(
        operation="finishing PDF pages",
        checkpointed_pages=len(pages),
        total_pages=len(pages),
        new_progress_pages=new_progress_pages,
    )
    return pages


def _should_try_ocr(text: str, *, page: fitz.Page | None = None) -> bool:
    settings = load_settings()
    if not settings["pdf_ocr_enabled"]:
        return False
    if len(clean_text(text) or "") < 80:
        return True
    # Mixed PDFs often have a native header/footer over a scanned page. The
    # text-length gate alone would mark those pages complete and hide the
    # image-only body from fact extraction.
    return page is not None and page_has_substantial_image(page)


def _extract_page_text_with_ocr_result(
    page: fitz.Page,
    fallback: str,
    *,
    checkpointed_pages: int = 0,
    total_pages: int = 0,
    new_progress_pages: int = 0,
) -> dict[str, object]:
    return _extract_page_text_with_ocr_result_impl(
        page,
        fallback,
        settings=load_settings(),
        checkpointed_pages=checkpointed_pages,
        total_pages=total_pages,
        new_progress_pages=new_progress_pages,
    )


def _docling_cache_path(file: Path) -> Path:
    try:
        digest = hashlib.sha256(file.read_bytes()).hexdigest()[:16]
    except OSError:
        digest = hashlib.sha256(str(file.resolve()).encode("utf-8")).hexdigest()[:16]
    return DOCLING_TEXTS_DIR / f"{digest}.txt"


def _read_docling_cache(file: Path) -> str | None:
    path = _docling_cache_path(file)
    if not path.exists():
        return None
    return path.read_text(encoding="utf-8")


def _write_docling_cache(file: Path, text: str) -> Path:
    DOCLING_TEXTS_DIR.mkdir(parents=True, exist_ok=True)
    path = _docling_cache_path(file)
    path.write_text(text, encoding="utf-8")
    return path


def _should_docling_ocr(
    path: Path,
    settings: dict[str, object],
    profile: dict[str, float | int] | None = None,
) -> bool:
    mode = str(settings.get("pdf_docling_ocr_mode") or "auto").lower()
    if mode in {"0", "false", "no", "off", "never"}:
        return False
    if mode in {"1", "true", "yes", "on", "always"}:
        return True
    profile = profile or profile_pdf_for_docling(path)
    if profile["page_count"] > int(settings["pdf_docling_ocr_max_pages"]):
        LOGGER.info(
            "Skipping Docling OCR for %s: %s pages exceeds limit",
            path,
            profile["page_count"],
        )
        return False
    if profile["size_mb"] > float(settings["pdf_docling_ocr_max_size_mb"]):
        LOGGER.info(
            "Skipping Docling OCR for %s: %.1f MB exceeds limit",
            path,
            profile["size_mb"],
        )
        return False
    return profile["first_pages_text_chars"] < int(settings["pdf_docling_threshold_chars"])


def _run_docling_extract_cli(argv: list[str]) -> int:
    if len(argv) != 4 or argv[1] != "--docling-extract":
        return 2
    input_path = Path(argv[2])
    output_path = Path(argv[3])
    text = _extract_pdf_text_with_docling_direct(input_path)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(text, encoding="utf-8")
    return 0 if text else 1


if __name__ == "__main__":
    raise SystemExit(_run_docling_extract_cli(sys.argv))

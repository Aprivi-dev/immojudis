"""Textes déjà lus qu'une passe pdf garde sans redemander la pièce (refus de robots.txt, plafond de pièces par passe)."""

from __future__ import annotations

import logging
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING

import httpx

from src.models import AuctionSale
from src.pdf_pass_outcomes import DOCUMENT_NETWORK_RETRY_DELAY, SpacedPdfFailure
from src.pdf_progress import document_url, modern_progress_entries, payload_text_sha256, read_modern_cache
from src.robots_refusals import ROBOTS_DISALLOWED, is_recorded_text, recorded_readings, refused_documents_by_url

if TYPE_CHECKING:
    from src.pdf_enrichment import PdfEnrichmentStats

LOGGER = logging.getLogger(__name__)


class RecordedTextUnavailable(SpacedPdfFailure):
    """Le texte enregistré d'une pièce que robots.txt interdit désormais n'a pas pu être repris : la passe s'arrête sans
    rien écrire. La poursuivre effacerait un texte que le site ne permet plus de relire."""

    nothing_to_record = True

    def __init__(self, cause: str) -> None:
        retry_at = datetime.now(UTC) + DOCUMENT_NETWORK_RETRY_DELAY
        super().__init__(
            f"PDF pass stopped: recorded text of a document now disallowed by robots.txt not restored ({cause}); "
            f"nothing written, next try not before {retry_at.isoformat()}",
            retry_not_before=retry_at,
        )


def recorded_texts_to_keep(
    sale: AuctionSale,
    stats: PdfEnrichmentStats,
    downloaded: list[dict[str, str]],
    withdrawn_urls: set[str],
    *,
    cache_path: Path,
) -> list[dict[str, object]]:
    """Textes déjà lus que la passe garde sans les redemander, repris du cache local, sinon de la base.

    * Pièces que robots.txt vient de refuser et dont une lecture est enregistrée : leur refus n'est plus un échec.
    * Pièces déjà refusées, tant que la passe n'a rien établi d'autre sur elles (fichier obtenu, lien mort).
    * Pièces lues au-delà du plafond d'une passe qui en a demandé d'autres : un worker sans cache local en perdait la
      preuve, et la passe suivante ne savait plus, en cas de refus, qu'elles avaient été lues.
    """
    refused = {document_url(url) for url in stats.blocked_document_urls}
    refused |= {
        document_url(item) for item in stats.permanent_document_failures if item.get("reason") == ROBOTS_DISALLOWED
    }
    stats.robots_refused_urls = refused
    analysis = sale.raw_payload.get("document_analysis")
    settled = {document_url(item) for item in [*downloaded, *stats.permanent_document_failures]}
    refusals = refused | (set(refused_documents_by_url(analysis)) - settled)
    beyond_limit = (
        set(modern_progress_entries(analysis, sale.documents)) - stats.attempted_document_urls
        if stats.attempted_document_urls
        else set()
    )
    readings = {
        url: item
        for url, item in recorded_readings(sale.raw_payload, sale.documents).items()
        if url not in withdrawn_urls and url in refusals | beyond_limit
    }
    if not readings:
        return []
    texts = {
        url: payload
        for payload in read_modern_cache(cache_path)
        if (url := document_url(payload)) in readings
        and is_recorded_text(payload, readings[url], text_sha256=payload_text_sha256(payload))
    }
    if missing := {url: item for url, item in readings.items() if url not in texts}:
        # Import local : le stockage importe la lecture des pièces.
        from src.storage.supabase_client import recorded_document_texts

        try:
            texts.update(recorded_document_texts(sale, missing))
        except (RuntimeError, TypeError, ValueError, httpx.HTTPError) as exc:
            if refusals & set(missing):
                raise RecordedTextUnavailable(type(exc).__name__) from exc
            LOGGER.warning("Recorded texts beyond the document limit not restored: %s", type(exc).__name__)
    if refusals & (set(readings) - set(texts)):
        raise RecordedTextUnavailable("text not found")
    kept_refusals = refused & set(texts)
    stats.blocked_document_urls = [
        url for url in stats.blocked_document_urls if document_url(url) not in kept_refusals
    ]
    stats.permanent_document_failures = [
        item for item in stats.permanent_document_failures if document_url(item) not in kept_refusals
    ]
    checked_at = datetime.now(UTC).isoformat()
    return [
        {**payload, "http_checked_at": checked_at if url in refused else readings[url].get("http_checked_at")}
        for url, payload in texts.items()
    ]

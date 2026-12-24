"""Textes déjà lus qu'une passe pdf garde sans redemander la pièce (robots.txt, réseau, plafond de pièces)."""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING

import httpx

from src.models import AuctionSale
from src.pdf_pass_outcomes import DOCUMENT_NETWORK_RETRY_DELAY, SpacedPdfFailure
from src.pdf_progress import document_url, payload_text_sha256, read_modern_cache
from src.robots_refusals import ROBOTS_DISALLOWED, is_recorded_text, recorded_readings, refused_documents_by_url

if TYPE_CHECKING:
    from src.pdf_enrichment import PdfEnrichmentStats

RECORDED_TEXT_UNREADABLE = "PDF pass stopped: recorded document texts unreadable in the database"


class RecordedTextUnavailable(SpacedPdfFailure):
    """La base n'a pas répondu à la reprise d'un texte déjà lu : la passe s'arrête sans rien écrire. La poursuivre
    perdrait la preuve d'un texte que le site ne permet peut-être plus de relire."""

    nothing_to_record = True

    def __init__(self, cause: str) -> None:
        retry_at = datetime.now(UTC) + DOCUMENT_NETWORK_RETRY_DELAY
        super().__init__(
            f"{RECORDED_TEXT_UNREADABLE} ({cause}); "
            f"nothing written, next try not before {retry_at.isoformat()}",
            retry_not_before=retry_at,
        )


@dataclass(frozen=True)
class KeptTexts:
    """``payloads`` : textes gardés, par URL. ``lost`` : preuve des pièces refusées dont le texte n'existe plus.
    ``unrestored`` : preuve des pièces pas encore demandées dont la base illisible n'a pas rendu le texte."""

    payloads: dict[str, dict[str, object]] = field(default_factory=dict)
    lost: dict[str, dict[str, object]] = field(default_factory=dict)
    unrestored: dict[str, dict[str, object]] = field(default_factory=dict)


def robots_refusals_of(stats: PdfEnrichmentStats) -> set[str]:
    """Pièces que robots.txt a refusées pendant la passe."""
    refused = {document_url(url) for url in stats.blocked_document_urls}
    return refused | {
        document_url(item) for item in stats.permanent_document_failures if item.get("reason") == ROBOTS_DISALLOWED
    }


def refusal_check_dates(stats: PdfEnrichmentStats) -> dict[str, str]:
    """Date du contrôle de robots.txt, pour les refus qui la portent (refus déjà enregistré, repris sans requête)."""
    dates = {document_url(item): item.get("http_checked_at") for item in stats.permanent_document_failures}
    return {url: checked_at for url, checked_at in dates.items() if checked_at}


def recorded_texts_to_keep(
    sale: AuctionSale,
    *,
    refused: set[str],
    attempted: set[str],
    settled: set[str],
    cache_path: Path,
    refused_at: dict[str, str],
) -> KeptTexts:
    """Textes déjà lus que la passe garde, repris du cache local, sinon de la base.

    ``refused`` : pièces que robots.txt vient de refuser ; ``attempted`` : pièces demandées ; ``settled`` : pièces dont
    la passe a établi le sort (fichier obtenu, lien mort, source retirée) ; ``refused_at`` : date du contrôle d'un
    refus, maintenant par défaut. Sont gardées :

    * les pièces refusées, à cette passe ou avant ;
    * si la passe a demandé des pièces, celles dont elle n'a rien établi (erreur réseau, plafond de pièces) : un worker
      sans cache local en perdait la preuve, et la passe suivante, en cas de refus, ne savait plus qu'elles avaient
      été lues.

    Une base illisible arrête la passe s'il manque le texte d'une pièce refusée ou demandée sans réponse. Une pièce pas
    encore demandée reste à lire à la passe suivante ; seule sa preuve est gardée, au cas où elle serait alors refusée.
    """
    refusals = refused | (set(refused_documents_by_url(sale.raw_payload.get("document_analysis"))) - settled)
    readings = {
        url: item
        for url, item in recorded_readings(sale.raw_payload, sale.documents).items()
        if url not in settled and (url in refusals or attempted)
    }
    if not readings:
        return KeptTexts()
    texts = {
        url: payload
        for payload in read_modern_cache(cache_path)
        if (url := document_url(payload)) in readings
        and is_recorded_text(payload, readings[url], text_sha256=payload_text_sha256(payload))
    }
    unrestored: dict[str, dict[str, object]] = {}
    if missing := {url: item for url, item in readings.items() if url not in texts}:
        # Import local : le stockage importe la lecture des pièces.
        from src.storage.supabase_client import recorded_document_texts

        try:
            texts.update(recorded_document_texts(sale, missing))
        except (RuntimeError, TypeError, ValueError, httpx.HTTPError) as exc:
            if set(missing) & (refusals | attempted):
                raise RecordedTextUnavailable(type(exc).__name__) from exc
            unrestored = missing
    now = datetime.now(UTC).isoformat()
    checked_at = {url: refused_at.get(url, now) for url in refused}
    return KeptTexts(
        payloads={
            url: {**payload, "http_checked_at": checked_at.get(url) or readings[url].get("http_checked_at")}
            for url, payload in texts.items()
        },
        lost={url: item for url, item in readings.items() if url in refusals and url not in texts},
        unrestored=unrestored,
    )


def settle_robots_refusals(stats: PdfEnrichmentStats, refused: set[str], kept: KeptTexts) -> None:
    """Classe les refus de la passe : une pièce dont le texte est gardé n'est plus un échec ; une pièce refusée avant
    la passe et dont le texte n'existe plus en devient un, avec la date de son dernier contrôle."""
    stats.robots_refused_urls = refused | set(kept.lost)
    stats.blocked_document_urls = [
        url for url in stats.blocked_document_urls if document_url(url) not in kept.payloads
    ]
    stats.permanent_document_failures = [
        item for item in stats.permanent_document_failures if document_url(item) not in kept.payloads
    ] + [
        {"url": url, "reason": ROBOTS_DISALLOWED, "http_checked_at": str(proof.get("http_checked_at") or "")}
        for url, proof in kept.lost.items()
        if url not in refused
    ]

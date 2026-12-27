"""Textes des pièces pour les lignes qui en sont tirées (risques, signaux d'urbanisme), avec ou sans fichier local.

Le fichier local des textes n'est qu'un cache : un processus qui ne l'a pas (collecte, file d'enrichissement sur un
autre exécuteur) doit écrire les mêmes lignes. Pièce par pièce :

1. le texte local, s'il est la lecture que le manifeste prouve ;
2. sinon le texte enregistré en base, sous la même preuve (empreintes du fichier et du texte). L'âge du dernier
   contrôle de l'adresse ne compte pas : il dit si le site sert encore ce fichier, pas si ce texte est le sien ;
3. sinon les lignes déjà écrites restent (``urls_keeping_rows``), sauf si la pièce a changé.

Une pièce a changé quand elle n'est plus jointe à la vente, quand le manifeste courant l'écarte ou la dit vide, ou
quand son fichier connu (manifeste courant, ou ligne ``auction_documents`` que cette écriture va poser) n'a pas
l'empreinte enregistrée dans ``auction_documents``. Une empreinte enregistrée absente ne prouve pas que les lignes déjà
écrites viennent de ce fichier : la pièce est écartée aussi. Sans fichier connu, rien ne dit qu'elle a changé.
"""

from __future__ import annotations

from collections.abc import Iterable
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any

from src.models import AuctionSale
from src.normalize import clean_text
from src.pdf_progress import document_url, payload_text_sha256
from src.robots_refusals import is_recorded_text, recorded_readings
from src.storage.pdf_document_evidence import current_document_sha

_REVOKED_URL_KEYS = ("blocked_document_urls", "skipped_document_urls", "terminal_document_urls")
_OCCURRENCE_COLUMNS = (
    "source_url", "risk_type", "risk_label", "severity", "document_url", "document_label", "document_type",
    "page_number", "excerpt", "confidence", "detector", "detector_version", "matched_terms", "is_negated",
    "score_impact",
)
_SIGNAL_COLUMNS = (
    "source_url", "signal_key", "signal_kind", "label", "status", "priority", "source_name", "source_kind",
    "document_url", "document_label", "document_type", "page_number", "excerpt", "action", "confidence", "detector",
    "detector_version", "raw_payload",
)


@dataclass
class DocumentRowSources:
    """Ce dont se tirent les lignes d'une vente : ``texts`` à lire, et lignes déjà écrites des pièces sans texte."""

    texts: list[dict[str, Any]]
    kept_occurrences: list[dict[str, Any]] = field(default_factory=list)
    kept_signals: list[dict[str, Any]] = field(default_factory=list)


def readings_without_local_text(sale: AuctionSale, local: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Preuve des pièces lues dont le texte local manque, ou n'est pas la lecture prouvée."""
    held = {document_url(payload): payload for payload in local}
    return {
        url: proof
        for url, proof in recorded_readings(sale.raw_payload, sale.documents).items()
        if url not in held or not is_recorded_text(held[url], proof, text_sha256=payload_text_sha256(held[url]))
    }


def with_recorded_texts(
    local: list[dict[str, Any]], recorded: dict[str, dict[str, Any]], recorded_order: Iterable[str]
) -> list[dict[str, Any]]:
    """Textes locaux, remplacés par la lecture prouvée quand ils ne la portent pas, puis les pièces qu'il leur manque,
    dans l'ordre où elles ont été lues : il compte dans le choix des lignes."""
    texts = [recorded.get(document_url(payload), payload) for payload in local]
    held = {document_url(payload) for payload in texts}
    order = {url: position for position, url in enumerate(recorded_order)}
    missing = sorted((url for url in recorded if url not in held), key=lambda url: order.get(url, len(order)))
    return [*texts, *(recorded[url] for url in missing)]


def urls_keeping_rows(sale: AuctionSale, texts: list[dict[str, Any]]) -> set[str]:
    """Pièces sans aucun texte disponible dont les lignes déjà écrites peuvent rester."""
    analysis = sale.raw_payload.get("document_analysis")
    analysis = analysis if isinstance(analysis, dict) else {}
    revoked = {document_url(url) for key in _REVOKED_URL_KEYS for url in _items(analysis.get(key))}
    # Refusée par robots.txt ou non, une pièce lue dont le manifeste garde la preuve n'est pas révoquée.
    revoked -= set(recorded_readings(sale.raw_payload, sale.documents))
    read = {document_url(payload) for payload in (*texts, *_items(analysis.get("profiles"))) if _is_read(payload)}
    return {document_url(document) for document in sale.documents} - {""} - revoked - read


def _is_read(payload: object) -> bool:
    """La pièce a un texte sous la main, ou elle a été lue en entier et elle est vide."""
    if not isinstance(payload, dict):
        return False
    return bool(clean_text(payload.get("text"))) or (
        payload.get("complete") is True and clean_text(payload.get("extraction_status")) == "empty"
    )


def _items(value: object) -> list[Any]:
    return value if isinstance(value, list) else []


def add_kept_rows(
    connection: Any,
    sales: list[AuctionSale],
    sources: dict[str, DocumentRowSources],
    document_rows: list[dict[str, Any]],
) -> None:
    """Complète ``sources`` des lignes à garder. À lire avant l'effacement des lignes et l'écriture des pièces.

    ``document_rows`` : les lignes ``auction_documents`` que cette écriture va poser. Celle d'une pièce qui garde ses
    lignes garde aussi l'empreinte enregistrée : c'est celle du fichier dont elles viennent, et l'oublier empêcherait
    de voir ensuite que ce fichier est remplacé.
    """
    urls_by_sale = {
        sale.source_url: urls for sale in sales if (urls := urls_keeping_rows(sale, sources[sale.source_url].texts))
    }
    if not urls_by_sale:
        return
    stored = {
        (source_url, document_url(url)): sha256
        for source_url, url, sha256 in connection.execute(
            "select source_url, document_url, sha256 from public.auction_documents where source_url = any(%s)",
            (list(urls_by_sale),),
        ).fetchall()
    }
    row_by_document = {(row["source_url"], document_url(row["document_url"])): row for row in document_rows}
    for sale in sales:
        for url in sorted(urls_by_sale.get(sale.source_url, ())):
            document = (sale.source_url, url)
            recorded, row = stored.get(document), row_by_document.get(document, {})
            known = current_document_sha(sale, url) or row.get("sha256")
            if known and known != recorded:
                urls_by_sale[sale.source_url].discard(url)
            elif row:
                row["sha256"] = recorded
    for table, columns, only, attribute in (
        ("auction_risk_occurrences", _OCCURRENCE_COLUMNS, "document_url is not null", "kept_occurrences"),
        ("auction_urban_planning_signals", _SIGNAL_COLUMNS, "source_kind = 'pdf'", "kept_signals"),
    ):
        # ``ctid`` : l'ordre d'écriture, qui départage deux lignes de même rang.
        for values in connection.execute(
            f"select {', '.join(columns)} from public.{table} where source_url = any(%s) and {only} order by ctid",
            (list(urls_by_sale),),
        ).fetchall():
            row = dict(zip(columns, values, strict=True))
            if row["document_url"] in urls_by_sale.get(row["source_url"], ()):
                row.update({key: float(value) for key, value in row.items() if isinstance(value, Decimal)})
                getattr(sources[row["source_url"]], attribute).append(row)

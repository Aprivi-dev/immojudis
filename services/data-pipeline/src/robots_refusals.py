"""Pièces dont le robots.txt du site interdit le téléchargement : ce que le manifeste en garde, quand on redemande.

Un refus de robots.txt ne dit rien de la pièce : elle n'est ni retirée, ni remplacée. Le texte lu quand le site
l'autorisait reste donc utilisable, et ses faits aussi. Le manifeste (``document_analysis``) range la pièce dans
``robots_refused_documents`` : ``{"url", "refused_since", "text_kept"}``.

* ``text_kept`` vrai : la pièce garde sa preuve, son profil et sa progression, comme une pièce lue ;
* ``text_kept`` faux : jamais lue, elle est aussi terminale (ou bloquée), comme avant.

Dans les deux cas robots.txt n'est réexaminé pour elle qu'après ``ROBOTS_RECHECK_HOURS`` : si le site a levé
l'interdiction, la pièce est alors téléchargée normalement.

Module feuille : ``freshness``, ``pdf_progress`` et la sélection des pièces en dépendent.
"""

from __future__ import annotations

from typing import Any

from src.normalize import clean_text

ROBOTS_DISALLOWED = "robots_disallowed"
#: Validité, en heures, d'une vérification HTTP persistée (pièce lue, lien mort, accès refusé).
HTTP_CHECK_HOURS = 24
#: Validité d'un refus de robots.txt : une règle de site change rarement, et sept jours est déjà l'attente des tâches
#: de pièces en revue (``document_backlog.REVIEW_HOLD_DAYS``).
ROBOTS_RECHECK_HOURS = 7 * 24
_SETTLED_URL_KEYS = ("blocked_document_urls", "skipped_document_urls", "terminal_document_urls", "failed_document_urls")


def _items(value: object) -> list[dict[str, Any]]:
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def _url(item: object) -> str:
    return clean_text(item.get("url") if isinstance(item, dict) else item) or ""


def refused_documents_by_url(analysis: object) -> dict[str, dict[str, Any]]:
    items = _items(analysis.get("robots_refused_documents")) if isinstance(analysis, dict) else []
    return {url: item for item in items if (url := _url(item))}


def http_check_hours(analysis: object, url: str) -> int:
    """Durée de validité de la vérification HTTP de la pièce ``url``."""
    return ROBOTS_RECHECK_HOURS if url in refused_documents_by_url(analysis) else HTTP_CHECK_HOURS


def analysis_check_hours(analysis: object) -> int:
    """Durée de validité du manifeste entier : celle d'un refus si toutes ses pièces (hors liens écartés) en sont."""
    if not isinstance(analysis, dict):
        return HTTP_CHECK_HOURS
    refused = set(refused_documents_by_url(analysis))
    skipped = analysis.get("skipped_document_urls")
    listed = {_url(item) for item in _items(analysis.get("profiles"))} - {""}
    listed -= {_url(value) for value in (skipped if isinstance(skipped, list) else [])}
    return ROBOTS_RECHECK_HOURS if listed and listed <= refused else HTTP_CHECK_HOURS


def recorded_readings(raw_payload: object, documents: list[dict[str, Any]]) -> dict[str, dict[str, Any]]:
    """Preuve (empreintes du fichier et du texte) de chaque pièce listée dont un texte est encore enregistré.

    La preuve vient du manifeste courant. Quand la liste des pièces a changé, la collecte range l'ancien manifeste dans
    ``superseded_document_analysis`` : il fait foi tant que le manifeste courant n'a rien établi sur la pièce. Une pièce
    révoquée (lien mort, source retirée) n'a plus de preuve dans l'un et est réglée dans l'autre : jamais rendue. Une
    pièce dont le fichier listé a une autre empreinte (remplacée) non plus.
    """
    if not isinstance(raw_payload, dict):
        return {}
    current, superseded = raw_payload.get("document_analysis"), raw_payload.get("superseded_document_analysis")
    readings = _text_proofs(superseded)
    if isinstance(current, dict):
        settled = {_url(value) for key in _SETTLED_URL_KEYS for value in _list(current.get(key))}
        settled |= {_url(item) for item in _items(current.get("document_progress"))}
        readings = {url: item for url, item in readings.items() if url not in settled}
        # Un point d'étape garde la preuve d'une pièce écartée pour retrait de sa source : son texte ne sert plus.
        proven = proven_text_urls(current)
        unrestored = {_url(item): item for item in _items(current.get("unrestored_readings"))}
        readings.update(unrestored | {url: item for url, item in _text_proofs(current).items() if url in proven})
    listed = {_url(document): clean_text(document.get("sha256")) for document in documents if _url(document)}
    return {
        url: item
        for url, item in readings.items()
        if url in listed and (not listed[url] or listed[url] == clean_text(item.get("sha256")))
    }


def _list(value: object) -> list[object]:
    return value if isinstance(value, list) else []


def _text_proofs(analysis: object) -> dict[str, dict[str, Any]]:
    proof = analysis.get("cache_proof") if isinstance(analysis, dict) else None
    return {
        url: item
        for item in _items(proof.get("documents") if isinstance(proof, dict) else None)
        if (url := _url(item)) and item.get("text_present") is True and clean_text(item.get("text_sha256"))
    }


def proven_text_urls(analysis: object) -> set[str]:
    """Pièces dont le manifeste ``analysis`` prouve le texte, hors pièces écartées (source retirée)."""
    skipped = _list(analysis.get("skipped_document_urls")) if isinstance(analysis, dict) else []
    return set(_text_proofs(analysis)) - {_url(value) for value in skipped}


def unrestored_urls(analysis: object) -> set[str]:
    """Pièces lues dont une passe n'a pas pu reprendre le texte (base illisible) : à relire, leur preuve est gardée."""
    return {_url(item) for item in _items(analysis.get("unrestored_readings"))} if isinstance(analysis, dict) else set()


def is_recorded_text(payload: dict[str, Any], proof: dict[str, Any], *, text_sha256: str) -> bool:
    """``payload`` est exactement la lecture que ``proof`` décrit : même fichier, même texte, même issue."""
    return (
        clean_text(payload.get("sha256")) == clean_text(proof.get("sha256"))
        and text_sha256 == clean_text(proof.get("text_sha256"))
        and payload.get("complete") is proof.get("complete")
        and clean_text(payload.get("extraction_status")) == clean_text(proof.get("extraction_status"))
        and _list(payload.get("failed_pages")) == _list(proof.get("failed_pages"))
    )

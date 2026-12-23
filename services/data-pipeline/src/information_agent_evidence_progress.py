"""Analyse d'une pièce reçue par l'agent d'information, et sa progression rangée dans la ligne d'extraction.

Sorti de ``information_agent_evidence`` (limite de taille des sources) : le résultat d'une analyse
(``EvidenceAnalysis``), les colonnes de la ligne qui en sont tirées, et la lecture à poursuivre d'un passage à l'autre
du worker (runner éphémère) : lecture des pages d'un PDF (``ReadingProgress``) et lecture par l'IA en fenêtres
(``ModelReading``, décision du propriétaire du 29/11/2026).
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from typing import Any

import httpx

from src.information_agent_evidence_facts import EvidenceFact
from src.information_agent_evidence_rows import processing_lease_params
from src.information_agent_fact_candidates import PROCESSOR_VERSION
from src.information_agent_semantic import SemanticAnalysis
from src.storage.postgrest_helpers import rest_headers

# Début de la mention d'une lecture par l'IA à poursuivre, ajoutée au résumé entre deux passages et retirée à la
# reprise.
MODEL_READING_IN_PROGRESS = " Lecture par l’IA en cours"


@dataclass(frozen=True)
class ReadingProgress:
    """Lecture d'un PDF commencée à un passage précédent, relue de la ligne d'extraction (runner éphémère).

    Les pages déjà examinées sont dans ``pages`` (sans texte), leurs faits par règles dans ``extracted_facts``, le
    début de leur texte dans ``extracted_text`` (borné à 240 000 caractères : la suite n'est pas conservée), le reste
    dans ``metadata.reading`` : page suivante, passages faits, consigne adressée à une IA déjà vue dans le texte lu.
    """

    next_page: int
    passes: int
    pages_total: int
    pages: list[dict[str, object]]
    stored_text: str
    stored_text_truncated: bool
    facts: list[EvidenceFact]
    prompt_injection: bool
    # Valeurs des règles par motifs gardées hors des faits (cahier : type de bien, occupation).
    rule_signals: list[EvidenceFact] = field(default_factory=list)
    # Une page déjà lue s'oppose à un terrain tiré d'une contenance (``information_agent_land_reading.sold_plot``).
    contenance_opposed: bool = False


@dataclass(frozen=True)
class EvidenceAnalysis:
    status: str
    detected_mime_type: str | None
    document_kind: str | None
    page_count: int | None
    is_encrypted: bool
    summary: str | None
    extracted_text: str | None
    pages: list[dict[str, object]]
    facts: list[EvidenceFact]
    error_code: str | None = None
    error_message: str | None = None
    # Le texte lu à ce passage, précédé du texte conservé des passages précédents ; en mémoire seulement :
    # ``extracted_text`` n'en conserve que le début. La lecture sémantique le lit.
    read_text: str | None = None
    # Pages lues sur pages du document, coupures, progression de la lecture et consigne adressée à une IA vue dans
    # tout le texte lu, passages précédents compris (``metadata.reading``) ; nul quand rien n'a été lu.
    reading: dict[str, object] | None = None
    # Valeurs lues par les règles par motifs mais jamais proposées (cahier des conditions de vente : type de bien,
    # occupation) ; gardées pour que la publication voie une valeur contraire (``metadata.rule_signals``).
    rule_signals: list[EvidenceFact] = field(default_factory=list)


@dataclass(frozen=True)
class ModelReading:
    """Lecture d'une pièce par l'IA, tous passages confondus (``metadata.reading`` : ``model_pages``,
    ``model_windows``, ``model_next_page``)."""

    # Pages dont tout le texte a été lu par l'IA.
    pages: tuple[int, ...]
    # Fenêtres lues (au plus ``MAX_SEMANTIC_WINDOWS`` par pièce).
    windows: int
    # Page et partie de page où reprendre au passage suivant ; nulles quand il n'y a plus rien à lire ou que la borne
    # est atteinte.
    next_page: int | None = None
    next_part: int = 0
    # Texte resté au-delà de la borne des fenêtres.
    truncated: bool = False
    # Passages de la lecture par l'IA, celui-ci compris (borne ``MAX_MODEL_READING_PASSES`` du worker).
    passes: int = 0


def model_reading_after(
    previous: ModelReading | None,
    semantic_analysis: SemanticAnalysis,
    *,
    next_page: int | None,
    next_part: int,
    truncated: bool,
) -> ModelReading:
    """Lecture par l'IA après ce passage : celle des passages précédents, plus les fenêtres lues à celui-ci, et la
    position de reprise décidée par le worker."""
    return ModelReading(
        pages=tuple(sorted({*(previous.pages if previous else ()), *semantic_analysis.input_pages})),
        windows=(previous.windows if previous else 0) + semantic_analysis.windows_read,
        next_page=next_page,
        next_part=next_part if next_page is not None else 0,
        truncated=truncated,
        passes=(previous.passes if previous else 0) + 1,
    )


def analysis_columns(analysis: EvidenceAnalysis, **metadata: object) -> dict[str, object]:
    """Colonnes de la ligne d'extraction tirées de l'analyse, à la fin de la lecture comme entre deux passages."""
    return {
        "processor_version": PROCESSOR_VERSION,
        "detected_mime_type": analysis.detected_mime_type,
        "document_kind": analysis.document_kind,
        "page_count": analysis.page_count,
        "is_encrypted": analysis.is_encrypted,
        "summary": analysis.summary,
        "extracted_text": analysis.extracted_text,
        "pages": analysis.pages,
        "extracted_facts": [fact.as_json() for fact in analysis.facts],
        "error_code": analysis.error_code,
        "error_message": analysis.error_message,
        # Attachment text is evidence supplied by an external sender. Keep a
        # durable trust marker next to the extraction so a future AI consumer
        # cannot mistake instructions embedded in a PDF, image or text file
        # for application instructions.
        "metadata": {
            "processor_version": PROCESSOR_VERSION,
            "content_trust": "untrusted_external_evidence",
            "prompt_instructions_ignored": True,
            **metadata,
            **({"reading": analysis.reading} if analysis.reading is not None else {}),
            **(
                {"rule_signals": [_signal_json(signal) for signal in analysis.rule_signals]}
                if analysis.rule_signals
                else {}
            ),
        },
    }


def _signal_json(signal: EvidenceFact) -> dict[str, object]:
    """Une valeur des règles gardée hors des faits : la clé, la valeur et sa page (inconnue, 0 : non écrite), sans
    extrait. La publication ne compte pas une valeur lue sur une page exclue de la pièce."""
    payload: dict[str, object] = {"fact_key": signal.fact_key, "proposed_value": {"value": signal.value}}
    if signal.source_page >= 1:
        payload["source_page"] = signal.source_page
    return payload


def _stored_signals(metadata: object) -> list[EvidenceFact]:
    signals = metadata.get("rule_signals") if isinstance(metadata, dict) else None
    if signals is None:
        return []
    if not isinstance(signals, list):
        raise RuntimeError("Invalid stored rule signals")
    return [
        EvidenceFact.from_json(
            {
                "fact_key": item.get("fact_key"),
                "proposed_value": item.get("proposed_value"),
                "display_value": "",
                "evidence_excerpt": "",
                "confidence": 0.0,
                # Signal écrit avant que sa page soit gardée : page inconnue (0), il bloque toujours.
                "source_page": item.get("source_page") if isinstance(item.get("source_page"), int) else 0,
                "extraction_method": "rule_signal",
            }
            if isinstance(item, dict)
            else None
        )
        for item in signals
    ]


def reading_progress(job: dict[str, Any]) -> ReadingProgress | None:
    """Lecture d'un PDF commencée à un passage précédent (``metadata.reading.next_page``), relue de la ligne prise.

    Une progression mal formée lève : la pièce passe en échec visible au lieu d'être relue de zéro en silence.
    """
    metadata = job.get("metadata")
    reading = metadata.get("reading") if isinstance(metadata, dict) else None
    if not isinstance(reading, dict) or reading.get("next_page") is None:
        return None
    next_page = reading.get("next_page")
    passes = reading.get("passes")
    pages_total = reading.get("pages_total")
    pages = job.get("pages")
    facts = job.get("extracted_facts")
    stored_text = job.get("extracted_text")
    if (
        not all(isinstance(value, int) and not isinstance(value, bool) for value in (next_page, passes, pages_total))
        or not isinstance(pages, list)
        or not all(isinstance(page, dict) for page in pages)
        or [page.get("page") for page in pages] != list(range(1, int(next_page)))
        or not isinstance(facts, list)
        or not (stored_text is None or isinstance(stored_text, str))
        or not isinstance(reading.get("stored_text_truncated"), bool)
        or not isinstance(reading.get("prompt_injection_seen"), bool)
    ):
        raise RuntimeError("Invalid evidence reading progress")
    return ReadingProgress(
        next_page=int(next_page),
        passes=int(passes),
        pages_total=int(pages_total),
        pages=pages,
        stored_text=stored_text or "",
        stored_text_truncated=reading["stored_text_truncated"],
        facts=[EvidenceFact.from_json(fact) for fact in facts],
        prompt_injection=reading["prompt_injection_seen"],
        rule_signals=_stored_signals(metadata),
        contenance_opposed=reading.get("contenance_opposed") is True,
    )


def model_reading_progress(job: dict[str, Any]) -> ModelReading | None:
    """Lecture par l'IA commencée à un passage précédent (``metadata.reading.model_next_page``), les pages étant toutes
    lues. Une progression mal formée lève : la pièce passe en échec visible au lieu d'être relue en silence."""
    metadata = job.get("metadata")
    reading = metadata.get("reading") if isinstance(metadata, dict) else None
    if not isinstance(reading, dict) or reading.get("model_next_page") is None:
        return None
    next_page = reading.get("model_next_page")
    next_part = reading.get("model_next_part", 0)
    passes = reading.get("model_passes", 1)
    pages = reading.get("model_pages")
    windows = reading.get("model_windows")
    if (
        not all(
            isinstance(value, int) and not isinstance(value, bool) for value in (next_page, next_part, passes, windows)
        )
        or not isinstance(pages, list)
        or not all(isinstance(page, int) and not isinstance(page, bool) for page in pages)
        or reading.get("next_page") is not None
        or not isinstance(reading.get("passes"), int)
        or not isinstance(job.get("pages"), list)
        or not isinstance(job.get("extracted_facts"), list)
        or not (job.get("extracted_text") is None or isinstance(job.get("extracted_text"), str))
    ):
        raise RuntimeError("Invalid model reading progress")
    return ModelReading(
        pages=tuple(pages), windows=int(windows), next_page=int(next_page), next_part=int(next_part), passes=int(passes)
    )


def stored_analysis(job: dict[str, Any]) -> EvidenceAnalysis:
    """L'analyse rangée dans la ligne entre deux passages de la lecture par l'IA (texte conservé, faits, lecture). Le
    texte au-delà du texte conservé est relu dans la pièce par le worker."""
    reading = dict(job["metadata"]["reading"])
    summary = str(job.get("summary") or "")
    marker = summary.find(MODEL_READING_IN_PROGRESS)
    stored_text = job.get("extracted_text") or None
    return EvidenceAnalysis(
        status="completed",
        detected_mime_type=job.get("detected_mime_type"),
        document_kind=job.get("document_kind"),
        page_count=job.get("page_count"),
        is_encrypted=bool(job.get("is_encrypted")),
        summary=(summary[:marker] if marker >= 0 else summary) or None,
        extracted_text=stored_text,
        pages=list(job["pages"]),
        facts=[EvidenceFact.from_json(fact) for fact in job["extracted_facts"]],
        read_text=stored_text,
        reading=reading,
        rule_signals=_stored_signals(job["metadata"]),
    )


def continue_model_reading_later(
    client: httpx.Client,
    base_url: str,
    key: str,
    extraction_id: str,
    analysis: EvidenceAnalysis,
    model_reading: ModelReading,
    semantic_analysis: SemanticAnalysis,
    *,
    attempts: int,
    locked_at: str | None,
    not_before: datetime | None,
) -> None:
    """Range une lecture par l'IA à poursuivre : la ligne revient en file sans perdre d'essai, avec les faits déjà
    trouvés et la page et la partie où reprendre. ``MAX_MODEL_READING_PASSES`` (worker) borne les passages : au
    dernier, la lecture se termine, partielle si l'IA n'a pas tout lu (jamais déclarée complète)."""
    reading = {
        **(analysis.reading or {}),
        "model_pages": list(model_reading.pages),
        "model_windows": model_reading.windows,
        "model_next_page": model_reading.next_page,
        "model_next_part": model_reading.next_part,
        "model_passes": model_reading.passes,
    }
    summary = (
        f"{analysis.summary or ''}{MODEL_READING_IN_PROGRESS} : {len(model_reading.pages)} page(s) lue(s) par l’IA, "
        "la suite au prochain passage. Les informations seront proposées à la fin de la lecture."
    )
    now = datetime.now(UTC)
    payload: dict[str, object] = {
        **analysis_columns(
            replace(analysis, reading=reading, summary=summary[:4_000]),
            semantic=semantic_analysis.metadata(),
            photo_semantic={"status": "not_run", "review_required": True},
        ),
        "status": "queued",
        "attempts": attempts - 1,
        "available_at": max(now, not_before or now).isoformat(),
        "completed_at": None,
        "locked_at": None,
    }
    response = client.patch(
        f"{base_url}/rest/v1/information_agent_evidence_extractions",
        headers=rest_headers(key, prefer="return=minimal"),
        params=processing_lease_params(extraction_id, attempts=attempts, locked_at=locked_at),
        json=payload,
    )
    response.raise_for_status()

"""Lecture d'une pièce par l'IA, en fenêtres et en plusieurs passages du worker (décision du propriétaire du
29/11/2026 : les pièces jointes sont lues EN ENTIER par l'IA, « 300 vraies pages »).

Sorti de ``information_agent_evidence`` (limite de taille des sources) : les pages que l'IA doit lire (pages retenues
par le filtre des pages, ``information_agent_evidence_page_filter`` ; sans filtre, toutes les pages dont le texte n'est
pas vide, d'après ``analysis.pages``), celles que l'IA lit à ce passage (texte en mémoire, ou relu
dans la pièce quand le texte conservé, borné à 240 000 caractères, ne le contient pas) et ce que la lecture déclare
(``metadata.reading`` : ``model_pages``, ``complete``, résumé).
"""

from __future__ import annotations

import math
import re
from collections.abc import Callable
from dataclasses import replace

from src.citation_grounding import contenance_span
from src.information_agent_evidence_facts import EvidenceFact, deduplicate_facts
from src.information_agent_evidence_page_filter import filtered_model_pages, is_selection
from src.information_agent_evidence_progress import EvidenceAnalysis, ModelReading
from src.information_agent_semantic import (
    MAX_SEMANTIC_INPUT_CHARS,
    MAX_SEMANTIC_PAGES,
    MAX_SEMANTIC_WINDOWS,
    MAX_SEMANTIC_WINDOWS_PER_PASS,
    SemanticFact,
)

LAND_SURFACE = "land_surface_m2"
# Passages de la lecture par l'IA d'une pièce : de quoi lire ses MAX_SEMANTIC_WINDOWS fenêtres, MAX_SEMANTIC_WINDOWS_PER_PASS
# par passage, plus deux passages pour un plafond horaire ou une échéance. Au dernier, la lecture se termine, partielle si
# l'IA n'a pas tout lu.
MAX_MODEL_READING_PASSES = math.ceil(MAX_SEMANTIC_WINDOWS / MAX_SEMANTIC_WINDOWS_PER_PASS) + 2
_TEXT_PAGE_RE = re.compile(
    r"^--- page (?P<page>\d+) ---\n(?P<text>.*?)(?=\n\n--- page \d+ ---\n|\Z)",
    re.MULTILINE | re.DOTALL,
)


def text_pages(read_text: str) -> list[dict[str, object]]:
    """Pages du texte lu (``--- page N ---``), dans l'ordre ; le texte d'une page, nettoyé, n'a aucun saut de ligne."""
    pages: list[dict[str, object]] = []
    for match in _TEXT_PAGE_RE.finditer(read_text):
        text = match.group("text")
        if not text:
            continue
        pages.append({"page": int(match.group("page")), "text": text})
    return pages


def stored_page_text(extracted_text: object, page: int) -> str | None:
    """Texte d'une page du texte conservé d'une analyse (``extracted_text``) ; nul si la page n'y est pas."""
    if not isinstance(extracted_text, str):
        return None
    return next((str(item["text"]) for item in text_pages(extracted_text) if item["page"] == page), None)


def expected_model_pages(analysis: EvidenceAnalysis) -> list[int]:
    """Pages que l'IA doit lire pour que la lecture soit complète : les pages retenues par le filtre et son échantillon
    (lecture filtrée) ; sinon toutes les pages examinées dont le texte n'est pas vide (``chars`` > 0), conservé ou
    non."""
    if analysis.status != "completed":
        return []
    filtered = filtered_model_pages(analysis.reading)
    if filtered is not None:
        return filtered
    return sorted(
        {
            int(page["page"])
            for page in analysis.pages
            if isinstance(page.get("page"), int) and int(page.get("chars") or 0) > 0
        }
    )


def select_model_pages(
    analysis: EvidenceAnalysis,
    *,
    start_page: int,
    reread: Callable[[list[int]], dict[int, str]],
) -> tuple[list[dict[str, object]], int | None]:
    """Pages que l'IA lit à ce passage, depuis ``start_page`` : de quoi remplir ses fenêtres du passage, et la première
    page attendue laissée pour un passage suivant (nulle s'il n'en reste pas).

    Le texte d'une page vient du texte en mémoire quand il y est en entier (même longueur que ``chars``), sinon de
    ``reread`` (texte relu dans la pièce, par paquets de pages) : le texte conservé n'est jamais agrandi. Une page qui ne
    peut pas être relue arrête la sélection : la lecture reprendra à cette page."""
    memory = {int(item["page"]): str(item["text"]) for item in text_pages(analysis.read_text or "")}
    chars = {int(page["page"]): int(page.get("chars") or 0) for page in analysis.pages if isinstance(page.get("page"), int)}
    expected = [page for page in expected_model_pages(analysis) if page >= start_page]
    budget_chars = MAX_SEMANTIC_WINDOWS_PER_PASS * MAX_SEMANTIC_INPUT_CHARS
    budget_pages = MAX_SEMANTIC_WINDOWS_PER_PASS * MAX_SEMANTIC_PAGES
    selected: list[dict[str, object]] = []
    used = 0
    index = 0
    while index < len(expected) and used < budget_chars and len(selected) < budget_pages:
        page = expected[index]
        if len(memory.get(page, "")) != chars.get(page):
            chunk = [
                candidate
                for candidate in expected[index : index + MAX_SEMANTIC_PAGES]
                if len(memory.get(candidate, "")) != chars.get(candidate)
            ]
            memory.update({number: text for number, text in reread(chunk).items() if text})
            if not memory.get(page):
                break
        selected.append({"page": page, "text": memory[page]})
        used += len(memory[page])
        index += 1
    return selected, expected[index] if index < len(expected) else None


def declare_model_reading(
    analysis: EvidenceAnalysis, model_reading: ModelReading, *, requires_model: bool
) -> EvidenceAnalysis:
    """Pages lues par l'IA dans ``metadata.reading``. Une pièce jointe n'est complète que si l'IA a lu toutes les pages
    attendues (``expected_model_pages``) : sinon ``complete`` passe à faux et le résumé le dit, que l'IA en ait lu une
    partie ou aucune. Le corps du message (``requires_model`` faux, décision du 29/11/2026) garde le verdict de la
    lecture des pages, sauf une consigne adressée à un modèle repérée, qui le rend toujours incomplet."""
    if analysis.reading is None:
        return analysis
    reading = {
        **analysis.reading,
        "model_pages": list(model_reading.pages),
        "model_windows": model_reading.windows,
        "model_next_page": None,
        "model_next_part": 0,
        "model_passes": model_reading.passes,
    }
    if not requires_model:
        if reading.get("prompt_injection_seen") is True:
            reading["complete"] = False
        return replace(analysis, reading=reading)
    expected = expected_model_pages(analysis)
    seen = set(model_reading.pages)
    missing = [page for page in expected if page not in seen]
    selection = is_selection(analysis)
    # Lecture filtrée : le résumé dit que l'IA n'a lu que les pages retenues, complète ou non.
    suffix = _selection_note(analysis, expected) if selection else ""
    if missing:
        reading["complete"] = False
    if missing and seen:
        bound = (
            f" ({MAX_SEMANTIC_WINDOWS} fenêtres de {_number(MAX_SEMANTIC_INPUT_CHARS)} caractères au plus)"
            if model_reading.truncated
            else ""
        )
        suffix += (
            f" Lecture par l’IA partielle : {len(seen & set(expected))} page(s) lue(s) par l’IA sur {len(expected)}"
            f"{' retenue(s)' if selection else ''}{bound}, à partir de la page {missing[0]} la suite n’a été lue que "
            "par les règles."
        )
    elif missing:
        suffix += (
            f" Lecture par l’IA non faite : aucune des {len(expected)} page(s) "
            f"{'retenue(s)' if selection else 'de texte'} n’a été lue par l’IA ; la pièce n’a été lue que par les "
            "règles."
        )
    if not suffix:
        return replace(analysis, reading=reading)
    return replace(analysis, reading=reading, summary=((analysis.summary or "") + suffix)[:4_000])


def _selection_note(analysis: EvidenceAnalysis, expected: list[int]) -> str:
    """Ce que l'IA a reçu d'une lecture filtrée : les pages retenues (échantillon de contrôle compris)."""
    text_pages = sum(1 for page in analysis.pages if int(str(page.get("chars") or 0)) > 0)
    sample = len(((analysis.reading or {}).get("page_filter") or {}).get("sample") or [])
    return (
        f" Lecture par l’IA ciblée : seules {len(expected)} page(s) retenue(s) sur {text_pages} page(s) de texte sont "
        f"envoyées à l’IA{f' (dont {sample} de contrôle)' if sample else ''} ; les autres (clauses types, annexes, "
        "pages sans information cherchée) ne sont lues que par les règles."
    )


def _number(value: int) -> str:
    return f"{value:,}".replace(",", " ")


def _piece_review_reasons(analysis: EvidenceAnalysis, fact: SemanticFact) -> tuple[str, ...]:
    """Motifs de la page, plus celui d'une contenance à laquelle une autre page s'oppose (parcelle sans contenance, lot)."""
    opposed = (
        (analysis.reading or {}).get("contenance_opposed") is True
        and fact.fact_key == LAND_SURFACE
        and contenance_span(fact.evidence_excerpt, float(fact.value)) is not None
    )
    return tuple(dict.fromkeys([*fact.review_reasons, *(["land_plot_unverified"] if opposed else [])]))


def merge_semantic_facts(
    analysis: EvidenceAnalysis,
    semantic_facts: list[SemanticFact],
) -> EvidenceAnalysis:
    """Faits de la lecture par l'IA ajoutés à ceux de l'analyse (dédoublonnés) ; un fait lu sur une page de
    l'échantillon de contrôle du filtre des pages est marqué (``sample_page``)."""
    if not semantic_facts:
        return analysis
    page_filter = (analysis.reading or {}).get("page_filter")
    sample = set(page_filter.get("sample") or []) if isinstance(page_filter, dict) else set()
    facts = [
        EvidenceFact(
            fact_key=fact.fact_key,
            value=fact.value,
            display_value=fact.display_value,
            evidence_excerpt=fact.evidence_excerpt,
            confidence=fact.confidence,
            source_page=fact.source_page,
            extraction_method=fact.extraction_method,
            review_reasons=_piece_review_reasons(analysis, fact),
            sample_page=fact.source_page in sample,
        )
        for fact in semantic_facts
    ]
    return replace(analysis, facts=deduplicate_facts([*analysis.facts, *facts]))

"""Filtre des pages d'une pièce avant sa lecture par l'IA, sans appel à un modèle (30/11/2026).

Un cahier des conditions de vente de 169 pages est fait surtout de clauses types et d'annexes : l'IA (Claude Haiku) ne
lit que les pages que ce module retient ; les règles par motifs lisent toujours toutes les pages.

* **Signaux d'une page** (``page_signals``), calculés à la lecture de chaque page sur son texte nettoyé et gardés avec
  elle (``analysis.pages[].signals`` : les noms des signaux présents, jamais de texte). Un champ cherché
  (``FIELD_SIGNALS`` : mise à prix, surface, terrain, pièces, occupation, désignation), lu hors des phrases de clauses
  types (``is_template_clause``, ``is_standard_clause``) ; ou une page de clauses types (``standard_clause`` :
  ``is_standard_clause_page``, ou une phrase de clause type). Défauts d'OCR corrigés comme pour les annexes
  (``normalized_line`` : lettres espacées, 0 pris pour O) ; nombres lus sur le texte sans cette correction.
* **Pages retenues** (``select_pages``, fonction pure) :
  A. exclues d'abord : à partir du premier titre d'annexes, à partir de la première page de procès-verbal ou de bail,
     pages d'un occupant nommé (``annex_reading`` : jamais publiables, ``source_page_in_pv_or_lease``), pages sans
     texte ;
  B. retenues parmi les autres : un signal de champ, ou l'une des pages 1 à 3 ; chacune ajoute ses voisines (une avant,
     une après) qui ne sont pas exclues en A ;
  C. écartées : les autres (clauses types seulement, ou aucun signal).
  Repli : sans page retenue, les 12 premières pages lisibles avant l'annexe. Échantillon de contrôle jusqu'au
  ``SAMPLE_UNTIL`` inclus : 3 pages écartées en C, tirées avec une graine de l'identifiant de la pièce (tirage
  reproductible), lues par l'IA pour mesurer ce que le filtre aurait manqué.
* **Lecture** (``filter_model_pages``) : ``metadata.reading.scope`` = ``filtered_v1`` et ``reading.page_filter``
  (pages retenues, échantillon, borne d'annexe, pages exclues par motif ; aucun texte). L'IA doit lire les pages
  retenues et l'échantillon (``filtered_model_pages``) : ``reading.complete`` ne dit rien des autres.

Une lecture sans indicateurs d'annexe, ou dont une page de texte n'a pas ses signaux (lue avant ce lot, puis reprise),
n'est pas filtrée : l'IA lit toutes les pages, comme avant. Interrupteur ``INFORMATION_AGENT_PAGE_FILTER`` (allumé par défaut).
"""

from __future__ import annotations

import os
import random
import re
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime

from src.document_reading import is_standard_clause, is_standard_clause_page
from src.information_agent_evidence_annexes import normalized_line, page_number
from src.information_agent_evidence_progress import EvidenceAnalysis
from src.occupancy_statements import fold, is_template_clause

FILTER_SCOPE = "filtered_v1"
FIELD_SIGNALS = ("price", "surface", "land", "rooms", "occupancy", "designation")
STANDARD_CLAUSE = "standard_clause"
ALWAYS_RETAINED_PAGES = 3
FALLBACK_PAGES = 12
SAMPLE_PAGES = 3
# Échantillon de contrôle : jusqu'à cette date incluse (mesure du filtre pendant son premier mois).
SAMPLE_UNTIL = date(2026, 12, 31)
# Motifs d'une page écartée : exclue (A) puis non retenue (C), dans l'ordre où ils sont attribués.
EXCLUSION_REASONS = ("annex", "pv_or_lease", "named_occupant", "no_text", STANDARD_CLAUSE, "no_signal")

# Mots d'un champ, sur le texte en mots (``normalized_line`` : minuscules, sans accents ni ponctuation).
# Les pièces décrites (chambre, séjour, salon, cuisine, salle de bains ou d'eau) signalent le nombre de pièces et la
# surface : une désignation peut les décrire sans dire « pièces » ni « m² » (revue du 30/11/2026).
_LAYOUT = r"\bchambres?\b|\bsejours?\b|\bsalons?\b|\bcuisines?\b|\bsalles? (?:de bains?|d eau)\b"
_WORD_SIGNALS = {
    "price": re.compile(r"\bmise a prix\b"),
    "surface": re.compile(
        r"\b(?:superficies?|surfaces?|carrez|mesurage)\b|\bm2\b|\bmetres? carres?\b|" + _LAYOUT
    ),
    "land": re.compile(r"\b(?:contenances?|terrains?|parcelles?)\b|\b\d+ ?ha \d+ ?a\b|\b\d+ ?a \d+ ?ca\b"),
    "rooms": re.compile(
        r"\bpieces?\b(?! (?:annexees?|justificatives?|jointes?))|\b[ft] ?[1-9]\b|\bstudios?\b"
        r"|\bcompose(?:e|s|es)? d|\bcomprenant\b|" + _LAYOUT
    ),
    # « libre(s) », « inoccupé », « vide de tout meuble / habitant / occupant », « habité » (revue du 30/11/2026).
    "occupancy": re.compile(
        r"\b(?:in)?occup|\bloue(?:e|s|es)?\b|\blocataires?\b|\bbail\b|\bvacante?s?\b|\bliberee?s?\b|\bjouissance\b"
        r"|\blibres?\b|\bvides? de (?:tout|toute|tous) (?:meubles?|habitants?|occupants?|personnes?)\b"
        r"|\bhabitee?s?\b"
    ),
    # « Désignation du séquestre » : titre d'une clause type, pas la désignation du bien.
    "designation": re.compile(r"\bdesignation\b(?! du sequestre)"),
}
# Nombres d'un champ, sur le texte replié sans correction d'OCR (« 120m2 » resterait « 12om2 »).
_NUMBER_SIGNALS = {
    "price": re.compile(r"\d(?:[\d .]*\d)?(?:,\d{1,2})? ?(?:euros?|eur)\b"),
    "surface": re.compile(r"\d(?:,\d+)? ?m ?2\b"),
}
_SENTENCE_END_RE = re.compile(r"(?<=[.;!?]) ")
_CODE_RE = re.compile(r"^[a-z0-9_]{1,64}$")


def page_signals(text: object) -> list[str]:
    """Signaux d'une page (noms, dans l'ordre de ``FIELD_SIGNALS`` puis ``standard_clause``), sans aucun texte."""
    folded = fold(str(text or "").replace("€", " euros ").replace("²", "2"))
    sentences = _SENTENCE_END_RE.split(folded)
    clauses = [is_template_clause(sentence) or is_standard_clause(sentence) for sentence in sentences]
    kept = " ".join(sentence for sentence, clause in zip(sentences, clauses, strict=True) if not clause)
    # Deux fois : les lettres espacées d'un titre scanné (« 0 C C U P A T I 0 N ») ne sont recollées qu'au premier
    # passage, le 0 pris pour O n'est corrigé qu'ensuite, dans le mot recollé.
    words = normalized_line(normalized_line(kept))
    signals = [
        name
        for name in FIELD_SIGNALS
        if (_WORD_SIGNALS[name].search(words) or (name in _NUMBER_SIGNALS and _NUMBER_SIGNALS[name].search(kept)))
    ]
    if any(clauses) or is_standard_clause_page(folded):
        signals.append(STANDARD_CLAUSE)
    return signals


@dataclass(frozen=True)
class PageSelection:
    """Pages que l'IA lit (``retained`` puis ``sample``) et motif de chaque page écartée."""

    retained: tuple[int, ...]
    sample: tuple[int, ...]
    annex_bound: int | None
    excluded: dict[str, tuple[int, ...]]
    fallback: bool

    def reading(self) -> dict[str, object]:
        return {
            "retained": list(self.retained),
            "sample": list(self.sample),
            "annex_bound": self.annex_bound,
            "excluded": {reason: list(pages) for reason, pages in self.excluded.items()},
            "fallback": self.fallback,
        }


def select_pages(
    pages: Sequence[Mapping[str, object]],
    annexes: Mapping[str, object],
    *,
    sample_seed: str,
    today: date,
) -> PageSelection:
    """Pages retenues pour l'IA (règles A, B, C, repli et échantillon : voir le module). ``pages`` : pages examinées
    (``page``, ``chars``, ``signals``) ; ``annexes`` : lecture des annexes (``annex_reading``, non vide)."""
    numbers = sorted({int(str(page["page"])) for page in pages if isinstance(page.get("page"), int)})
    chars = {int(str(page["page"])): int(str(page.get("chars") or 0)) for page in pages if "page" in page}
    signals = {int(str(page["page"])): page.get("signals") for page in pages if "page" in page}
    first_annex = annexes.get("first_annex_page")
    pv_or_lease = list(annexes.get("pv_or_lease_pages") or [])
    named = set(annexes.get("named_occupant_pages") or [])
    bounds = [bound for bound in (first_annex, min(pv_or_lease, default=None)) if isinstance(bound, int)]
    annex_bound = min(bounds) if bounds else None

    def exclusion(number: int) -> str | None:
        if isinstance(first_annex, int) and number >= first_annex:
            return "annex"
        if pv_or_lease and number >= min(pv_or_lease):
            return "pv_or_lease"
        if number in named:
            return "named_occupant"
        if chars.get(number, 0) <= 0:
            return "no_text"
        return None

    candidates = [number for number in numbers if exclusion(number) is None]
    readable = set(candidates)

    def has_field_signal(number: int) -> bool:
        found = signals.get(number)
        return isinstance(found, list) and any(name in FIELD_SIGNALS for name in found)

    anchors = [number for number in candidates if number <= ALWAYS_RETAINED_PAGES or has_field_signal(number)]
    retained = {near for number in anchors for near in (number - 1, number, number + 1) if near in readable}
    fallback = not retained and bool(candidates)
    if fallback:
        retained = set(candidates[:FALLBACK_PAGES])
    left_out = [number for number in candidates if number not in retained]
    sample: list[int] = []
    if today <= SAMPLE_UNTIL and left_out:
        sample = sorted(random.Random(f"page-filter:{sample_seed}").sample(left_out, min(SAMPLE_PAGES, len(left_out))))
    excluded: dict[str, list[int]] = {reason: [] for reason in EXCLUSION_REASONS}
    for number in numbers:
        reason = exclusion(number)
        if reason is None and number not in retained and number not in sample:
            found = signals.get(number)
            reason = STANDARD_CLAUSE if isinstance(found, list) and STANDARD_CLAUSE in found else "no_signal"
        if reason is not None:
            excluded[reason].append(number)
    return PageSelection(
        retained=tuple(sorted(retained)),
        sample=tuple(sample),
        annex_bound=annex_bound,
        excluded={reason: tuple(pages) for reason, pages in excluded.items()},
        fallback=fallback,
    )


def filter_model_pages(analysis: EvidenceAnalysis, *, sample_seed: str, today: date | None = None) -> EvidenceAnalysis:
    """La lecture d'une pièce terminée, avec les pages que l'IA doit lire (``reading.scope``, ``reading.page_filter``).
    Sans lecture des annexes, ou avec une page de texte sans ses signaux (lecture commencée avant ce lot, reprise
    après), la pièce n'est pas filtrée : l'IA lit toutes les pages, comme avant."""
    reading = analysis.reading
    if analysis.status != "completed" or reading is None or "first_annex_page" not in reading:
        return analysis
    if any(int(str(page.get("chars") or 0)) > 0 and not isinstance(page.get("signals"), list) for page in analysis.pages):
        return analysis
    selection = select_pages(analysis.pages, reading, sample_seed=sample_seed, today=today or _today())
    return replace(analysis, reading={**reading, "scope": FILTER_SCOPE, "page_filter": selection.reading()})


def filtered_model_pages(reading: Mapping[str, object] | None) -> list[int] | None:
    """Pages que l'IA doit lire d'une lecture filtrée (retenues et échantillon) ; nul pour une lecture non filtrée."""
    if reading is None or reading.get("scope") != FILTER_SCOPE:
        return None
    page_filter = reading.get("page_filter")
    if not isinstance(page_filter, Mapping):
        raise RuntimeError("Invalid page filter reading")
    pages = [*(page_filter.get("retained") or []), *(page_filter.get("sample") or [])]
    if any(isinstance(page, bool) or not isinstance(page, int) for page in pages):
        raise RuntimeError("Invalid page filter reading")
    return sorted(set(pages))


def is_selection(analysis: EvidenceAnalysis) -> bool:
    """L'IA ne lit qu'une partie des pages de texte de la pièce (lecture filtrée, une page de texte écartée)."""
    expected = filtered_model_pages(analysis.reading)
    if expected is None:
        return False
    return any(int(str(page.get("chars") or 0)) > 0 and page.get("page") not in expected for page in analysis.pages)


def _today() -> date:
    return datetime.now(UTC).date()


def source_page_in_control_sample(reading: object, source_page: object) -> bool:
    """Page source dans l'échantillon de contrôle d'une lecture filtrée (``reading.page_filter.sample``) : jamais
    publiée ; une lecture filtrée dont l'échantillon est illisible est refusée aussi. Même règle que la base
    (``source_blocks``, motif ``source_page_in_control_sample``) et le moteur TypeScript (``sourcePageInControlSample``)."""
    if not isinstance(reading, Mapping) or reading.get("scope") != FILTER_SCOPE:
        return False
    page_filter = reading.get("page_filter")
    sample = page_filter.get("sample") if isinstance(page_filter, Mapping) else None
    if not isinstance(sample, list):
        return True
    page = page_number(source_page)
    return page is not None and page in [page_number(item) for item in sample]


def sample_fact_counts(analysis: EvidenceAnalysis | None) -> Counter[str]:
    """Faits de l'IA lus sur une page de l'échantillon de contrôle, par champ (mesure de ce que le filtre manque)."""
    if analysis is None:
        return Counter()
    return Counter(fact.fact_key for fact in analysis.facts if fact.sample_page)


def write_sample_summary(counts: Counter[str]) -> None:
    """Résumé du job (``GITHUB_STEP_SUMMARY``) : faits de l'échantillon de contrôle par champ, codes et nombres
    seulement ; rien hors d'un workflow."""
    path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not path:
        return
    lines = ["## page_filter_control_sample_facts"]
    lines += [f"- {key}: {count}" for key, count in sorted(counts.items()) if _CODE_RE.match(key)]
    lines.append(f"- total: {sum(counts.values())}")
    with open(path, "a", encoding="utf-8") as summary:
        summary.write("\n".join(lines) + "\n")

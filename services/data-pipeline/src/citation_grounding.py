"""Citation retrouvée dans le texte d'une page : lecture des pièces par l'IA (``information_agent_semantic``) et
arbitre de la publication automatique (``information_agent_auto_publication_arbiter``), une seule règle des deux côtés.

Sorti de ``information_agent_semantic`` (limite de taille des sources) au lot du filtre des pages (30/11/2026) :

* texte et citation comparés après normalisation Unicode NFKC (ligatures « ﬁ », « ﬂ » d'un PDF lues « fi », « fl » ;
  espaces insécables lues comme des espaces), espaces réduites et casse ignorée ; la position rendue est celle du
  texte d'origine, caractère pour caractère ;
* contenance cadastrale écrite seulement en hectares, ares et centiares (« 00 ha 12 a 30 ca » : 1 230 m²), même
  expression que la lecture des pièces par Claude (``normalize.CONTENANCE_PATTERN``), ici sans distinction de casse.
"""

from __future__ import annotations

import re
import unicodedata

from src.normalize import CONTENANCE_PATTERN, contenance_m2

# « 12 A 50 CA » d'une page en capitales compte aussi.
_CONTENANCE_ANY_CASE_RE = re.compile(CONTENANCE_PATTERN, re.IGNORECASE)


def contenance_span(text: str, value: float, start: int = 0, end: int | None = None) -> tuple[int, int] | None:
    """Position de la première contenance de ``text[start:end]`` qui vaut ``value`` mètres carrés, ou ``None``."""
    for match in _CONTENANCE_ANY_CASE_RE.finditer(text, start, len(text) if end is None else end):
        if contenance_m2(match) == value:
            return match.start(), match.end()
    return None


def normalized(value: str) -> str:
    """Texte comparé : NFKC, espaces réduites, sans espace aux bords, casse ignorée."""
    return re.sub(r"\s+", " ", unicodedata.normalize("NFKC", value)).strip().casefold()


def normalized_with_offsets(value: str) -> tuple[str, list[int]]:
    """``normalized`` et, pour chaque caractère rendu, sa position dans ``value`` (une ligature rend deux caractères
    à la même position)."""
    chars: list[str] = []
    offsets: list[int] = []
    pending_space = False
    for index, character in enumerate(value):
        folded = unicodedata.normalize("NFKC", character).casefold()
        if not folded.strip():
            if chars:
                pending_space = True
            continue
        if pending_space:
            chars.append(" ")
            offsets.append(index)
            pending_space = False
        for piece in folded:
            chars.append(piece)
            offsets.append(index)
    return "".join(chars), offsets


def grounded_span(source: str, candidate: str) -> tuple[int, int] | None:
    """Position (début, fin) de la citation dans le texte source, ligatures, espaces et casse ignorées."""
    source_normalized, source_offsets = normalized_with_offsets(source)
    candidate_normalized = normalized(candidate)
    if not candidate_normalized:
        return None
    position = source_normalized.find(candidate_normalized)
    if position < 0 or position + len(candidate_normalized) > len(source_offsets):
        return None
    return source_offsets[position], source_offsets[position + len(candidate_normalized) - 1] + 1

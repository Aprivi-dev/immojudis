"""Ce qui part d'une pièce vers un modèle, et ce qui peut en revenir : les règles communes aux lectures par Claude Haiku du
texte enregistré (``src.document_parcels_ai``, ``src.document_findings_pages`` et ``src.document_findings_ai``)."""

from __future__ import annotations

import re
from collections.abc import Sequence

from src.information_agent_semantic import pages_contain_prompt_injection
from src.occupancy_statements import fold
from src.personal_data import redact_personal_text

NAME_REMOVED = "[nom retiré]"
# En plus du détecteur commun, sur le texte replié : une pièce ne parle pas à qui la lit.
_SPEAKS_TO_THE_READER = re.compile(
    r"\b(?:lecteur|assistant|outil|logiciel|programme|robot)s? (?:automatique|virtuel)s?\b|\breponds? (?:que|oui|non)\b"
)
_NAME = r"(?:[A-ZÀ-Ý][\wÀ-ÿ]*(?:['’-][\wÀ-ÿ]+)*)"
# Les noms des relevés cadastraux et des gérants, que le filtre commun ne retire pas.
_CADASTRAL_NAME = re.compile(
    r"(?P<role>(?i:\bpropri[ée]taires?\s+cadastra(?:l|ux)|\btitulaires?|\bg[ée]rante?s?)(?:\s*[:,]|\s+est)?)\s+"
    r"(?:(?:MM?\.|Mmes?|Messieurs|Monsieur|Madame)\s+)?"
    rf"{_NAME}(?:\s+(?:(?:veuve|[ée]pouse|n[ée]e?|et|de|du|la|le)\s+){{0,2}}{_NAME}){{0,5}}"
)


class InvalidAnswer(ValueError):
    """La réponse n'a pas la forme demandée : un échec de lecture, pas une vente où rien n'est écrit."""


def speaks_to_a_model(pages: Sequence[str]) -> bool:
    """Ces pages, lues à la suite, contiennent une consigne adressée à qui les lit."""
    return pages_contain_prompt_injection([{"text": text} for text in pages]) or any(
        _SPEAKS_TO_THE_READER.search(fold(text)) for text in pages
    )


def without_names(text: str) -> str:
    """Le texte sans les noms que les filtres automatiques reconnaissent ; ils peuvent en laisser passer."""
    return _CADASTRAL_NAME.sub(rf"\g<role> {NAME_REMOVED}", redact_personal_text(text) or "")

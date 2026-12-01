"""Occupation proposée par la lecture par l'IA d'une pièce ou d'une réponse : la citation dit-elle cette occupation ?

Sorti de ``information_agent_semantic`` (limite de taille des sources). Deux contrôles du validateur :

- ancrage (``occupancy_is_grounded``) : un mot ou une formule de l'occupation est dans la citation ;
- cohérence (``occupancy_is_coherent``) : la citation dit bien cet état, actuel, sans négation avant le mot.

Lus sur le texte normalisé (``citation_grounding.normalized`` : minuscules, espaces réduites, accents gardés).
"""

from __future__ import annotations

import re

from src.citation_grounding import normalized
from src.occupancy_statements import NOT_OCCUPANCY_FREE, fold, is_template_clause

_NEGATION = (
    r"(?:\bnon\b|\bpas\b|\bn['’]est\s+plus\b|\bn['’]étant\b|\bn['’]\w+\s+jamais\b|\bsans\b|\baucun(?:e)?\b|"
    r"\bplus\s+de\b|\b(?:libres?|vides?)\s+de\s+tou(?:t|te|s|tes)\b)"
)
# Négation jusqu'à 30 caractères avant le mot : le validateur de l'IA refuse alors la valeur.
_NEGATION_BEFORE_RE = re.compile(_NEGATION + r"[^.;:!?]{0,30}$", re.IGNORECASE)
# Négation juste avant le mot (« libre de toute location », « n'est pas loué », « sans locataire ») : les règles des
# pièces n'en tirent aucune valeur. Pas plus loin : « libre de toute occupation ou occupé », clause type d'un cahier,
# garde sa valeur « occupé » des règles, qui bloque une publication contraire (``rule_signals``).
NEGATION_JUST_BEFORE_RE = re.compile(_NEGATION + r"\s*$", re.IGNORECASE)
_PAST_OR_TRANSITION_RE = re.compile(
    r"\b(?:[ée]tait|[ée]taient|fut|furent|a\s+[ée]t[ée]|ont\s+[ée]t[ée]|avait|avaient|anciennement|pr[ée]c[ée]demment|"
    r"auparavant|ancien(?:ne)?s?\s+(?:locataire|occupant)s?|r[ée]sili[ée]|expir[ée]|termin[ée]|lib[ée]r[ée]s?|"
    r"d[ée]sormais|dor[ée]navant|maintenant|[àa]\s+pr[ée]sent|n['’]est\s+plus|plus\s+(?:lou[ée]|occup[ée])|"
    r"quitt[ée]|parti(?:e|s|es)?\b(?!\s+sais))\b",
    re.IGNORECASE,
)
# « sera libre », « devra être libre », « doit être libre », « sera remis libre » (revue du 01/12/2026) : un état annoncé
# ou exigé, pas constaté.
_FUTURE_VACANCY_RE = re.compile(
    r"\b(?:sera|serait|seront|devra|devront|devrait|doit|doivent)\s+(?:(?:[êe]tre|rester|demeurer)\s+)?"
    r"(?:(?:remis|livr[ée]|d[ée]livr[ée]|c[ée]d[ée]|vendu|rendu)e?s?\s+)?(?:lib[ée]r[ée]|libre|vacant|vide)"
    r"|libre\s+(?:[àa]\s+compter|[àa]\s+partir|d[èe]s\s+le|apr[èe]s)|lib[ée]rable",
    re.IGNORECASE,
)
# Même règle côté occupé (revue du 01/12/2026) : « sera occupé », « sera habité », « devra être occupé », « sera loué ».
_FUTURE_OCCUPANCY_RE = re.compile(
    r"\b(?:sera|seront|devra|devront|devrait|devraient|doit|doivent)\s+(?:(?:[êe]tre|rester|demeurer)\s+)?"
    r"(?:occup|habit|lou[ée]|squatt)",
    re.IGNORECASE,
)
_NOT_OCCUPANCY_FREE_RE = re.compile(NOT_OCCUPANCY_FREE)
# Formules d'occupation au-delà des mots seuls (revue du 01/12/2026) : « libre(s) de toute(s) personne(s) », « vide de
# tout occupant », « vide de toute occupation », « libre d'occupation » disent libre ; « habité(e)(s) » dit occupé (ni
# « inhabité », ni le verbe « habite »). Apostrophe droite ou typographique ; même garde que les mots seuls (négation
# avant, futur pour libre).
_FORMULAS: dict[str, re.Pattern[str]] = {
    "vacant": re.compile(
        r"(?<!\w)(?:libres?|vides?)\s+(?:de\s+tou(?:t|te|s|tes)\s+|d['’]\s?)(?:personnes?|occupations?|occupants?)(?!\w)"
    ),
    "occupied": re.compile(r"(?<!\w)habit(?:é|ée|és|ées|ee|es|ees)(?!\w)"),
}
# Mots d'un état, féminin et pluriel compris (revue du 01/12/2026 : « occupée », « vacants », « inoccupées »,
# « libres »), accent facultatif ; un mot entier du texte normalisé.
_AGREED = r"(?:e|s|es)?"
_CUES: dict[str, tuple[str, ...]] = {
    "vacant": (rf"vacant{_AGREED}", r"libres?", rf"inoccup[ée]{_AGREED}"),
    "occupied": (rf"occup[ée]{_AGREED}",),
    "rented": (rf"lou[ée]{_AGREED}", r"locataires?", r"location", r"bail"),
    "owner_occupied": (r"propri[ée]taires?",),
    "squatted": (r"squat", rf"squatt[ée]{_AGREED}", r"sans droit ni titre"),
}
# Mots qui ancrent la valeur dans la citation (avant la cohérence, qui lit ``_CUES``).
_GROUNDING_ALIASES: dict[str, tuple[str, ...]] = {
    "vacant": ("vacant", *_CUES["vacant"]),
    "occupied": ("occupied", *_CUES["occupied"]),
    "rented": ("rented", rf"lou[ée]{_AGREED}", r"location", r"locataires?"),
    "owner_occupied": ("owner_occupied", *_CUES["owner_occupied"]),
    "squatted": ("squatted", r"squat", r"sans droit ni titre"),
    "unknown": ("unknown", r"inconnue?", r"non pr[ée]cis[ée]"),
}


def _word(pattern: str) -> re.Pattern[str]:
    return re.compile(rf"(?<!\w)(?:{pattern})(?!\w)")


def free_of_charges(text: str, end: int) -> bool:
    """Le mot « libre(s) » qui finit en ``end`` parle d'une charge, d'un droit ou d'un accès (« libre de toute
    hypothèque », « libre de tous privilèges », « libre accès »), pas de l'occupation (``NOT_OCCUPANCY_FREE``)."""
    return _NOT_OCCUPANCY_FREE_RE.match(" " + fold(text[end : end + 80])) is None


def occupancy_is_grounded(value: str, excerpt: str) -> bool:
    source = normalized(excerpt)
    formula = _FORMULAS.get(value)
    if formula is not None and formula.search(source):
        return True
    return any(_word(alias).search(source) for alias in _GROUNDING_ALIASES.get(value, (re.escape(value),)))


def occupancy_is_coherent(value: str, excerpt: str) -> bool:
    if value == "unknown":
        return True
    # Clause type d'un cahier (« si l'immeuble est loué », « doit être libre ») : elle parle de tout bien.
    if is_template_clause(excerpt):
        return False
    source = normalized(excerpt)
    cues = [_word(cue) for cue in _CUES.get(value, ())]
    if value in _FORMULAS:
        cues.append(_FORMULAS[value])
    if value == "vacant":
        if _FUTURE_VACANCY_RE.search(source):
            return False
    elif _PAST_OR_TRANSITION_RE.search(source) or _FUTURE_OCCUPANCY_RE.search(source):
        # « était loué », « ancien locataire », « désormais libre », « sera occupé » : pas un état actuel (le texte
        # annonce un changement ou parle du passé), à relire plutôt qu'à proposer.
        return False
    for cue in cues:
        for match in cue.finditer(source):
            before = source[max(0, match.start() - 45) : match.start()]
            if _NEGATION_BEFORE_RE.search(before):
                continue
            if match.group() in {"libre", "libres"} and free_of_charges(source, match.end()):
                continue
            return True
    return False

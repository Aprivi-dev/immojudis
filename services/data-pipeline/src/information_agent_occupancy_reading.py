"""Occupation proposée par la lecture par l'IA d'une pièce ou d'une réponse : la citation dit-elle cette occupation ?

Sorti de ``information_agent_semantic`` (limite de taille des sources). Trois contrôles du validateur :

- ancrage (``occupancy_is_grounded``) : un mot ou une formule de l'occupation est dans la citation ;
- cohérence (``occupancy_is_coherent``) : la citation dit bien cet état, actuel, sans négation, futur, exception ni
  alternative (« libres ou occupés ») autour du mot ;
- phrase de la page (``occupancy_fits_page``, relecture de la PR #601 du 01/12/2026) : l'analyseur commun
  ``occupancy_statements.read_occupancy_statement``, appliqué à la phrase de la page qui contient la citation, rend la
  même famille d'état, et la cohérence tient aussi sur cette phrase (une négation hors de la citation compte).

Les règles des pièces (``information_agent_evidence_facts``) reprennent la négation juste avant le mot, le futur et
« libre de … » (``not_about_occupancy``). Textes lus pliés (``occupancy_statements.fold`` : minuscules, sans accents,
apostrophe droite).
"""

from __future__ import annotations

import re

from src.information_agent_review_signals import split_sentences
from src.occupancy_statements import (
    INHABITED,
    MIXED,
    NOT_AN_OCCUPANT,
    NOT_OCCUPANCY_FREE,
    fold,
    is_template_clause,
    read_occupancy_statement,
    same_occupancy_family,
)

_NEGATION = (
    r"(?:\bnon\b|\bpas\b|\bnullement\b|\bni\b|\bsans\b|\baucun(?:e)?\b|\bplus\s+de\b|\bn['’][ée]tant\b"
    r"|(?:\bn['’]|\bne\b)[^,;]{0,40}?\b(?:pas|plus|jamais|point|nullement)\b"
    r"|\b(?:libres?|vides?)\s+de\s+tou(?:t|te|s|tes)\b)"
)
# Négation jusqu'à 30 caractères avant le mot : le validateur de l'IA refuse alors la valeur.
_NEGATION_BEFORE_RE = re.compile(_NEGATION + r"[^.;:!?]{0,30}$", re.IGNORECASE)
# Négation juste avant le mot (« libre de toute location », « n'est pas loué », « ni occupés ni loués ») : les règles
# des pièces n'en tirent aucune valeur. Pas plus loin : « libre de toute occupation ou occupé », clause type d'un
# cahier, garde sa valeur « occupé » des règles, qui bloque une publication contraire (``rule_signals``).
NEGATION_JUST_BEFORE_RE = re.compile(_NEGATION + r"\s*$", re.IGNORECASE)
# Futur ou obligation juste avant le mot, quelques mots intercalés (« seront alors libres », « sera, au jour de la vente,
# libre », « deviendra libre », « pourra être occupé ») : un état annoncé, pas constaté. Aussi lu par les règles.
FUTURE_JUST_BEFORE_RE = re.compile(
    r"\b(?:sera|seront|devra|devront|doit|doivent|deviendra|deviendront|redeviendra|pourra|pourront)\b"
    r"(?:[\s,]+[\w'’]+){0,6}?[\s,]*$",
    re.IGNORECASE,
)
_PAST_OR_TRANSITION_RE = re.compile(
    r"\b(?:[ée]tait|[ée]taient|fut|furent|a\s+[ée]t[ée]|ont\s+[ée]t[ée]|avait|avaient|anciennement|pr[ée]c[ée]demment|"
    r"auparavant|(?:ancien(?:ne)?s?|pr[ée]c[ée]dente?s?)\s+(?:locataires?|occupants?|bail|baux)|"
    r"r[ée]sili\w*|expir\w*|termin[ée]|lib[ée]r[ée]s?|pris\s+fin|arriv[ée]e?\s+[àa]\s+(?:son\s+)?terme|"
    r"cong[ée]s?|d[ée]nonc\w*|caduc\w*|cess[ée]\w*|(?:habit|occup)\w*\s+jusqu['’]|"
    r"d[ée]sormais|dor[ée]navant|maintenant|[àa]\s+pr[ée]sent|n['’]est\s+plus|plus\s+(?:lou[ée]|occup[ée]|habit)|"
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
# Même règle côté occupé : « sera occupé », « sera habité », « devra être occupé », « sera loué », « sera donné à bail »,
# « un bail sera consenti ».
_FUTURE_OCCUPANCY_RE = re.compile(
    r"\b(?:sera|seront|devra|devront|devrait|devraient|doit|doivent)\s+(?:(?:[êe]tre|rester|demeurer)\s+)?"
    r"(?:occup|habit|lou[ée]|squatt|donn[ée]\w*\s+[àa]\s+bail|consenti|mis\w*\s+en\s+location)",
    re.IGNORECASE,
)
# Changement d'état dans une phrase mixte pour l'analyseur commun : l'état qui suit est l'état actuel.
_CHANGE_RE = re.compile(r"\b(?:desormais|dorenavant|maintenant|a\s+present)\b")
# « sauf », « à l'exception de », « excepté », « hormis » : l'état ne vaut pas pour tout le bien.
_EXCEPTION_RE = re.compile(r"\b(?:sauf|[àa]\s+l['’]exception|except[ée]e?s?|hormis)\b", re.IGNORECASE)
# « libres ou occupés », « occupés ou libres » : une alternative de clause type, pas un état.
_ALTERNATIVE_BEFORE_RE = re.compile(r"\b(?:libre|occup|lou|vide|vacant|inoccup)\w*\s+ou\s+$")
_ALTERNATIVE_AFTER_RE = re.compile(r"^\w*\s+ou\s+(?:libre|occup|lou|vide|vacant|inoccup)")
# Un bail nié, non justifié ou seulement prétendu ne dit pas « loué ».
_LEASE_DENIED_RE = re.compile(
    r"\bbail\b[^.;]{0,60}?(?:\bnon\s+(?:justifi|sign|produit|communiqu|[ée]tabli|d[ée]clar)\w*"
    r"|\bn['’]\w+\s+(?:pas|jamais|plus)\b)|\bpr[ée]ten\w*",
    re.IGNORECASE,
)
# « libre(s) de … » ne dit l'occupation que suivi de ces mots (liste blanche) ; même liste que
# ``FREE_OF_OCCUPANCY_NOUNS`` de ``src/lib/information-agent-inbound/fact-extraction.ts`` (test de concordance).
FREE_OF_OCCUPANCY_NOUNS = ("personnes?", "occupants?", "occupations?", "locations?", "bail", "habitants?")
_FREE_OF_RE = re.compile(r"\s+(?:de\s+(?:tou(?:t|te|s|tes)\s+)?|d'\s?)([a-z]+)")
_FREE_OF_OCCUPANCY_RE = re.compile("(?:" + "|".join(FREE_OF_OCCUPANCY_NOUNS) + ")")
_FREE_ADJECTIVE_RE = re.compile(r"\s+(?:disposition|jouissance)\b")
_NOT_OCCUPANCY_FREE_RE = re.compile(NOT_OCCUPANCY_FREE)
# Formules d'occupation au-delà des mots seuls (revue du 01/12/2026) : « libre(s) de toute(s) personne(s) », « vide de
# tout occupant », « vide de toute occupation », « libre d'occupation » disent libre ; « la maison est habitée »
# (``occupancy_statements.INHABITED`` : après le nom d'un bien) dit occupé ; « fait l'objet d'un bail … en cours »,
# « bail en cours », « loué suivant bail » disent loué (« bail » seul ne suffit pas).
_FORMULAS: dict[str, re.Pattern[str]] = {
    "vacant": re.compile(
        r"(?<!\w)(?:libres?|vides?)\s+(?:de\s+tou(?:t|te|s|tes)\s+|d'\s?)(?:personnes?|occupations?|occupants?)(?!\w)"
    ),
    "occupied": re.compile(INHABITED),
    "rented": re.compile(
        r"\bfait\s+l'objet\s+d'un\s+bail\b[^.;]{0,40}?\ben\s+cours\b|\bbail\s+(?:[\w']+\s+){0,3}?en\s+cours\b"
        r"|\bloue\w*\s+(?:suivant|selon)\s+(?:un\s+|le\s+)?bail\b"
    ),
}
# Mots d'un état, féminin et pluriel compris (« occupée », « vacants », « inoccupées », « libres ») ; un mot entier.
_AGREED = r"(?:e|s|es)?"
_CUES: dict[str, tuple[str, ...]] = {
    "vacant": (rf"vacant{_AGREED}", r"libres?", rf"inoccupe{_AGREED}"),
    "occupied": (rf"occupe{_AGREED}",),
    "rented": (rf"loue{_AGREED}", r"locataires?", r"location"),
    "owner_occupied": (r"proprietaires?",),
    "squatted": (r"squat", rf"squatte{_AGREED}", r"sans droit ni titre"),
}
# Mots qui ancrent la valeur dans la citation : le code lui-même et les mots de la cohérence.
_GROUNDING_ALIASES: dict[str, tuple[str, ...]] = {
    **{value: (value, *cues) for value, cues in _CUES.items()},
    "unknown": ("unknown", r"inconnue?", r"non precise"),
}


def _word(pattern: str) -> re.Pattern[str]:
    return re.compile(rf"(?<!\w)(?:{pattern})(?!\w)")


def not_about_occupancy(text: str, end: int) -> bool:
    """Le mot « libre(s) » qui finit en ``end`` ne parle pas de l'occupation : « libre de » suivi d'un autre mot que
    ceux de ``FREE_OF_OCCUPANCY_NOUNS`` (« libre de toute sûreté », « libre de tout engagement »), « libre disposition »,
    « libre jouissance », « libre accès » (``NOT_OCCUPANCY_FREE``)."""
    rest = " " + fold(text[end : end + 80])
    if (free_of := _FREE_OF_RE.match(rest)) is not None:
        return _FREE_OF_OCCUPANCY_RE.fullmatch(free_of.group(1)) is None
    return _FREE_ADJECTIVE_RE.match(rest) is not None or _NOT_OCCUPANCY_FREE_RE.match(rest) is None


def occupancy_is_grounded(value: str, excerpt: str) -> bool:
    source = fold(excerpt)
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
    source = fold(excerpt)
    if _EXCEPTION_RE.search(source) or NOT_AN_OCCUPANT.search(source):
        return False
    if value == "vacant":
        if _FUTURE_VACANCY_RE.search(source):
            return False
    elif _PAST_OR_TRANSITION_RE.search(source) or _FUTURE_OCCUPANCY_RE.search(source):
        # « était loué », « ancien locataire », « désormais libre », « sera occupé » : pas un état actuel (le texte
        # annonce un changement ou parle du passé), à relire plutôt qu'à proposer.
        return False
    if value == "rented" and _LEASE_DENIED_RE.search(source):
        return False
    cues = [_word(cue) for cue in _CUES.get(value, ())]
    if value in _FORMULAS:
        cues.append(_FORMULAS[value])
    for cue in cues:
        for match in cue.finditer(source):
            before = source[max(0, match.start() - 60) : match.start()]
            if _NEGATION_BEFORE_RE.search(before) or FUTURE_JUST_BEFORE_RE.search(before):
                continue
            if _ALTERNATIVE_BEFORE_RE.search(before) or _ALTERNATIVE_AFTER_RE.match(source[match.end() :]):
                continue
            if match.group() in {"libre", "libres"} and not_about_occupancy(source, match.end()):
                continue
            return True
    return False


def _page_sentence(text: str, span: tuple[int, int]) -> str:
    """Les phrases de la page qui contiennent la citation (``span`` : début, fin dans ``text``)."""
    covering = [(start, end) for start, end in split_sentences(text) if start < span[1] and end > span[0]]
    if not covering:
        return text[span[0] : span[1]]
    return text[covering[0][0] : covering[-1][1]]


def occupancy_fits_page(value: str, text: str, span: tuple[int, int]) -> bool:
    """La phrase de la page qui porte la citation dit la même famille d'état pour l'analyseur commun
    (``read_occupancy_statement`` : une phrase mixte, une clause type ou sans état ne suffit pas), et la cohérence
    tient sur toute la phrase (négation, futur ou exception hors de la citation)."""
    if value == "unknown":
        return True
    sentence = _page_sentence(text, span)
    reading = read_occupancy_statement(sentence)
    if reading is None:
        return False
    if reading.status == MIXED or not same_occupancy_family(value, reading.status):
        # « Le bien était loué mais il est désormais libre » : l'état qui suit le changement est l'état actuel, que
        # l'analyseur commun ne lit pas seul (« il est désormais libre » ne nomme pas le bien).
        changes = list(_CHANGE_RE.finditer(fold(sentence)))
        return bool(changes) and occupancy_is_coherent(value, fold(sentence)[changes[-1].end() :])
    return occupancy_is_coherent(value, sentence)

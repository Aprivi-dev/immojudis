"""Occupation proposée par la lecture par l'IA d'une pièce ou d'une réponse : la citation dit-elle cette occupation ?

Sorti de ``information_agent_semantic`` (limite de taille des sources). La sécurité prime sur le rappel : une relecture
humaine de trop est acceptable, une publication fausse non (contre-relecture de la PR #601, 01/12/2026). Contrôles :

- ancrage (``occupancy_is_grounded``) : un mot ou une formule de l'occupation est dans la citation ;
- cohérence (``occupancy_is_coherent``) : la citation dit bien cet état, actuel, sans négation, futur, exception ni
  alternative (« libres ou occupés ») autour du mot ;
- phrase de la page (``occupancy_fits_page``) :
  * garde-fou pour toute occupation : la phrase de la page qui contient la citation ne porte ni doute, ni contraire,
    ni question, ni obligation, ni quantité partielle, ni passé, ni statistique, ni deux états (``_GUARD_RE``) ;
  * mots déjà lus avant l'élargissement (``_MAIN_WORDS`` : « libre », « vacant », « inoccupé », « occupé »,
    « loué », « location », « locataire »…) : l'analyseur commun ``read_occupancy_statement`` rend la même famille ;
  * formes nouvelles (pluriels, féminins, « libres de toute personne », « vide de tout occupant », « habité(e)(s) »,
    « bail … en cours ») : seulement dans une déclaration simple et fermée (``_closed_declaration``), sinon refus,
    comme avant l'élargissement.

Les règles des pièces (``information_agent_evidence_facts``) reprennent la négation et le futur juste avant le mot et
« libre de … » (``not_about_occupancy``). Textes lus pliés (``occupancy_statements.fold`` : minuscules, sans accents,
apostrophe droite).
"""

from __future__ import annotations

import re
from datetime import date

from src.information_agent_review_signals import split_sentences
from src.occupancy_statements import (
    MIXED,
    NOT_AN_OCCUPANT,
    NOT_OCCUPANCY_FREE,
    VACANT,
    fold,
    is_template_clause,
    read_occupancy_statement,
    same_occupancy_family,
)

_NEGATION = (
    r"(?:\bnon\b|\bpas\b|\bnullement\b|\bni\b|\bsans\b|\baucun(?:e)?\b|\bplus\s+de\b|\bn['’][ée]tant\b"
    r"|(?:\bn['’]|\bne\b)[^,;]{0,40}?\b(?:pas|plus|jamais|point|nullement)\b"
    r"|\b(?:libres?|vides?)\s+(?:de\s+(?:tou(?:t|te|s|tes)\s+)?|d['’]\s?))"
)
# Négation jusqu'à 30 caractères avant le mot : le validateur de l'IA refuse alors la valeur.
_NEGATION_BEFORE_RE = re.compile(_NEGATION + r"[^.;:!?]{0,30}$", re.IGNORECASE)
# Négation juste avant le mot (« libre de location », « n'est pas loué », « ni occupés ni loués ») : les règles des
# pièces n'en tirent aucune valeur. Pas plus loin : « libre de toute occupation ou occupé », clause type d'un cahier,
# garde sa valeur « occupé » des règles, qui bloque une publication contraire (``rule_signals``).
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
# « sera libre », « devra être libre », « doit être libre », « sera remis libre » : un état annoncé ou exigé.
_FUTURE_VACANCY_RE = re.compile(
    r"\b(?:sera|serait|seront|devra|devront|devrait|doit|doivent)\s+(?:(?:[êe]tre|rester|demeurer)\s+)?"
    r"(?:(?:remis|livr[ée]|d[ée]livr[ée]|c[ée]d[ée]|vendu|rendu)e?s?\s+)?(?:lib[ée]r[ée]|libre|vacant|vide)"
    r"|libre\s+(?:[àa]\s+compter|[àa]\s+partir|d[èe]s\s+le|apr[èe]s)|lib[ée]rable",
    re.IGNORECASE,
)
# Même règle côté occupé : « sera occupé », « sera habité », « devra être occupé », « sera loué », « sera donné à bail ».
_FUTURE_OCCUPANCY_RE = re.compile(
    r"\b(?:sera|seront|devra|devront|devrait|devraient|doit|doivent)\s+(?:(?:[êe]tre|rester|demeurer)\s+)?"
    r"(?:occup|habit|lou[ée]|squatt|donn[ée]\w*\s+[àa]\s+bail|consenti|mis\w*\s+en\s+location)",
    re.IGNORECASE,
)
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
# Garde-fou de la phrase de la page, pour toute occupation proposée par l'IA : doute ou ignorance, question,
# obligation ou action à venir, quantité partielle ou autre bien, statistique.
_GUARD_RE = re.compile(
    r"\brien\s+n'|\brien\s+ne\b|\bnul\s+ne\b|\baucun\s+element|\bignor|\bne\s+(?:peux|peut|peuvent|suis|sommes|sait)\b"
    r"|pas\s+en\s+mesure|reste\s+a\s+etablir|reste\s+ouverte|question\s+de\s+savoir|\bn'(?:a|ont)\s+pu\b"
    r"|pas\s+ete\s+possible|impossible|\bfaute\s+d|affirm\w*|pretend\w*|se\s+prevaut|prevaloir"
    r"|selon\s+(?:lui|elle|eux|le\s+saisi|la\s+saisie|le\s+debiteur|l'occupant|le\s+locataire)"
    r"|non\s+communiqu|non\s+justifi|\bneant\b|\b(?:lui|elle|eux)-memes?\b"
    r"|\bsi\s+(?:le|la|les|l'|un|une|ce|cet|cette|ces|il|elle|ils|elles)\b[^.;]{0,60}?\b(?:est|sont|etai\w*|soi(?:t|ent))\b"
    r"|\?|\bsoi(?:t|ent)\b|-(?:il|elle|ils|elles)\b"
    r"|\brendre\b|\brendus?\b|\blaiss\w*|ordonn\w*|enjoin\w*|s'oblige|s'engage|sommation|a\s+ete\s+sommee?"
    r"|a\s+pour\s+objet|appartiendr\w*|\bdevr\w*|\bdoi(?:t|vent)\b|\bdevant\b|afin\s+que|pour\s+que|\bexpuls\w*"
    r"|\bdeux\s+des\b|la\s+moitie|plusieurs|\bautres?\b|\d+\s+sur\s+\d+|\bcertain(?:e)?s\b|une\s+partie|en\s+partie"
    r"|\b(?:un|une|deux|trois|quatre|cinq)\b[^.;]{0,30}?\bsur\s+(?:deux|trois|quatre|cinq|six|sept|huit|neuf|dix|\d+)\b"
    r"|\bseule?s?\b|\blots?\s+(?:n\S*\s*)?\d+|la\s+plupart"
    r"|\bcommune\b|%|\btaux\b|represent\w*|\bposte\b"
    # Relecture finale de la PR #601 : doute, ouï-dire, apparence, restriction, quantité.
    r"|\baucune?\s+[^.;]{0,40}?\bne\b|il\s+est\s+faux|soutien\w*|declar\w*|ce\s+qui\s+reste\s+a|\bdout\w*"
    r"|en\s+theorie|sous\s+toutes?\s+reserves?|\bje\s+crois|\bcrois\b|\bje\s+pense|certitude|dit-on|a-t-on|racont\w*"
    r"|sur\s+le\s+papier|dans\s+les\s+faits|\ben\s+fait\b|\bde\s+fait\b|apparence|deux\s+tiers|essentiel|en\s+passe"
    r"|\bn'(?:est|sont)\s+(?:\w+\s+)?qu|\bqu'en\b|intermittence|\(\s*declaration|\bpas\s+pu\b"
    r"|\bindiqu\w*|\becri\w*|\bprecis\w*|\bcense\w*|\brepute\w*|\bpresente\w*\s+comme|majoritairement"
    r"|partiellement|pour\s+partie|la\s+semaine|week-end|\babrit\w*|sert\s+de|\bfera\b|\bferont\b"
    r"|rez-de-chaussee|\betages?\b"
)
# Phrase ou ligne voisine (avant, après) : en plus du garde-fou, réponse, contestation, ouï-dire, constat daté.
_NEIGHBOUR_GUARD_RE = re.compile(
    r"\bnon\b|pas\s+le\s+cas|contest|resili|quitt|soutien|\bdires?\b|declar|question|reponse|merci\s+de"
    r"|indiquer\s+si|constat[^.]{0,40}\b\d{4}\b"
)
_YEAR_RE = re.compile(r"\b(?:1[89]|20)\d\d\b")
# Formes nouvelles : une phrase voisine qui parle d'un autre état ou d'une autre partie du bien rend la citation
# ambiguë (« L'immeuble compte douze logements. Les logements sont loués. »).
_OTHER_STATE_RE = re.compile(
    r"\b(?:libres?|occupee?s?|louee?s?|vacant(?:e|s|es)?|inoccupee?s?|habitee?s?|bail|baux|locataires?|occupants?"
    r"|reside\w*|vit|vivent|dort|dorment)\b"
)
_OTHER_PART_RE = re.compile(
    r"\blots?\b|\bbatiments?\b|\bgarages?\b|\bdependances?\b|\betages?\b|\bstudios?\b"
    r"|\b(?:\d+|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze|douze)\s+logements?\b"
)
# Contraire ou passé dans la phrase de la page ; levé seulement par un changement d'état explicite (« était loué mais
# il est désormais libre » : l'état qui suit le changement compte).
_GUARD_PAST_OR_CONTRARY_RE = re.compile(
    r"\bmais\b|toutefois|cependant|neanmoins|pourtant|ce\s+n'est\s+pas\s+le\s+cas|en\s+realite|inexact\w*|contest\w*"
    r"|\betai(?:t|ent)\b|jusqu'|a\s+cesse|cessation|\bancien\w*|precedemment|anciennement|\bavai(?:t|ent)\b"
    r"|\bont\s+ete\b|\ba\s+ete\b|\bfut\b|lors\s+du\s+(?:premier|second|dernier)"
)
_CHANGE_RE = re.compile(r"\b(?:desormais|dorenavant|maintenant|a\s+present|aujourd'hui)\b")
# « libre(s) de … » ne dit l'occupation que suivi de ces mots (liste blanche) ; même liste que
# ``FREE_OF_OCCUPANCY_NOUNS`` de ``src/lib/information-agent-inbound/fact-extraction.ts`` (test de concordance).
FREE_OF_OCCUPANCY_NOUNS = (
    "personnes?",
    "occupants?",
    "occupations?",
    "locations?",
    "locataires?",
    "bail",
    "baux",
    "habitants?",
)
_FREE_OF_RE = re.compile(r"\s+(?:de\s+(?:tou(?:t|te|s|tes)\s+|son\s+|sa\s+|ses\s+)?|d'\s?)([a-z]+)")
_FREE_OF_OCCUPANCY_RE = re.compile("(?:" + "|".join(FREE_OF_OCCUPANCY_NOUNS) + ")")
_FREE_ADJECTIVE_RE = re.compile(r"\s+(?:disposition|jouissance)\b")
_NOT_OCCUPANCY_FREE_RE = re.compile(NOT_OCCUPANCY_FREE)
_FREE_OF = r"(?:de\s+tou(?:t|te|s|tes)\s+|d'\s?)(?:personnes?|occupations?|occupants?)"
# Formules d'occupation au-delà des mots seuls : « libre(s) de toute(s) personne(s) », « vide de tout occupant », « libre
# d'occupation » (libre) ; « habité(e)(s) » (occupé) ; « fait l'objet d'un bail … en cours », « bail en cours »,
# « loué suivant bail » (loué ; « bail » seul ne suffit pas).
_FORMULAS: dict[str, re.Pattern[str]] = {
    "vacant": re.compile(rf"(?<!\w)(?:libres?|vides?)\s+{_FREE_OF}(?!\w)"),
    "occupied": re.compile(r"(?<!\w)habite(?:e|s|es)?(?!\w)"),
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
# Mots que le validateur lisait avant l'élargissement des formules (citation pliée, mot entier) : hors de ces mots, une
# occupation n'est gardée que dans une déclaration simple et fermée.
_MAIN_WORDS: dict[str, tuple[str, ...]] = {
    "vacant": ("vacant", "libre", "inoccupe"),
    "occupied": ("occupied", "occupe"),
    "rented": ("rented", "loue", "location", "locataire"),
    "owner_occupied": ("owner_occupied", "proprietaire"),
    "squatted": ("squatted", "squat", "sans droit ni titre"),
}
# Déclaration simple et fermée : « Les lieux sont libres de toute personne. », « La maison est habitée. », « Les
# appartements sont loués. », « Le bien fait l'objet d'un bail d'habitation en cours. » ; ni subordonnée, ni « mais »,
# ni « si », ni obligation, ni quantité.
_SUBJECT = (
    r"(?:actuellement,?\s+)?(?:le|la|les|l'|ce|cet|cette|ces)\s*(?:biens?|lieux|logements?|maisons?|appartements?|local"
    r"|locaux|immeubles?|pavillons?|studios?|villas?)(?:\s+(?:saisie?s?|vendue?s?|immobiliers?))?"
)
_CLOSED_STATES: dict[str, str] = {
    "vacant": (
        rf"(?:libres?(?:\s+{_FREE_OF})?|vides?\s+{_FREE_OF})(?:\s+et\s+de\s+tou(?:t|te|s|tes)\s+(?:biens?|meubles?"
        rf"|mobiliers?))?|vacant{_AGREED}|inoccupe{_AGREED}"
    ),
    "occupied": rf"occupe{_AGREED}|habitee?s?",
    "rented": rf"loue{_AGREED}",
}
_CLOSED_RE: dict[str, re.Pattern[str]] = {
    value: re.compile(
        rf"^{_SUBJECT}\s+(?:est|sont)(?:\s+(?:actuellement|a\s+ce\s+jour|aujourd'hui))?\s+(?:{state})"
        r"(?:\s+(?:a\s+ce\s+jour|actuellement|au\s+jour\s+du\s+constat))?\s*\.?$"
    )
    for value, state in _CLOSED_STATES.items()
}
# Intitulé en capitales collé à la phrase par l'extraction du texte (« OCCUPATION Les lieux sont libres… ») : seuls ces
# intitulés sont retirés ; tout autre (« GARAGE », « AUX DIRES DU DÉBITEUR : », « PV DE CONSTAT 2018 ») envoie en
# relecture. Comparés sans espaces ni accents, « 0 » lu « o » (OCR).
_HEADING_RE = re.compile(r"^[A-Z0-9ÀÂÇÉÈÊËÎÏÔÙÛÜ'’ –:-]{3,}?\s*:?\s+(?=[A-ZÀÂÇÉÈÊÎÔÙÛ][a-zàâçéèêëîïôùûü])")
_OCCUPANCY_HEADINGS = frozenset(
    {"occupation", "situationlocative", "etatd'occupation", "conditionsd'occupation", "situationdeslieux"}
)
_CLOSED_LEASE_RE = re.compile(
    rf"^{_SUBJECT}\s+fait\s+l'objet\s+d'un\s+bail(?:\s+(?:d'habitation|commercial|professionnel))?\s+en\s+cours\s*\.?$"
)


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


def _states(value: str, source: str) -> list[re.Match[str]]:
    """Mentions de l'état ``value`` dans ``source`` (plié) qui le disent : ni niées, ni au futur, ni en alternative,
    ni « libre de toute sûreté »."""
    cues = [_word(cue) for cue in _CUES.get(value, ())]
    if value in _FORMULAS:
        cues.append(_FORMULAS[value])
    kept = []
    for cue in cues:
        for match in cue.finditer(source):
            before = source[max(0, match.start() - 60) : match.start()]
            if _NEGATION_BEFORE_RE.search(before) or FUTURE_JUST_BEFORE_RE.search(before):
                continue
            if _ALTERNATIVE_BEFORE_RE.search(before) or _ALTERNATIVE_AFTER_RE.match(source[match.end() :]):
                continue
            if match.group() in {"libre", "libres"} and not_about_occupancy(source, match.end()):
                continue
            kept.append(match)
    return kept


def occupancy_is_coherent(value: str, excerpt: str) -> bool:
    if value == "unknown":
        return True
    # Clause type d'un cahier (« si l'immeuble est loué », « doit être libre ») : elle parle de tout bien.
    if is_template_clause(excerpt):
        return False
    source = fold(excerpt)
    if _EXCEPTION_RE.search(source) or NOT_AN_OCCUPANT.search(source):
        return False
    if value == VACANT:
        if _FUTURE_VACANCY_RE.search(source):
            return False
    elif _PAST_OR_TRANSITION_RE.search(source) or _FUTURE_OCCUPANCY_RE.search(source):
        # « était loué », « ancien locataire », « désormais libre », « sera occupé » : pas un état actuel (le texte
        # annonce un changement ou parle du passé), à relire plutôt qu'à proposer.
        return False
    if value == "rented" and _LEASE_DENIED_RE.search(source):
        return False
    return bool(_states(value, source))


def _context(text: str, span: tuple[int, int]) -> tuple[str, str, str]:
    """La phrase de la page qui contient la citation (``span`` : début, fin dans ``text``), la précédente et la suivante
    (lignes comprises)."""
    bounds = split_sentences(text)
    covering = [index for index, (start, end) in enumerate(bounds) if start < span[1] and end > span[0]]
    if not covering:
        return text[span[0] : span[1]], "", ""
    first, last = covering[0], covering[-1]
    previous = text[slice(*bounds[first - 1])] if first > 0 else ""
    following = text[slice(*bounds[last + 1])] if last + 1 < len(bounds) else ""
    return text[bounds[first][0] : bounds[last][1]], previous, following


def _without_heading(sentence: str) -> str | None:
    """La phrase sans son intitulé en capitales s'il est de ``_OCCUPANCY_HEADINGS`` ; ``None`` pour un autre intitulé."""
    heading = _HEADING_RE.match(sentence.strip())
    if heading is None:
        return sentence
    key = re.sub(r"[\s:–-]", "", fold(heading.group(0))).replace("0", "o")
    return sentence.strip()[heading.end() :] if key in _OCCUPANCY_HEADINGS else None


def _main_word(value: str, excerpt: str) -> bool:
    source = fold(excerpt)
    return any(_word(re.escape(word)).search(source) for word in _MAIN_WORDS.get(value, ()))


def _closed_declaration(value: str, sentence: str) -> bool:
    text = fold(sentence).strip()
    if value == "rented" and _CLOSED_LEASE_RE.match(text):
        return True
    closed = _CLOSED_RE.get(value)
    return closed is not None and closed.match(text) is not None


def _two_states(source: str) -> bool:
    """La phrase dit libre et occupé (ou loué) à la fois : « le parking est libre, l'appartement est loué »."""
    return bool(_states(VACANT, source)) and bool(_states("occupied", source) or _states("rented", source))


def _neighbour_warns(neighbour: str) -> bool:
    folded = fold(neighbour)
    current_year = date.today().year
    return bool(
        _GUARD_RE.search(folded)
        or _GUARD_PAST_OR_CONTRARY_RE.search(folded)
        or _NEIGHBOUR_GUARD_RE.search(folded)
        or any(int(year) < current_year for year in _YEAR_RE.findall(folded))
        or folded.rstrip().endswith(":")
    )


def _after_change(value: str, folded: str, excerpt: str) -> bool:
    """« Le bien était loué mais il est désormais libre » : l'état qui suit le dernier changement est l'état actuel ;
    la négation se lit sur toute la phrase (« n'est aujourd'hui plus libre »), deux états après lui refusent."""
    marker = list(_CHANGE_RE.finditer(folded))[-1].end()
    after = folded[marker:]
    if _GUARD_PAST_OR_CONTRARY_RE.search(after) or _two_states(after) or not _main_word(value, excerpt):
        return False
    if is_template_clause(folded) or _EXCEPTION_RE.search(folded) or NOT_AN_OCCUPANT.search(folded):
        return False
    return any(match.start() >= marker for match in _states(value, folded))


def occupancy_fits_page(value: str, text: str, span: tuple[int, int], excerpt: str) -> bool:
    """La phrase de la page qui porte la citation, et ses voisines, passent le garde-fou, puis : déclaration simple et
    fermée pour une forme nouvelle ; pour un mot lu avant l'élargissement, même famille d'état pour l'analyseur commun. La
    cohérence tient sur toute la phrase (négation, futur ou exception hors de la citation)."""
    if value == "unknown":
        return True
    raw, previous, following = _context(text, span)
    sentence = _without_heading(raw)
    if sentence is None or fold(previous).rstrip().endswith(":"):
        return False
    folded = fold(sentence)
    if _GUARD_RE.search(folded) or any(_neighbour_warns(neighbour) for neighbour in (previous, following) if neighbour):
        return False
    if _CHANGE_RE.search(folded):
        return _after_change(value, folded, excerpt)
    if _GUARD_PAST_OR_CONTRARY_RE.search(folded) or _two_states(folded):
        return False
    if not _main_word(value, excerpt):
        # Forme nouvelle : déclaration fermée, et aucune voisine ne parle d'un autre état ou d'une autre partie.
        if any(_OTHER_STATE_RE.search(fold(n)) or _OTHER_PART_RE.search(fold(n)) for n in (previous, following)):
            return False
        return _closed_declaration(value, sentence) and occupancy_is_coherent(value, sentence)
    reading = read_occupancy_statement(sentence)
    if reading is None or reading.status == MIXED or not same_occupancy_family(value, reading.status):
        return False
    return occupancy_is_coherent(value, sentence)

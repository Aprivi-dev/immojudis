"""Ce que la citation d'un constat permet d'en garder.

Le modèle a lu le sens ; la règle ne fait que trois choses : retrouver la citation lettre à lettre dans sa page, refuser celle qui
cache une négation ou dément elle-même le verdict, vérifier que la lettre du DPE y est écrite hors d'une échelle. Pas de filtre
par mots en plus : chacun retire de bonnes réponses. Un verdict refusé devient « à vérifier », jamais son contraire.
"""

from __future__ import annotations

import re
from collections import Counter
from collections.abc import Iterator, Sequence
from itertools import pairwise

from src.document_findings import (
    ABSENT,
    ANNOUNCED,
    LOST,
    PRESENT,
    SUBJECTS,
    TO_CHECK,
    Opinion,
    Page,
    SoldProperty,
    bounded,
    folded,
)
from src.document_findings_ai import Answer
from src.document_findings_pages import SENTENCE_BREAK
from src.sold_lot import names_another_lot

_STATES = {"present": PRESENT, "absent": ABSENT, "a_verifier": TO_CHECK}
_REASONS = {
    "non_visite": "not_visited",
    "attente": "pending",
    "sans_conclusion": "no_conclusion",
    "doute": "doubt",
}
_QUOTE_CHARS = range(12, 331)
_MAX_SENTENCE_CHARS = 600
_MAX_DETAIL_CHARS = 60
# Longueur du début de citation qui sert à la situer dans sa phrase.
_ANCHOR_CHARS = 60
# Ce qui suit une absence et peut la démentir.
_AFTER_CHARS = 120
_ABBREVIATION = re.compile(r"(?:\b[A-Z]|\bart|\bn|\bMe|\bp|\bal)\.$")

# --- signes lus sur le texte replié ----------------------------------------------------------------------------------

_BUT = re.compile(r"\b(?:sauf|hormis|excepte|a l'exception|en revanche|toutefois|cependant|neanmoins|mais|sinon)\b")
# Le problème du sujet, tel qu'une négation le vise : « aucune anomalie », « absence de termites ».
_PROBLEM = {
    "amiante": r"am.ante?|materiau",
    "plomb": r"plomb|revetement|mesure",
    "termites": r"term.te|infestation|indice|trace|merule",
    "electricite": r"anomalie|danger|defaut",
    "gaz": r"anomalie|danger|defaut|fuite",
    "assainissement": r"non-conformite|defaut|dysfonctionnement|danger",
    "desordres": r"desordre|fissure|humidite|infiltration|degat|trace",
    "servitude": r"servitude",
    "occupation": r"occupant|locataire|\bbail\b|occupation",
    "copropriete": r"impaye|procedure|dette|travaux vote",
    "peril": r"arrete|peril",
    "inondation": r"inondation|zone|risque",
}
_DENIES = {
    subject: re.compile(
        r"\bn'(?:a|ont|a pas|y a) (?:pas |point )?ete (?:repere|releve|constate|observe|detecte|identifie)"
        rf"|\b(?:aucune?s?|absence d\w*|pas d\w*|sans|ni)\b[^.;:,]{{0,45}}\b(?:{problem})"
    )
    for subject, problem in _PROBLEM.items()
}
_TITLE = re.compile(
    r"(?:mentionnant|relatif a|recherche de|sur) la presence|presence ou (?:de )?l'absence|presence eventuelle"
    r"|susceptibles? d"
)
_RESERVATION = re.compile(
    r"ne peut (?:etre garanti|conclure|se prononcer)|n'(?:a|ont) (?:pas )?pu (?:etre|acceder|visiter)"
    r"|non (?:visitee?s?|accessibles?)"
)
# Ce qui ne parle jamais d'un bien : titre, loi, hypothèse, clause, légende.
_GENERAL = re.compile("|".join((
    r"(?:mentionnant|relatif a|rechercher|sur) la presence(?: ou l'absence)? de[^.;:]*",
    r"la presence ou l'absence[^.;:]*",
    r"\b(?:en cas d|dans le cas|en presence d|si (?:l|d|un|des|le|ce)|s'il)[^.;]*",
    r"\b(?:eventuel\w*|le cas echeant)[^.;]*",
    r"susceptibles? d[^.;]*",
    r"pouvant (?:contenir|etre)[^.;]*",
    r"vivement recommande d'agir afin",
    r"fera son affaire[^.;]*",
    r"sera tenu[^.;]*",
    r"souffrira[^.;]*",
    r"prendra l'immeuble[^.;]*",
    r"qui pourrait[^.;]*",
    r"\b(?:classe|score) \d ?: ?[a-z][^.;]*",
    r"\ba[12] ?: ?anomalie[^.;]*",
    r"\bac[12] ?: ?action[^.;]*",
    r"s'appliquent[^.;]*",
    r"consiste a[^.;]*",
    r"est verifie sur[^.;]*",
    r"pouvant etre[^.;]*",
    r"(?:matieres?|materiaux|materiels|degradations)[^.;]{0,60}\b(?:peuvent|doivent|presentent des risques)[^.;]*",
    r"les termites? (?:peuvent|sont)[^.;]*",
    r"(?:achevee?s|receptionnee?s) [^.;]*",
    r"\best tenu d[^.;]*",
    r"ancien(?:ne)? locataire[^.;]*",
    r"est situe dans une zone delimitee par arrete[^.;]*",
    r"les logements? (?:classes?|dont)[^.;]*",
    r"un logement classe[^.;]*",
    r"risques et perils",
)))  # fmt: skip
# Une négation court jusqu'à la fin de la proposition, ou jusqu'au mot qui la renverse.
_CLAUSE_END = r"(?:(?!\b(?:mais|hormis|sauf|excepte|a l'exception|en revanche|toutefois|cependant)\b)[^.;])*"
NEGATION = re.compile(
    rf"\b(?:il n'(?:a|y a|est|existe)|n'(?:a|ont|est|y a|etait|existe)"
    rf"|ne (?:comporte|presente|revele|contient|peut|releve))\b(?: pas| aucune?| pu| ni|)\b{_CLAUSE_END}"
    rf"|\b(?:absence d|aucune?s?|sans|pas de|non soumis)\b{_CLAUSE_END}|\bclasse [123] ?: ?0\b"
)
_DAMAGE = (
    r"fissur\w*|infiltrat\w*|affaiss\w*|effondr\w*|humidit\w*|moisi\w*|aureoles?|vetust\w*|degrad(?:e|ation)\w*"
    r"|gros travaux|travaux de renov\w*|a renover|degats? des eaux|mauvais etat|defraich\w*|hors d'usage|etais?\b"
    r"|desordres?"
)
# Ce qui affirme le problème, une fois les généralités et les négations retirées.
_AFFIRMS = {
    subject: re.compile(sign)
    for subject, sign in {
        "amiante": (
            r"(?:presence|repere|detecte|contient|contenant|en) ?\w* ?(?:d'|de l'? ?|des? )?(?:\w+ ){0,8}(?:am.ante|amiant)"
            r"|(?:am.ante|amiant\w*)[- ,:(]*(?:\w+[- ,]){0,6}(?:presen|detect|reper)|amiante?-ciment|amiantees?"
            r"|hormis .{0,60}f.bres?-c.ment"
        ),
        "plomb": r"(?:presence|repere|contenant|en) (?:\w+ ){0,7}plomb|classe [123]\b",
        "termites": (
            r"(?:presence|indlces|indices|traces) (?:d'|de |\w+ ){0,5}(?:.nfestat.on|term|merule)"
            r"|term\w+ (?:vivants?|reper|observ|present)|attaque"
        ),
        "electricite": r"anomalie|ne comportent pas|arrache|denude|danger|hors service|vetuste",
        "gaz": r"anomalie|\bdgi\b|danger|fuite",
        "assainissement": r"non[- ]conform|danger|defaut|absence d'installation",
        "desordres": _DAMAGE,
        "servitude": r"gre[vu]|benefici|servitude (?:de|d'|ac\d)|concerne par|profit",
        "occupation": r"occupee?s? (?:par|sans)|occupee?s?\b|louee?s?\b|bail (?:en cours|du|signe)|squat|loyer",
        "copropriete": r"impaye|vote|administrateur provisoire|procedure|carence",
        "peril": r"arrete (?:de|d')|frappe",
        "inondation": r"inondee?s?\b|zone (?:rouge|bleue)|perimetre|risque pris en compte|situee?",
    }.items()
}
# Une case à cocher, cochée ou non.
_BOX = re.compile(r"[☐☒☑■□]|\[[ xX]\]")
_TICKED_BOX = re.compile(r"[☒☑■]|\[[xX]\]")
# Une lettre de classe : capitale isolée, ou minuscule après « classe ». « A rénover » et « bâtiment G » n'en sont pas.
_CAPITAL = re.compile(r"(?<![\w'’])(?:[B-G]|A(?! [a-zà-ÿ]))(?![\w'’])")
_NAMED_CLASS = re.compile(r"\b(?:classee?|classe energetique|etiquette|categorie|lettre)\W{1,4}([a-g])(?![\w'’])")
_PLACE_LETTER = re.compile(
    r"\b(?:batiment|bat|lot|escalier|porte|hall|bloc|tour|cage|appartement|appt|villa|section|parcelle)\W{1,3}([a-g])(?![\w'])"
)
_CLIMATE_LETTER = re.compile(
    r"(?:\bges|climat\w*|effet de serre|emissions?(?: de gaz)?)\W{1,4}(?:classe\W{1,4}|etiquette\W{1,4})?([a-g])(?![\w'’])"
)
# À partir de quatre lettres différentes, c'est l'échelle imprimée.
_SCALE_LETTERS = 4


# --- contrôle --------------------------------------------------------------------------------------------------------


def checked_opinions(
    answer: Answer, packet: Sequence[Page], sold: SoldProperty, rejected: Counter[str]
) -> list[Opinion]:
    """Les constats d'un paquet après contrôle ; ``lost`` : inutilisable, le sujet reste ouvert. ``rejected`` compte les refus."""
    opinions: list[Opinion] = []
    for finding in answer.findings:
        subject, state = str(finding.get("sujet")), _STATES.get(str(finding.get("verdict")))
        if subject not in SUBJECTS:
            rejected["value"] += 1
            continue
        if state is None:
            rejected["value"] += 1
            opinions.append(Opinion(subject, LOST, packet[0]))
            continue
        found = _found(str(finding.get("citation") or ""), packet)
        if found is None:
            rejected["quote_not_found"] += 1
            opinions.append(Opinion(subject, LOST, packet[0]))
            continue
        page, quote, sentence = found
        if sold.lot and names_another_lot(sentence, sold.lot):
            rejected["another_lot"] += 1
            continue
        reason = _REASONS.get(str(finding.get("motif")))
        element = _copied(finding.get("element"), quote)
        if subject == "dpe" and state != TO_CHECK:
            element = energy_class(str(finding.get("element") or ""), quote)
            written = PRESENT if element and element in "FG" else ABSENT
            # Sans lettre sûre, ou quand la citation donne aussi l'étiquette climat et dément le modèle, la question reste ouverte.
            if element is None or (written != state and _CLIMATE_LETTER.search(folded(quote))):
                rejected["energy_class"] += 1
                state, reason, element = TO_CHECK, "doubt", None
            else:
                state = written
        elif refusal := _refusal(subject, state, quote, sentence):
            if state != TO_CHECK:
                rejected[f"denied_{state}"] += 1
            state, reason = TO_CHECK, refusal
        if finding.get("bien") == "autre_batiment":
            if state != PRESENT:
                continue
            state, reason = TO_CHECK, "other_building"
        if sold.lot_is_unclear or (state != TO_CHECK and finding.get("bien") == "incertain"):
            state, reason = TO_CHECK, "lot_unclear"
        opinions.append(
            Opinion(
                subject,
                state,
                page,
                reason=reason if state == TO_CHECK else None,
                in_common_areas=finding.get("bien") == "parties_communes",
                quote=quote,
                sentence=sentence,
                element=element,
                place=_copied(finding.get("endroit"), quote),
            )
        )
    return opinions + [Opinion(subject, ANNOUNCED, packet[0]) for subject in answer.announced]


def _found(quote: str, packet: Sequence[Page]) -> tuple[Page, str, str] | None:
    """La page, la citation telle que la page l'écrit, et la ou les phrases entières : une négation coupée revient."""
    if len(quote.strip()) not in _QUOTE_CHARS:
        return None
    for page in (*packet, *_across_pages(packet)):
        if span := quote_position(page.text, quote):
            touched = [(start, end) for start, end in _sentences(page.text) if start < span[1] and end > span[0]]
            first, last = (touched[0][0], touched[-1][1]) if touched else span
            return page, page.text[slice(*span)], page.text[first:last]
    return None


def _across_pages(packet: Sequence[Page]) -> Iterator[Page]:
    """Deux pages de suite d'une même pièce, pour une phrase coupée par le saut de page ; numéro de celle où elle commence."""
    for page, following in pairwise(packet):
        if page.piece.index == following.piece.index and following.number - page.number <= 1:
            yield Page(page.piece, page.number, f"{page.text}\n{following.text}")


def quote_position(text: str, quote: str) -> tuple[int, int] | None:
    """Lettre à lettre, aux accents et à la casse près ; les espaces sont libres, la numérisation en ajoute et en retire."""
    letters = r"\s*".join(re.escape(letter) for letter in folded(quote) if not letter.isspace())
    match = re.search(letters, folded(text)) if letters else None
    return match.span() if match else None


def _sentences(text: str) -> Iterator[tuple[int, int]]:
    start = 0
    for match in SENTENCE_BREAK.finditer(text):
        if _ABBREVIATION.search(text[max(0, match.start() - 6) : match.start()]):
            continue
        yield from _bounded(text, start, match.start())
        start = match.end()
    yield from _bounded(text, start, len(text))


def _bounded(text: str, start: int, end: int) -> Iterator[tuple[int, int]]:
    while end - start > _MAX_SENTENCE_CHARS:
        space = text.rfind(" ", start + _MAX_SENTENCE_CHARS // 2, start + _MAX_SENTENCE_CHARS)
        cut = space if space > 0 else start + _MAX_SENTENCE_CHARS
        yield start, cut
        start = cut + 1
    if end > start:
        yield start, end


def _refusal(subject: str, state: str, quote: str, sentence: str) -> str | None:
    """Pourquoi la phrase ne permet pas d'écrire ce verdict : le motif du « à vérifier » qui le remplace, ou ``None``."""
    if _BOX.search(quote):
        ticked = _ticked(quote)
        if ticked is None:
            return "no_conclusion"
        sentence = quote = ticked
    elif "|" in quote:
        sentence = _table_row(sentence, quote)
    whole, cited = folded(sentence), folded(quote)
    start = whole.find(cited[:_ANCHOR_CHARS])
    before = whole[:start] if start > 0 else ""
    after = whole[start + len(cited) :] if start >= 0 else ""
    if state == PRESENT:
        denies = _DENIES[subject]
        clause = re.split(r"[;:.|•]", before)[-1]
        denied_outside = (
            denies.search(clause + cited[:_ANCHOR_CHARS])
            and not denies.search(cited)
            and not _BUT.search(clause + cited[:20])
        )
        affirmed = _AFFIRMS[subject].search(NEGATION.sub(" ", _GENERAL.sub(" ", cited)))
        denied_inside = (denies.search(cited) or _TITLE.search(cited)) and not _BUT.search(whole) and not affirmed
        return "doubt" if denied_outside or denied_inside else None
    if state == ABSENT and (_BUT.search(after) or _RESERVATION.search(whole)):
        return "no_conclusion"
    return None


def may_deny_itself(opinion: Opinion) -> bool:
    """Une absence dont la citation, ou ce qui la suit de près, porte une exception ou affirme le problème. Ces mots trompent trop
    souvent pour refuser l'absence : ils la font relire."""
    affirms = _AFFIRMS.get(opinion.subject)
    if opinion.state != ABSENT or affirms is None:
        return False
    text = opinion.page.text
    _, end = quote_position(text, opinion.quote) or (0, 0)
    read = folded(f"{opinion.quote}{text[end : end + _AFTER_CHARS] if end else ''}")
    return bool(_BUT.search(read) or affirms.search(NEGATION.sub(" ", _GENERAL.sub(" ", read))))


def _ticked(quote: str) -> str | None:
    """La citation sans les choix que personne n'a cochés ; ``None`` si aucune case ne l'est."""
    boxes = list(_BOX.finditer(quote))
    ends = [*(box.start() for box in boxes[1:]), len(quote)]
    kept = [quote[box.end() : end] for box, end in zip(boxes, ends, strict=True) if _TICKED_BOX.match(box.group())]
    return quote[: boxes[0].start()] + " ".join(kept) if kept else None


def _table_row(sentence: str, quote: str) -> str:
    """Une ligne de tableau se lit seule : la ligne voisine ne la dément pas."""
    beginning = quote.split("\n")[0].strip()
    return next((row for row in sentence.split("\n") if beginning in row), quote)


def energy_class(element: str, quote: str) -> str | None:
    """La lettre énergie du DPE : celle que le modèle donne si la citation l'écrit, sinon la seule qu'elle écrive. Ni une échelle,
    ni la lettre d'un bâtiment, ni l'étiquette climat (émissions de gaz)."""
    written = _class_letters(quote)
    if len(written) >= _SCALE_LETTERS:
        return None
    # Un élément d'une seule lettre, même minuscule, est la classe.
    given = _class_letters(element.strip().upper() if len(element.strip()) == 1 else element)
    candidates = written & given if given else written
    return candidates.pop() if len(candidates) == 1 else None


def _class_letters(text: str) -> set[str]:
    plain = folded(text)
    found = {match.start() for match in _CAPITAL.finditer(text)}
    # « Classé à rénover » ne dit pas la classe A.
    found |= {match.start(1) for match in _NAMED_CLASS.finditer(plain) if text[match.start(1)] not in "aà"}
    others = {match.start(1) for sign in (_PLACE_LETTER, _CLIMATE_LETTER) for match in sign.finditer(plain)}
    return {text[position].upper() for position in found - others}


def _copied(value: object, quote: str) -> str | None:
    """Ce que le modèle dit avoir recopié de sa citation, s'il l'a fait."""
    span = quote_position(quote, str(value or ""))
    return bounded(quote[slice(*span)], _MAX_DETAIL_CHARS) or None if span else None

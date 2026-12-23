"""Formules d'un acte (cahier des conditions de vente, procès-verbal) qui ne disent rien du bien ni de la vente.

Partagé par les règles (``information_agent_evidence_facts``) et le contrôle de la lecture par l'IA
(``information_agent_semantic``, ``information_agent_review_signals``) : la date de l'audience d'orientation, la clause
type sur les visites, et « l'immeuble », qui désigne dans un acte le bien saisi, pas un immeuble de rapport.
"""

from __future__ import annotations

import re
from typing import Literal

from src.french_dates import MONTH_PATTERN

_WEEKDAY = r"(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)"
_ORIENTATION_RE = re.compile(r"\borientation\b", re.IGNORECASE)
# « Audience d'orientation … du mardi 6 octobre », « jugement d'orientation du 3 mars » : ce qui relie le mot à la date.
_ORIENTATION_HEARING_RE = re.compile(
    rf"\b(?:audience\s+d['’]\s*orientation\b(?P<hearing>[^.;()]*?)(?:\b(?:du|(?P<loose>le)|au)\b|(?P<colon>:))"
    rf"|jugement\s+d['’]\s*orientation\b(?P<judgment>[^.;(),:]*?)\b(?:du|(?:rendu|prononc[ée])\s+le)\b)\s*(?:{_WEEKDAY}\s+)?$",
    re.IGNORECASE,
)
_COURT_SUBJECT_RE = re.compile(r"\ben\s+mati[èe]re\s+de\s+(?:vente|saisie)s?\s+immobili[èe]res?", re.IGNORECASE)
# Entre les deux, un autre événement : la date est la sienne.
_OTHER_EVENT_RE = re.compile(
    r"\bvente|\bvend|\badjudic|\badjug|\bench[èe]re|\bfix(?!ée\s*$)|\bordonn|\brenvo|\breport|\baudience|\bpass[ée]e?\b"
    r"|\btenue?\b|\blieu\b|\d{4}",
    re.IGNORECASE,
)
_SALE_EVENT_RE = re.compile(r"\bvente|\bvend|\badjudic|\bench[èe]re", re.IGNORECASE)
_THEN_ORIENTATION_RE = re.compile(
    r"\s*(?:à\s*\d{1,2}\s*h(?:eures)?\s*(?:\d{2})?\s*)?"
    r"(?:\(\s*audience\s+d['’]\s*orientation\s*\)|devant\s+le\s+juge\s+de\s+l['’]\s*orientation\b)",
    re.IGNORECASE,
)


def orientation_verdict(text: str, start: int, end: int) -> Literal["orientation", "doubt"] | None:
    """La date écrite en ``start``-``end`` est-elle celle de l'audience (ou du jugement) d'orientation ? Oui seulement si
    ces mots la qualifient directement ; « doubt » si l'orientation est citée autour. Même règle pour le corps du
    message : ``orientationVerdict`` (src/lib/information-agent-inbound/orientation-hearing.ts, exemples communs)."""
    before = text[max(0, start - 300) : start]
    last = None
    for match in re.finditer(r"\b(?:audience|jugement)\s+d['’]\s*orientation\b", before, re.IGNORECASE):
        last = match
    if last is not None and (link := _ORIENTATION_HEARING_RE.match(before, last.start())):
        lead = re.split(r"[.;]\s", before[: last.start()])[-1]
        if link["judgment"] is not None:
            # Un jugement d'orientation fixe la vente : une vente nommée avant lui laisse le doute.
            between, around = link["judgment"], lead
        else:
            # « Vente après audience d'orientation, le 14 janvier » : seul « du » (ou « au ») relie directement la date
            # à l'audience ; après une virgule, un deux-points ou « le », une vente nommée dans la phrase laisse le doute.
            between = link["hearing"]
            detached = link["loose"] or link["colon"] or re.search(r"[,:]", between)
            follow = re.split(r"[.;]\s", text[end : end + 300])[0]
            around = _COURT_SUBJECT_RE.sub("", f"{lead} | {follow}") if detached else ""
        if not _OTHER_EVENT_RE.search(_COURT_SUBJECT_RE.sub("", between)) and not _SALE_EVENT_RE.search(around):
            return "orientation"
    sentence = re.split(r"[.;]\s", before)[-1]
    if _THEN_ORIENTATION_RE.match(text, end) and not _SALE_EVENT_RE.search(sentence):
        return "orientation"
    return "doubt" if _ORIENTATION_RE.search(before) or _ORIENTATION_RE.search(text[end : end + 80]) else None


_VISIT_TEMPLATE_RE = re.compile(
    r"\b(?:juge|tribunal)\b[^.;:]{0,60}?\b(?:(?:d[ée]terminera|fixera)|(?:peut|pourra)\s+(?:d[ée]terminer|fixer))\b"
    r"[^.;:]{0,60}?\bvisites?\b",
    re.IGNORECASE,
)
_VISIT_PRACTICAL_RE = re.compile(
    rf"\b{_WEEKDAY}\b|\brendez-vous\b|\brdv\b|\bheures?\b|\b\d{{1,2}}\s?h\b|\b\d{{1,2}}\s?h\s?\d{{2}}\b|\b\d{{1,2}}:\d{{2}}\b"
    rf"|\b\d{{1,2}}[./-]\d{{1,2}}[./-]\d{{4}}\b|\b(?:1er|\d{{1,2}})\s+(?:{MONTH_PATTERN})\b"
    r"|\bsemaines?\b|\bjours?\s+avant\b|\bsur\s+place\b|\bs['’]adresser\b|\bcontact|\bt[ée]l[ée]?ph?\b|\bt[ée]l[ée]phon|\baupr[èe]s\b",
    re.IGNORECASE,
)


def is_visit_template_clause(statement: str) -> bool:
    """« Le juge déterminera les modalités de visite de l'immeuble à la demande du créancier poursuivant » : le juge ou le
    tribunal décidera plus tard, sans aucune donnée pratique."""
    return bool(_VISIT_TEMPLATE_RE.search(statement) and not _VISIT_PRACTICAL_RE.search(statement))


_NUMBER_OF = r"(?:\d{1,2}|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze|douze|plusieurs)"
# « d'un immeuble », « de l'immeuble », « dans un immeuble » : ce qui précède en est une partie, sauf une vente.
_PART_OF_BUILDING_RE = re.compile(
    r"(?:\bd['’]\s*un|\bde\s+l['’]|\bde\s+cet|\bdans\s+(?:un|l['’]|cet))\s*(?:petit\s+|grand\s+)?$", re.IGNORECASE
)
_IS_A_BUILDING_BEFORE_RE = re.compile(r"\b(?:agit|vente|compos[ée]e?)\s+d['’]\s*un\s+(?:petit\s+|grand\s+)?$", re.IGNORECASE)
_RENTAL_BUILDING_AFTER_RE = re.compile(
    rf"\s+(?:(?:de\s+rapport|locatif|entier|mixte|collectif)\b|R\s*\+\s*\d|(?:[^.;:]|:(?=\s*{_NUMBER_OF}\b)){{0,60}}?"
    rf"\b{_NUMBER_OF}\s+(?:appartements|logements|studios)\b)",
    re.IGNORECASE,
)
_TYPE_STATED_BEFORE_RE = re.compile(
    r"(?<![\w'’])un\s+$|\bagit\s+d['’]\s*un\s+$|\b(?:type|nature|cat[ée]gorie)\b[^.;:]{0,20}[:=]\s*$", re.IGNORECASE
)


def building_word_states_the_type(text: str, start: int, end: int) -> bool:
    """Le mot « immeuble » en ``start``-``end`` dit-il que le bien est un immeuble de rapport ? Seulement s'il est
    qualifié (« de rapport », « entier », « comprenant quatre logements ») ou annoncé comme tel (« un immeuble », « type
    de bien : immeuble »). « Situation de l'immeuble », « ledit immeuble », « immeuble saisi » désignent le bien vendu."""
    before = text[max(0, start - 60) : start]
    if _PART_OF_BUILDING_RE.search(before) and not _IS_A_BUILDING_BEFORE_RE.search(before):
        return False
    return bool(_RENTAL_BUILDING_AFTER_RE.match(text, end) or _TYPE_STATED_BEFORE_RE.search(before))

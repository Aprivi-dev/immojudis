"""La date d'une pièce, lue dans son texte : visite ou repérage, sinon établissement.

Une date fausse ferait passer une pièce ancienne pour la plus récente : deux dates différentes sous la même étiquette, une
date à venir ou impossible, et la pièce n'a pas de date. Un cahier ou une annonce citent les dates des autres pièces : seule
leur signature compte.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from datetime import date

from src.document_findings import (
    CONDITIONS,
    DIAGNOSTICS,
    LEASE,
    LETTER,
    MEETING,
    ORDER,
    RISK_REPORT,
    SITE_REPORT,
    folded,
)
from src.french_dates import MONTH_NUMBERS

_MONTHS = {folded(name): number for name, number in MONTH_NUMBERS.items()}
_NUMBER_WORDS = {
    word: number
    for number, word in enumerate(
        "un deux trois quatre cinq six sept huit neuf dix onze douze treize quatorze quinze seize".split(), start=1
    )
} | {"premier": 1, "vingt": 20, "trente": 30}
_MONTH = "|".join(sorted(_MONTHS, key=len, reverse=True))
_DATE = (
    rf"(?:(?P<day>\d{{1,2}})(?:er)?(?:\s?[/.]\s?(?P<month>\d{{1,2}})\s?[/.]\s?|\s+(?P<month_name>{_MONTH})\s+)"
    r"(?P<year>\d{4})|(?P<iso>\d{4}-\d{2}-\d{2}))\b"
)
_VISIT = (
    r"(?<!contre-)(?<!prochaine )(?<!precedente )\b(?:visites?|reperages?|controles?|interventions?|inspections?)"
    rf"(?:\s+[a-z']+){{0,2}}?\s*(?:\bdu|\ble|:)\s*{_DATE}"
)
_WRITTEN = (
    rf"\b(?:etabli|dresse|redige|edite|edition|genere|rapport)e?s?(?:\s+[a-z']+){{0,2}}?\s*(?:\bdu|\ble|:)\s*{_DATE}"
)
_SIGNED = rf"\b(?:fait|signe)(?:\s+et\s+[a-z]+)?(?:\s+en\s+[a-z]+\s+exemplaires)?\s+a\s+[^.;\d]{{2,50}}?\ble\s+{_DATE}"
_DATED = rf"\bdate(?:\s+et\s+heure)?\s*:\s*{_DATE}"
_NUMBER = rf"(?:{'|'.join(_NUMBER_WORDS)})"
_WORDS = rf"{_NUMBER}(?:[ -](?:et[ -])?{_NUMBER})*"
# « L'an deux mille vingt-six et le douze mai », « le douze mai deux mille vingt-six ».
_IN_WORDS = (
    rf"\bl'an\s+deux\s+mille\s+(?P<year_words>{_WORDS})\s*,?\s+(?:et\s+)?le\s+(?P<day_words>{_WORDS})\s+"
    rf"(?P<month_name>{_MONTH})\b"
)
_ALL_IN_WORDS = rf"\b(?P<day_words>{_WORDS})\s+(?P<month_name>{_MONTH})\s+deux\s+mille\s+(?P<year_words>{_WORDS})\b"
# Par nature de pièce, de la meilleure étiquette à la moins bonne : la première trouvée décide.
_LABELS = {
    DIAGNOSTICS: (_VISIT, _WRITTEN, _SIGNED),
    RISK_REPORT: (_WRITTEN, _DATED, _SIGNED),
    SITE_REPORT: (_IN_WORDS, _ALL_IN_WORDS, _DATED, _WRITTEN),
    ORDER: (_SIGNED,),
    LETTER: (_DATED, _SIGNED),
    MEETING: (rf"\bassemblee\s+generale(?:\s+[a-z]+)?\s+(?:du|en\s+date\s+du)\s+{_DATE}",),
    LEASE: (_SIGNED,),
    CONDITIONS: (_SIGNED,),
}
_PATTERNS = {kind: tuple(re.compile(label) for label in labels) for kind, labels in _LABELS.items()}
# Un procès-verbal cite des assemblées et des actes plus anciens : sa propre date est en tête.
_DATED_ON_THE_FIRST_PAGE = frozenset({SITE_REPORT, MEETING, LETTER})
_OLDEST_YEAR = 1990


def piece_date(kind: str, pages: Sequence[str], *, not_after: date) -> str | None:
    """La date (AAAA-MM-JJ) écrite sous l'étiquette la plus sûre de la pièce, ou ``None``."""
    text = folded("\n".join(pages[:1] if kind in _DATED_ON_THE_FIRST_PAGE else pages))
    for pattern in _PATTERNS.get(kind, ()):
        found = {_read(match) for match in pattern.finditer(text)}
        if found:
            [day, *others] = found
            sure = not others and day is not None and day <= not_after and day.year >= _OLDEST_YEAR
            return day.isoformat() if day and sure else None
    return None


def _read(match: re.Match[str]) -> date | None:
    parts = match.groupdict()
    try:
        if parts.get("iso"):
            return date.fromisoformat(parts["iso"])
        month = _MONTHS[parts["month_name"]] if parts.get("month_name") else int(parts["month"])
        if parts.get("year_words"):
            return date(2000 + _number(parts["year_words"]), month, _number(parts["day_words"]))
        return date(int(parts["year"]), month, int(parts["day"]))
    except (KeyError, ValueError):
        return None


def _number(words: str) -> int:
    return sum(_NUMBER_WORDS[word] for word in re.split(r"[ -]", words) if word != "et")

"""Créneaux de visite de plusieurs sources : une seule liste, sans doublon, pour l'audience retenue.

Une annonce donne du texte (« mardi 3 mars 2027 de 10h à 11h », « 03/03/2027 10:00 »). Deux textes disent le même créneau
quand ils donnent le même jour et la même heure de début : reste celui qui donne aussi la fin. Un texte sans jour complet, ou
qui donne plusieurs jours ou plusieurs heures de début, ne vaut que pour lui-même. Un jour sans heure s'efface devant une heure
du même jour, comme pour l'audience.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Sequence
from datetime import date, time

from src.french_dates import MONTH_NUMBERS, MONTH_PATTERN
from src.occupancy_statements import fold

# Un jour et une heure de début ; le texte à la place de l'heure s'il en donne plusieurs, et seul sans jour certain.
Slot = tuple[date, time | str | None] | str

_DAY_RE = re.compile(
    r"\b(?P<iso>\d{4}-\d{2}-\d{2})(?!\d)"
    r"|\b(?P<slashed>\d{1,2}/\d{1,2}/\d{4})\b"
    rf"|\b(?P<day>\d{{1,2}})(?:er)?\s*(?P<month>{MONTH_PATTERN})\s*(?P<year>\d{{4}})(?!\d)"
)
# « 10h30 », « 10:30 », et « 10 » dans « de 10 à 11h ».
_TIME = r"(?<![\d:])\d{1,2}(?:\s*(?:h(?:eures?)?|:) ?(?:\d{2})?(?!\d)|(?=\s+a\s+\d{1,2}\s*h))"
# Une plage, ou une heure seule. Le décalage horaire de « 14:00:00+01:00 » n'est pas une heure.
_SPAN_RE = re.compile(
    rf"\bentre\s+({_TIME})\s*et\s+({_TIME})|(?<!:\d\d:\d\d[+-])({_TIME})(?:\s*(?:-|(?:jusqu'\s?)?a)\s*({_TIME}))?"
)


def slot_of(text: str) -> Slot:
    """Le jour et l'heure de début, ou le texte lui-même s'il ne donne pas un seul créneau d'un jour certain."""
    return _read(text)[0]


def _read(text: str) -> tuple[Slot, bool]:
    """(le créneau, le texte en donne aussi la fin)."""
    folded = fold(text)
    itself = " ".join(re.findall(r"[a-z0-9]+", folded))
    found = [(day, match) for match in _DAY_RE.finditer(folded) if (day := _day(match))]
    if len({day for day, _ in found}) != 1:
        return itself, False
    day, match = found[0]
    spans = _spans(folded[: match.start()]) + _spans(folded[match.end() :])
    starts = {start for start, _ in spans}
    if len(starts) > 1:
        return (day, itself), False
    return (day, next(iter(starts), None)), any(end for _, end in spans)


def _spans(text: str) -> list[tuple[time, time | None]]:
    """Les heures de début du texte, chacune avec sa fin si elle est donnée."""
    found = []
    for match in _SPAN_RE.finditer(text):
        start, end = (_time(written) if written else None for written in (match[1] or match[3], match[2] or match[4]))
        if start:
            found.append((start, end))
    return found


def _day(match: re.Match[str]) -> date | None:
    try:
        if match["iso"]:
            return date.fromisoformat(match["iso"])
        if match["slashed"]:
            day, month, year = match["slashed"].split("/")
            return date(int(year), int(month), int(day))
        return date(int(match["year"]), MONTH_NUMBERS[match["month"]], int(match["day"]))
    except ValueError:
        return None


def _time(written: str) -> time | None:
    hour, minute = (int(number) for number in (*re.findall(r"\d+", written), 0)[:2])
    return time(hour, minute) if hour < 24 and minute < 60 else None


def united(texts: Iterable[str]) -> list[str]:
    """Un texte par créneau : le premier qui en donne aussi la fin, sinon le premier donné."""
    slots: dict[Slot, str] = {}
    ended: set[Slot] = set()
    for text in texts:
        slot, has_end = _read(text)
        if slot not in slots or (has_end and slot not in ended):
            slots[slot] = text
        if has_end:
            ended.add(slot)
    timed = {slot[0] for slot in slots if isinstance(slot, tuple) and slot[1]}
    return [text for slot, text in slots.items() if not (isinstance(slot, tuple) and not slot[1] and slot[0] in timed)]


def is_of_hearing(day: date | None, hearing: date | None) -> bool:
    """Une source sans date ne dit pas que ses visites sont celles d'une autre audience."""
    return None in (day, hearing) or day == hearing


def visits_of_hearing(hearing: date | None, offers: Iterable[tuple[date | None, Sequence[str]]]) -> list[str]:
    """Les visites des sources (jour de leur audience, textes) qui annoncent l'audience retenue."""
    return united(text for day, texts in offers if is_of_hearing(day, hearing) for text in texts)

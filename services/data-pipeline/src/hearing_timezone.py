"""Fuseau d'une audience : celui du tribunal qui la tient, à défaut celui du département du bien.

Une source écrit l'heure du lieu de la vente sans dire son fuseau : « 14h » à La Réunion n'est pas « 14h » à Paris.

Les collectivités du Pacifique n'y sont pas : leur jour civil n'est pas celui de Paris, sur lequel comptent le
regroupement des sources, la péremption et l'affichage. Leur heure reste lue comme celle de Paris.
"""

from __future__ import annotations

import re
from datetime import UTC, datetime
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from src.french_dates import PARIS
from src.tribunal_labels import named_court

PARIS_TIMEZONE = PARIS.key
_BY_DEPARTMENT = {
    "971": "America/Guadeloupe",
    "972": "America/Martinique",
    "973": "America/Cayenne",
    "974": "Indian/Reunion",
    "975": "America/Miquelon",
    "976": "Indian/Mayotte",
    "977": "America/St_Barthelemy",
    "978": "America/Marigot",
}
# Seuls tribunaux judiciaires hors d'Europe.
_OVERSEAS_COURTS = tuple(
    (re.compile(rf"(?:{names})\b"), department)
    for names, department in (
        ("basse terre|pointe a pitre|guadeloupe", "971"),
        ("fort de france|martinique", "972"),
        ("cayenne|guyane", "973"),
        ("(?:saint|st) pierre et miquelon", "975"),
        ("(?:saint|st) (?:denis|pierre)|reunion", "974"),
        ("mamoudzou|mayotte", "976"),
    )
)
# Tribunaux de La Réunion, mais aussi communes de Seine-Saint-Denis et de Saint-Pierre-et-Miquelon.
_SHARED_NAME = re.compile(r"(?:saint|st) (?:denis|pierre)\b(?!.*\breunion\b)")


def read_in_paris(moment: datetime, zone: object) -> datetime | None:
    """L'instant que donne la même heure écrite, lue comme une heure de Paris."""
    try:
        return moment.astimezone(ZoneInfo(str(zone))).replace(tzinfo=PARIS).astimezone(UTC)
    except (ZoneInfoNotFoundError, ValueError):
        return None


def hearing_timezone(tribunal: object, department: str | None) -> str:
    court = named_court(tribunal)
    if court and not (department not in (None, "974") and _SHARED_NAME.match(court)):
        department = next((code for pattern, code in _OVERSEAS_COURTS if pattern.match(court)), None)
    return _BY_DEPARTMENT.get(department or "", PARIS_TIMEZONE)

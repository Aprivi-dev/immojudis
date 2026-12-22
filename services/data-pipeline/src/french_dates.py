"""Mois français et fuseau de Paris, partagés par les lectures de dates du pipeline."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

PARIS = ZoneInfo("Europe/Paris")

# Noms écrits, dans l'ordre du calendrier : ``MONTH_NAMES[month - 1]``.
MONTH_NAMES = (
    "janvier", "février", "mars", "avril", "mai", "juin",
    "juillet", "août", "septembre", "octobre", "novembre", "décembre",
)  # fmt: skip

# Numéro du mois, avec et sans accents (« février » et « fevrier »), en minuscules.
MONTH_NUMBERS: dict[str, int] = {
    "janvier": 1,
    "février": 2,
    "fevrier": 2,
    "mars": 3,
    "avril": 4,
    "mai": 5,
    "juin": 6,
    "juillet": 7,
    "août": 8,
    "aout": 8,
    "septembre": 9,
    "octobre": 10,
    "novembre": 11,
    "décembre": 12,
    "decembre": 12,
}

# Abréviations sans point final, avec et sans accents : « janv », « févr », « aoû », « déc ».
MONTH_ABBREVIATIONS: dict[str, int] = {
    "janv": 1,
    "févr": 2,
    "fevr": 2,
    "avr": 4,
    "juil": 7,
    "aoû": 8,
    "aou": 8,
    "sept": 9,
    "oct": 10,
    "nov": 11,
    "déc": 12,
    "dec": 12,
}

# Alternative d'expression régulière des noms complets (aucun n'est le début d'un autre).
MONTH_PATTERN = "|".join(MONTH_NUMBERS)


def civil_time_to_utc(
    parsed: datetime, *, has_time: bool, local_timezone: str, end_of_day: bool = False
) -> datetime | None:
    """Instant d'une heure civile ; sans heure, minuit UTC du jour, ou minuit local suivant avec ``end_of_day``."""
    if not has_time and not end_of_day:
        return parsed.replace(tzinfo=UTC)
    try:
        zone = ZoneInfo(local_timezone)
        if not has_time:
            parsed += timedelta(days=1)  # the local midnight that ends the published day
    except (ZoneInfoNotFoundError, ValueError, TypeError, OverflowError):
        return None
    local = parsed.replace(tzinfo=zone)
    # Neither choose a repeated DST hour nor silently move a nonexistent hour.
    if local.utcoffset() != local.replace(fold=1).utcoffset():
        return None
    result = local.astimezone(UTC)
    if result.astimezone(zone).replace(tzinfo=None) != parsed:
        return None
    return result

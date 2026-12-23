"""Prix et échéance d'une annonce de notaires lus dans sa description quand le JSON ne les donne pas.

Exemples réels (audit du 03/11/2026) :

* « 1ère offre possible : à partir de 887 250,00 euros (honoraires de négociation inclus) » ;
* « Réception des offres du 08/09/2026 17:00 au 09/09/2026 17:00 » : l'échéance d'une vente interactive est la
  fin de la réception des offres ;
* « La réception des offres débutera le mercredi 26 août 2026 à 13h00 et se terminera le jeudi 27 août 2026 à
  13h00 » ;
* « Mercredi 28 octobre 2026 à 14H30 (Dépôt de consignation à 14H00) » : séance d'une vente aux enchères.

Ces lectures ne remplacent jamais une valeur du JSON : elles comblent un champ vide, ou précisent l'heure d'une fin que
le JSON donne au jour seul (``with_text_end_time``).
"""

from __future__ import annotations

import re
from datetime import datetime
from typing import Any

from src.french_dates import MONTH_PATTERN, PARIS
from src.hearing_timezone import PARIS_TIMEZONE
from src.normalize import parse_french_datetime
from src.sources.notaires_price_nature import FIRST_OFFER_NATURE, starting_price_nature
from src.timestamps import sale_window

_AMOUNT = r"(\d{1,3}(?:[ \u00a0\u202f.]\d{3})+|\d{4,})(?:,\d{2})?\s*(?:€|euros?\b)"
_FIRST_OFFER = re.compile(
    rf"\b(?:1\s*(?:[èe]re|re|er)|premi[èe]re)\s+offre\s+possible\s*:?\s*(?:[àa]\s+partir\s+de\s*)?{_AMOUNT}",
    re.I,
)
_STARTING_PRICE = re.compile(rf"\bmise\s+[àa]\s+prix\s*:?\s*(?:de\s+)?{_AMOUNT}", re.I)
# Heure de la journée écrite après un jour. Ni une plage (« 9h-12h »), ni « 24h/24 », ni « 14h : visite du bien ».
_CLOCK = (
    r"(?:[01]?\d|2[0-3])[^\S\n]*(?:[:h][^\S\n]*[0-5]\d(?::[0-5]\d)?|heures?(?:[^\S\n]*[0-5]\d)?|h)\b"
    r"(?![^\S\n]*(?:[-–/àa][^\S\n]*\d{1,2}[^\S\n]*[:h]|/[^\S\n]*\d|:))"
)
_SLASH_DATE = rf"(\d{{1,2}}\s*/\s*\d{{1,2}}\s*/\s*\d{{4}})(?:[^\S\n]*(?:[àa][^\S\n]*)?({_CLOCK}))?"
_OFFER_WINDOW = re.compile(rf"r[ée]ception\s+des\s+offres\s*:?\s*du\s+{_SLASH_DATE}\s+au\s+{_SLASH_DATE}", re.I)
_WEEKDAYS = r"lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche"
_WORD_DATE = rf"(?:(?:{_WEEKDAYS})\s+)?\d{{1,2}}(?:er)?\s+(?:{MONTH_PATTERN})\s+\d{{4}}(?:\s+[àa]\s+\d{{1,2}}\s*[hH:]\s*\d{{0,2}})?"
_OFFERS_END = re.compile(rf"r[ée]ception\s+des\s+offres[^.]{{0,120}}?se\s+terminera\s+le\s+({_WORD_DATE})", re.I)
_OFFERS_START_END = re.compile(
    rf"r[ée]ception\s+des\s+offres\s+d[ée]butera\s+le\s+({_WORD_DATE})\s+et\s+se\s+terminera\s+le\s+({_WORD_DATE})",
    re.I,
)
_SESSION = re.compile(rf"({_WORD_DATE})\s*\(\s*d[ée]p[ôo]t\s+de\s+consignation", re.I)


def text_starting_price(*texts: object) -> tuple[str, str] | None:
    """« Mise à prix : 560 000 euros », sinon « 1ère offre possible : (à partir de) 887 250,00 euros ».

    Renvoie ``(montant, nature)`` avec la nature de ``notaires_price_nature``.
    """
    for pattern, nature in ((_STARTING_PRICE, "mise_a_prix"), (_FIRST_OFFER, FIRST_OFFER_NATURE)):
        for text in texts:
            match = pattern.search(str(text or ""))
            if match:
                return re.sub(r"[ \u00a0\u202f.]", "", match.group(1)), nature
    return None


def notaires_price_fields(transaction: dict[str, Any], description_text: str | None) -> dict[str, Any]:
    """Prix de départ du JSON (mise à prix, première offre, prix minimum), à défaut celui de la description."""
    mise_a_prix, first_offer, minimum = (transaction.get(key) for key in ("miseAPrix", "premierPrix", "prixMin"))
    price = mise_a_prix or first_offer or minimum
    if price:
        return {"starting_price_eur": price, **starting_price_nature(mise_a_prix, first_offer, minimum)}
    from_text = text_starting_price(description_text)
    if from_text is None:
        return {"starting_price_eur": None}
    return {"starting_price_eur": from_text[0], "starting_price_nature": from_text[1]}


def text_offer_window(*texts: object, local_timezone: str = PARIS_TIMEZONE) -> tuple[datetime, datetime, datetime] | None:
    """Réception des offres d'une vente interactive, lue dans la description : (ouverture, clôture, fin annoncée).

    Une fin sans heure clôt à la fin de ce jour, donc à minuit le lendemain ; la fin annoncée garde le jour publié,
    qui est la date de vente.
    """
    for text in (str(value or "") for value in texts):
        window = _OFFER_WINDOW.search(text)
        if window:
            bounds = _slash_text(window.group(1), window.group(2)), _slash_text(window.group(3), window.group(4))
        elif match := _OFFERS_START_END.search(text):
            bounds = match.group(1), match.group(2)
        else:
            continue
        # « du 26 /08/2026 11:00 au 27/06/2026 11:00 » : une clôture avant l'ouverture est une coquille,
        # les offres ne se ferment jamais avant de s'ouvrir ; l'échéance est la plus tardive des deux.
        for start, end in (bounds, bounds[::-1]):
            opens, published_end = (parse_french_datetime(day, local_timezone=local_timezone) for day in (start, end))
            closes = parse_french_datetime(end, local_timezone=local_timezone, end_of_day=True)
            if opens and published_end and closes and opens < closes:
                return opens, closes, published_end
    return None


def text_sale_date(*texts: object, local_timezone: str = PARIS_TIMEZONE) -> str | None:
    """Fin annoncée de la réception des offres, ou séance suivie du dépôt de consignation ; sinon ``None``."""
    window = text_offer_window(*texts, local_timezone=local_timezone)
    if window is not None:
        return window[2].isoformat()
    for text in (str(value or "") for value in texts):
        for pattern in (_OFFERS_END, _SESSION):
            match = pattern.search(text)
            if match and parse_french_datetime(match.group(1)) is not None:
                return re.sub(r"\s+", " ", match.group(1)).strip()
    return None


def with_text_end_time(
    transaction: dict[str, Any], *texts: object, local_timezone: str = PARIS_TIMEZONE
) -> dict[str, Any]:
    """La transaction, dont la fin publiée au jour seul prend l'heure que la description donne pour ce même jour."""
    published = transaction.get("dateFinEncheres")
    day = parse_french_datetime(published)
    if day is None or day == parse_french_datetime(published, end_of_day=True):
        return transaction
    end = _text_end_time(*texts, local_timezone=local_timezone)
    if end is None or end.astimezone(PARIS).date() != day.date():
        return transaction
    return {**transaction, "dateFinEncheres": end.isoformat()}


def _text_end_time(*texts: object, local_timezone: str) -> datetime | None:
    """Fin de la réception des offres, seulement si la description en donne l'heure."""
    window = text_offer_window(*texts, local_timezone=local_timezone)
    if window is not None:
        return window[1] if window[1] == window[2] else None
    for text in texts:
        match = _OFFERS_END.search(str(text or ""))
        if match:
            end = parse_french_datetime(match.group(1), local_timezone=local_timezone)
            closes = parse_french_datetime(match.group(1), local_timezone=local_timezone, end_of_day=True)
            return end if end == closes else None
    return None


def text_offer_schedule(
    schedule: dict[str, Any] | None, *texts: object, local_timezone: str = PARIS_TIMEZONE
) -> dict[str, Any] | None:
    """Calendrier de la source, remplacé par la fenêtre d'offres de la description s'il n'est pas exploitable.

    Une borne absente ou invalide (clôture avant l'ouverture : ``src.timestamps.sale_window``) ne prouve aucune fin :
    sans repli, la rétention (``src.admission.retention_deadline``) ne pourrait jamais clore la vente.
    """
    if sale_window(schedule) is not None:
        return schedule
    window = text_offer_window(*texts, local_timezone=local_timezone)
    if window is None:
        return schedule
    return {"opens_at": window[0].isoformat(), "closes_at": window[1].isoformat(), "source": "notaires.description"}


def _slash_text(day: str, time: str | None) -> str:
    value = re.sub(r"\s+", "", day)
    if time:
        value = f"{value} {re.sub(r'\s+', '', time)}"
    return value

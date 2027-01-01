"""Statut et date d'une vente que plusieurs sources annoncent : une seule décision, prise sur les deux ensemble.

Une source énonce un couple (statut, date). Le couple retenu est toujours celui d'une source ; seule l'heure d'un même
jour peut venir d'une autre. Une interruption (annulation, retrait, report) ne cède qu'à :

* la source qui l'annonçait, relue, qui donne une date sans la mention, si aucune autre ne l'annonce encore ;
* un report plus tardif annoncé par une autre source, y compris une source qui déplace elle-même sa date ;
* une autre audience, plus tardive que celle, passée, que l'interruption visait.

Une source muette ou en retard ne change donc rien.

La fin de la vente ne se décide pas à deux : ``with_known_end`` (créneau affiché) et ``kept_until`` (échéance de garde) se
calculent après la fusion, sur la dernière lecture de toutes les sources (``source_readings.apply_known_ends``).
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, time, timedelta
from decimal import Decimal
from itertools import combinations
from typing import Any

from src.admission import UNKNOWN_END_MARGIN, catalogue_expiry_deadline
from src.french_dates import PARIS
from src.models import OTHER_HEARING_RESULT_KEY, AuctionSale
from src.normalize import normalize_status
from src.timestamps import NEW_HEARING, OPENING, SALE_DATE_ROLE, sale_window

INTERRUPTED = frozenset({"cancelled", "withdrawn", "postponed"})
# Reportée sans nouvelle date : le temps qu'une audience soit fixée et publiée. Même valeur en base :
# ``app_private.postponed_margin``.
POSTPONED_MARGIN = timedelta(days=180)
# Report connu parce qu'une source a déplacé sa propre date : l'interruption qu'il remplace, encore affichée
# ailleurs pour l'ancienne audience, ne revient pas.
REPORT_KEY = "schedule_report"
_DATE_KEYS = (
    "sale_date", "date_precision", "sale_date_precision", "sale_timezone", "source_sale_schedule", SALE_DATE_ROLE,
)
# Ce que la vente brute dit du calendrier : suit toujours le couple retenu.
RAW_SCHEDULE_KEYS = ("status", *_DATE_KEYS)


def civil_day(value: datetime | None) -> date | None:
    if value is None:
        return None
    if value.tzinfo is None:
        value = value.replace(tzinfo=UTC)
    return value.astimezone(PARIS).date()


def has_known_time(value: datetime) -> bool:
    """Vrai si la date porte une heure : un minuit UTC est une date seule (le jour sans l'heure)."""
    utc_value = value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)
    return utc_value.time() != time(0, 0)


@dataclass(frozen=True)
class Statement:
    """Ce qu'une source (ou la vente enregistrée) dit du statut et de la date."""

    status: str
    sale_date: datetime | None
    payload: Mapping[str, Any] = field(default_factory=dict, compare=False)

    @classmethod
    def of(cls, sale: AuctionSale) -> Statement:
        return cls(sale.status, sale.sale_date, dict(sale.raw_payload))

    @property
    def day(self) -> date | None:
        return civil_day(self.sale_date)

    @property
    def window(self) -> tuple[datetime, datetime] | None:
        return sale_window(self.payload.get("source_sale_schedule"))

    @property
    def interrupted(self) -> bool:
        return self.status in INTERRUPTED

    @property
    def announces_a_hearing(self) -> bool:
        return not self.interrupted and self.status not in {"adjudicated", "quarantined"} and not_passed(self)

    @property
    def may_be_replaced_once_passed(self) -> bool:
        return self.sale_date is not None and self.status not in {"cancelled", "withdrawn"}

    def dated_like(self, other: Statement | None) -> Statement:
        """L'énoncé, avec la date que la même source donnait avant s'il n'en donne plus."""
        if self.sale_date is not None or other is None or other.sale_date is None:
            return self
        return with_date_of(self, other)


def with_date_of(statement: Statement, other: Statement) -> Statement:
    """L'énoncé, avec la date de ``other`` et ce qui la décrit."""
    return replace(statement, sale_date=other.sale_date, payload=_with_keys(statement.payload, other.payload, _DATE_KEYS))


def not_passed(statement: Statement) -> bool:
    """L'audience est à venir (une date sans heure vaut jusqu'à la fin de son jour à Paris) ou son créneau court."""
    if statement.sale_date is None:
        return False
    now = datetime.now(UTC)
    if window := statement.window:
        return window[1] > now
    if not has_known_time(statement.sale_date):
        return statement.day >= civil_day(now)
    return statement.sale_date >= now


def disagree(first: Statement, second: Statement) -> bool:
    """Deux jours, ou deux heures connues du même jour. Une seule heure connue n'est pas un désaccord."""
    if first.sale_date is None or second.sale_date is None:
        return False
    if first.day != second.day:
        return True
    timed = has_known_time(first.sale_date) and has_known_time(second.sale_date)
    return timed and first.sale_date != second.sale_date


# Une nouvelle audience vient bien après la première (la surenchère, déjà, se déclare dans les dix jours de l'adjudication) :
# deux dates séparées de moins de dix jours sont une même audience, mal datée par une source.
_SAME_HEARING_DAYS = 10


def _are_close(first: date, second: date) -> bool:
    return abs((first - second).days) < _SAME_HEARING_DAYS


def _is_same_hearing(first: Statement, second: Statement) -> bool:
    """Deux jours proches, ou un créneau de vente en ligne qui couvre l'autre jour."""
    if first.day is None or second.day is None:
        return False
    if _are_close(first.day, second.day):
        return True
    return holds_day(first.window, second.day) or holds_day(second.window, first.day)


def _is_same_passed_hearing(day: date, other: Statement) -> bool:
    return not not_passed(other) and _are_close(other.day, day)


def _concerns_a_former_hearing(interruption: Statement, other: Statement) -> bool:
    """L'interruption porte la date d'une audience passée, et ``other`` en annonce une autre, plus tardive."""
    if interruption.day is None or other.day is None or interruption.day >= other.day or not_passed(interruption):
        return False
    return not _is_same_passed_hearing(interruption.day, other)


def _leaves_a_later_hearing(interruption: Statement, held: Statement, history: History) -> bool:
    """La source interrompt la date qu'elle donnait déjà ; une autre annonce toujours, bien plus tard, celle de la vente."""
    before = history.last_dated
    if not history.still_announced or before is None or before.day is None:
        return False
    dated = interruption.dated_like(before)
    # Sans date, une nouvelle interruption ne vise pas une audience déjà passée : c'est celle à venir.
    about_it = interruption.day is not None or history.repeated or not_passed(dated)
    return about_it and dated.day == before.day and is_well_before(dated, held)


def is_well_before(first: Statement, second: Statement) -> bool:
    """Deux audiences distinctes, la première avant la seconde."""
    if first.day is None or second.day is None:
        return False
    return first.day < second.day and not _is_same_hearing(first, second)


def interruption_back(
    chosen: Statement, stored: Statement, others: Sequence[Statement], *, abandoned: bool
) -> Statement | None:
    """L'interruption qu'une autre source annonce toujours, quand l'audience plus tardive qui la laissait de côté ne tient plus.

    La vente revient au jour interrompu, ou plus aucune source n'annonce son audience (``abandoned``).
    """
    if not chosen.announces_a_hearing or stored.day is None:
        return None
    dated = [other for other in others if other.interrupted and other.day]
    if chosen.day < stored.day:
        # Après un report, une date un peu plus tardive est la nouvelle audience ; après une annulation, un désaccord.
        return next((
            other for other in dated
            if _is_same_hearing(other, chosen) and (other.status != "postponed" or chosen.day <= other.day)
        ), None)
    return next((other for other in dated if abandoned and other.day < chosen.day), None)


@dataclass(frozen=True)
class History:
    """Ce que l'on sait de la source entendue et des autres. Par défaut : première lecture, rien de plus."""

    previous: Statement | None = None
    # Le même, avec la dernière date que la source donnait si elle n'en donne plus.
    last_dated: Statement | None = None
    # La source n'a fait que répéter ce qu'elle disait.
    repeated: bool = False
    # La fiche a été lue à ce passage : une vignette sans mention ne rétablit rien.
    reread: bool = True
    # Interruption annoncée par la dernière lecture d'une autre source.
    announced_elsewhere: Statement | None = None
    # La dernière lecture d'une autre source annonce, à venir, la date de la vente.
    still_announced: bool = False
    # Les dernières lectures de toutes les autres sources sont connues.
    others_known: bool = False
    # La page n'avait encore jamais contribué à la vente.
    new_page: bool = False


def settle(held: Statement, heard: Statement, history: History, *, prevails: bool) -> Statement:
    """Le couple retenu entre celui de la vente (``held``) et celui de la source entendue (``heard``).

    ``prevails`` : entre deux énoncés ordinaires, le nouveau l'emporte.
    """
    if heard.status == "quarantined":
        return heard.dated_like(held) if prevails else held
    if heard.interrupted:
        if not held.interrupted and (
            _concerns_a_former_hearing(heard, held) or _leaves_a_later_hearing(heard, held, history)
        ):
            return held
        heard = heard.dated_like(history.previous)
        return heard if _interrupts(held, heard, history) else held
    if held.interrupted:
        return _after_interruption(held, heard, history)
    if heard.sale_date is None:
        return held
    if held.sale_date is None:
        return heard
    if held.day != heard.day and (held.status == "adjudicated") != (heard.status == "adjudicated"):
        # Un résultat ne vaut que pour l'audience dont il porte la date : une surenchère se tient après lui.
        result, other = (held, heard) if held.status == "adjudicated" else (heard, held)
        if other.day > result.day:
            return result if _is_same_passed_hearing(result.day, other) else other
    if (held.status == "past") != (heard.status == "past"):
        # Une date passée ne clôt pas la vente tant qu'une autre source en annonce une à venir.
        passed, open_one = (held, heard) if held.status == "past" else (heard, held)
        if passed.day != open_one.day:
            return open_one
    if history.repeated:
        return held
    if held.day != heard.day:
        return heard if prevails else held
    if "adjudicated" in {held.status, heard.status}:
        prevails = heard.status == "adjudicated"
    chosen, other = (heard, held) if prevails else (held, heard)
    return _with_time(chosen, other)


def _after_interruption(held: Statement, heard: Statement, history: History) -> Statement:
    """``heard`` ne mentionne pas l'interruption retenue."""
    if heard.sale_date is None:
        return held
    announced = history.announced_elsewhere
    undated = announced is not None and announced.sale_date is None
    if _reports(held, heard, history) or (_concerns_a_former_hearing(held, heard) and not undated):
        return heard
    if not history.reread:
        return held
    own = _same_speaker(held, history)
    if announced is not None:
        return announced if own else held
    return heard if own or history.others_known else held


def _with_time(chosen: Statement, other: Statement) -> Statement:
    """Même jour, une seule heure connue : ce n'est pas un désaccord.

    Petites Affiches publie souvent le jour seul (minuit UTC) d'une vente que Vench donne à 14 h : la date seule ne
    doit pas écraser l'heure.
    """
    if has_known_time(chosen.sale_date) or not has_known_time(other.sale_date):
        return chosen
    return with_date_of(chosen, other)


def holds_day(window: tuple[datetime, datetime] | None, day: date | None) -> bool:
    """Le créneau couvre ce jour, ouverture et clôture comprises."""
    return bool(window and day) and civil_day(window[0]) <= day <= civil_day(window[1])


def with_known_end(kept: Statement, said: Iterable[Statement]) -> Statement:
    """Le couple retenu, avec ce que les dernières lectures (``said``) disent de la fin de son audience.

    Un créneau qui contient le jour retenu décrit la même vente, même si ce jour n'est pas celui de l'ouverture ; la clôture
    la plus tardive l'emporte. Un créneau que plus personne ne donne disparaît.
    """
    if kept.day is None or kept.status == "adjudicated":
        return kept
    said = [one for one in said if one.interrupted == kept.interrupted and one.status != "adjudicated"]
    windows = [(window, one) for one in said if one.day and (window := one.window)]
    around = [(window, one) for window, one in windows if one.day == kept.day or holds_day(window, kept.day)]
    if around:
        (_, closes), last = max(around, key=lambda found: (found[0][1], -found[0][0].timestamp()))
        # La date passée d'une autre source ne clôt pas un créneau qui court.
        reopened = kept.status == "past" and closes > datetime.now(UTC)
        keys = RAW_SCHEDULE_KEYS if reopened else _DATE_KEYS
        status = last.status if reopened else kept.status
        return Statement(status, last.sale_date, _with_keys(kept.payload, last.payload, keys))
    payload = dict(kept.payload)
    if kept.window:
        del payload["source_sale_schedule"]
    roles = {one.payload.get(SALE_DATE_ROLE) for one in said if one.day == kept.day}
    role = next((role for role in (OPENING, NEW_HEARING) if role in roles), None)
    if role or SALE_DATE_ROLE in payload:
        payload[SALE_DATE_ROLE] = role
    return replace(kept, payload=payload)


def kept_until(pages: Sequence[AuctionSale], withdrawn_closings: Iterable[datetime]) -> datetime | None:
    """L'instant avant lequel la vente n'est pas supprimée : la plus tardive des fins annoncées, marges comprises.

    ``pages`` : ce que chaque source donnait à sa dernière lecture ; ``withdrawn_closings`` : la dernière clôture annoncée
    d'une source qui n'en donne plus. L'ordre des sources ne compte pas.
    """
    said = [Statement.of(page) for page in pages]
    margin = UNKNOWN_END_MARGIN if any(_dispute(*pair) for pair in combinations(said, 2)) else timedelta()
    latest = max((one.day for one in said if one.day), default=None)
    ends = [
        end + max(margin, _own_margin(one, latest))
        for page, one in zip(pages, said, strict=True)
        if (end := catalogue_expiry_deadline(page, policy="end_of_local_day"))
    ]
    return max([*ends, *withdrawn_closings], default=None)


def _dispute(first: Statement, second: Statement) -> bool:
    """Deux dates en désaccord. Une date que le créneau de l'autre couvre dit la même vente."""
    covered = holds_day(first.window, second.day) or holds_day(second.window, first.day)
    return disagree(first, second) and not covered


def _own_margin(statement: Statement, latest: date | None) -> timedelta:
    """``latest`` : le jour le plus tardif de toutes les sources. Plus tardif que celui du report, c'est la nouvelle date."""
    role = statement.payload.get(SALE_DATE_ROLE)
    if statement.status == "postponed" and role != NEW_HEARING and statement.day == latest:
        return POSTPONED_MARGIN
    return UNKNOWN_END_MARGIN if role == OPENING and statement.window is None else timedelta()


def _reports(held: Statement, heard: Statement, history: History) -> bool:
    """Une date plus tardive : la suite d'un report, ou l'audience que la source a elle-même déplacée."""
    if held.day is not None and heard.day <= held.day:
        return False
    previous = history.previous
    moved = previous is not None and previous.day is not None and heard.day > previous.day
    # Un report sans date attend celle qu'une nouvelle page apporte ; une date déjà connue est l'ancienne.
    return moved or (held.status == "postponed" and (held.day is not None or history.new_page))


def _interrupts(held: Statement, heard: Statement, history: History) -> bool:
    if not held.interrupted:
        return not _is_outdated(held, heard, history)
    if history.announced_elsewhere is None and _same_speaker(held, history):
        return True
    if held.day is None:
        return heard.day is not None
    if heard.day is None:
        return False
    if heard.day != held.day:
        return heard.day > held.day
    return heard.status != "postponed" and held.status == "postponed"


def _same_speaker(held: Statement, history: History) -> bool:
    """La source entendue est celle qui avait donné le couple de la vente."""
    previous = history.previous
    return previous is not None and (previous.status, previous.day) == (held.status, held.day)


def _is_outdated(held: Statement, heard: Statement, history: History) -> bool:
    """L'interruption vise une audience que la vente a déjà remplacée par une plus tardive."""
    if held.day is None:
        return False
    report = held.payload.get(REPORT_KEY)
    reported = isinstance(report, Mapping) and report.get("to") == held.day.isoformat()
    if heard.day is None:
        return reported and history.repeated
    return heard.day < held.day and (heard.status == "postponed" or reported)


def _with_keys(target: Mapping[str, Any], source: Mapping[str, Any], keys: tuple[str, ...]) -> dict[str, Any]:
    kept = {key: value for key, value in target.items() if key not in keys}
    return {**kept, **{key: source[key] for key in keys if key in source}}


def apply(sale: AuctionSale, chosen: Statement, held: Statement, source_url: str) -> None:
    """Écrit le couple retenu sur la vente, avec les clés brutes qui le décrivent (la rétention les lit)."""
    sale.status = chosen.status
    sale.sale_date = chosen.sale_date
    payload = _with_keys(sale.raw_payload, chosen.payload, RAW_SCHEDULE_KEYS)
    report = held.payload.get(REPORT_KEY)
    if held.interrupted and not chosen.interrupted and chosen.day and (held.day is None or chosen.day > held.day):
        former = held.day.isoformat() if held.day else None
        report = {"source_url": source_url, "from": former, "to": chosen.day.isoformat()}
    if isinstance(report, Mapping) and chosen.day and report.get("to") == chosen.day.isoformat():
        payload[REPORT_KEY] = dict(report)
    else:
        payload.pop(REPORT_KEY, None)
    sale.raw_payload = payload


@dataclass(frozen=True)
class Result:
    """Un prix d'adjudication annoncé, et le jour de l'audience dont il est le résultat (s'il est donné)."""

    day: date | None
    price: Decimal

    @classmethod
    def announced(cls, sales: Iterable[AuctionSale]) -> list[Result]:
        return [
            cls(civil_day(sale.sale_date), sale.adjudication_price_eur) for sale in sales if sale.adjudication_price_eur
        ]


def apply_result(sale: AuctionSale, announced: Sequence[Result]) -> None:
    """Ne laisse sur la vente que le prix d'adjudication de son audience.

    Un prix sans date, ou que personne n'annonce (une pièce, une source dont la lecture est perdue), reste.
    """
    kept = Statement.of(sale)
    if kept.day is None or not announced:
        return

    def is_of_the_hearing(result: Result) -> bool:
        return result.day in (None, kept.day) or _is_same_passed_hearing(result.day, kept)

    of_the_hearing = [result.price for result in announced if is_of_the_hearing(result)]
    of_another = [result.price for result in announced if not is_of_the_hearing(result)]
    price = sale.adjudication_price_eur
    if price is None or (price in of_another and price not in of_the_hearing):
        price = next(iter(of_the_hearing), None)
    sale.adjudication_price_eur = price
    payload = {name: value for name, value in sale.raw_payload.items() if name != OTHER_HEARING_RESULT_KEY}
    sale.raw_payload = payload if price is not None else {**payload, OTHER_HEARING_RESULT_KEY: True}


def without_quarantine(held: Statement, announced: Statement | None) -> Statement:
    """Une vente mise de côté a perdu son statut : celui d'une interruption annoncée, sinon celui de sa date."""
    if held.status != "quarantined":
        return held
    if announced is not None:
        return announced
    return replace(held, status=normalize_status(None, held.sale_date))

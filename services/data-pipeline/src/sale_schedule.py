"""Statut et date d'une vente que plusieurs sources annoncent : une seule décision, prise sur les deux ensemble.

Une source énonce un couple (statut, date). Le couple retenu est toujours celui d'une source ; seule l'heure d'un même
jour peut venir d'une autre. Une interruption (annulation, retrait, report) ne cède qu'à :

* la source qui l'annonçait, relue, qui donne une date sans la mention, si aucune autre ne l'annonce encore ;
* un report plus tardif annoncé par une autre source, y compris une source qui déplace elle-même sa date ;
* une autre audience, plus tardive que celle, passée, que l'interruption visait.

Une source muette ou en retard ne change donc rien.
"""

from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime, time
from decimal import Decimal
from typing import Any

from src.french_dates import PARIS
from src.models import OTHER_HEARING_RESULT_KEY, AuctionSale
from src.normalize import normalize_status
from src.timestamps import OPENING, SALE_DATE_ROLE, sale_window

INTERRUPTED = frozenset({"cancelled", "withdrawn", "postponed"})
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
    def interrupted(self) -> bool:
        return self.status in INTERRUPTED

    @property
    def may_be_replaced_once_passed(self) -> bool:
        return self.sale_date is not None and self.status not in {"cancelled", "withdrawn"}

    def dated_like(self, other: Statement | None) -> Statement:
        """L'énoncé, avec la date que la même source donnait avant s'il n'en donne plus."""
        if self.sale_date is not None or other is None or other.sale_date is None:
            return self
        return replace(self, sale_date=other.sale_date, payload=_with_keys(self.payload, other.payload, _DATE_KEYS))


def not_passed(statement: Statement) -> bool:
    """L'audience est à venir (une date sans heure vaut jusqu'à la fin de son jour à Paris)."""
    if statement.sale_date is None:
        return False
    now = datetime.now(UTC)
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


# La surenchère se déclare dans les dix jours de l'adjudication et la nouvelle audience vient bien après : deux audiences
# passées séparées de moins de dix jours sont une même audience, mal datée par une source.
_OUTBID_DAYS = 10


def _is_same_passed_hearing(day: date, other: Statement) -> bool:
    return not not_passed(other) and abs((other.day - day).days) < _OUTBID_DAYS


def _concerns_a_former_hearing(interruption: Statement, other: Statement) -> bool:
    """L'interruption porte la date d'une audience passée, et ``other`` en annonce une autre, plus tardive."""
    if interruption.day is None or other.day is None or interruption.day >= other.day or not_passed(interruption):
        return False
    return not _is_same_passed_hearing(interruption.day, other)


@dataclass(frozen=True)
class History:
    """Ce que l'on sait de la source entendue et des autres. Par défaut : première lecture, rien de plus."""

    previous: Statement | None = None
    # La source n'a fait que répéter ce qu'elle disait.
    repeated: bool = False
    # La fiche a été lue à ce passage : une vignette sans mention ne rétablit rien.
    reread: bool = True
    # Interruption annoncée par la dernière lecture d'une autre source.
    announced_elsewhere: Statement | None = None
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
        if not held.interrupted and _concerns_a_former_hearing(heard, held):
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
        # Une date passée ne clôt pas la vente tant qu'une autre source en annonce une à venir, ou un créneau qui court.
        passed, open_one = (held, heard) if held.status == "past" else (heard, held)
        if passed.day != open_one.day or (_window(passed) is None and _is_running(open_one)):
            return open_one
    if history.repeated:
        return held
    if held.day != heard.day:
        return heard if prevails else held
    if "adjudicated" in {held.status, heard.status}:
        prevails = heard.status == "adjudicated"
    chosen, other = (heard, held) if prevails else (held, heard)
    return _with_known_end(_with_known_end(_with_time(chosen, other), chosen), other)


def _window(statement: Statement) -> tuple[datetime, datetime] | None:
    return sale_window(statement.payload.get("source_sale_schedule"))


def _is_running(statement: Statement) -> bool:
    window = _window(statement)
    return window is not None and window[1] > datetime.now(UTC)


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
    return replace(chosen, sale_date=other.sale_date, payload=_with_keys(chosen.payload, other.payload, _DATE_KEYS))


def _with_known_end(chosen: Statement, other: Statement) -> Statement:
    """Le couple retenu, avec ce que l'autre énoncé de la même audience sait de sa fin.

    La clôture la plus tardive l'emporte, avec les clés de date qui la décrivent : une relecture partielle ou une source sans
    créneau ne raccourcit pas la vente. Sans créneau, une date dite « ouverture » par l'un des deux le reste.
    """
    if chosen.day is None or chosen.day != other.day or chosen.interrupted != other.interrupted:
        return chosen
    if "adjudicated" in {chosen.status, other.status}:
        return chosen
    known, told = _window(chosen), _window(other)
    if told is not None and (known is None or told[1] > known[1]):
        return replace(chosen, sale_date=other.sale_date, payload=_with_keys(chosen.payload, other.payload, _DATE_KEYS))
    role, told_role = chosen.payload.get(SALE_DATE_ROLE), other.payload.get(SALE_DATE_ROLE)
    if known is None and told_role and (not role or told_role == OPENING):
        return replace(chosen, payload={**chosen.payload, SALE_DATE_ROLE: told_role})
    return chosen


def with_reread_facts(
    chosen: Statement, heard: Statement, spoken: Statement | None, others: Iterable[Statement] = ()
) -> Statement:
    """Le couple retenu, avec ce que toutes les sources savent de la fin de la même audience.

    Deux énoncés de même statut et de même date sont égaux, quel que soit leur créneau : une prolongation serait perdue.
    ``spoken`` : l'énoncé précédent de la source entendue ; ``others`` : ceux des autres sources.
    """
    if _takes_back_the_role(chosen, heard, spoken):
        chosen = replace(chosen, payload={**chosen.payload, SALE_DATE_ROLE: None})
    for statement in (heard, *others):
        chosen = _with_known_end(chosen, statement)
    return chosen


def _takes_back_the_role(chosen: Statement, heard: Statement, spoken: Statement | None) -> bool:
    """La source qui disait ce que la date désigne ne le dit plus.

    Un report qui perd sa nouvelle date affiche de nouveau l'ancienne : la date entendue ne compte pas.
    """
    role = chosen.payload.get(SALE_DATE_ROLE)
    if not role or spoken is None or (spoken.status, spoken.day) != (chosen.status, chosen.day):
        return False
    if spoken.payload.get(SALE_DATE_ROLE) != role or heard.payload.get(SALE_DATE_ROLE) == role:
        return False
    if chosen.interrupted:
        return heard.interrupted
    return heard.status == chosen.status and heard.day in {None, chosen.day}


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

"""Date d'audience reçue d'un contact et acceptée : elle tient tant que les sites répètent ce qu'ils affichaient alors.

L'acceptation (en base, migration 20270104155000) écrit la date sur la vente et sa trace dans ``raw_payload``. Une lecture
recalcule la date d'après les seules sources : sans cette règle, elle remettrait l'ancienne. La trace fait foi : la
retirer de la ligne enregistrée suffit pour que la date ne soit plus gardée.

La première lecture qui suit note dans la trace ce que chaque site affichait à l'acceptation (``Shown``). Cette référence
ne change plus : elle se complète si elle était inconnue, et retient quel site a confirmé la date acceptée. Dès qu'un site
publie une autre date, la trace part et la règle ordinaire reprend, définitivement.

Ce module dit ce que la règle décide ; ``source_readings.apply_known_ends`` l'applique, seul endroit où la date est
rétablie.
"""

from __future__ import annotations

from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, time
from typing import Any

from src.models import AuctionSale
from src.normalize import parse_french_datetime, source_sale_timezone
from src.sale_schedule import Statement, civil_day, holds_day, not_passed, with_date_of
from src.timestamps import KEPT_UNTIL, NEW_HEARING, SALE_DATE_ROLE, aware_timestamp

# Même écriture que la base, sauf la référence.
_FACTS, _FACT = "information_agent_verified_facts", "sale_date"
_SHOWN = "shown_at_acceptance"

Site = tuple[str, str]


@dataclass(frozen=True)
class Shown:
    """Le dernier jour et la dernière clôture qu'un site affichait. Une clé absente : on ne le sait pas.

    ``confirmed`` : il a publié depuis la date acceptée ; revenir à l'ancienne est alors une autre date.
    """

    facts: Mapping[str, str | None]
    confirmed: bool = False

    @classmethod
    def of(cls, day: date | None, closes: datetime | None) -> Shown:
        return cls({"day": day.isoformat() if day else None, "closes": closes.isoformat() if closes else None})

    @property
    def is_undated(self) -> bool:
        """Le site n'affichait aucune date : la première qu'il donne peut être l'ancienne, déjà affichée ailleurs."""
        return not self.confirmed and "day" in self.facts and self.day is None

    def known_part(self) -> Shown:
        return Shown({name: value for name, value in self.facts.items() if value})

    @property
    def day(self) -> date | None:
        return date.fromisoformat(value) if (value := self.facts.get("day")) else None

    @property
    def closes(self) -> datetime | None:
        return aware_timestamp(self.facts.get("closes"))

    def is_repeated_by(self, now: Statement) -> bool:
        """Une date ou un créneau que la page ne donne plus ne dit rien d'une autre date : lecture partielle."""
        if self.confirmed:
            return now.day is None
        same_day = now.day is None or "day" not in self.facts or now.day == self.day
        return same_day and (
            now.window is None or "closes" not in self.facts or civil_day(now.window[1]) == civil_day(self.closes)
        )

    def completed_by(self, now: Statement) -> Shown:
        given = Shown.of(now.day, now.window[1] if now.window else None).known_part()
        return replace(self, facts={**given.facts, **self.facts})

    def closing_around(self, day: date) -> datetime | None:
        """La clôture du créneau affiché, s'il couvre ce jour."""
        return self.closes if self.day and self.closes and self.day <= day <= civil_day(self.closes) else None


def answer(sale: AuctionSale) -> Mapping[str, Any] | None:
    """La trace de la date acceptée, si la vente porte encore cette date : sinon une lecture l'a déjà remplacée."""
    facts = sale.raw_payload.get(_FACTS)
    found = facts.get(_FACT) if isinstance(facts, Mapping) else None
    if not isinstance(found, Mapping):
        return None
    day = accepted_day(found)
    return found if day is not None and day == civil_day(sale.sale_date) else None


def accepted_day(found: Mapping[str, Any]) -> date | None:
    value = found.get("value")
    try:
        return date.fromisoformat(str(value.get("value"))[:10]) if isinstance(value, Mapping) else None
    except ValueError:
        return None


def noted_reference(found: Mapping[str, Any]) -> dict[Site, Shown] | None:
    """Ce que les sites affichaient à l'acceptation, si une lecture l'a déjà noté."""
    if _SHOWN not in found:
        return None
    return {
        (item["source_url"], item["source_name"]): Shown(
            {name: item[name] for name in ("day", "closes") if name in item}, item.get("confirmed", False)
        )
        for item in found[_SHOWN]
    }


def with_answer(
    payload: Mapping[str, Any], found: Mapping[str, Any], reference: Mapping[Site, Shown], *, same_sale: bool
) -> dict[str, Any]:
    """``same_sale`` : la réponse est celle de cette vente. Sinon son dossier part avec le doublon supprimé, et seul ce
    qui applique la règle suit."""
    trace = {name: value for name, value in found.items() if same_sale or name in {"value", "received_at"}}
    trace[_SHOWN] = [
        {"source_url": url, "source_name": name, **shown.facts, **({"confirmed": True} if shown.confirmed else {})}
        for (url, name), shown in reference.items()
    ]
    return {**payload, _FACTS: {**(payload.get(_FACTS) or {}), _FACT: trace}}


def before_answer(sale: AuctionSale, readings: Sequence[Statement]) -> Statement:
    """Le couple de la vente avant l'acceptation, qui n'a changé que sa date.

    La vente brute garde le texte de l'ancienne date ; la lecture (``readings``) du même jour dit ce qui la décrit.
    """
    facts = {name: fact for name, fact in sale.raw_payload[_FACTS].items() if name != _FACT}
    payload = {name: value for name, value in sale.raw_payload.items() if name not in {_FACTS, "date_precision"}}
    if facts:
        payload[_FACTS] = facts
    written = parse_french_datetime(payload.get("sale_date"), local_timezone=source_sale_timezone(payload))
    former = Statement(sale.status, written, payload)
    if described := next((one for one in readings if one.day and one.day == former.day), None):
        former = with_date_of(former, described)
    if former.day and former.status in {"upcoming", "past"}:
        former = replace(former, status="upcoming" if not_passed(former) else "past")
    return former


def reference_after(
    reference: Mapping[Site, Shown], now: Mapping[Site, Statement], accepted: date
) -> dict[Site, Shown] | None:
    """La référence après ces lectures ; ``None`` si l'un des sites publie une autre date."""
    days = {shown.day for shown in reference.values()} - {None}
    after = dict(reference)
    for site, statement in now.items():
        known = next((name for name in (site, (site[0], "")) if name in reference), None)
        if statement.day == accepted:
            after[known or site] = replace(reference[known] if known else Shown({}), confirmed=True)
        elif holds_day(statement.window, accepted):
            continue
        elif known is None or reference[known].is_undated:
            if _is_new(statement, days):
                return None
        elif reference[known].is_repeated_by(statement):
            after[known] = reference[known].completed_by(statement)
        else:
            return None
    return after


def _is_new(statement: Statement, days: Collection[date]) -> bool:
    """Un site ajouté ensuite, ou alors sans date, n'annonce une autre audience que si elle est à venir et jamais affichée."""
    return not_passed(statement) and statement.day not in days


def at_accepted_day(
    ordinary: Statement, said: Sequence[Statement], reference: Mapping[Site, Shown], accepted: date
) -> Statement:
    """Le couple de la règle ordinaire, porté au jour accepté avec les mêmes effets qu'à l'acceptation.

    Un site qui donne ce jour donne aussi son heure. Un site en retard peut dire passée ou adjugée l'ancienne audience :
    la nouvelle reste à venir. Une annulation, un retrait ou un report restent.
    """
    if ordinary.day == accepted:
        return ordinary
    if confirmed := next((one for one in said if one.day == accepted), None):
        moved = with_date_of(ordinary, confirmed)
        # La vente brute garde le texte de l'ancienne date (``before_answer``).
        payload = {name: value for name, value in moved.payload.items() if name != "sale_date"}
        if "sale_date" in ordinary.payload:
            payload["sale_date"] = ordinary.payload["sale_date"]
        moved = replace(moved, payload=payload)
    else:
        payload = {**ordinary.payload, "date_precision": "day"}
        if ordinary.status == "postponed":
            payload[SALE_DATE_ROLE] = NEW_HEARING
        if not holds_day(ordinary.window, accepted):
            payload = {name: value for name, value in payload.items() if name not in {"source_sale_schedule", KEPT_UNTIL}}
            # Une page lue sans son créneau ne raccourcit pas la garde d'un jour qu'il couvrait.
            closings = [closes for shown in reference.values() if (closes := shown.closing_around(accepted))]
            if closings:
                payload[KEPT_UNTIL] = max(closings).astimezone(UTC).isoformat()
        moved = replace(ordinary, sale_date=datetime.combine(accepted, time(), UTC), payload=payload)
    closed_by_the_former = moved.status in {"past", "adjudicated"} and not_passed(moved)
    return replace(moved, status="upcoming") if closed_by_the_former else moved

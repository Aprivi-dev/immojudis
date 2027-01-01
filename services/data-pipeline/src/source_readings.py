"""Dernière lecture de chaque source d'une vente, et part de chacune dans ses valeurs.

La ligne enregistrée ne dit pas de quelle source vient chaque valeur. Chaque observation garde donc, à côté de la vente
brute, les faits que sa page donnait (``READING_KEY``), normalisés au moment de la lecture. D'où la règle de relecture :
une source qui se répète ne change rien ; une source qui change retire ce qu'elle seule avait apporté, puis apporte sa
nouvelle valeur ; une page déjà connue dont la lecture précédente est perdue ne remplace pas ce qu'une autre source
donne encore.

« Se répète » se juge sur le contenu lu, jamais sur des heures : les faits, ou l'empreinte de la page. Une observation
dont l'empreinte n'est plus celle de la dernière preuve de lecture est inconnue ; une ligne d'avant, sans faits
enregistrés, est relue une fois par ``normalize_sale``.
"""

from __future__ import annotations

import hashlib
import json
import logging
import math
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from copy import deepcopy
from dataclasses import dataclass, field, replace
from datetime import UTC, date, datetime
from decimal import Decimal
from functools import cached_property
from typing import Any

from src import accepted_date
from src.accepted_date import Shown
from src.admission import MAIN_SOURCE_LOTS_KEY, multi_lot_quarantine
from src.base_reads import SOURCE_SNAPSHOT_KEY, relayed_fields, snapshot_relayed_fields, was_reread
from src.dedupe import (
    APP_SURFACE_LABELS,
    LOCATION_FIELDS,
    exact_surface_for,
    field_authority,
    is_empty,
    is_vague,
    merge_lawyer,
    named_internal_contacts,
    observation_summary,
    record_conflict,
    same_lawyer,
    street_class,
)
from src.known_schedule import completed_card
from src.models import OTHER_HEARING_RESULT_KEY, AuctionSale
from src.normalize import normalize_sale
from src.null_text import clean_text
from src.personal_data import SALE_TEXT_COLUMNS, redact_email_addresses, redact_payload, redact_personal_text
from src.sale_procedure import apply_sale_window, date_role_of_page
from src.sale_schedule import (
    POSTPONED_MARGIN,
    RAW_SCHEDULE_KEYS,
    History,
    Result,
    Statement,
    apply_result,
    civil_day,
    disagree,
    has_known_time,
    holds_day,
    interruption_back,
    is_well_before,
    kept_until,
    not_passed,
    settle,
    with_known_end,
    without_quarantine,
)
from src.sale_schedule import apply as apply_schedule
from src.timestamps import KEPT_UNTIL, OPENING, SALE_DATE_ROLE, assumed_utc_timestamp, aware_timestamp, sale_window
from src.visit_slots import is_of_hearing, slot_of, united

LOGGER = logging.getLogger(__name__)

SourceKey = tuple[str, str]
PageContent = tuple[SourceKey, str]

READING_KEY = "reading"
# Ce que la chaîne ajoute à la vente brute après la lecture de la page : jamais un fait de la source.
_ENRICHMENT_PREFIXES = ("llm_", "pdf_", "document_", "superseded_", "investment_", "qualification_")
_ENRICHMENT_KEYS = frozenset({
    KEPT_UNTIL, OTHER_HEARING_RESULT_KEY, "geocode", "land_surface_extraction", "merged_sources", "observations", "source_checks", "source_checks_by_source",
    "source_conflicts", "starting_price_extraction", "surface_analysis", "surface_extraction", "tribunal_assignment",
})
_REDACTED_TEXTS = frozenset(SALE_TEXT_COLUMNS)
# Clés brutes que l'identité et le calendrier lisent sur une lecture.
_KEPT_RAW_KEYS = ("lot_number", "lot_id", *RAW_SCHEDULE_KEYS)
# Seuls faits qu'une vignette donne quand la fiche n'a pas pu être lue (``sources.common.listing_signature``), avec le
# statut et la date. Le reste y est abrégé, ou repris de la vente enregistrée.
_CARD_FACT = "starting_price_eur"


@dataclass(frozen=True)
class _Fact:
    """Des colonnes qui disent une seule chose (``columns``) et celles qui la décrivent (``followers``)."""

    columns: tuple[str, ...]
    followers: tuple[str, ...] = ()


_LAWYER = _Fact(("lawyer_name", "lawyer_contact"))
_APP_SURFACE = _Fact(("app_surface_m2",), APP_SURFACE_LABELS)
_FACTS = (
    _Fact(("tribunal",), ("tribunal_code",)),
    _Fact(("department",)),
    _Fact(("city",)),
    _Fact(("postal_code",)),
    _Fact(("address",), ("latitude", "longitude")),
    _Fact(("property_type",)),
    _Fact(("title",)),
    _Fact(("description",)),
    _Fact(("surface_m2",)),
    _Fact(("habitable_surface_m2",)),
    _Fact(("land_surface_m2",)),
    _Fact(("carrez_surface_m2",)),
    _APP_SURFACE,
    _Fact(("rooms_count",)),
    _Fact(("bedrooms_count",)),
    _Fact(("bathrooms_count",)),
    _Fact(("parking_count",)),
    _Fact(("has_garden",)),
    _Fact(("has_terrace",)),
    _Fact(("has_garage",)),
    _Fact(("has_pool",)),
    _Fact(("has_air_conditioning",)),
    _Fact(("has_double_glazing",)),
    _Fact(("starting_price_eur",)),
    _LAWYER,
    _Fact(("adjudication_price_eur",)),
    _Fact(("occupancy_status",)),
    _Fact(("risk_notes",)),
)
_SCHEDULE = _Fact(("sale_date",), ("status",))
# Faits dont le retour à l'identique, après une absence, n'est pas un changement.
_RETURNING = (*_FACTS, _SCHEDULE)
_SURFACES = frozenset({
    "surface_m2", "habitable_surface_m2", "land_surface_m2", "carrez_surface_m2", "app_surface_m2",
})
# Par version, les faits (première colonne) dont la règle de lecture a changé. Ajouter une version à chaque changement
# d'une règle (``normalize_sale`` et ce qu'elle appelle, ``_published_by_page``) ou de la forme d'une lecture, avec tous
# les faits touchés ; tous (``_ALL_FACTS``) dans le doute. Les lectures d'avant sont refaites pour ces faits-là, absences
# comprises. Les autres gardent leur valeur et leur absence : la page enregistrée ne dit ni ce qu'une source a cessé de
# donner, ni le prix ou la date qu'une vignette a annoncés depuis ; les oublier ferait passer un ancien prix pour neuf.
_ALL_FACTS = frozenset(fact.columns[0] for fact in _RETURNING)
_CHANGED_FACTS = {2: _ALL_FACTS, 3: _SURFACES, 4: frozenset({"occupancy_status"})}
READING_VERSION = max(_CHANGED_FACTS)
# Colonnes que la fusion décide source par source. Les autres (scores, préparation) se recalculent.
SOURCED_COLUMNS = (
    *(column for fact in _FACTS for column in (*fact.columns, *fact.followers)), "status", "sale_date", "documents",
    "visit_dates",
)


@dataclass(frozen=True)
class Absence:
    """Un fait que la page ne donne plus. La vente l'a perdu ; son retour à l'identique n'est pas une nouvelle."""

    given: AuctionSale  # la vente telle que la page la donnait en dernier avec ce fait
    replaced_by: AuctionSale | None = None  # la vente qui a pris la valeur d'une autre source à cause de l'absence


def _dumped(sale: AuctionSale, columns: set[str]) -> dict[str, Any]:
    facts = sale.model_dump(mode="json", include=columns, exclude_none=True)
    for name in _REDACTED_TEXTS & facts.keys():
        facts[name] = _canonical(name, facts[name])
    return {name: value for name, value in facts.items() if not is_empty(value)}


def _kept_raw(sale: AuctionSale) -> dict[str, Any]:
    raw = sale.raw_payload
    # Un rôle vide est une réponse (la date n'est pas une ouverture) ; son absence, une lecture d'avant ce champ.
    return {
        name: raw[name] for name in _KEPT_RAW_KEYS
        if raw.get(name) is not None or (name == SALE_DATE_ROLE and name in raw)
    }


def _loaded(key: SourceKey, facts: Mapping[str, Any], raw: Mapping[str, Any]) -> AuctionSale:
    return AuctionSale.model_validate(
        {**facts, "source_url": key[0], "source_name": key[1], "raw_payload": dict(raw)}
    )


@dataclass(frozen=True)
class Reading:
    """Ce qu'une source donnait à sa dernière lecture."""

    facts: AuctionSale
    read_at: datetime | None = None
    fingerprint: str | None = None
    # Champs que la page ne donnait pas et que la collecte a repris de la vente enregistrée.
    relayed: frozenset[str] = field(default_factory=frozenset)
    # Faits que la page a donnés et ne donne plus, par première colonne.
    absent: Mapping[str, Absence] = field(default_factory=dict)
    # Dernière clôture que la page annonçait, si elle n'en donne plus : une lecture partielle ne prouve pas la fin.
    withdrawn_closing: datetime | None = None

    @property
    def closing(self) -> datetime | None:
        window = self.window
        return window[1] if window else self.withdrawn_closing

    @property
    def window(self) -> tuple[datetime, datetime] | None:
        return sale_window(self.facts.raw_payload.get("source_sale_schedule"))

    def with_role_of(self, rows: Sequence[AuctionSale]) -> Reading:
        """Une lecture d'avant ``SALE_DATE_ROLE`` : une ligne de la vente le dit pour elle, à la même date."""
        day = civil_day(self.facts.sale_date)
        roles = [row.raw_payload.get(SALE_DATE_ROLE) for row in rows if civil_day(row.sale_date) == day]
        if SALE_DATE_ROLE in self.facts.raw_payload or not roles:
            return self
        raw = {**self.facts.raw_payload, SALE_DATE_ROLE: next(filter(None, roles), None)}
        return replace(self, facts=self.facts.model_copy(update={"raw_payload": raw}))

    @property
    def last_dated(self) -> AuctionSale:
        """Les faits de la page, avec la dernière date qu'elle donnait si elle n'en donne plus."""
        absence = self.absent.get(_SCHEDULE.columns[0])
        if self.facts.sale_date or absence is None:
            return self.facts
        dated = Statement.of(self.facts).dated_like(Statement.of(absence.given))
        # Un report sans date n'annonce plus la nouvelle audience ; une ouverture le reste.
        roles = {self.facts.raw_payload.get(SALE_DATE_ROLE), dated.payload.get(SALE_DATE_ROLE)}
        payload = {**dated.payload, SALE_DATE_ROLE: OPENING if OPENING in roles else None}
        return self.facts.model_copy(update={"sale_date": dated.sale_date, "raw_payload": payload})

    def stored(self) -> dict[str, Any]:
        absent = {}
        for fact in _RETURNING:
            if absence := self.absent.get(fact.columns[0]):
                columns, substitute = {*fact.columns, *fact.followers}, absence.replaced_by
                absent[fact.columns[0]] = {
                    "facts": _dumped(absence.given, columns),
                    "raw": _kept_raw(absence.given),
                    "replaced_by": _dumped(substitute, columns) if substitute else None,
                }
        return {
            "version": READING_VERSION,
            "facts": _dumped(self.facts, {*SOURCED_COLUMNS, "quality_flags"}),
            "raw": _kept_raw(self.facts),
            "read_at": self.read_at.isoformat() if self.read_at else None,
            "fingerprint": self.fingerprint,
            "relayed": sorted(self.relayed),
            **({"absent": absent} if absent else {}),
            **({"withdrawn_closing": self.withdrawn_closing.isoformat()} if self.withdrawn_closing else {}),
        }

    @classmethod
    def restored(cls, key: SourceKey, stored: Any) -> Reading | None:
        """La lecture enregistrée, quelle que soit sa version (``_Source._of``) ; ``None`` si sa forme est illisible."""
        try:
            absent = {
                name: Absence(
                    _loaded(key, item["facts"], item["raw"]),
                    _loaded(key, item["replaced_by"], {}) if item["replaced_by"] else None,
                )
                for name, item in (stored.get("absent") or {}).items()
            }
            return cls(
                _loaded(key, stored["facts"], stored["raw"]), assumed_utc_timestamp(stored.get("read_at")),
                stored.get("fingerprint"), frozenset(stored.get("relayed") or ()), absent,
                assumed_utc_timestamp(stored.get("withdrawn_closing")),
            )
        except (AttributeError, KeyError, TypeError, ValueError):
            LOGGER.warning("Unusable stored reading, page to be read again source_name=%s", key[1])
            return None


def _changed_since(version: Any) -> frozenset[str]:
    """Faits dont la règle a changé depuis cette version ; tous pour une version inconnue."""
    if not isinstance(version, int) or version not in _CHANGED_FACTS:
        return _ALL_FACTS
    return frozenset().union(*(facts for number, facts in _CHANGED_FACTS.items() if number > version))


def _with_unchanged_facts(fresh: Reading, stored: Reading, changed: frozenset[str]) -> Reading:
    """La page relue avec les règles actuelles, et de l'ancienne lecture les faits dont la règle n'a pas changé."""
    kept = [fact for fact in _RETURNING if fact.columns[0] not in changed]
    values = {name: getattr(stored.facts, name) for fact in kept for name in (*fact.columns, *fact.followers)}
    if _SCHEDULE in kept:
        # Un champ du calendrier absent de l'ancienne lecture a été effacé depuis par une vignette : la page ne le rend pas.
        page = {name: value for name, value in fresh.facts.raw_payload.items() if name not in RAW_SCHEDULE_KEYS}
        values["raw_payload"] = {**page, **stored.facts.raw_payload}
    absent = {name: absence for name, absence in stored.absent.items() if name not in changed}
    facts = fresh.facts.model_copy(update=values)
    return replace(fresh, facts=facts, absent=absent, withdrawn_closing=stored.withdrawn_closing)


def _last_proof(payload: Mapping[str, Any], key: SourceKey) -> tuple[datetime | None, str | None]:
    """Heure et empreinte de la dernière lecture de cette page par cette source."""
    url, source_name = key
    by_source = payload.get("source_checks_by_source")
    own = by_source.get(source_name) if isinstance(by_source, Mapping) else None
    proofs = []
    for checks in (payload.get("source_checks"), own):
        check = checks.get(url) if isinstance(checks, Mapping) else None
        if isinstance(check, Mapping) and check.get("source_name") in (None, source_name):
            proofs.append((assumed_utc_timestamp(check.get("checked_at")), check.get("fingerprint")))
    return max(proofs, key=lambda proof: proof[0] or _NEVER, default=(None, None))


_NEVER = datetime.min.replace(tzinfo=UTC)


def last_check(payload: Mapping[str, Any], key: SourceKey) -> datetime | None:
    """Quand cette source a lu cette page pour la dernière fois, d'après les preuves de lecture."""
    return _last_proof(payload, key)[0]


def _published_by_page(payload: Mapping[str, Any]) -> tuple[dict[str, Any], frozenset[str]]:
    """(la vente brute telle que la page la donnait, les champs repris de la vente enregistrée)."""
    raw = {
        name: value for name, value in payload.items()
        if name not in _ENRICHMENT_KEYS and not name.startswith(_ENRICHMENT_PREFIXES)
    }
    snapshot = raw.pop(SOURCE_SNAPSHOT_KEY, None)
    relayed = relayed_fields(raw) | snapshot_relayed_fields(snapshot)
    if isinstance(snapshot, Mapping):
        raw.update(snapshot)
    return {name: value for name, value in raw.items() if name not in relayed}, relayed


def _reading(facts: AuctionSale, key: SourceKey, payload: Mapping[str, Any], relayed: frozenset[str]) -> Reading:
    read_at, fingerprint = _last_proof(payload, key)
    facts = facts.model_copy(update={"raw_payload": {**facts.raw_payload, SALE_DATE_ROLE: date_role_of_page(facts)}})
    return Reading(facts, read_at, fingerprint, relayed)


@dataclass
class ReadAhead:
    """Ce qui a été relu avant la transaction, par page et par contenu : un contenu changé depuis n'y est pas."""

    readings: dict[PageContent, Reading | None] = field(default_factory=dict)
    # (motif du conflit, procédure de vente) d'une page jugée seule, voir ``src.page_conflicts``.
    verdicts: dict[PageContent, tuple[str | None, dict[str, Any] | None]] = field(default_factory=dict)
    seconds_left: float = math.inf  # temps que les verdicts manquants peuvent encore prendre


_READ_AHEAD: ContextVar[ReadAhead | None] = ContextVar("read_ahead", default=None)


@contextmanager
def readings_kept_ahead() -> Iterator[ReadAhead]:
    """Dans ce bloc, une observation déjà relue ne l'est plus : même page, même source, même contenu."""
    ahead = ReadAhead()
    token = _READ_AHEAD.set(ahead)
    try:
        yield ahead
    finally:
        _READ_AHEAD.reset(token)


def read_ahead() -> ReadAhead | None:
    return _READ_AHEAD.get()


def page_content(key: SourceKey, payload: Mapping[str, Any]) -> PageContent:
    return key, hashlib.sha256(json.dumps(payload, sort_keys=True, default=str).encode()).hexdigest()


def _read_again(key: SourceKey, payload: Mapping[str, Any]) -> Reading | None:
    ahead = read_ahead()
    if ahead is None:
        return _normalized_again(key, payload)
    content = page_content(key, payload)
    if content not in ahead.readings:
        ahead.readings[content] = _normalized_again(key, payload)
    reading = ahead.readings[content]
    return replace(reading, facts=reading.facts.model_copy(deep=True)) if reading else None


def _normalized_again(key: SourceKey, payload: Mapping[str, Any]) -> Reading | None:
    try:
        raw, relayed = _published_by_page(redact_payload(dict(payload)))
        facts = normalize_sale({**deepcopy(raw), "source_url": key[0], "source_name": key[1]})
        return _reading(facts, key, payload, relayed)
    except Exception:  # noqa: BLE001 - une vieille observation illisible est une lecture inconnue, pas un échec
        LOGGER.warning("Unreadable source observation kept as unknown source_name=%s", key[1])
        return None


def remember_reading(sale: AuctionSale) -> None:
    """Écrit dans l'observation de la vente les faits de sa page. À appeler juste après ``normalize_sale``.

    Fait ici, hors de la transaction de publication : la fusion, sous verrou, ne normalise plus aucune page.
    """
    if sale.observations or not was_reread(sale.raw_payload):
        return
    key, payload = (sale.source_url, sale.source_name), sale.raw_payload
    published, relayed = _published_by_page(payload)
    snapshot = payload.get(SOURCE_SNAPSHOT_KEY) or {}
    completed = relayed or "document_vision" in payload or any(payload.get(name) != snapshot[name] for name in snapshot)
    # Sans champ repris de la vente enregistrée, la vente normalisée est déjà ce que la page donne.
    reading = _read_again(key, payload) if completed else _reading(sale, key, payload, relayed)
    summary = observation_summary(sale)
    sale.observations = [{**summary, READING_KEY: reading.stored()} if reading else summary]
    apply_known_ends(sale)


class _Source:
    """Une source de la vente. Sa lecture n'est relue que si une décision en dépend."""

    def __init__(self, key: SourceKey, observations: list[Mapping[str, Any]], sale_payload: Mapping[str, Any]) -> None:
        self.key = key
        self._observations = observations
        self._sale_payload = sale_payload

    @cached_property
    def reading(self) -> Reading | None:
        found = [reading for item in self._observations if (reading := self._of(item)) is not None]
        return max(found, key=_age, default=None)

    @cached_property
    def page(self) -> dict[str, Any] | None:
        """La vente brute de sa dernière lecture, sans la normaliser ; ``None`` si la page a été relue depuis."""
        proven = _last_proof(self._sale_payload, self.key)[1]
        read = [(_last_proof(payload, self.key), payload) for item in self._observations
                if isinstance(payload := item.get("raw_payload"), dict)]
        current = [(at or _NEVER, payload) for (at, content), payload in read
                   if not (content and proven and content != proven)]
        newest = max(current, key=lambda found: found[0], default=None)
        return _own_text(newest[1]) if newest else None

    @property
    def recorded_schedule(self) -> Reading | None:
        """Sa dernière lecture enregistrée, sans rien relire ; ``None`` si la date y suit une ancienne règle."""
        found = [
            reading for item in self._observations
            if READING_KEY in item and _SCHEDULE.columns[0] not in _changed_since(item[READING_KEY].get("version"))
            and (reading := self._of(item))
        ]
        return max(found, key=_age, default=None)

    def _of(self, observation: Mapping[str, Any]) -> Reading | None:
        payload = observation.get("raw_payload")
        payload = payload if isinstance(payload, dict) else {}
        stored = Reading.restored(self.key, observation[READING_KEY]) if READING_KEY in observation else None
        changed = _changed_since(observation[READING_KEY].get("version")) if stored else _ALL_FACTS
        fingerprint = stored.fingerprint if stored else _last_proof(payload, self.key)[1]
        proven = _last_proof(self._sale_payload, self.key)[1]
        if fingerprint and proven and fingerprint != proven:
            return None
        if stored and not changed:
            return stored
        fresh = _read_again(self.key, payload)
        return _with_unchanged_facts(fresh, stored, changed) if fresh and stored else fresh


def _sources(sale: AuctionSale) -> dict[SourceKey, _Source]:
    """Les sources de la vente. Celle d'une adresse sans aucune observation n'a pas de lecture connue."""
    embedded: dict[SourceKey, list[Mapping[str, Any]]] = {}
    for item in sale.observations:
        if isinstance(item, dict) and item.get("source_url") and isinstance(item.get("raw_payload"), dict):
            embedded.setdefault((item["source_url"], item.get("source_name") or sale.source_name), []).append(item)
    embedded.setdefault((sale.source_url, sale.source_name), [{"raw_payload": sale.raw_payload}])
    read_urls = {url for url, _ in embedded}
    for url in sale.source_urls:
        if url and url not in read_urls:
            embedded[(url, "")] = []
    return {key: _Source(key, items, sale.raw_payload) for key, items in embedded.items()}


def has_several_sources(sale: AuctionSale) -> bool:
    """Plus d'une page ou d'une source a contribué à la vente."""
    return len(_sources(sale)) > 1


def apply_known_ends(sale: AuctionSale, before: Sequence[AuctionSale] = (), *, read_pages: bool = False) -> None:
    """Pose le créneau affiché et l'échéance de garde, d'après la dernière lecture de chaque source prise ensemble.

    À appeler quand les observations de la vente portent leurs lectures. Tant qu'une source n'a pas de lecture connue, ce
    que disaient les ventes fusionnées (``before``), garde comprise, compte comme l'une d'elles.
    La date acceptée d'un contact (``accepted_date``), si l'une des ventes de ``before`` la porte, se rétablit ici.
    ``read_pages`` : relire la page embarquée d'une source sans lecture enregistrée. Jamais sous le verrou de publication.
    """
    former = before or [sale]
    by_source = {
        key: source.recorded_schedule or (source.reading if read_pages else None)
        for key, source in _sources(sale).items()
    }
    readings = list(by_source.values())
    known = [reading.with_role_of(former) for reading in readings if reading]
    said, dated = [reading.facts for reading in known], [reading.last_dated for reading in known]
    closings = [reading.closing for reading in known]
    if None in readings:
        said, dated = [*said, *former], [*dated, *former]
        closings += [aware_timestamp(row.raw_payload.get(KEPT_UNTIL)) for row in former]
    else:
        _drop_settled_date_conflicts(sale, said)
    until = kept_until(dated, filter(None, closings))
    end = with_known_end(Statement.of(sale), [Statement.of(page) for page in said])
    sale.status, sale.sale_date = end.status, end.sale_date
    sale.raw_payload = {name: value for name, value in end.payload.items() if name != KEPT_UNTIL}
    if until:
        sale.raw_payload[KEPT_UNTIL] = until.astimezone(UTC).isoformat()
    _keep_accepted_date(sale, former, by_source)
    schedule = sale.raw_payload.get("source_sale_schedule")
    givers = [page.source_url for page in said if schedule and page.raw_payload.get("source_sale_schedule") == schedule]
    apply_sale_window(sale, next(iter(givers), sale.source_url))


def set_accepted_date_aside(sale: AuctionSale) -> AuctionSale:
    """La vente telle que ses sources la datent, sans la réponse d'un contact : ce que la fusion doit comparer.

    La même vente si elle ne porte pas de date acceptée. ``apply_known_ends`` rétablit cette date après la fusion.
    """
    if accepted_date.answer(sale) is None:
        return sale
    readings = [Statement.of(one.last_dated) for one in _known_before(sale).values() if one]
    former = accepted_date.before_answer(sale, readings)
    return sale.model_copy(
        update={"status": former.status, "sale_date": former.sale_date, "raw_payload": dict(former.payload)}
    )


def _known_before(row: AuctionSale) -> dict[SourceKey, Reading | None]:
    """La lecture de chaque source de la ligne. Sans observation, la ligne ne dit pas ce que la page affichait."""
    return {key: source.reading if row.observations else None for key, source in _sources(row).items()}


def _shown_at_acceptance(row: AuctionSale, found: Mapping[str, Any]) -> dict[SourceKey, Shown]:
    """La référence de la date acceptée ; à la première lecture qui suit, la ligne dit encore ce que chaque site affichait."""
    noted = accepted_date.noted_reference(found)
    if noted is not None:
        return noted
    window = sale_window(row.raw_payload.get("source_sale_schedule"))
    written = Shown.of(civil_day(set_accepted_date_aside(row).sale_date), window[1] if window else None).known_part()
    return {
        key: Shown.of(civil_day(one.last_dated.sale_date), one.closing) if one else written
        for key, one in _known_before(row).items()
    }


def _keep_accepted_date(
    sale: AuctionSale, rows: Sequence[AuctionSale], readings: Mapping[SourceKey, Reading | None]
) -> None:
    """Rétablit la dernière date acceptée, sauf si une source en publie une autre (règle : ``accepted_date``)."""
    answered = [(row, found) for row in rows if (found := accepted_date.answer(row))]
    if not answered:
        return
    answered.sort(key=lambda one: assumed_utc_timestamp(one[1].get("received_at")) or _NEVER)
    row, found = answered[-1]
    day = accepted_date.accepted_day(found)
    shown: dict[SourceKey, Shown] = {}
    for one in answered:
        shown |= _shown_at_acceptance(*one)
    # Une fiche fusionnée sans lecture connue dit encore sa propre date.
    unread = {key: Statement.of(one) for one in rows if not accepted_date.answer(one) for key in _sources(one)}
    now = unread | {key: Statement.of(one.last_dated) for key, one in readings.items() if one}
    reference = accepted_date.reference_after(shown, now, day)
    if reference is None:
        return
    kept = accepted_date.at_accepted_day(Statement.of(sale), list(now.values()), reference, day)
    sale.status, sale.sale_date = kept.status, kept.sale_date
    sale.raw_payload = accepted_date.with_answer(kept.payload, found, reference, same_sale=row.id == sale.id)
    apply_result(sale, Result.announced(reading.facts for reading in readings.values() if reading))


def _drop_settled_date_conflicts(sale: AuctionSale, said: Sequence[AuctionSale]) -> None:
    """Un désaccord est réglé quand personne ne donne plus l'une des dates, ou qu'un même créneau couvre les deux."""
    conflicts = sale.raw_payload.get("source_conflicts")
    if not isinstance(conflicts, list):
        return
    given = {page.sale_date for page in (sale, *said)}
    windows = [sale_window(page.raw_payload.get("source_sale_schedule")) for page in said]

    def is_open(conflict: Any) -> bool:
        if not isinstance(conflict, dict) or conflict.get("field") != "sale_date":
            return True
        dates = {assumed_utc_timestamp(conflict.get(side)) for side in ("selected", "alternative")}
        covered = any(all(holds_day(window, civil_day(date)) for date in dates) for window in windows)
        return dates - {None} <= given and not covered

    sale.raw_payload["source_conflicts"] = [conflict for conflict in conflicts if is_open(conflict)]


def last_facts_of_page(sale: AuctionSale, source_url: str, source_name: str) -> AuctionSale | None:
    """Ce que cette page donnait à sa dernière lecture, si la vente la connaît."""
    source = _sources(sale).get((source_url, source_name))
    return source.reading.facts if source and source.reading else None


def shows_another_sale(page: Mapping[str, Any] | None) -> bool:
    """Le collecteur a ouvert la fiche d'une autre annonce : il en laisse la preuve sur la vente brute."""
    return isinstance((page or {}).get("source_identity_mismatch"), Mapping)


def page_found_at(page: Mapping[str, Any] | None) -> datetime | None:
    """Quand la collecte a trouvé cette annonce dans la liste de son site, fiche lue ou non."""
    return aware_timestamp((page or {}).get("_discovered_at"))


def last_pages(sale: AuctionSale) -> dict[SourceKey, dict[str, Any] | None]:
    """La vente brute de la dernière lecture de chaque source, ou ``None`` si elle n'est plus connue."""
    return {key: source.page for key, source in _sources(sale).items()}


def pages_of_sources(sale: AuctionSale) -> list[AuctionSale]:
    """La page de chaque source d'une vente qui en a plusieurs, source principale comprise ; vide pour une seule source.

    Pour ce qui se lit dans le texte et vaut dès qu'une source le dit (``src.property_rights``) : la vente fusionnée ne
    garde qu'un titre et qu'une description.
    """
    sources = _sources(sale)
    main = (sale.source_url, sale.source_name)
    if sources.keys() <= {main}:
        return []
    pages = {key: source.page for key, source in sources.items()}
    # Le premier niveau de la vente est la dernière lecture de sa source principale.
    pages[main] = _own_text(sale.raw_payload)
    return [
        AuctionSale(
            source_url=url, source_name=source_name, title=clean_text(raw.get("title")),
            description=clean_text(raw.get("description")), raw_text=clean_text(raw.get("raw_text")), raw_payload=raw,
        )
        for (url, source_name), raw in pages.items() if raw is not None
    ]


def _own_text(payload: Mapping[str, Any]) -> dict[str, Any]:
    """La vente brute telle que sa page la donnait, sans ``source_description``.

    Aucun collecteur n'écrit cette clé : la chaîne y pose le plus long texte de toutes les sources, et la relecture le
    recopie sur chaque page. S'il venait de cette page, sa description, ses blocs ou son texte le donnent encore.
    """
    return _published_by_page({**payload, "source_description": None})[0]


def _age(reading: Reading) -> datetime:
    return reading.read_at or _NEVER


def _canonical(column: str, value: Any) -> Any:
    if is_empty(value):
        return None
    if isinstance(value, str):
        if column in _REDACTED_TEXTS:
            value = redact_personal_text(value)
        return redact_email_addresses(value) if column == "description" else value
    if isinstance(value, (int, float, Decimal)) and not isinstance(value, bool):
        return Decimal(str(value)).normalize()
    return value


def _value(sale: AuctionSale, fact: _Fact) -> tuple[Any, ...]:
    return tuple(_canonical(column, getattr(sale, column)) for column in fact.columns)


def _is_given(value: tuple[Any, ...]) -> bool:
    return any(item is not None for item in value)


def _gives(reading: Reading, fact: _Fact, value: tuple[Any, ...]) -> bool:
    given = _value(reading.facts, fact)
    if fact is _LAWYER and value[1] is not None and given[1] == value[1]:
        # Un bloc complété par une autre source du même avocat : le contact vient de celle qui le donne.
        return given[0] is None or value[0] is None or same_lawyer(given[0], value[0])
    return given == value


class Exchange:
    """La vente enregistrée et une nouvelle lecture, vues source par source, sans la date acceptée d'un contact."""

    def __init__(self, existing: AuctionSale, incoming: AuctionSale, *, only_completes: bool = False) -> None:
        # Deux annonces réunies pour la première fois sur leurs seuls faits : la vente garde les siens.
        self.only_completes = only_completes
        self._stored_payload = existing.raw_payload
        self.existing = existing = set_accepted_date_aside(existing)
        self.incoming = incoming = set_accepted_date_aside(incoming)
        self._now = _sources(incoming)
        read_urls = {url for url, _ in self._now}
        before = _sources(existing)
        # La page n'avait encore jamais contribué à la vente.
        self.new_page = not any(key in self._now or key == (key[0], "") and key[0] in read_urls for key in before)
        self._before = {key: source for key, source in before.items() if key[1] or key[0] not in read_urls}
        self.from_main = (existing.source_url, existing.source_name) in self._now
        self.reread = was_reread(incoming.raw_payload)
        # Une autre source que celle qui vient d'être lue a contribué à la vente.
        self.is_shared = bool(self._before.keys() - self._now.keys())
        own = self._before.get((incoming.source_url, incoming.source_name))
        if not self.reread and own and (page := own.recorded_schedule):
            self.incoming = completed_card(incoming, page.facts, existing, shared=self.is_shared)

    @cached_property
    def now(self) -> dict[SourceKey, Reading | None]:
        """La nouvelle lecture ; pour une vignette seule, la précédente avec le prix, le statut et la date annoncés."""
        if self.reread:
            return {key: source.reading for key, source in self._now.items()}
        return {key: self._with_card(self._before[key].reading) for key in self._now if key in self._before}

    def _with_card(self, before: Reading | None) -> Reading | None:
        if before is None:
            return None
        card = self.incoming
        announced = {name: getattr(card, name) for name in (_CARD_FACT, "sale_date") if getattr(card, name) is not None}
        if "sale_date" in announced:
            former = before.facts.raw_payload
            # Ce que la vignette ne dit pas a été repris de la vente enregistrée, donc parfois d'une autre source.
            relayed = {
                name for name in RAW_SCHEDULE_KEYS
                if name not in {"status", "sale_date"} and card.raw_payload.get(name) == self._stored_payload.get(name)
            }
            raw = {name: (former if name in relayed else card.raw_payload).get(name) for name in RAW_SCHEDULE_KEYS}
            if SALE_DATE_ROLE not in former:
                del raw[SALE_DATE_ROLE]
            if civil_day(card.sale_date) != civil_day(before.facts.sale_date):
                if "source_sale_schedule" in relayed:
                    raw["source_sale_schedule"] = None
                if before.window and not sale_window(raw["source_sale_schedule"]):
                    # Une vente en ligne reste en ligne : sans clôture, sa nouvelle date n'est que son ouverture.
                    raw[SALE_DATE_ROLE] = OPENING
                announced["adjudication_price_eur"] = None
            announced.update(status=card.status, raw_payload={**former, **raw})
        return replace(before, facts=before.facts.model_copy(update=announced))

    @cached_property
    def previous(self) -> list[Reading]:
        return [self._before[key].reading for key in self._now if key in self._before and self._before[key].reading]

    @cached_property
    def _others(self) -> list[Reading | None]:
        return [source.reading for key, source in self._before.items() if key not in self._now]

    @cached_property
    def others(self) -> list[Reading]:
        return sorted((reading for reading in self._others if reading), key=_age, reverse=True)

    @cached_property
    def pages_read(self) -> dict[SourceKey, dict[str, Any] | None]:
        """Les pages que cette lecture apporte, lues ou en échec. Aucune quand la vente enregistrée se réécrit."""
        payload = self.incoming.raw_payload
        pages: dict[SourceKey, dict[str, Any] | None] = {}
        for key, source in self._now.items():
            read, known = last_check(payload, key), last_check(self._stored_payload, key)
            first_seen = read is None and key not in self._before
            if first_seen or (read and read > (known or _NEVER)) or self._shows_again_another_sale(key):
                pages[key] = source.page
        return pages

    def _shows_again_another_sale(self, key: SourceKey) -> bool:
        """Vu à ce passage, et non repris de la vente enregistrée ; sans date, on ne peut pas le savoir."""
        page, before = self._now[key].page, self._before.get(key)
        seen = page_found_at(page)
        return shows_another_sale(page) and (seen is None or before is None or seen != page_found_at(before.page))

    @property
    def others_known(self) -> bool:
        return None not in self._others

    @cached_property
    def same_content(self) -> bool:
        """La page n'a pas changé : une valeur différente vient alors de nos règles de lecture."""
        proofs = [(reading, self.reading_before(key)) for key, reading in self.now.items()]
        return self.reread and all(
            now and before and now.fingerprint and now.fingerprint == before.fingerprint for now, before in proofs
        )

    def reading_before(self, key: SourceKey) -> Reading | None:
        return self._before[key].reading if key in self._before else None

    def last_given(self, before: Reading, fact: _Fact) -> AuctionSale:
        """Ce que la page disait de ce fait, qu'elle donne maintenant : avant une absence, sa valeur d'alors."""
        absence = before.absent.get(fact.columns[0])
        if absence is None:
            return before.facts
        substitute = absence.replaced_by
        # La vente porte encore la valeur prise faute de mieux : le retour de la page la reprend.
        restores = substitute is not None and _value(substitute, fact) == _value(self.existing, fact)
        return before.facts if restores else absence.given

    def repeats(self, fact: _Fact) -> bool:
        for key, reading in self.now.items():
            before = self.reading_before(key)
            if reading is None or before is None:
                return False
            if set(fact.columns) & reading.relayed:
                continue
            now = _value(reading.facts, fact)
            if now != _value(self.last_given(before, fact) if _is_given(now) else before.facts, fact):
                return False
        return bool(self.now)

    def kept_readings(self, merged: AuctionSale) -> dict[SourceKey, dict[str, Any]]:
        """Les lectures à garder sur la vente fusionnée. Une ligne d'avant les reçoit au passage qui les a relues."""
        known = {key: source.reading for key, source in self._before.items() if "reading" in vars(source)}
        now = {key: self._with_absences(key, reading, merged) for key, reading in self.now.items() if reading}
        return {key: reading.stored() for key, reading in {**known, **now}.items() if reading is not None}

    def _with_absences(self, key: SourceKey, reading: Reading, merged: AuctionSale) -> Reading:
        before = self.reading_before(key)
        if before is None:
            # La lecture précédente est perdue : la vente dit encore quelle clôture était annoncée, ou jusqu'à quand la garder.
            if key not in self._before:
                return reading
            payload = self.existing.raw_payload
            same_day = civil_day(self.existing.sale_date) == civil_day(reading.facts.sale_date)
            kept = aware_timestamp(payload.get(KEPT_UNTIL)) if same_day else None
            window = None if kept else sale_window(payload.get("source_sale_schedule"))
            return _with_withdrawn_closing(reading, window, kept)
        absent = dict(before.absent)
        for fact in _RETURNING:
            given = _value(before.facts, fact)
            if _is_given(_value(reading.facts, fact)):
                absent.pop(fact.columns[0], None)
            elif _is_given(given):
                kept, value = _value(self.existing, fact), _value(merged, fact)
                left = kept == given and value != kept and _is_given(value)
                absent[fact.columns[0]] = Absence(before.facts, merged if left else None)
        reading = replace(reading, absent=absent)
        if civil_day(reading.last_dated.sale_date) != civil_day(before.last_dated.sale_date):
            # La source a changé sa date elle-même : sa page corrigée fait foi.
            return replace(reading, withdrawn_closing=None)
        return _with_withdrawn_closing(reading, before.window, before.withdrawn_closing)

    def main_source_lots(self) -> dict[str, str | None]:
        """Annonce en plusieurs lots : jugée sur la dernière lecture de la source principale, pas sur la fusion.

        Rejugée à chaque écriture d'une vente à plusieurs sources ; si cette lecture n'est plus connue, le verdict noté
        reste. Une vente à une seule source n'en porte pas : elle se juge sur elle-même.
        """
        if len(self._before.keys() | self._now.keys()) < 2:
            return {}
        key = (self.existing.source_url, self.existing.source_name)
        own_page = self.reread and key == (self.incoming.source_url, self.incoming.source_name)
        described = self.incoming if own_page else self.existing
        if reading := self.now.get(key) or (None if own_page else self.reading_before(key)):
            said = {name: getattr(reading.facts, name) for name in ("title", "description", "quality_flags")}
        elif own_page:
            page = _own_text(described.raw_payload)
            said = {name: clean_text(page.get(name)) for name in ("title", "description")}
        else:
            noted = self._stored_payload
            return {MAIN_SOURCE_LOTS_KEY: noted[MAIN_SOURCE_LOTS_KEY]} if MAIN_SOURCE_LOTS_KEY in noted else {}
        return {MAIN_SOURCE_LOTS_KEY: multi_lot_quarantine(described.model_copy(update=said))}


def _with_withdrawn_closing(
    reading: Reading, former: tuple[datetime, datetime] | None, withdrawn: datetime | None
) -> Reading:
    """``former`` : le créneau que la page annonçait jusque-là ; ``withdrawn`` : la clôture qu'elle avait déjà retirée."""
    if former:
        # Une clôture mal saisie puis retirée ne garde pas la vente sans fin : au plus la durée la plus longue déjà retenue.
        withdrawn = min(former[1], former[0] + POSTPONED_MARGIN)
    return replace(reading, withdrawn_closing=None if reading.window else withdrawn)


def separate(exchange: Exchange) -> tuple[AuctionSale, AuctionSale]:
    """(la vente avec ce que la source y change, ce qu'il lui reste à compléter)."""
    baseline = exchange.existing.model_copy(deep=True)
    news = exchange.incoming.model_copy(deep=True)
    # Avant toute décision sur l'avocat : une adresse interne prend le nom de celui de sa propre source.
    news.internal_contacts = named_internal_contacts(exchange.incoming)
    for fact in _FACTS:
        _separate_fact(exchange, fact, baseline, news)
    _separate_documents(exchange, baseline, news)
    _separate_flags(exchange, baseline)
    _settle_schedule(exchange, baseline, news)
    baseline.visit_dates = _visits(exchange, civil_day(baseline.sale_date))
    news.visit_dates = list(baseline.visit_dates)
    return baseline, news


def _separate_fact(exchange: Exchange, fact: _Fact, baseline: AuctionSale, news: AuctionSale) -> None:
    """Décide la valeur du fait. Seule une valeur absente de la vente est laissée à compléter par la fusion."""
    kept, heard = _value(exchange.existing, fact), _value(exchange.incoming, fact)
    if not _is_given(kept):
        return
    if kept == heard or (not exchange.reread and _CARD_FACT not in fact.columns):
        _mute(news, fact, baseline)
        return
    origin = _origin(exchange, fact, kept)
    if not _is_given(heard):
        # Une valeur établie par une pièce tient tant que les pièces n'ont pas changé.
        unproven = not origin.document or "superseded_document_analysis" in exchange.incoming.raw_payload
        if exchange.reread and not origin.supported and (origin.own or (origin.orphan and unproven)):
            _fall_back(exchange, fact, baseline)
        return
    if exchange.only_completes:
        _complete_fact(fact, baseline, news)
        _mute(news, fact, baseline)
        return
    repeated = exchange.repeats(fact) or (exchange.same_content and not origin.own)
    wins = _prevails(exchange, fact, origin, repeated=repeated)
    if wins and not origin.supported and (origin.own or origin.orphan):
        _fall_back(exchange, fact, baseline)
    remaining = _value(baseline, fact)
    if _is_given(remaining):
        _replace(fact, baseline, news, remaining == heard, wins=wins, repeated=repeated)
        _mute(news, fact, baseline)


def _complete_fact(fact: _Fact, baseline: AuctionSale, news: AuctionSale) -> None:
    """Ce que la vente dit reste, et l'écart est noté. « Autre », ou une commune sans voie, ne dit rien encore."""
    if fact is _LAWYER and same_lawyer(baseline.lawyer_name, news.lawyer_name):
        merge_lawyer(baseline, news, prevails=False)
        return
    column = fact.columns[0]
    says_nothing = is_vague(column, getattr(baseline, column)) or (column == "address" and _is_less_located(baseline, news))
    for name in fact.columns:
        before, after = getattr(baseline, name), getattr(news, name)
        if before != after and not any(is_empty(value) or is_vague(name, value) for value in (before, after)):
            record_conflict(baseline, news, name, before, after, incoming_selected=says_nothing)
    if says_nothing and not is_vague(column, getattr(news, column)):
        for name in (*fact.columns, *fact.followers):
            setattr(baseline, name, getattr(news, name))


@dataclass(frozen=True)
class _Origin:
    """D'où vient la valeur que la vente porte."""

    own: bool  # la source entendue la donnait à sa lecture précédente
    supported: bool  # une autre source la donne encore
    document: bool  # une pièce l'établit
    orphan: bool  # aucune source ne la donne : la principale en répond, comme pour une vente à une seule source


def _origin(exchange: Exchange, fact: _Fact, kept: tuple[Any, ...]) -> _Origin:
    own = any(_gives(reading, fact, kept) for reading in exchange.previous)
    supported = any(_gives(reading, fact, kept) for reading in exchange.others)
    return _Origin(
        own=own,
        supported=supported,
        document=bool(field_authority(exchange.existing, fact.columns[0])[0]),
        orphan=exchange.from_main and exchange.others_known and not own and not supported,
    )


def _prevails(exchange: Exchange, fact: _Fact, origin: _Origin, *, repeated: bool) -> bool:
    """La valeur entendue, différente, remplace-t-elle celle de la vente ?"""
    column = fact.columns[0]
    if origin.document and not field_authority(exchange.incoming, column)[0]:
        return False
    if column in LOCATION_FIELDS and not origin.own and _is_less_located(exchange.incoming, exchange.existing):
        return False
    if repeated:
        more_precise = is_vague(column, getattr(exchange.existing, column)) and not is_vague(
            column, getattr(exchange.incoming, column)
        )
        return more_precise or (origin.orphan and not origin.document)
    return bool(exchange.previous) or exchange.new_page or not origin.supported


def _replace(
    fact: _Fact, baseline: AuctionSale, news: AuctionSale, same: bool, *, wins: bool, repeated: bool
) -> None:
    column = fact.columns[0]
    if same or (repeated and not wins):
        return
    if fact is _LAWYER:
        merge_lawyer(baseline, news, prevails=wins)
        return
    vague_before, vague_now = (is_vague(column, getattr(sale, column)) for sale in (baseline, news))
    if vague_now and not vague_before:
        return
    if not repeated and not vague_before and column not in exact_surface_for(baseline, news):
        before, after = getattr(baseline, column), getattr(news, column)
        record_conflict(baseline, news, column, before, after, incoming_selected=wins)
    if wins:
        for name in (*fact.columns, *fact.followers):
            setattr(baseline, name, getattr(news, name))


def _is_less_located(sale: AuctionSale, other: AuctionSale) -> bool:
    """Une annonce sans voie ne remplace pas le lieu d'une vente qui en a une."""
    return street_class(other) == "street" and street_class(sale) == "none"


def _mute(news: AuctionSale, fact: _Fact, baseline: AuctionSale) -> None:
    """La source n'apporte rien de neuf : elle dit comme la vente, donc la fusion ne voit aucun écart."""
    # Une preuve ne vaut que pour sa valeur ; un code ou une position, pour deux écritures du même lieu.
    foreign_proof = fact is _APP_SURFACE and _value(news, fact) != _value(baseline, fact)
    for column in fact.columns:
        setattr(news, column, getattr(baseline, column))
    for column in fact.followers:
        # Une description manquante de la valeur gardée peut encore être complétée.
        if foreign_proof or not is_empty(getattr(baseline, column)):
            setattr(news, column, getattr(baseline, column))


def _fall_back(exchange: Exchange, fact: _Fact, baseline: AuctionSale) -> None:
    """La valeur quitte la vente : celle de l'autre source la plus récente la remplace, sinon rien."""
    candidates = [reading for reading in exchange.others if _is_given(_value(reading.facts, fact))]
    precise = [
        reading for reading in candidates if not is_vague(fact.columns[0], getattr(reading.facts, fact.columns[0]))
    ]
    source = next(iter([*precise, *candidates]), None)
    for column in (*fact.columns, *fact.followers):
        setattr(baseline, column, getattr(source.facts, column) if source else _nothing(baseline, column))


def _nothing(sale: AuctionSale, column: str) -> Any:
    return [] if isinstance(getattr(sale, column), list) else None


def _document_keys(sale: AuctionSale) -> set[tuple[str, str]]:
    return {_document_key(item) for item in sale.documents if isinstance(item, dict)}


def _document_key(document: Mapping[str, Any]) -> tuple[str, str]:
    return str(document.get("url") or ""), str(document.get("label") or "")


def _separate_documents(exchange: Exchange, baseline: AuctionSale, news: AuctionSale) -> None:
    given = _document_keys(exchange.incoming)
    if exchange.reread and "documents" in exchange.incoming.raw_payload and _document_keys(baseline) - given:
        before = set().union(*(_document_keys(reading.facts) for reading in exchange.previous))
        elsewhere = set().union(*(_document_keys(reading.facts) for reading in exchange.others))
        retired = before - given - elsewhere
        baseline.documents = [item for item in baseline.documents if _document_key(item) not in retired]
    kept = _document_keys(baseline)
    news.documents = [item for item in news.documents if _document_key(item) not in kept]


def _visits(exchange: Exchange, hearing: date | None) -> list[str]:
    """Les créneaux que la dernière lecture de chaque source donne pour l'audience retenue, un seul par jour et heure.

    Un créneau que sa source ne donne plus, ou qui préparait une autre audience, part. Celui qu'aucune lecture connue
    n'explique (une pièce, une lecture perdue) reste tant que l'audience ne change pas.
    """
    given: list[str] = []
    gone: list[str] = []

    def hear(reading: Reading | None) -> None:
        if reading:
            announced = is_of_hearing(civil_day(reading.last_dated.sale_date), hearing)
            (given if announced else gone).extend(reading.facts.visit_dates)

    for key, reading in exchange.now.items():
        hear(reading)
        before = exchange.reading_before(key)
        if reading and "visit_dates" in reading.relayed:
            hear(before)  # la page n'a pas pu les redonner : sa lecture précédente vaut encore
        elif before:
            gone.extend(before.facts.visit_dates)
    for reading in exchange.others:
        hear(reading)

    existing, incoming = exchange.existing, exchange.incoming
    proven = field_authority(existing, "visit_dates")[0] and "superseded_document_analysis" not in incoming.raw_payload
    answered = exchange.from_main and exchange.reread and exchange.others_known and not proven
    explained = {slot_of(text) for text in (*given, *gone)}
    unexplained = [
        text
        for sale, counts in ((existing, not answered), (incoming, exchange.reread))
        if counts and is_of_hearing(civil_day(sale.sale_date), hearing)
        for text in sale.visit_dates
        if slot_of(text) not in explained
    ]
    # L'ordre et l'écriture de la vente d'abord : relire les mêmes pages ne la réécrit pas.
    return united([*(text for text in existing.visit_dates if text in given), *given, *unexplained])


def _separate_flags(exchange: Exchange, baseline: AuctionSale) -> None:
    silent = set(baseline.quality_flags) - set(exchange.incoming.quality_flags)
    if not exchange.reread or not silent:
        return
    # La vente se rejuge à chaque lecture de sa source principale : seules restent les alertes d'autres sources.
    if not exchange.from_main:
        silent &= set().union(*(reading.facts.quality_flags for reading in exchange.previous))
    dropped = silent.difference(*(reading.facts.quality_flags for reading in exchange.others))
    baseline.quality_flags = [flag for flag in baseline.quality_flags if flag not in dropped]


def _settle_schedule(exchange: Exchange, baseline: AuctionSale, news: AuctionSale) -> None:
    """Décide une fois statut, date et résultat, et les pose des deux côtés : la fusion n'a plus rien à en dire."""
    stored, heard = Statement.of(exchange.existing), Statement.of(exchange.incoming)
    if stored == heard and not_passed(heard):
        chosen = held = stored
    else:
        chosen, held = _chosen_schedule(exchange, baseline, news, stored, heard)
    told = Result.announced(reading.facts for reading in (*exchange.now.values(), *exchange.others) if reading)
    price = baseline.adjudication_price_eur or news.adjudication_price_eur
    for sale in (baseline, news):
        apply_schedule(sale, chosen, held, news.source_url)
        sale.adjudication_price_eur = price
        apply_result(sale, told)


def _chosen_schedule(
    exchange: Exchange, baseline: AuctionSale, news: AuctionSale, stored: Statement, heard: Statement
) -> tuple[Statement, Statement]:
    """(le couple retenu, celui de la vente avant cette lecture)."""
    previous = max(exchange.previous, key=_age, default=None)
    if previous is None:
        spoken = None
    else:
        spoken = Statement.of(exchange.last_given(previous, _SCHEDULE) if heard.sale_date else previous.facts)
    others = [Statement.of(reading.facts) for reading in exchange.others]
    # Une lecture sans date n'abandonne pas l'audience que sa source donnait.
    last_dated = Statement.of(previous.last_dated) if previous else None
    others_dated = [Statement.of(reading.last_dated) for reading in exchange.others]
    heard_dated = heard.dated_like(last_dated)
    elsewhere = next((statement for statement in others if statement.interrupted), None)
    held = without_quarantine(stored, elsewhere if elsewhere and elsewhere.day == stored.day else None)
    supported = any(statement.day == held.day for statement in others)
    own = spoken is not None and spoken.day == held.day
    authority = field_authority(exchange.existing, "sale_date")[0], field_authority(exchange.incoming, "sale_date")[0]
    orphan = exchange.from_main and exchange.others_known and not own and not supported and not authority[0]
    repeated = spoken is not None and all(
        reading is not None and Statement.of(reading.facts) == spoken for reading in exchange.now.values()
    )
    # L'heure de la vente que plus aucune lecture ne donne (règle de lecture corrigée depuis) ne tient pas.
    unspoken_time = (
        own
        and exchange.others_known
        and not authority[0]
        and held.sale_date is not None
        and has_known_time(held.sale_date)
        and held.sale_date not in {statement.sale_date for statement in (spoken, *others)}
    )
    retired = own and not repeated and not supported
    replaces_an_interruption = heard_dated.announces_a_hearing and any(
        statement.interrupted and is_well_before(statement, held) for statement in others_dated
    )
    if retired and heard.sale_date is None and exchange.reread and not held.interrupted and not replaces_an_interruption:
        held = next((statement for statement in others if statement.day), Statement(heard.status, None, heard.payload))
    closed = heard.sale_date and ((heard.status == "adjudicated" and (orphan or retired)) or (
        heard.status == "past" and retired and not held.interrupted
    ))
    if closed:
        # La source retire la date qu'elle seule donnait : l'audience passée ne se compare qu'à ce que disent les autres.
        held = next((statement for statement in others if statement.day), replace(held, sale_date=None))
    # Entre deux premières annonces, la plus tardive : une source en retard affiche l'ancienne date.
    first_and_older = spoken is None and supported and heard.day and held.day and heard.day < held.day
    chosen = settle(
        held,
        heard,
        History(
            previous=spoken,
            last_dated=last_dated,
            repeated=repeated and not orphan and not unspoken_time,
            reread=exchange.reread,
            announced_elsewhere=elsewhere,
            still_announced=any(
                statement.day == held.day and statement.announces_a_hearing for statement in others_dated
            ),
            others_known=exchange.others_known,
            new_page=exchange.new_page,
        ),
        prevails=authority[1] >= authority[0] and not first_and_older and not exchange.only_completes,
    )
    abandoned = exchange.others_known and not authority[0] and not any(
        statement.day == chosen.day and statement.announces_a_hearing for statement in (heard_dated, *others_dated)
    )
    chosen = interruption_back(chosen, stored, others_dated, abandoned=abandoned) or chosen
    if disagree(held, heard) and not repeated and (supported or not (own or orphan)):
        record_conflict(
            baseline, news, "sale_date", held.sale_date, heard.sale_date,
            incoming_selected=chosen.sale_date == heard.sale_date,
        )
    if chosen.may_be_replaced_once_passed and not not_passed(chosen):
        # Filet : une vente ne sort pas du catalogue tant qu'une source connue annonce une audience à venir.
        coming = [statement for statement in (heard, *others) if statement.day and not_passed(statement)]
        chosen = next(iter(coming), chosen)
    return chosen, held

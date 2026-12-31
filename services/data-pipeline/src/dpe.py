"""Recherche du DPE des ventes à venir dans la base publique de l'ADEME, à part de la collecte.

Passage court du lanceur planifié (``src.autonomous_runner``), éteint tant que ``DPE_ENRICH_ENABLED`` ne vaut pas
« true ». Il lit au plus ``MAX_SALES_PER_PASS`` ventes à l'adresse précise, l'audience la plus proche d'abord, applique
la règle de ``src.dpe_match`` et écrit une ligne par vente dans ``public.auction_sale_dpe`` : le résultat, la date du
prochain essai, et le seul diagnostic retenu s'il y en a un. Rien d'un diagnostic écarté n'est gardé ni journalisé.

Une vente est relue quand son adresse, sa surface, son type ou son étage change (``match_input_key``), et à l'échéance de son
dernier résultat. Une vente exclue (``src.document_reading_exclusions``) n'est jamais envoyée.

Le passage s'arrête à la première panne, au premier 429 (il note alors dans ``app_private.dpe_search_pause`` le délai
demandé, respecté par tous les passages suivants) et dès que le jeu de données n'est plus celui attendu ou n'est plus
mis à jour : ce n'est jamais « aucun diagnostic ».

Verrou : aucun. Le passage n'écrit pas dans le catalogue ; chaque vente est écrite dans sa propre transaction.
Code de sortie : 0, ou 1 si l'ADEME ou la base est en panne, ou si le jeu a changé.
"""

from __future__ import annotations

import json
import logging
import sys
import time
from collections.abc import Callable
from dataclasses import astuple, dataclass, fields
from datetime import UTC, date, datetime, timedelta
from typing import Any

import httpx

from src.config import DEFAULT_USER_AGENT, load_settings
from src.document_reading_exclusions import EXCLUDED_SALE_SQL
from src.dpe_match import (
    MATCH_RULE_VERSION,
    OPTIONAL_FIELDS,
    REQUIRED_FIELDS,
    RetainedDiagnostic,
    date_value,
    match_input_key,
    match_target,
    retained_diagnostic,
)
from src.models import AuctionSale

LOGGER = logging.getLogger(__name__)

# Une vente = un appel, plus un appel par passage pour l'état du jeu. Au plus 17 passages par jour
# (``autonomous_runner.EXTERNAL_PASS_MIN_INTERVAL``), donc au plus 187 appels.
MAX_SALES_PER_PASS = 10
PAUSE_SECONDS = 2.0
BUDGET_SECONDS = 60.0
READ_LIMIT = 3000
# Le point de la vente et celui du diagnostic viennent de la BAN ou du cadastre : même immeuble, à quelques dizaines
# de mètres près. Une réponse incomplète (plus de RESULT_LIMIT diagnostics) ne prouve pas qu'un candidat est seul.
RADIUS_M = 60
RESULT_LIMIT = 500
# Plus de diagnostics que n'en compte un quartier entier : l'API n'applique plus le filtre de distance.
IMPLAUSIBLE_TOTAL = 20_000

DATASET_SLUG = "dpe03existant"
DATASET_TITLE = "DPE Logements existants"
# Jeu mis à jour chaque semaine. Au-delà, il est figé : un diagnostic récent y manquerait.
DATASET_MAX_AGE = timedelta(days=30)

MATCHED_RECHECK = timedelta(days=90)
UNMATCHED_RECHECK = timedelta(days=14)
FAILURE_RETRY = timedelta(hours=6)
RATE_LIMIT_RETRY = timedelta(hours=1)
RATE_LIMIT_MAX = timedelta(days=1)

CANDIDATES_SQL = f"""
select sale.id, sale.source_name, sale.source_url,
       case when sale.property_type = 'apartment' then sale.title end as title,
       case when sale.property_type = 'apartment' then left(sale.description, 4000) end as description,
       sale.address, sale.city, sale.postal_code, sale.department,
       sale.latitude, sale.longitude, sale.property_type, sale.habitable_surface_m2, sale.carrez_surface_m2,
       sale.app_surface_m2, sale.app_surface_kind, sale.quality_flags,
       jsonb_strip_nulls(jsonb_build_object(
         'geo_precision', sale.raw_payload->'geo_precision',
         'commune', sale.raw_payload->'commune',
         'invalid_address_evidence', sale.raw_payload->'invalid_address_evidence'
       )) as raw_payload,
       dpe.input_key, dpe.next_check_at, dpe.diagnostic_number
  from public.auction_sales sale
  left join public.auction_sale_dpe dpe on dpe.sale_id = sale.id
 where sale.status in ('upcoming', 'unknown', 'postponed')
   and (sale.sale_date is null or sale.sale_date >= now())
   and (sale.raw_payload->>'geo_precision' in ('address', 'parcel') or dpe.diagnostic_number is not null)
   and (%(source_url)s::text is null or sale.source_url = %(source_url)s)
   and not {EXCLUDED_SALE_SQL}
 order by sale.sale_date nulls last, sale.id
 limit %(limit)s
"""
SALE_COLUMNS = (
    "id", "source_name", "source_url", "title", "description", "address", "city", "postal_code", "department",
    "latitude", "longitude", "property_type", "habitable_surface_m2", "carrez_surface_m2", "app_surface_m2", "app_surface_kind",
    "quality_flags", "raw_payload",
)

PAUSED_UNTIL_SQL = "select max(paused_until) from app_private.dpe_search_pause"
WRITE_PAUSE_SQL = """
insert into app_private.dpe_search_pause (singleton, paused_until) values (true, %s)
on conflict (singleton) do update set paused_until = excluded.paused_until
"""

_DIAGNOSTIC_COLUMNS = (*(field.name for field in fields(RetainedDiagnostic)), "dataset_updated_on")
_RESULT_COLUMNS = ("rule_version", "input_key", "outcome", "next_check_at", *_DIAGNOSTIC_COLUMNS)
# Le résultat complet de la recherche remplace le précédent, diagnostic compris.
WRITE_RESULT_SQL = f"""
insert into public.auction_sale_dpe (sale_id, checked_at, {", ".join(_RESULT_COLUMNS)})
values (%s, now(), {", ".join(["%s"] * len(_RESULT_COLUMNS))})
on conflict (sale_id) do update
   set checked_at = now(), {", ".join(f"{column} = excluded.{column}" for column in _RESULT_COLUMNS)}
"""
# Panne sur une vente inchangée : seul le prochain essai est consigné. Le diagnostic déjà retenu reste, et
# ``checked_at`` aussi : la vue cesse de le rendre quand aucune recherche n'a abouti depuis longtemps.
WRITE_FAILURE_SQL = "update public.auction_sale_dpe set outcome = %s, next_check_at = %s where sale_id = %s"


class AdemeUnavailable(Exception):
    """L'ADEME n'a pas donné de réponse exploitable ; ``code`` : ``rate_limited``, ``unavailable``…"""

    def __init__(self, code: str, retry_after: timedelta = FAILURE_RETRY) -> None:
        super().__init__(code)
        self.code = code
        self.retry_after = retry_after


class DatasetUnusable(Exception):
    """Le jeu a été déplacé, vidé, renommé, changé de structure, ou n'est plus mis à jour."""


@dataclass(frozen=True)
class Dataset:
    updated_on: date
    select: str


@dataclass(frozen=True)
class Candidate:
    sale: AuctionSale
    input_key: str
    stored_key: str | None
    next_check_at: datetime | None
    has_diagnostic: bool

    @property
    def changed(self) -> bool:
        return self.input_key != self.stored_key

    def is_due(self, now: datetime) -> bool:
        return self.changed or self.next_check_at is None or self.next_check_at <= now


class AdemeClient:
    """Les deux lectures de l'API Data Fair : l'état du jeu, puis les diagnostics autour d'un point."""

    def __init__(
        self, api_url: str, *, timeout_seconds: float, user_agent: str = DEFAULT_USER_AGENT,
        get: Callable[..., Any] | None = None,
    ) -> None:
        self._lines_url = api_url
        self._timeout = timeout_seconds
        self._headers = {"User-Agent": user_agent}
        self._get = get or httpx.get

    def dataset(self, *, now: datetime) -> Dataset:
        """Le jeu attendu, encore mis à jour ; ``DatasetUnusable`` sinon."""
        payload = self._read(self._lines_url.removesuffix("/lines"), {})
        if payload.get("slug") != DATASET_SLUG or not str(payload.get("title") or "").startswith(DATASET_TITLE):
            raise DatasetUnusable("dataset_moved")
        if not payload.get("count"):
            raise DatasetUnusable("dataset_empty")
        schema = payload.get("schema")
        keys = {field.get("key") for field in schema if isinstance(field, dict)} if isinstance(schema, list) else set()
        if not keys.issuperset(REQUIRED_FIELDS):
            raise DatasetUnusable("dataset_changed")
        updated_on = date_value(payload.get("dataUpdatedAt"))
        if updated_on is None or now.date() - updated_on > DATASET_MAX_AGE:
            raise DatasetUnusable("dataset_stale")
        optional = [field for field in OPTIONAL_FIELDS if field in keys]
        return Dataset(updated_on=updated_on, select=",".join([*REQUIRED_FIELDS, *optional]))

    def diagnostics_near(self, sale: AuctionSale, dataset: Dataset) -> list[dict[str, Any]] | None:
        """Tous les diagnostics autour de la vente ; ``None`` si la réponse est incomplète."""
        payload = self._read(
            self._lines_url,
            {
                "geo_distance": f"{float(sale.longitude)}:{float(sale.latitude)}:{RADIUS_M}",
                "size": RESULT_LIMIT,
                "select": dataset.select,
            },
        )
        results, total = payload.get("results"), payload.get("total")
        if not isinstance(results, list) or not isinstance(total, int):
            raise AdemeUnavailable("unreadable")
        if total > IMPLAUSIBLE_TOTAL:
            raise DatasetUnusable("distance_filter_ignored")
        return [row for row in results if isinstance(row, dict)] if total <= len(results) else None

    def _read(self, url: str, params: dict[str, Any]) -> dict[str, Any]:
        try:
            response = self._get(url, params=params, headers=self._headers, timeout=self._timeout)
        except httpx.HTTPError as exc:
            raise AdemeUnavailable("unavailable") from exc
        status = int(response.status_code)
        if status == 429:
            raise AdemeUnavailable("rate_limited", _retry_after(response.headers.get("Retry-After")))
        if 300 <= status < 400 or status in (404, 410):
            raise DatasetUnusable("dataset_moved")
        if status != 200:
            raise AdemeUnavailable("unavailable")
        try:
            payload = response.json()
        except ValueError as exc:
            raise AdemeUnavailable("unreadable") from exc
        if not isinstance(payload, dict):
            raise AdemeUnavailable("unreadable")
        return payload


def _retry_after(value: str | None) -> timedelta:
    try:
        return min(RATE_LIMIT_MAX, max(RATE_LIMIT_RETRY, timedelta(seconds=int(value or ""))))
    except (ValueError, OverflowError):
        return RATE_LIMIT_RETRY


def _candidate(row: tuple[Any, ...]) -> Candidate:
    values = dict(zip(SALE_COLUMNS, row, strict=False))
    sale = AuctionSale(
        **{
            **values,
            "id": str(values["id"]),
            "quality_flags": [flag for flag in values["quality_flags"] or [] if isinstance(flag, str)],
        }
    )
    stored_key, next_check_at, diagnostic_number = row[len(SALE_COLUMNS) :]
    return Candidate(sale, match_input_key(sale), stored_key, next_check_at, diagnostic_number is not None)


def _write_result(
    connection: Any, candidate: Candidate, outcome: str, next_check_at: datetime,
    diagnostic: RetainedDiagnostic | None = None, dataset_updated_on: date | None = None,
) -> None:
    values = (*astuple(diagnostic), dataset_updated_on) if diagnostic else (None,) * len(_DIAGNOSTIC_COLUMNS)
    connection.execute(
        WRITE_RESULT_SQL,
        (candidate.sale.id, MATCH_RULE_VERSION, candidate.input_key, outcome, next_check_at, *values),
    )


def _write_failure(connection: Any, candidate: Candidate, failure: AdemeUnavailable, now: datetime) -> None:
    next_check_at = now + failure.retry_after
    if candidate.changed:
        _write_result(connection, candidate, failure.code, next_check_at)
    else:
        connection.execute(WRITE_FAILURE_SQL, (failure.code, next_check_at, candidate.sale.id))


def run_pass(
    connection_factory: Callable[[], Any],
    client: AdemeClient,
    *,
    source_url: str | None = None,
    sleep: Callable[[float], None] = time.sleep,
    clock: Callable[[], float] = time.monotonic,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Un passage. ``source_url`` : cette vente seule, même si son dernier résultat n'est pas échu."""
    started = clock()
    now = now or datetime.now(UTC)
    with connection_factory() as connection:
        paused_until = connection.execute(PAUSED_UNTIL_SQL).fetchone()[0]
        rows = connection.execute(CANDIDATES_SQL, {"source_url": source_url, "limit": READ_LIMIT}).fetchall()
    counts: dict[str, Any] = {"read": len(rows), "calls": 0, "matched": 0, "unmatched": 0}
    due = [
        candidate for candidate in map(_candidate, rows) if source_url is not None or candidate.is_due(now)
    ]
    for candidate in due:
        if candidate.has_diagnostic and candidate.changed:
            # Retenu pour une autre adresse, une autre surface ou un autre type : il ne vaut plus, recherche faite ou non.
            with connection_factory() as connection:
                _write_result(connection, candidate, "sale_changed", now)
    searchable = [candidate for candidate in due if match_target(candidate.sale) is not None]
    counts["due"] = len(searchable)
    if paused_until is not None and paused_until > now:
        return {**counts, "stopped": "rate_limited"}
    if not searchable:
        return counts

    selected = searchable[:MAX_SALES_PER_PASS]
    candidate = selected[0]
    try:
        counts["calls"] += 1
        dataset = client.dataset(now=now)
        for candidate in selected:
            sleep(PAUSE_SECONDS)
            if clock() - started >= BUDGET_SECONDS:
                return {**counts, "stopped": "budget"}
            counts["calls"] += 1
            outcome, diagnostic = _search(client, candidate.sale, dataset, today=now.date())
            recheck = MATCHED_RECHECK if diagnostic else UNMATCHED_RECHECK
            with connection_factory() as connection:
                _write_result(connection, candidate, outcome, now + recheck, diagnostic, dataset.updated_on)
            counts["matched" if diagnostic else "unmatched"] += 1
    except DatasetUnusable as exc:
        return {**counts, "stopped": str(exc)}
    except AdemeUnavailable as exc:
        with connection_factory() as connection:
            if exc.code == "rate_limited":
                connection.execute(WRITE_PAUSE_SQL, (now + exc.retry_after,))
            else:
                _write_failure(connection, candidate, exc, now)
        return {**counts, "stopped": exc.code}
    return counts


def _search(
    client: AdemeClient, sale: AuctionSale, dataset: Dataset, *, today: date
) -> tuple[str, RetainedDiagnostic | None]:
    target = match_target(sale)
    results = client.diagnostics_near(sale, dataset)
    if target is None or results is None:
        return "too_many_results", None
    return retained_diagnostic(sale, target, results, today=today)


def search_dpe(settings: dict[str, Any], *, source_url: str | None = None) -> dict[str, Any]:
    """Le passage avec les réglages du projet ; éteint, aucune requête ne part."""
    if not settings.get("dpe_enrich_enabled"):
        return {"skipped": "DPE_ENRICH_ENABLED is off"}
    db_url = str(settings.get("supabase_db_url") or "")
    if not db_url:
        raise RuntimeError("SUPABASE_DB_URL is required for the DPE search")
    from src.storage.supabase_client import connect

    client = AdemeClient(
        str(settings["dpe_api_url"]),
        timeout_seconds=float(settings["dpe_timeout_seconds"]),
        user_agent=str(settings.get("user_agent") or DEFAULT_USER_AGENT),
    )
    return run_pass(lambda: connect(db_url), client, source_url=source_url)


def main() -> int:
    counts = search_dpe(load_settings())
    print(json.dumps(counts, ensure_ascii=False))
    return 0 if counts.get("stopped") in (None, "budget", "rate_limited") else 1


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s - %(message)s")
    sys.exit(main())

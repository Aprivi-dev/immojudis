"""Référence cadastrale des ventes à venir, lue dans le texte déjà enregistré de leurs pièces.

Passage court du lanceur planifié (``src.autonomous_runner``), éteint tant que ``DOCUMENT_PARCELS_ENABLED`` ne vaut pas
« true ». Il relit les pages gardées par la collecte (``auction_extractions``, ``provider = 'pdf_text'``) : la règle sans IA
(``src.document_parcels``) lit les numéros de parcelle, puis Claude Haiku dit lesquels sont ceux du bien vendu
(``src.document_parcels_ai``). Il reçoit des extraits dont les noms sont retirés par des filtres automatiques, qui peuvent en
laisser passer. Aucun téléchargement. Une ligne par vente dans ``public.auction_sale_document_parcels`` : le motif du dernier
passage et, seulement quand une référence est retenue, les parcelles, la contenance, la pièce et la page. Jamais la phrase.

Une vente est relue quand le texte de ses pièces, sa commune, ses lots ou la version de lecture changent. Elle n'est payée
qu'une fois : l'empreinte de la demande est gardée (``ai_input_key``), et l'essai est écrit avant l'appel, donc compté même
si le processus s'arrête. Un appel échoué est refait selon :data:`RETRY_HOURS`. Un refus de budget n'est pas un essai.

Au plus :data:`MAX_AI_SALES_PER_DAY` ventes lues par l'IA par jour UTC ; les ventes débloquées ou suivies d'abord, puis
l'audience la plus proche. Plafond, budget, panne ou clé absente : le passage ne fait plus d'appel, mais traite les ventes qui
n'en demandent pas. Une vente qui attend (:data:`WAITING`) garde sa référence si la règle lit toujours la même et si sa
commune et ses lots n'ont pas changé ; sinon elle la perd tout de suite.

Une vente exclue (``src.document_reading_exclusions``) n'est jamais lue, et sa référence déjà gardée est effacée, ici et par
la commande d'exclusion (:func:`forget_references_of_excluded_sales`).

``--dry-run`` relit les ventes sans rien écrire ni appeler, même éteint, dans la limite de ``--max-sales`` : motifs, ventes
que l'IA lirait encore, taille des extraits et coût estimé.

Une vente en erreur est annulée et comptée (``failed``, par type d'erreur) ; les suivantes sont lues. Elle revient au passage
suivant.

Verrou : la ligne de la vente, le temps d'écrire, pour que la commande d'exclusion et le passage se suivent ; chaque vente a
sa propre transaction. Journal : des comptes, jamais une adresse, une référence ou un texte ; une erreur n'y laisse que son
type (le message d'une écriture refusée cite la ligne). Code de sortie : 0, ou 1 si une vente ou le passage a échoué, ou si
l'IA n'a pas pu être appelée.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from collections import Counter
from collections.abc import Callable, Mapping
from dataclasses import astuple, dataclass, field, fields, replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

import anthropic

from src.config import direct_database_url, load_settings
from src.document_parcels import DocumentParcels, RuleReading, SaleContext, read_document_parcels
from src.document_parcels_ai import (
    INCOMPLETE,
    READING_VERSION,
    SYSTEM_PROMPT,
    AiRequest,
    InvalidAnswer,
    build_request,
    decided,
)
from src.document_reading import READING_TIMEOUT_SECONDS, documents_from_manifest
from src.document_reading_exclusions import EXCLUDED_SALE_SQL
from src.enrichment.anthropic_reader import (
    HAIKU,
    AnthropicTextClient,
    call_ceiling_cost,
    document_reading_effort_for,
    input_token_ceiling,
    max_tokens_for,
)
from src.llm_requests import LLMRequestDeterministicCooldown, LLMRequestTransportAmbiguous, llm_request_context
from src.llm_task_deadline import llm_task_deadline_scope
from src.pipeline_usage import PipelineBudgetExhausted

MAX_SALES_PER_PASS = 200
MAX_AI_SALES_PER_DAY = 150
# Une vente peut commencer pendant la première durée ; son appel finit avant la seconde, celle du lanceur moins son démarrage
# (``autonomous_runner.DOCUMENT_PARCELS_BUDGET_SECONDS``).
BUDGET_SECONDS = 180.0
LAST_CALL_ENDS_SECONDS = 360.0

AI_FAILED = "ai_failed"
WAITING = "ai_waiting"
# Attente après chaque échec, puis plus rien. La base refuse pendant 24 heures une demande dont la réponse était invalide :
# un essai plus tôt serait compté sans appel.
RETRY_HOURS = (25, 25, 72)
# Hypothèses de l'estimation à blanc : un texte français, et la réflexion comprise dans la sortie.
_CHARS_PER_TOKEN = Decimal("3.5")
_EXPECTED_OUTPUT_TOKENS = 4_000
# Une demande que l'API refuse pour elle-même ; les autres refus (clé, débit, panne) valent pour toutes les ventes.
_REFUSED_REQUEST_STATUSES = frozenset({400, 413, 422})

# L'appel : consigne et message, rend l'objet JSON de la réponse.
Reader = Callable[[str, str], Mapping[str, object]]

_MULTI_LOT_SQL = """(coalesce(sale.quality_flags, '[]'::jsonb) ? 'multi_lot_sale'
     or coalesce(jsonb_typeof(sale.raw_payload -> 'source_lot_selection'), 'null') <> 'null')"""
# Empreinte de ce que la règle lit sur la vente (``SaleContext``), calculée par la base seule.
_CONTEXT_KEY_SQL = f"md5(jsonb_build_array(sale.city, sale.postal_code, {_MULTI_LOT_SQL})::text)"


@dataclass(frozen=True)
class _Reading:
    """Une ligne de la table : les noms et l'ordre des champs sont ceux des colonnes."""

    rule_version: str
    context_key: str
    texts_updated_at: datetime | None
    outcome: str
    parcel_refs: Any = None
    total_area_m2: int | None = None
    document_type: str | None = None
    document_url: str | None = None
    page_number: int | None = None
    ai_input_key: str | None = None
    ai_attempts: int = 0
    ai_next_attempt_at: datetime | None = None
    ai_called_at: datetime | None = None


_COLUMNS = tuple(column.name for column in fields(_Reading))
_COLUMN_TYPES = {
    "texts_updated_at": "timestamptz", "parcel_refs": "jsonb", "total_area_m2": "integer", "page_number": "integer",
    "ai_attempts": "integer", "ai_next_attempt_at": "timestamptz", "ai_called_at": "timestamptz",
}  # fmt: skip


def _latest_text_sql(column: str) -> str:
    return f"""left join lateral (
    select extraction.{column}, extraction.updated_at
      from public.auction_extractions extraction
     where extraction.source_url = sale.source_url and extraction.provider = 'pdf_text'
     order by extraction.updated_at desc, extraction.id
     limit 1
  ) latest on true"""


# Une vente dont le texte a disparu est relue aussi : elle perd sa référence. Une vente masquée parce que toutes ses sources
# sont retirées n'est pas lue (même règle que ``src.document_reading``).
STALE_SALES_SQL = f"""
select sale.id
  from public.auction_sales sale
  {_latest_text_sql("id")}
  left join public.auction_sale_document_parcels stored on stored.sale_id = sale.id
 where sale.status in ('upcoming', 'unknown', 'postponed')
   and (sale.sale_date is null or sale.sale_date >= now())
   and (latest.updated_at is not null or stored.sale_id is not null)
   and (%(every_sale)s
     or (stored.rule_version, stored.context_key, stored.texts_updated_at)
       is distinct from (%(reading_version)s, {_CONTEXT_KEY_SQL}, latest.updated_at)
     or (stored.outcome = '{AI_FAILED}' and stored.ai_next_attempt_at <= now()))
   and not app_private.sale_is_fully_withdrawn(
     sale.source_name, sale.observations, (select app_private.catalogue_withdrawn_sources())
   )
   and not {EXCLUDED_SALE_SQL}
 order by (%(no_calls)s and coalesce(stored.outcome = '{WAITING}', false)),
       (exists (select 1 from public.user_sale_unlocks unlocked where unlocked.sale_id = sale.id)
        or exists (select 1 from public.user_favorites followed where followed.sale_id = sale.id)) desc,
       sale.sale_date nulls last, sale.id
 limit %(limit)s
"""
# Les clés sont relues avec le texte : ce sont celles du texte lu. L'exclusion est vérifiée de nouveau.
READ_SALE_SQL = f"""
select sale.city, sale.postal_code, {_MULTI_LOT_SQL}, {_CONTEXT_KEY_SQL}, latest.updated_at, latest.result,
       sale.source_url
  from public.auction_sales sale
  {_latest_text_sql("result")}
 where sale.id = %s and not {EXCLUDED_SALE_SQL}
"""
STORED_SQL = f"select {', '.join(_COLUMNS)} from public.auction_sale_document_parcels where sale_id = %s"
AI_SALES_TODAY_SQL = """
select count(*) from public.auction_sale_document_parcels
 where ai_called_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'
"""
# Le passage et l'effacement verrouillent la ligne de la vente avant d'écrire : le second des deux voit ce qu'a validé le
# premier, et une vente exclue pendant que le modèle la lisait ne garde rien.
LOCK_SALE_SQL = "select 1 from public.auction_sales where id = %s for key share"
LOCK_EXCLUDED_SQL = f"select 1 from public.auction_sales sale where {EXCLUDED_SALE_SQL} for update"
WRITE_SQL = f"""
insert into public.auction_sale_document_parcels (sale_id, checked_at, {", ".join(_COLUMNS)})
select sale.id, now(), {", ".join(f"%s::{_COLUMN_TYPES.get(column, 'text')}" for column in _COLUMNS)}
  from public.auction_sales sale
 where sale.id = %s and not {EXCLUDED_SALE_SQL}
on conflict (sale_id) do update
   set checked_at = now(), {", ".join(f"{column} = excluded.{column}" for column in _COLUMNS)}
"""
# ``rule_version`` vide, ici et pour une vente qui attend : elle est à relire (ici, si l'exclusion est levée).
FORGET_EXCLUDED_SQL = f"""
update public.auction_sale_document_parcels parcels
   set rule_version = '', outcome = 'excluded', parcel_refs = null, total_area_m2 = null, document_type = null,
       document_url = null, page_number = null, ai_input_key = null, ai_attempts = 0, ai_next_attempt_at = null
  from public.auction_sales sale
 where sale.id = parcels.sale_id and parcels.outcome <> 'excluded' and {EXCLUDED_SALE_SQL}
"""


@dataclass
class _Estimate:
    """Ce que l'IA lirait, sans appel."""

    sales: int = 0
    excerpt_chars: int = 0
    expected_eur: Decimal = Decimal(0)
    maximum_eur: Decimal = Decimal(0)

    def add(self, request: AiRequest) -> None:
        self.sales += 1
        self.excerpt_chars += request.excerpt_chars
        expected_input = int((len(SYSTEM_PROMPT) + len(request.prompt)) / _CHARS_PER_TOKEN)
        self.expected_eur += call_ceiling_cost(HAIKU, expected_input, _EXPECTED_OUTPUT_TOKENS)
        ceiling = input_token_ceiling(0, SYSTEM_PROMPT, request.prompt)
        self.maximum_eur += call_ceiling_cost(HAIKU, ceiling, max_tokens_for(HAIKU))

    def counts(self) -> dict[str, Any]:
        return {
            "sales": self.sales,
            "excerpt_chars": self.excerpt_chars,
            "expected_eur": round(float(self.expected_eur), 3),
            "maximum_eur": round(float(self.maximum_eur), 3),
        }


@dataclass
class _Pass:
    """Ce qu'un passage partage entre ses ventes."""

    connection: Any
    reader: Reader | None
    dry_run: bool
    ai_sales_left: int
    last_call_ends_at: float
    ai_calls: int = 0
    # Pourquoi le passage ne fait plus d'appel.
    no_calls: str | None = None
    estimate: _Estimate = field(default_factory=_Estimate)
    references: Counter[str] = field(default_factory=lambda: Counter(rule_only=0, confirmed=0, ai_only=0))

    def write(self, sale_id: Any, reading: _Reading) -> bool:
        """Écrit et valide la ligne, sauf à blanc ; faux si la vente vient d'être exclue ou supprimée."""
        if self.dry_run:
            return True
        refs = None if reading.parcel_refs is None else json.dumps(reading.parcel_refs)
        self.connection.execute(LOCK_SALE_SQL, (sale_id,))
        written = self.connection.execute(WRITE_SQL, (*astuple(replace(reading, parcel_refs=refs)), sale_id)).rowcount
        self.connection.commit()
        return bool(written)


def _refs(parcels: DocumentParcels) -> list[dict[str, str]]:
    return [{"prefix": ref.prefix, "section": ref.section, "number": ref.number} for ref in parcels.refs]


def _proof(parcels: DocumentParcels | None) -> dict[str, Any]:
    if parcels is None:
        return {}
    return {
        "parcel_refs": _refs(parcels),
        "total_area_m2": parcels.total_area_m2,
        "document_type": parcels.document_type,
        "document_url": parcels.document_url,
        "page_number": parcels.page_number,
    }


def _stored(connection: Any, sale_id: Any) -> _Reading | None:
    row = connection.execute(STORED_SQL, (sale_id,)).fetchone()
    return _Reading(*row) if row else None


def forget_references_of_excluded_sales(connection: Any) -> int:
    """Efface la référence gardée de toute vente exclue ; rend le nombre de lignes vidées."""
    connection.execute(LOCK_EXCLUDED_SQL)
    return int(connection.execute(FORGET_EXCLUDED_SQL).rowcount or 0)


def run_pass(
    connection: Any,
    *,
    reader: Reader | None = None,
    dry_run: bool = False,
    max_sales: int = MAX_SALES_PER_PASS,
    max_ai_sales_per_day: int = MAX_AI_SALES_PER_DAY,
    budget_seconds: float = BUDGET_SECONDS,
    clock: Callable[[], float] = time.monotonic,
) -> dict[str, Any]:
    """Un passage ; rend le nombre de ventes à lire, lues, et les comptes par motif et par erreur."""
    started = clock()
    if not dry_run:
        forget_references_of_excluded_sales(connection)
    ai_sales_today = connection.execute(AI_SALES_TODAY_SQL).fetchone()[0]
    current = _Pass(
        connection, reader, dry_run, max_ai_sales_per_day - ai_sales_today, time.monotonic() + LAST_CALL_ENDS_SECONDS
    )
    if reader is None:
        current.no_calls = "ai_unavailable"
    elif current.ai_sales_left <= 0:
        current.no_calls = "ai_daily_cap"
    parameters = {
        "every_sale": dry_run,
        "reading_version": READING_VERSION,
        "no_calls": current.no_calls is not None,
        "limit": max_sales,
    }
    sale_ids = [row[0] for row in connection.execute(STALE_SALES_SQL, parameters).fetchall()]
    connection.commit()
    outcomes: Counter[str] = Counter()
    failed: Counter[str] = Counter()
    stopped = None
    for sale_id in sale_ids:
        if clock() - started >= budget_seconds:
            stopped = "budget"
            break
        try:
            outcome = _read_sale(current, sale_id)
            connection.commit()
        except Exception as exc:
            connection.rollback()
            failed[type(exc).__name__] += 1
            continue
        if outcome is not None:
            outcomes[outcome] += 1
    if WAITING in outcomes or current.no_calls == "ai_error":
        stopped = stopped or current.no_calls
    counts = {"due": len(sale_ids), "read": outcomes.total(), "outcomes": dict(sorted(outcomes.items()))}
    return {
        **counts,
        "references": dict(current.references),
        **({"ai_calls": current.ai_calls} if current.ai_calls else {}),
        **({"failed": dict(sorted(failed.items()))} if failed else {}),
        **({"dry_run": True, "ai": current.estimate.counts()} if dry_run else {}),
        **({"stopped": stopped} if stopped else {}),
    }


def _read_sale(current: _Pass, sale_id: Any) -> str | None:
    """Le motif de la vente, écrit sauf à blanc ; ``None`` si elle vient d'être exclue ou supprimée."""
    row = current.connection.execute(READ_SALE_SQL, (sale_id,)).fetchone()
    if row is None:
        return None
    city, postal_code, multi_lot, context_key, texts_updated_at, manifest, source_url = row
    sale = SaleContext(city, postal_code, multi_lot)
    documents = documents_from_manifest(manifest)
    rule = read_document_parcels(sale, documents)
    request = build_request(sale, rule, documents) if rule.is_open else None
    stored = _stored(current.connection, sale_id)
    reading = _Reading(
        READING_VERSION,
        context_key,
        texts_updated_at,
        outcome="",
        ai_input_key=request.input_key() if request else None,
        # Gardé même sans nouvel appel : il compte dans le plafond du jour.
        ai_called_at=stored.ai_called_at if stored else None,
    )
    if request is None:
        reading = replace(reading, outcome=INCOMPLETE if rule.is_open else rule.outcome)
    elif stored and stored.ai_input_key == reading.ai_input_key and not _is_to_be_asked(stored):
        keys = {"rule_version": READING_VERSION, "context_key": context_key, "texts_updated_at": texts_updated_at}
        reading = replace(stored, **keys)
    elif current.dry_run:
        current.estimate.add(request)
        reading = replace(reading, outcome=rule.outcome)
    else:
        reading = _asked(current, sale_id, source_url, rule, request, stored, reading)
    if reading.parcel_refs and rule.parcels:
        current.references["confirmed"] += 1
    elif reading.parcel_refs:
        current.references["ai_only"] += 1
    elif rule.parcels:
        current.references["rule_only"] += 1
    current.write(sale_id, reading)
    return WAITING if reading is stored else reading.outcome


def _is_to_be_asked(stored: _Reading) -> bool:
    """La même demande n'a pas encore de réponse, et son tour est venu."""
    return stored.outcome == WAITING or (
        stored.outcome == AI_FAILED
        and stored.ai_next_attempt_at is not None
        and stored.ai_next_attempt_at <= datetime.now(UTC)
    )


def _asked(
    current: _Pass,
    sale_id: Any,
    source_url: str,
    rule: RuleReading,
    request: AiRequest,
    stored: _Reading | None,
    reading: _Reading,
) -> _Reading:
    """``reading`` après la réponse du modèle. L'essai est écrit avant l'appel : jamais payé deux fois, et jamais envoyé si la
    vente vient d'être exclue."""
    if current.ai_sales_left <= 0:
        current.no_calls = current.no_calls or "ai_daily_cap"
    if current.reader is None or current.no_calls:
        return _waiting(rule, stored, reading)
    now = datetime.now(UTC)
    failures = stored.ai_attempts if stored and stored.ai_input_key == reading.ai_input_key else 0
    delay = RETRY_HOURS[failures] if failures < len(RETRY_HOURS) else None
    attempt = replace(
        reading,
        outcome=AI_FAILED,
        ai_attempts=failures + 1,
        ai_next_attempt_at=None if delay is None else now + timedelta(hours=delay),
        ai_called_at=now,
    )
    if not current.write(sale_id, attempt):
        return attempt
    current.ai_calls += 1
    current.ai_sales_left -= 1
    deadline = min(time.monotonic() + READING_TIMEOUT_SECONDS, current.last_call_ends_at)
    try:
        with (
            llm_request_context(sale_id=sale_id, source_url=source_url, stage="document_parcels"),
            llm_task_deadline_scope(deadline),
        ):
            outcome, parcels = decided(rule, request, current.reader(SYSTEM_PROMPT, request.prompt))
    except InvalidAnswer:
        return attempt
    except PipelineBudgetExhausted as exc:
        if isinstance(exc, (LLMRequestTransportAmbiguous, LLMRequestDeterministicCooldown)):
            return attempt
        # Rien n'a été envoyé : ni essai, ni lecture perdue.
        current.ai_calls -= 1
        current.no_calls = "ai_budget"
        return _waiting(rule, stored, reading)
    except anthropic.APIStatusError as exc:
        if exc.status_code not in _REFUSED_REQUEST_STATUSES:
            current.no_calls = "ai_error"
        return attempt
    except Exception:  # réponse coupée, refusée ou illisible : essai compté, refait plus tard
        return attempt
    return replace(reading, outcome=outcome, ai_called_at=now, **_proof(parcels))


def _waiting(rule: RuleReading, stored: _Reading | None, reading: _Reading) -> _Reading:
    """La ligne d'une vente qui attend l'IA : l'ancienne, à relire, sauf si sa référence n'est plus celle que la règle lit."""
    if stored is None:
        return replace(reading, rule_version="", outcome=WAITING)
    read = [rule.parcels] if rule.parcels else [designation.parcels for designation in rule.designations]
    if stored.parcel_refs and (
        stored.context_key != reading.context_key or stored.parcel_refs not in [_refs(parcels) for parcels in read]
    ):
        return replace(reading, rule_version="", outcome=WAITING)
    return stored


def _haiku() -> Reader | None:
    """Claude Haiku et lui seul, quel que soit ``ANTHROPIC_TEXT_MODEL`` : c'est le modèle que nomme la politique de
    confidentialité pour la lecture des pièces."""
    client = AnthropicTextClient(
        model=HAIKU,
        max_calls_per_hour=int(load_settings()["anthropic_max_calls_per_hour"]),
        effort=document_reading_effort_for(HAIKU),
    )
    return client.generate_json_once if client.is_available() else None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Références cadastrales lues dans le texte enregistré des pièces")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="relire les ventes (--max-sales au plus) sans rien écrire ni appeler : comptes et coût estimé",
    )
    parser.add_argument("--max-sales", type=int, default=MAX_SALES_PER_PASS)
    parser.add_argument("--max-ai-sales-per-day", type=int, default=MAX_AI_SALES_PER_DAY)
    parser.add_argument("--budget-seconds", type=float, default=BUDGET_SECONDS)
    arguments = parser.parse_args(argv)
    settings = load_settings()
    if not (settings.get("document_parcels_enabled") or arguments.dry_run):
        print(json.dumps({"skipped": "DOCUMENT_PARCELS_ENABLED is off"}))
        return 0
    from src.storage.supabase_client import connect

    try:
        with connect(direct_database_url(settings)) as connection:
            counts = run_pass(
                connection,
                reader=None if arguments.dry_run else _haiku(),
                dry_run=arguments.dry_run,
                max_sales=arguments.max_sales,
                max_ai_sales_per_day=arguments.max_ai_sales_per_day,
                budget_seconds=arguments.budget_seconds,
            )
    except Exception as exc:
        print(f"Document parcels stopped: {type(exc).__name__}")
        return 1
    print(json.dumps(counts, ensure_ascii=False))
    return 1 if "failed" in counts or counts.get("stopped") in {"ai_unavailable", "ai_error"} else 0


if __name__ == "__main__":
    sys.exit(main())

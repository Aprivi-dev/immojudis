"""Ce que partagent les passages où Claude Haiku lit le texte enregistré des pièces d'une vente à venir.

Deux passages courts du lanceur planifié (``src.document_parcels_pass``, ``src.document_findings_pass``) lisent les pages
gardées par la collecte (``auction_extractions``, ``provider = 'pdf_text'``), sans téléchargement. Chacun a sa table, une ligne
par vente, sa version de lecture et son interrupteur. Ici : quelles ventes lire, quand refaire un appel, quand s'arrêter.

Une vente est relue quand le texte de ses pièces, ce qui est lu sur elle ou la version de lecture changent. Elle n'est payée
qu'une fois : l'empreinte de la demande est gardée (``ai_input_key``), et l'essai est écrit avant le premier appel, donc compté
même si le processus s'arrête. Un essai échoué est refait selon :data:`RETRY_HOURS`. Un refus de budget n'est pas un essai, et une
vente ne commence que si tous ses appels tiennent dans le budget du jour, le plafond de l'heure et le temps qui reste. Celle qui
n'y tient pas attend, et la suivante est essayée. Arrêtée par le budget après des appels payés, elle attend une heure.

Au plus :data:`MAX_AI_SALES_PER_DAY` ventes lues par l'IA par jour UTC et par passage ; les ventes débloquées ou suivies
d'abord, puis l'audience la plus proche. Plafond, budget, panne ou clé absente : plus d'appel, mais les ventes qui n'en
demandent pas sont traitées.

Une vente exclue (``src.document_reading_exclusions``) n'est jamais lue : vérifié au choix, avant chaque envoi et à l'écriture.
Verrou : la ligne de la vente, le temps d'écrire, pour que la commande d'exclusion et le passage se suivent.

Une vente en erreur est annulée et comptée (``failed``, par type d'erreur) ; les suivantes sont lues. Journal : des comptes,
jamais une adresse, une référence ou un texte ; une erreur n'y laisse que son type (le message d'une écriture refusée cite la
ligne). Code de sortie : 0, ou 1 si une vente ou le passage a échoué, ou si l'IA n'a pas pu être appelée.
"""

from __future__ import annotations

import argparse
import json
import time
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from concurrent.futures import FIRST_COMPLETED, Future, ThreadPoolExecutor, wait
from contextvars import copy_context
from dataclasses import dataclass, field, fields, replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any, ClassVar

import anthropic

from src.config import ANTHROPIC_PROVIDER, load_settings
from src.document_model_exchange import InvalidAnswer
from src.document_reading import READING_TIMEOUT_SECONDS
from src.document_reading_exclusions import EXCLUDED_SALE_SQL
from src.enrichment.anthropic_reader import (
    HAIKU,
    AnthropicTextClient,
    InputTokensUncounted,
    ReaderInvalidJSON,
    ReaderOutputCut,
    call_ceiling_cost,
    document_reading_effort_for,
    input_token_ceiling,
    max_tokens_for,
)
from src.enrichment.llm_client import LLMProviderOutputRefused
from src.llm_requests import (
    LLMRequestDeterministicCooldown,
    LLMRequestTransportAmbiguous,
    calls_left_this_hour,
    llm_request_context,
)
from src.llm_task_deadline import LLMTaskDeadlineExceeded, llm_task_deadline_scope
from src.pipeline_usage import PipelineBudgetExhausted, daily_budget_left_eur

MAX_SALES_PER_PASS = 200
MAX_AI_SALES_PER_DAY = 150
# Appels d'une même vente en même temps.
PARALLEL_CALLS = 6
# Durée prudente d'un appel, pour ne commencer une vente que si tous les siens tiennent dans le temps qui reste.
CALL_SECONDS = 60.0

AI_FAILED = "ai_failed"
WAITING = "ai_waiting"
# Attente après chaque échec, puis plus rien. La base refuse pendant 24 heures une demande dont la réponse était invalide :
# un essai plus tôt serait compté sans appel.
RETRY_HOURS = (25, 25, 72)
# Une vente que le budget a arrêtée après des appels payés : reprise aussitôt, elle les repaierait à chaque passage.
_PAID_WAIT = timedelta(hours=1)
# Hypothèses de l'estimation à blanc : un texte français, et la réflexion comprise dans la sortie.
_CHARS_PER_TOKEN = Decimal("3.5")
_EXPECTED_OUTPUT_TOKENS = 4_000
# Une demande que l'API refuse pour elle-même ; les autres refus (clé, débit, panne) valent pour toutes les ventes.
_REFUSED_REQUEST_STATUSES = frozenset({400, 413, 422})


class _SaleExcluded(Exception):
    """La vente vient d'être exclue ou supprimée : rien d'autre ne part."""


# Ce qui fait échouer un essai : l'appel (fournisseur, réseau, délai, budget) ou sa réponse. Toute autre erreur est celle du
# programme : elle n'est pas prise pour une panne de l'IA, et arrive dans ``failed``.
_FAILED_ATTEMPT = (
    anthropic.APIError, PipelineBudgetExhausted, LLMTaskDeadlineExceeded, InputTokensUncounted, LLMProviderOutputRefused,
    ReaderOutputCut, ReaderInvalidJSON, InvalidAnswer, _SaleExcluded,
)  # fmt: skip

# Arrêts d'un passage qui le mettent en erreur ; les autres (temps, budgets) sont prévus.
STOPS_IN_ERROR = frozenset({"ai_unavailable", "ai_error"})

# L'appel : consigne et message, rend l'objet JSON de la réponse.
Reader = Callable[[str, str], Mapping[str, object]]
# L'envoi donné à un échange : une consigne, ses messages, et ce qu'on tire de chaque réponse, rendu dans l'ordre.
Send = Callable[[str, Sequence[str], Callable[[Mapping[str, object]], Any]], list[Any]]

# Alias ``sale``. Les ventes passées ne sont ni lues ni reprises.
UPCOMING_SALE_SQL = "sale.status in ('upcoming', 'unknown', 'postponed') and (sale.sale_date is null or sale.sale_date >= now())"
MULTI_LOT_SQL = """(coalesce(sale.quality_flags, '[]'::jsonb) ? 'multi_lot_sale'
     or coalesce(jsonb_typeof(sale.raw_payload -> 'source_lot_selection'), 'null') <> 'null')"""
# Le passage et l'effacement verrouillent la ligne de la vente avant d'écrire : le second des deux voit ce qu'a validé le
# premier, et une vente exclue pendant que le modèle la lisait ne garde rien.
_LOCK_SALE_SQL = "select 1 from public.auction_sales where id = %s for key share"
LOCK_EXCLUDED_SQL = f"select 1 from public.auction_sales sale where {EXCLUDED_SALE_SQL} order by sale.id for update"
_IS_EXCLUDED_SQL = f"select {EXCLUDED_SALE_SQL} from public.auction_sales sale where sale.id = %s"


def latest_text_sql(column: str) -> str:
    return f"""left join lateral (
    select extraction.{column}, extraction.updated_at
      from public.auction_extractions extraction
     where extraction.source_url = sale.source_url and extraction.provider = 'pdf_text'
     order by extraction.updated_at desc, extraction.id
     limit 1
  ) latest on true"""


@dataclass(frozen=True)
class PassTable:
    """La table d'un passage, une ligne par vente. ``row`` : une dataclass dont les champs sont les colonnes écrites, parmi
    lesquelles celles du suivi (``rule_version``, ``context_key``, ``texts_updated_at``, ``outcome`` et ``ai_…``)."""

    name: str
    row: type[Any]
    # Empreinte, calculée par la base seule, de ce que le passage lit sur la vente (alias ``sale``).
    context_key_sql: str
    # Colonnes qui ne sont pas du texte, suivi compris.
    column_types: Mapping[str, str]
    # La vente a quelque chose à lire (alias ``sale`` et ``latest``, son texte enregistré).
    readable_sql: str = "latest.updated_at is not null"

    @property
    def columns(self) -> tuple[str, ...]:
        return tuple(column.name for column in fields(self.row))

    def stale_sales_sql(self) -> str:
        """Les ventes à lire. Une vente dont le texte a disparu est relue aussi : elle perd son résultat. Une vente masquée
        parce que toutes ses sources sont retirées n'est pas lue (même règle que ``src.document_reading``)."""
        return f"""
select sale.id
  from public.auction_sales sale
  {latest_text_sql("id")}
  left join {self.name} stored on stored.sale_id = sale.id
 where {UPCOMING_SALE_SQL}
   and (({self.readable_sql}) or stored.sale_id is not null)
   and (%(every_sale)s
     or ((stored.rule_version, stored.context_key, stored.texts_updated_at)
         is distinct from (%(reading_version)s, {self.context_key_sql}, latest.updated_at)
       and not coalesce(stored.outcome <> '{AI_FAILED}' and stored.ai_next_attempt_at > now(), false))
     or (stored.outcome in ('{AI_FAILED}', '{WAITING}') and stored.ai_next_attempt_at <= now()))
   and not app_private.sale_is_fully_withdrawn(
     sale.source_name, sale.observations, (select app_private.catalogue_withdrawn_sources())
   )
   and not {EXCLUDED_SALE_SQL}
   and mod(abs(hashtext(sale.id::text)::bigint), %(lanes)s) = %(lane)s
 order by (%(no_calls)s and coalesce(stored.outcome = '{WAITING}', false)),
       (exists (select 1 from public.user_sale_unlocks unlocked where unlocked.sale_id = sale.id)
        or exists (select 1 from public.user_favorites followed where followed.sale_id = sale.id)) desc,
       sale.sale_date nulls last, sale.id
 limit %(limit)s
"""

    def ai_sales_today_sql(self) -> str:
        return f"""
select count(*) from {self.name}
 where ai_called_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'
"""

    def write_sql(self) -> str:
        columns = self.columns
        return f"""
insert into {self.name} (sale_id, checked_at, {", ".join(columns)})
select sale.id, now(), {", ".join(f"%s::{self.column_types.get(column, 'text')}" for column in columns)}
  from public.auction_sales sale
 where sale.id = %s and not {EXCLUDED_SALE_SQL}
on conflict (sale_id) do update
   set checked_at = now(), {", ".join(f"{column} = excluded.{column}" for column in columns)}
 where {self.name}.ai_called_at is not distinct from %s::timestamptz
"""

    def values(self, reading: Any) -> list[Any]:
        values = {column: getattr(reading, column) for column in self.columns}
        return [
            json.dumps(value) if value is not None and self.column_types.get(column) == "jsonb" else value
            for column, value in values.items()
        ]

    def stored(self, connection: Any, sale_id: Any) -> Any | None:
        row = connection.execute(
            f"select {', '.join(self.columns)} from {self.name} where sale_id = %s", (sale_id,)
        ).fetchone()
        return self.row(*row) if row else None


@dataclass
class Estimate:
    """Ce que l'IA lirait, sans appel."""

    sales: int = 0
    # Tailles propres au passage, dans l'ordre où il les donne.
    sizes: Counter[str] = field(default_factory=Counter)
    expected_eur: Decimal = Decimal(0)
    maximum_eur: Decimal = Decimal(0)

    def add(self, requests: Sequence[tuple[str, str]], **sizes: int) -> None:
        """Une vente : ses demandes (consigne, message)."""
        self.sales += 1
        self.sizes.update(sizes)
        for system_prompt, prompt in requests:
            expected_input = int((len(system_prompt) + len(prompt)) / _CHARS_PER_TOKEN)
            self.expected_eur += call_ceiling_cost(HAIKU, expected_input, _EXPECTED_OUTPUT_TOKENS)
        self.maximum_eur += _ceiling_eur(requests)

    def counts(self) -> dict[str, Any]:
        return {
            "sales": self.sales,
            **self.sizes,
            "expected_eur": round(float(self.expected_eur), 3),
            "maximum_eur": round(float(self.maximum_eur), 3),
        }


def _ceiling_eur(requests: Sequence[tuple[str, str]]) -> Decimal:
    return sum(
        (
            call_ceiling_cost(HAIKU, input_token_ceiling(0, system_prompt, prompt), max_tokens_for(HAIKU))
            for system_prompt, prompt in requests
        ),
        Decimal(0),
    )


@dataclass
class AiPass:
    """Ce qu'un passage partage entre ses ventes."""

    table: ClassVar[PassTable]
    # Étape notée avec chaque demande au modèle.
    stage: ClassVar[str]

    connection: Any
    reader: Reader | None
    dry_run: bool
    ai_sales_left: int
    last_call_ends_at: float
    ai_calls: int = 0
    # Pourquoi le passage ne fait plus d'appel.
    no_calls: str | None = None
    estimate: Estimate = field(default_factory=Estimate)
    # Dernier appel connu de la vente en cours : un autre passage qui l'a prise depuis garde la main.
    _called_at: datetime | None = None

    def stored(self, sale_id: Any) -> Any | None:
        """La ligne de la vente, à lire avant de l'écrire."""
        stored = self.table.stored(self.connection, sale_id)
        self._called_at = stored.ai_called_at if stored else None
        return stored

    def write(self, sale_id: Any, reading: Any) -> bool:
        """Écrit et valide la ligne, sauf à blanc ; faux si la vente vient d'être exclue, supprimée ou prise par un autre
        passage."""
        if self.dry_run:
            return True
        self.connection.execute(_LOCK_SALE_SQL, (sale_id,))
        values = (*self.table.values(reading), sale_id, self._called_at)
        written = self.connection.execute(self.table.write_sql(), values).rowcount
        self.connection.commit()
        if written:
            self._called_at = reading.ai_called_at
        return bool(written)

    def ask[Result](
        self,
        sale_id: Any,
        source_url: str,
        exchange: Callable[[Send], Result],
        *,
        requests: Sequence[tuple[str, str]],
        rounds: int = 1,
        stored: Any | None,
        reading: Any,
        waiting: Any,
    ) -> tuple[Any, Result | None]:
        """La ligne à garder, et ce que rend ``exchange`` ; ``None`` tant que toutes ses demandes n'ont pas répondu.

        ``exchange`` reçoit l'envoi, qu'il peut appeler plusieurs fois : c'est un seul essai. ``reading`` porte l'empreinte de
        la demande, ``waiting`` est la ligne d'une vente qui attend. Une réponse inutilisable lève une erreur. L'essai est écrit
        avant le premier appel : jamais payé deux fois, et jamais envoyé si la vente vient d'être exclue. ``requests`` et
        ``rounds`` : toutes les demandes prévues (consigne, message), et le nombre de celles qui s'attendent l'une l'autre."""
        if self.ai_sales_left <= 0:
            self.no_calls = self.no_calls or "ai_daily_cap"
        if self.reader is None or self.no_calls:
            return waiting, None
        if not self._has_room(requests):
            return waiting, None
        if time.monotonic() + rounds * CALL_SECONDS > self.last_call_ends_at:
            return waiting, None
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
        if not self.write(sale_id, attempt):
            return attempt, None
        self.ai_sales_left -= 1
        calls_before = self.ai_calls

        def send(
            system_prompt: str, prompts: Sequence[str], accepted: Callable[[Mapping[str, object]], Any]
        ) -> list[Any]:
            # Le premier envoi suit de près l'écriture de l'essai, qui vient de vérifier l'exclusion.
            just_checked = self.ai_calls == calls_before
            return self._answers(sale_id, system_prompt, prompts, accepted, just_checked=just_checked)

        try:
            with llm_request_context(sale_id=sale_id, source_url=source_url, stage=self.stage):
                result = exchange(send)
        except _FAILED_ATTEMPT as exc:
            if _refused_by_the_budget(exc):
                self.no_calls = "ai_budget"
                # Un autre passage a pris la place restante : pas un essai. Une lecture commencée compte dans le plafond du jour.
                if self.ai_calls == calls_before:
                    return waiting, None
                outcome = WAITING if waiting.outcome == AI_FAILED else waiting.outcome
                return replace(waiting, outcome=outcome, ai_called_at=now, ai_next_attempt_at=now + _PAID_WAIT), None
            if isinstance(exc, anthropic.APIStatusError) and exc.status_code not in _REFUSED_REQUEST_STATUSES:
                self.no_calls = "ai_error"
            return attempt, None
        return replace(reading, ai_called_at=now), result

    def _answers[Answer](
        self,
        sale_id: Any,
        system_prompt: str,
        prompts: Sequence[str],
        accepted: Callable[[Mapping[str, object]], Answer],
        *,
        just_checked: bool,
    ) -> list[Answer]:
        """Une réponse par message, dans l'ordre. Au premier échec, plus rien ne part ; les appels en cours finissent."""
        reader = self.reader
        assert reader is not None

        def call(prompt: str) -> Answer:
            deadline = min(time.monotonic() + READING_TIMEOUT_SECONDS, self.last_call_ends_at)
            with llm_task_deadline_scope(deadline):
                return accepted(reader(system_prompt, prompt))

        calls: list[Future[Answer]] = []
        try:
            with ThreadPoolExecutor(max_workers=min(len(prompts), PARALLEL_CALLS)) as pool:
                running: set[Future[Answer]] = set()
                for prompt in prompts:
                    if len(running) == PARALLEL_CALLS:
                        ended, running = wait(running, return_when=FIRST_COMPLETED)
                        for answer in ended:
                            answer.result()
                    if (calls or not just_checked) and self._is_excluded(sale_id):
                        raise _SaleExcluded
                    future = pool.submit(copy_context().run, call, prompt)
                    calls.append(future)
                    running.add(future)
                return [answer.result() for answer in calls]
        finally:
            self.ai_calls += sum(not _refused_by_the_budget(answer.exception()) for answer in calls)

    def _has_room(self, requests: Sequence[tuple[str, str]]) -> bool:
        """Le plafond de l'heure et le budget du jour permettent toutes ces demandes. S'ils ne se lisent pas, ou ne permettent
        plus aucune demande, le passage n'appelle plus."""
        try:
            calls_left = calls_left_this_hour(ANTHROPIC_PROVIDER, int(load_settings()["anthropic_max_calls_per_hour"]))
            eur_left = daily_budget_left_eur()
        except PipelineBudgetExhausted:
            self.no_calls = "ai_budget"
            return False
        if calls_left == 0 or (eur_left is not None and eur_left < _ceiling_eur([("", "")])):
            self.no_calls = "ai_budget"
            return False
        return (calls_left is None or len(requests) <= calls_left) and (
            eur_left is None or _ceiling_eur(requests) <= eur_left
        )

    def _is_excluded(self, sale_id: Any) -> bool:
        row = self.connection.execute(_IS_EXCLUDED_SQL, (sale_id,)).fetchone()
        self.connection.commit()
        return row is None or bool(row[0])


def _refused_by_the_budget(error: BaseException | None) -> bool:
    """La demande n'est pas partie : le budget du jour ou de l'heure l'a refusée."""
    return isinstance(error, PipelineBudgetExhausted) and not isinstance(
        error, (LLMRequestTransportAmbiguous, LLMRequestDeterministicCooldown)
    )


def is_to_be_asked(stored: Any) -> bool:
    """La même demande n'a pas encore de réponse, et son tour est venu."""
    return stored.outcome == WAITING or (
        stored.outcome == AI_FAILED
        and stored.ai_next_attempt_at is not None
        and stored.ai_next_attempt_at <= datetime.now(UTC)
    )


def run_pass[Pass: AiPass](
    pass_type: type[Pass],
    connection: Any,
    *,
    reading_version: str,
    read_sale: Callable[[Pass, Any], str | None],
    forget_excluded_sales: Callable[[Any], int],
    tallies: Callable[[Pass], Mapping[str, Mapping[str, int]]],
    last_call_ends_seconds: float,
    reader: Reader | None,
    dry_run: bool,
    max_sales: int,
    max_ai_sales_per_day: int,
    budget_seconds: float,
    clock: Callable[[], float],
    lane: tuple[int, int] = (0, 1),
) -> dict[str, Any]:
    """Un passage ; rend le nombre de ventes à lire, lues, et les comptes par motif et par erreur.

    ``read_sale`` lit une vente, écrit sa ligne et rend son motif, ou ``None`` si elle vient d'être exclue ou supprimée.
    ``tallies`` : les comptes propres au passage. ``lane`` : rang et nombre de passages qui se partagent les ventes."""
    started = clock()
    if not dry_run:
        forget_excluded_sales(connection)
        # Les ventes exclues ne restent pas verrouillées pendant le choix des ventes, la requête la plus longue.
        connection.commit()
    ai_sales_today = connection.execute(pass_type.table.ai_sales_today_sql()).fetchone()[0]
    current = pass_type(
        connection, reader, dry_run, max_ai_sales_per_day - ai_sales_today, time.monotonic() + last_call_ends_seconds
    )
    if reader is None:
        current.no_calls = "ai_unavailable"
    elif current.ai_sales_left <= 0:
        current.no_calls = "ai_daily_cap"
    parameters = {
        "every_sale": dry_run,
        "reading_version": reading_version,
        "no_calls": current.no_calls is not None,
        "limit": max_sales,
        "lane": lane[0],
        "lanes": lane[1],
    }
    sale_ids = [row[0] for row in connection.execute(pass_type.table.stale_sales_sql(), parameters).fetchall()]
    connection.commit()
    outcomes: Counter[str] = Counter()
    failed: Counter[str] = Counter()
    stopped = None
    for sale_id in sale_ids:
        if clock() - started >= budget_seconds:
            stopped = "budget"
            break
        try:
            outcome = read_sale(current, sale_id)
            connection.commit()
        except Exception as exc:
            connection.rollback()
            failed[type(exc).__name__] += 1
            continue
        if outcome is not None:
            outcomes[outcome] += 1
    if WAITING in outcomes or current.no_calls in {"ai_budget", "ai_error"}:
        stopped = stopped or current.no_calls
    counts = {"due": len(sale_ids), "read": outcomes.total(), "outcomes": dict(sorted(outcomes.items()))}
    return {
        **counts,
        **{name: dict(tally) for name, tally in tallies(current).items()},
        **({"ai_calls": current.ai_calls} if current.ai_calls else {}),
        **({"failed": dict(sorted(failed.items()))} if failed else {}),
        **({"dry_run": True, "ai": current.estimate.counts()} if dry_run else {}),
        **({"stopped": stopped} if stopped else {}),
    }


def haiku_reader() -> Reader | None:
    """Claude Haiku et lui seul, quel que soit ``ANTHROPIC_TEXT_MODEL`` : c'est le modèle que nomme la politique de
    confidentialité pour la lecture des pièces."""
    client = AnthropicTextClient(
        model=HAIKU,
        max_calls_per_hour=int(load_settings()["anthropic_max_calls_per_hour"]),
        effort=document_reading_effort_for(HAIKU),
    )
    return client.generate_json_once if client.is_available() else None


def parsed_arguments(argv: list[str] | None, *, description: str, budget_seconds: float) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="relire les ventes (--max-sales au plus) sans rien écrire ni appeler : comptes et coût estimé",
    )
    parser.add_argument("--max-sales", type=int, default=MAX_SALES_PER_PASS)
    parser.add_argument("--max-ai-sales-per-day", type=int, default=MAX_AI_SALES_PER_DAY)
    parser.add_argument("--budget-seconds", type=float, default=budget_seconds)
    return parser.parse_args(argv)


def run_command(
    label: str,
    arguments: argparse.Namespace,
    *,
    database_url: Callable[[], str],
    reader: Callable[[], Reader | None],
    run: Callable[..., dict[str, Any]],
) -> int:
    """Le passage sur sa propre connexion ; écrit les comptes et rend le code de sortie."""
    from src.storage.supabase_client import connect

    try:
        with connect(database_url()) as connection:
            counts = run(
                connection,
                reader=None if arguments.dry_run else reader(),
                dry_run=arguments.dry_run,
                max_sales=arguments.max_sales,
                max_ai_sales_per_day=arguments.max_ai_sales_per_day,
                budget_seconds=arguments.budget_seconds,
            )
    except Exception as exc:
        print(f"{label} stopped: {type(exc).__name__}")
        return 1
    print(json.dumps(counts, ensure_ascii=False))
    return 1 if "failed" in counts or counts.get("stopped") in STOPS_IN_ERROR else 0

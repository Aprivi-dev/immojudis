"""Constats des ventes à venir (amiante, occupation, servitude…), lus dans l'annonce et le texte enregistré des pièces.

Passage court du lanceur planifié (``src.autonomous_runner``), éteint tant que ``DOCUMENT_FINDINGS_ENABLED`` ne vaut pas
« true ». Choix des ventes, essais, plafond, budget, exclusion et journal : ``src.document_ai_pass``. Claude Haiku lit les pages
entières, noms retirés par des filtres automatiques qui peuvent en laisser passer, en paquets ; des règles contrôlent ses
citations ; une dernière demande, posée trois fois, rapproche les passages d'un même sujet (étapes : ``src.document_findings``). Une ligne par
vente dans ``public.auction_sale_document_findings``.

Une vente n'a de constats que si toutes ses demandes ont répondu : un seul échec, et l'essai entier est à refaire. Une vente est
relue quand le texte de ses pièces, son titre, sa description, son type, ses lots, ses parcelles ou la version de lecture
changent ; elle perd aussitôt ses anciens constats, sauf si la demande est restée la même. Le passage finit par réécrire les
risques des ventes dont les constats ont changé (``src.sale_risk_readings``). La ligne d'une vente exclue est
effacée, ici et par la commande d'exclusion (:func:`forget_findings_of_excluded_sales`).

``--dry-run`` relit les ventes sans rien écrire ni appeler, même éteint, dans la limite de ``--max-sales`` : motifs, puis, sous
``ai``, ventes que l'IA lirait encore, paquets, caractères des pages et coût estimé.
"""

from __future__ import annotations

import json
import math
import sys
import time
from collections import Counter
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field, replace
from datetime import UTC, datetime
from typing import Any

from src.config import direct_database_url, load_settings
from src.document_ai_pass import (
    LOCK_EXCLUDED_SQL,
    MAX_AI_SALES_PER_DAY,
    MAX_SALES_PER_PASS,
    MULTI_LOT_SQL,
    PARALLEL_CALLS,
    WAITING,
    AiPass,
    PassTable,
    Reader,
    Send,
    haiku_reader,
    is_to_be_asked,
    latest_text_sql,
    parsed_arguments,
    run_command,
)
from src.document_ai_pass import run_pass as _run_pass
from src.document_findings import LOST, SUBJECTS, SoldProperty
from src.document_findings_ai import (
    READING_VERSION,
    SYSTEM_PROMPT,
    Answer,
    input_key,
    packet_prompts,
    read_answer,
    sold_property_line,
)
from src.document_findings_checks import checked_opinions
from src.document_findings_decision import decided
from src.document_findings_pages import Packets, packets_to_send, pages_to_read
from src.document_findings_rows import findings_payload
from src.document_findings_synthesis import (
    SYNTHESIS_PROMPT,
    SYNTHESIS_VOTES,
    concluded,
    passages_to_compare,
    read_conclusions,
    synthesis_prompt,
    voted,
)
from src.document_reading import documents_from_manifest
from src.document_reading_exclusions import EXCLUDED_SALE_SQL
from src.sale_risk_readings import rewrite_outdated_risks
from src.sold_lot import sold_lot_from_sale

# Une vente peut commencer pendant la première durée ; ses appels finissent avant la seconde, celle du lanceur moins son
# démarrage (``autonomous_runner.DOCUMENT_FINDINGS_BUDGET_SECONDS``).
BUDGET_SECONDS = 300.0
LAST_CALL_ENDS_SECONDS = 600.0

READ = "read"
NO_DOCUMENT = "no_document"
WITHHELD = "withheld"
# À blanc seulement : jamais écrit.
TO_READ = "to_read"
# Taille courante des passages rapprochés, pour prévoir leur coût : ils ne sont connus qu'après la lecture.
_EXPECTED_PASSAGES_CHARS = 10_000

_LOT_SQL = "sale.raw_payload -> 'source_lot_selection'"
# Les parcelles écrites dans l'annonce ; celles trouvées par la position ne disent pas ce qui est vendu.
_PARCELS_SQL = """(select coalesce(jsonb_agg(distinct parcel.section || ' ' || ltrim(parcel.parcel_number, '0')), '[]')
     from public.auction_cadastre_parcels parcel
    where parcel.source_url = sale.source_url and parcel.match_kind = 'reference_lookup'
      and parcel.section is not null and parcel.parcel_number is not null)"""
# Empreinte de ce qui est lu sur la vente (``SoldProperty``) : la base seule la calcule, pour ce passage et pour la vue qui le lit.
_CONTEXT_KEY_SQL = "app_private.sale_document_findings_context_key(sale.id)"


@dataclass(frozen=True)
class _Reading:
    """Une ligne de la table : les noms et l'ordre des champs sont ceux des colonnes."""

    rule_version: str
    context_key: str
    texts_updated_at: datetime | None
    outcome: str
    findings: list[dict[str, Any]] | None = None
    ai_input_key: str | None = None
    ai_attempts: int = 0
    ai_next_attempt_at: datetime | None = None
    ai_called_at: datetime | None = None


_TABLE = PassTable(
    name="public.auction_sale_document_findings",
    row=_Reading,
    context_key_sql=_CONTEXT_KEY_SQL,
    column_types={
        "texts_updated_at": "timestamptz", "findings": "jsonb", "ai_attempts": "integer",
        "ai_next_attempt_at": "timestamptz", "ai_called_at": "timestamptz",
    },
    # L'annonce se lit sans pièce.
    readable_sql="latest.updated_at is not null or length(concat_ws(' ', sale.title, sale.description)) >= 40",
)  # fmt: skip

# Les clés sont relues avec le texte : ce sont celles du texte lu. L'exclusion est vérifiée de nouveau.
READ_SALE_SQL = f"""
select sale.property_type, sale.title, sale.description, {MULTI_LOT_SQL}, {_LOT_SQL}, {_PARCELS_SQL}, {_CONTEXT_KEY_SQL},
       latest.updated_at, latest.result, sale.source_url
  from public.auction_sales sale
  {latest_text_sql("result")}
 where sale.id = %s and not {EXCLUDED_SALE_SQL}
"""
FORGET_EXCLUDED_SQL = f"""
delete from public.auction_sale_document_findings findings
 using public.auction_sales sale
 where sale.id = findings.sale_id and {EXCLUDED_SALE_SQL}
"""


@dataclass
class _Pass(AiPass):
    table = _TABLE
    stage = "document_findings"

    # Constats écrits, par état : jamais par sujet.
    states: Counter[str] = field(default_factory=Counter)
    # Paquets lus, pages écartées et constats refusés par les contrôles.
    reading: Counter[str] = field(default_factory=Counter)


def forget_findings_of_excluded_sales(connection: Any) -> int:
    """Efface la ligne de toute vente exclue ; rend le nombre de lignes effacées."""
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
    last_call_ends_seconds: float = LAST_CALL_ENDS_SECONDS,
    clock: Callable[[], float] = time.monotonic,
    lane: tuple[int, int] = (0, 1),
) -> dict[str, Any]:
    """Un passage ; rend le nombre de ventes à lire, lues, et les comptes par motif et par erreur."""
    return _run_pass(
        _Pass,
        connection,
        reading_version=READING_VERSION,
        read_sale=_read_sale,
        forget_excluded_sales=forget_findings_of_excluded_sales,
        tallies=lambda current: {"states": current.states, "reading": current.reading},
        last_call_ends_seconds=last_call_ends_seconds,
        reader=reader,
        dry_run=dry_run,
        max_sales=max_sales,
        max_ai_sales_per_day=max_ai_sales_per_day,
        budget_seconds=budget_seconds,
        clock=clock,
        lane=lane,
    )


def _read_sale(current: _Pass, sale_id: Any) -> str | None:
    """Le motif de la vente, écrit sauf à blanc ; ``None`` si elle vient d'être exclue ou supprimée."""
    row = current.connection.execute(READ_SALE_SQL, (sale_id,)).fetchone()
    if row is None:
        return None
    (
        property_type, title, description, multi_lot, lot_selection, parcels, context_key, texts_updated_at, manifest,
        source_url,
    ) = row  # fmt: skip
    lot = sold_lot_from_sale(property_type, None, lot_selection)
    sold = SoldProperty(
        property_type, title, description, tuple(parcels), lot, lot_is_unclear=bool(multi_lot) and lot is None
    )
    stored = current.stored(sale_id)
    pages = pages_to_read(
        documents_from_manifest(manifest),
        listing="\n".join(text for text in (title, description) if text),
        not_after=(texts_updated_at or datetime.now(UTC)).date(),
    )
    current.reading["injected_pages"] += len(pages.withheld)
    reading = _Reading(
        READING_VERSION,
        context_key,
        texts_updated_at,
        outcome=WITHHELD if pages.withheld else NO_DOCUMENT,
        # Gardé même sans nouvel appel : il compte dans le plafond du jour.
        ai_called_at=stored.ai_called_at if stored else None,
    )
    if pages.pages:
        reading = _asked(current, sale_id, source_url, sold, packets_to_send(pages), stored, reading)
    if not current.write(sale_id, reading):
        return None
    current.states.update(finding["state"] for finding in reading.findings or ())
    return reading.outcome


def _asked(
    current: _Pass,
    sale_id: Any,
    source_url: str,
    sold: SoldProperty,
    packets: Packets,
    stored: _Reading | None,
    reading: _Reading,
) -> _Reading:
    """La ligne de la vente une fois ses paquets lus et rapprochés, ou celle d'une vente qui n'a pas toutes ses réponses."""
    sold_line = sold_property_line(sold)
    prompts = packet_prompts(sold_line, packets.sent)
    reading = replace(reading, ai_input_key=input_key(prompts, packets.sent, sold.lot))
    same_request = stored if stored and stored.ai_input_key == reading.ai_input_key else None
    if same_request and not is_to_be_asked(same_request):
        keys: Mapping[str, Any] = {
            "rule_version": READING_VERSION,
            "context_key": reading.context_key,
            "texts_updated_at": reading.texts_updated_at,
        }
        return replace(same_request, **keys)
    requests = [(SYSTEM_PROMPT, prompt) for prompt in prompts]
    requests += [(SYNTHESIS_PROMPT, " " * _EXPECTED_PASSAGES_CHARS)] * SYNTHESIS_VOTES
    if current.dry_run:
        chars = sum(len(page.text) for packet in packets.sent for page in packet)
        current.estimate.add(requests, packets=len(prompts), chars=chars)
        return replace(reading, outcome=TO_READ)

    def exchange(send: Send) -> list[dict[str, Any]]:
        readings: list[Answer] = send(SYSTEM_PROMPT, prompts, read_answer)
        current.reading["packets"] += len(readings)
        opinions = [
            opinion
            for packet, answer in zip(packets.sent, readings, strict=True)
            for opinion in checked_opinions(answer, packet, sold, current.reading)
        ]
        holes = (
            frozenset(SUBJECTS)
            if packets.is_partial
            else frozenset().union(*(answer.unanswered for answer in readings))
        )
        verdicts = decided(opinions, holes)
        incomplete = holes | {opinion.subject for opinion in opinions if opinion.state == LOST}
        # Quand rien ne dit quel lot est vendu, aucun rapprochement ne peut conclure.
        passages = {} if sold.lot_is_unclear else passages_to_compare(opinions)
        if passages:
            request = synthesis_prompt(sold_line, passages)
            # L'une après l'autre : le registre des appels refuse une demande dont la jumelle est encore en cours.
            conclusions = [send(SYNTHESIS_PROMPT, [request], read_conclusions)[0] for _ in range(SYNTHESIS_VOTES)]
            verdicts = voted([concluded(verdicts, passages, answer, incomplete) for answer in conclusions])
        return findings_payload(verdicts)

    row, findings = current.ask(
        sale_id,
        source_url,
        exchange,
        requests=requests,
        rounds=math.ceil(len(prompts) / PARALLEL_CALLS) + SYNTHESIS_VOTES,
        stored=stored,
        reading=reading,
        # ``rule_version`` vide : à relire au passage suivant.
        waiting=same_request or replace(reading, rule_version="", outcome=WAITING),
    )
    return row if findings is None else replace(row, outcome=READ, findings=findings)


def main(argv: list[str] | None = None) -> int:
    arguments = parsed_arguments(
        argv, description="Constats lus dans le texte enregistré des pièces", budget_seconds=BUDGET_SECONDS
    )
    settings = load_settings()
    if not (settings.get("document_findings_enabled") or arguments.dry_run):
        print(json.dumps({"skipped": "DOCUMENT_FINDINGS_ENABLED is off"}))
        return 0
    return run_command(
        "Document findings",
        arguments,
        database_url=lambda: direct_database_url(settings),
        reader=haiku_reader,
        run=lambda connection, **options: _run_and_rewrite(connection, direct_database_url(settings), **options),
    )


def _run_and_rewrite(connection: Any, db_url: str, *, dry_run: bool, **options: Any) -> dict[str, Any]:
    """Le passage, puis les risques des ventes dont les constats ont changé, dans le temps qui reste."""
    started = time.monotonic()
    counts = run_pass(connection, dry_run=dry_run, **options)
    if dry_run:
        return counts
    risks = rewrite_outdated_risks(connection, db_url, seconds=LAST_CALL_ENDS_SECONDS - (time.monotonic() - started))
    failed = Counter(counts.get("failed", {})) + Counter(risks.pop("failed", {}))
    return {**counts, **({"risks": risks} if risks else {}), **({"failed": dict(failed)} if failed else {})}


if __name__ == "__main__":
    sys.exit(main())

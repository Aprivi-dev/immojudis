"""Référence cadastrale des ventes à venir, lue dans le texte déjà enregistré de leurs pièces.

Passage court du lanceur planifié (``src.autonomous_runner``), éteint tant que ``DOCUMENT_PARCELS_ENABLED`` ne vaut pas
« true ». Choix des ventes, essais, plafond, budget, exclusion et journal : ``src.document_ai_pass``. La règle sans IA
(``src.document_parcels``) lit les numéros de parcelle, puis Claude Haiku dit lesquels sont ceux du bien vendu
(``src.document_parcels_ai``). Il reçoit des extraits dont les noms sont retirés par des filtres automatiques, qui peuvent en
laisser passer. Une ligne par vente dans ``public.auction_sale_document_parcels`` : le motif du dernier passage et, seulement
quand une référence est retenue, les parcelles, la contenance, la pièce et la page. Jamais la phrase.

Une vente est relue quand le texte de ses pièces, sa commune, ses lots ou la version de lecture changent. Une vente qui attend
garde sa référence si la règle lit toujours la même et si sa commune et ses lots n'ont pas changé ; sinon elle la perd tout de
suite. La référence déjà gardée d'une vente exclue est effacée, ici et par la commande d'exclusion
(:func:`forget_references_of_excluded_sales`).

``--dry-run`` relit les ventes sans rien écrire ni appeler, même éteint, dans la limite de ``--max-sales`` : motifs, ventes
que l'IA lirait encore, taille des extraits et coût estimé.
"""

from __future__ import annotations

import json
import sys
import time
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import Any

from src.config import direct_database_url, load_settings
from src.document_ai_pass import (
    LOCK_EXCLUDED_SQL,
    MAX_AI_SALES_PER_DAY,
    MAX_SALES_PER_PASS,
    MULTI_LOT_SQL,
    WAITING,
    AiPass,
    PassTable,
    Reader,
    is_to_be_asked,
    latest_text_sql,
    parsed_arguments,
    run_command,
)
from src.document_ai_pass import haiku_reader as _haiku
from src.document_ai_pass import run_pass as _run_pass
from src.document_parcels import DocumentParcels, RuleReading, SaleContext, read_document_parcels
from src.document_parcels_ai import INCOMPLETE, READING_VERSION, SYSTEM_PROMPT, AiRequest, build_request, decided
from src.document_reading import documents_from_manifest
from src.document_reading_exclusions import EXCLUDED_SALE_SQL

# Une vente peut commencer pendant la première durée ; son appel finit avant la seconde, celle du lanceur moins son démarrage
# (``autonomous_runner.DOCUMENT_PARCELS_BUDGET_SECONDS``).
BUDGET_SECONDS = 180.0
LAST_CALL_ENDS_SECONDS = 360.0
# Empreinte de ce que la règle lit sur la vente (``SaleContext``), calculée par la base seule.
_CONTEXT_KEY_SQL = f"md5(jsonb_build_array(sale.city, sale.postal_code, {MULTI_LOT_SQL})::text)"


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


_TABLE = PassTable(
    name="public.auction_sale_document_parcels",
    row=_Reading,
    context_key_sql=_CONTEXT_KEY_SQL,
    column_types={
        "texts_updated_at": "timestamptz", "parcel_refs": "jsonb", "total_area_m2": "integer", "page_number": "integer",
        "ai_attempts": "integer", "ai_next_attempt_at": "timestamptz", "ai_called_at": "timestamptz",
    },
)  # fmt: skip

# Les clés sont relues avec le texte : ce sont celles du texte lu. L'exclusion est vérifiée de nouveau.
READ_SALE_SQL = f"""
select sale.city, sale.postal_code, {MULTI_LOT_SQL}, {_CONTEXT_KEY_SQL}, latest.updated_at, latest.result,
       sale.source_url
  from public.auction_sales sale
  {latest_text_sql("result")}
 where sale.id = %s and not {EXCLUDED_SALE_SQL}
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
class _Pass(AiPass):
    table = _TABLE
    stage = "document_parcels"

    references: Counter[str] = field(default_factory=lambda: Counter(rule_only=0, confirmed=0, ai_only=0))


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
    return _run_pass(
        _Pass,
        connection,
        reading_version=READING_VERSION,
        read_sale=_read_sale,
        forget_excluded_sales=forget_references_of_excluded_sales,
        tallies=lambda current: {"references": current.references},
        last_call_ends_seconds=LAST_CALL_ENDS_SECONDS,
        reader=reader,
        dry_run=dry_run,
        max_sales=max_sales,
        max_ai_sales_per_day=max_ai_sales_per_day,
        budget_seconds=budget_seconds,
        clock=clock,
    )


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
    stored = current.stored(sale_id)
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
    elif stored and stored.ai_input_key == reading.ai_input_key and not is_to_be_asked(stored):
        keys = {"rule_version": READING_VERSION, "context_key": context_key, "texts_updated_at": texts_updated_at}
        reading = replace(stored, **keys)
    elif current.dry_run:
        current.estimate.add([(SYSTEM_PROMPT, request.prompt)], excerpt_chars=request.excerpt_chars)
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


def _asked(
    current: _Pass,
    sale_id: Any,
    source_url: str,
    rule: RuleReading,
    request: AiRequest,
    stored: _Reading | None,
    reading: _Reading,
) -> _Reading:
    """``reading`` après la réponse du modèle, ou la ligne d'une vente qui n'en a pas."""
    row, answers = current.ask(
        sale_id,
        source_url,
        lambda send: send(SYSTEM_PROMPT, [request.prompt], lambda answer: decided(rule, request, answer)),
        requests=[(SYSTEM_PROMPT, request.prompt)],
        stored=stored,
        reading=reading,
        waiting=_waiting(rule, stored, reading),
    )
    if answers is None:
        return row
    [(outcome, parcels)] = answers
    return replace(row, outcome=outcome, **_proof(parcels))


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


def main(argv: list[str] | None = None) -> int:
    arguments = parsed_arguments(
        argv,
        description="Références cadastrales lues dans le texte enregistré des pièces",
        budget_seconds=BUDGET_SECONDS,
    )
    settings = load_settings()
    if not (settings.get("document_parcels_enabled") or arguments.dry_run):
        print(json.dumps({"skipped": "DOCUMENT_PARCELS_ENABLED is off"}))
        return 0
    return run_command(
        "Document parcels",
        arguments,
        database_url=lambda: direct_database_url(settings),
        reader=_haiku,
        run=run_pass,
    )


if __name__ == "__main__":
    sys.exit(main())

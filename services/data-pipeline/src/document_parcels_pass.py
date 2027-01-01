"""Référence cadastrale des ventes à venir, lue dans le texte déjà enregistré de leurs pièces.

Passage court du lanceur planifié (``src.autonomous_runner``), éteint tant que ``DOCUMENT_PARCELS_ENABLED`` ne vaut pas
« true ». Il relit les pages gardées par la collecte (``auction_extractions``, ``provider = 'pdf_text'``) avec la règle de
``src.document_parcels`` : ni IA, ni téléchargement, ni réseau. Une ligne par vente dans
``public.auction_sale_document_parcels`` : le motif du dernier passage et, seulement quand la règle a retenu une
désignation, les parcelles, la contenance, la pièce et la page. Jamais la phrase, qui peut contenir un nom.

Une vente est relue quand le texte de ses pièces, sa commune, ses lots ou la version de la règle changent ; ces clés sont
comparées en SQL, avant de charger un texte. Une vente exclue (``src.document_reading_exclusions``) n'est jamais lue.

``--dry-run`` relit les ventes sans rien écrire, même éteint, dans la limite de ``--max-sales`` (200 par défaut), et
n'affiche que des comptes par motif.

Une vente en erreur est annulée et comptée (``failed``, par type d'erreur) ; les suivantes sont lues. Elle revient au passage
suivant.

Verrou : aucun, le passage n'écrit pas dans le catalogue ; chaque vente a sa propre transaction. Journal : des comptes,
jamais une adresse, une référence ou un texte ; une erreur n'y laisse que son type (le message d'une écriture refusée cite
la ligne). Code de sortie : 0, ou 1 si une vente ou le passage a échoué.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from collections import Counter
from collections.abc import Callable
from typing import Any

from src.config import direct_database_url, load_settings
from src.document_parcels import RULE_VERSION, DocumentParcels, SaleContext, read_document_parcels
from src.document_reading import documents_from_manifest
from src.document_reading_exclusions import EXCLUDED_SALE_SQL

MAX_SALES_PER_PASS = 200
BUDGET_SECONDS = 120.0

_MULTI_LOT_SQL = """(coalesce(sale.quality_flags, '[]'::jsonb) ? 'multi_lot_sale'
     or coalesce(jsonb_typeof(sale.raw_payload -> 'source_lot_selection'), 'null') <> 'null')"""
# Empreinte de ce que la règle lit sur la vente (``SaleContext``), calculée par la base seule.
_CONTEXT_KEY_SQL = f"md5(jsonb_build_array(sale.city, sale.postal_code, {_MULTI_LOT_SQL})::text)"


def _latest_text_sql(column: str) -> str:
    return f"""left join lateral (
    select extraction.{column}, extraction.updated_at
      from public.auction_extractions extraction
     where extraction.source_url = sale.source_url and extraction.provider = 'pdf_text'
     order by extraction.updated_at desc, extraction.id
     limit 1
  ) latest on true"""


# Une vente dont le texte a disparu est relue aussi : elle perd sa référence.
STALE_SALES_SQL = f"""
select sale.id
  from public.auction_sales sale
  {_latest_text_sql("id")}
  left join public.auction_sale_document_parcels stored on stored.sale_id = sale.id
 where sale.status in ('upcoming', 'unknown', 'postponed')
   and (sale.sale_date is null or sale.sale_date >= now())
   and (latest.updated_at is not null or stored.sale_id is not null)
   and (%(every_sale)s or (stored.rule_version, stored.context_key, stored.texts_updated_at)
     is distinct from (%(rule_version)s, {_CONTEXT_KEY_SQL}, latest.updated_at))
   and not {EXCLUDED_SALE_SQL}
 order by sale.sale_date nulls last, sale.id
 limit %(limit)s
"""
# Les clés sont relues avec le texte : ce sont celles du texte lu. L'exclusion est vérifiée de nouveau.
READ_SALE_SQL = f"""
select sale.city, sale.postal_code, {_MULTI_LOT_SQL}, {_CONTEXT_KEY_SQL}, latest.updated_at, latest.result
  from public.auction_sales sale
  {_latest_text_sql("result")}
 where sale.id = %s and not {EXCLUDED_SALE_SQL}
"""
_COLUMNS = (
    "rule_version", "context_key", "texts_updated_at", "outcome",
    "parcel_refs", "total_area_m2", "document_type", "document_url", "page_number",
)  # fmt: skip
WRITE_SQL = f"""
insert into public.auction_sale_document_parcels (sale_id, checked_at, {", ".join(_COLUMNS)})
values (%s, now(), {", ".join(["%s"] * len(_COLUMNS))})
on conflict (sale_id) do update
   set checked_at = now(), {", ".join(f"{column} = excluded.{column}" for column in _COLUMNS)}
"""


def _proof(parcels: DocumentParcels | None) -> tuple[Any, ...]:
    if parcels is None:
        return (None,) * 5
    refs = [{"prefix": ref.prefix, "section": ref.section, "number": ref.number} for ref in parcels.refs]
    return (
        json.dumps(refs), parcels.total_area_m2, parcels.document_type, parcels.document_url, parcels.page_number,
    )  # fmt: skip


def run_pass(
    connection: Any,
    *,
    dry_run: bool = False,
    max_sales: int = MAX_SALES_PER_PASS,
    budget_seconds: float = BUDGET_SECONDS,
    clock: Callable[[], float] = time.monotonic,
) -> dict[str, Any]:
    """Un passage ; rend le nombre de ventes à lire, lues, et les comptes par motif et par erreur."""
    started = clock()
    parameters = {"every_sale": dry_run, "rule_version": RULE_VERSION, "limit": max_sales}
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
            outcome = _read_sale(connection, sale_id, dry_run)
            connection.commit()
        except Exception as exc:
            connection.rollback()
            failed[type(exc).__name__] += 1
            continue
        if outcome is not None:
            outcomes[outcome] += 1
    counts = {"due": len(sale_ids), "read": outcomes.total(), "outcomes": dict(sorted(outcomes.items()))}
    return {
        **counts,
        **({"failed": dict(sorted(failed.items()))} if failed else {}),
        **({"dry_run": True} if dry_run else {}),
        **({"stopped": stopped} if stopped else {}),
    }


def _read_sale(connection: Any, sale_id: Any, dry_run: bool) -> str | None:
    """Le motif de la vente, écrit sauf à blanc ; ``None`` si elle vient d'être exclue ou supprimée."""
    row = connection.execute(READ_SALE_SQL, (sale_id,)).fetchone()
    if row is None:
        return None
    city, postal_code, multi_lot, context_key, texts_updated_at, manifest = row
    outcome, parcels = read_document_parcels(
        SaleContext(city, postal_code, multi_lot), documents_from_manifest(manifest)
    )
    if not dry_run:
        values = (RULE_VERSION, context_key, texts_updated_at, outcome, *_proof(parcels))
        connection.execute(WRITE_SQL, (sale_id, *values))
    return outcome


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Références cadastrales lues dans le texte enregistré des pièces")
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="relire les ventes (--max-sales au plus) sans rien écrire : des comptes seuls",
    )
    parser.add_argument("--max-sales", type=int, default=MAX_SALES_PER_PASS)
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
                dry_run=arguments.dry_run,
                max_sales=arguments.max_sales,
                budget_seconds=arguments.budget_seconds,
            )
    except Exception as exc:
        print(f"Document parcels stopped: {type(exc).__name__}")
        return 1
    print(json.dumps(counts, ensure_ascii=False))
    return 1 if "failed" in counts else 0


if __name__ == "__main__":
    sys.exit(main())

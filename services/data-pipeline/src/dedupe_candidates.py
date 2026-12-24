"""Rapport des doublons que le balayage fusionnerait, sans aucune écriture.

``python -m src.dedupe_candidates`` (workflow « Dedupe candidates report ») liste les paires que le propriétaire peut
approuver : ligne conservée, ligne supprimée (identifiant, source, commune, département, tribunal, surface, date, mise à
prix), raison, et si un compte a un favori, un déblocage, des notes, un rapport enregistré ou un ensemble d'analyse sur
l'une des deux. Le journal est public : aucune adresse, aucun contact, aucun nombre ni identifiant de compte. Le format
est dans ``src.storage.duplicate_sweep``.
"""

from __future__ import annotations

import argparse
import logging
from pathlib import Path

import httpx

from src.config import load_settings
from src.storage.duplicate_sweep import DuplicateSweepPlan, emit_candidates_report
from src.storage.postgrest_helpers import linked_sale_ids
from src.storage.supabase_client import plan_duplicate_reconciliation

LOGGER = logging.getLogger(__name__)

# Tables que nomme ``duplicate_sweep.ACCOUNT_DATA_READ``.
_ACCOUNT_TABLES = (
    "user_favorites",
    "user_sale_unlocks",
    "sale_workspaces",
    "saved_property_reports",
    "user_sale_analysis_items",
)


def _sales_with_account_data(plan: DuplicateSweepPlan) -> frozenset[str] | None:
    """Les ventes du rapport où au moins un compte a des données ; ``None`` si une table n'a pas pu être lue."""
    settings = load_settings()
    ids = sorted({row.id for group in plan.groups for row in (group.primary, *group.secondaries) if row.id})
    try:
        return frozenset().union(*(linked_sale_ids(settings, table, "sale_id", ids) for table in _ACCOUNT_TABLES))
    except (httpx.HTTPError, RuntimeError) as exc:
        LOGGER.warning("Duplicate candidates: account data could not be read (%s).", type(exc).__name__)
        return None


def report_duplicate_candidates(*, output: Path | None = None) -> DuplicateSweepPlan | None:
    """Calcule et publie le rapport. Lecture seule ; ``None`` si Supabase n'est pas configuré."""
    plan = plan_duplicate_reconciliation(close_addresses=True)
    if plan is None:
        LOGGER.warning("Duplicate candidates: Supabase is not configured; nothing to report.")
        return None
    emit_candidates_report(plan, output=output, with_account_data=_sales_with_account_data(plan))
    return plan


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=None, help="Écrit aussi le rapport en JSON.")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    return 0 if report_duplicate_candidates(output=args.output) is not None else 1


if __name__ == "__main__":
    raise SystemExit(main())

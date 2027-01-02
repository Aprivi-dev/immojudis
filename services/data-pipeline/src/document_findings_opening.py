"""Ouverture des constats : la première lecture de toutes les ventes à venir, lancée à la main (option ``findings_opening`` du
workflow « Immojudis Data Pipeline »).

Le même passage que ``src.document_findings_pass``, avec un budget de temps long et :data:`LANES` voies qui se partagent les
ventes. Le budget du jour reste la limite haute ; le plafond horaire est relevé par la commande du workflow, pour ce lancement
seul. Une vente déjà lue, ou prise par un passage planifié, n'est pas payée une seconde fois : relancer reprend où le précédent
s'est arrêté. Les risques et la note suivent pendant la lecture (``src.sale_risk_readings``).

Tant que ``DOCUMENT_FINDINGS_ENABLED`` est éteint, rien n'est lu ni écrit : comptes et coût estimé. Éteint encore, ``--trial`` lit
pour de bon quelques ventes, pour les relire à la main avant d'ouvrir : leurs constats sont gardés, aucun risque ni aucune note ne
change. La sortie ne contient que des comptes.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
from collections import Counter
from collections.abc import Iterable, Mapping
from concurrent.futures import Future, ThreadPoolExecutor, wait
from typing import Any

from src.config import direct_database_url, load_settings
from src.document_ai_pass import STOPS_IN_ERROR, Reader, haiku_reader
from src.document_findings_pass import run_pass
from src.sale_risk_readings import rewrite_outdated_risks

LANES = 4
# Le job dure 180 minutes : installation, lecture, puis dernières réécritures.
MAX_BUDGET_MINUTES = 150
LAST_REWRITE_SECONDS = 900.0
MAX_SALES = 2_000
TRIAL_SALES = 20
MAX_TRIAL_SALES = 50
# Entre deux réécritures pendant la lecture, et la durée de chacune.
_REWRITE_EVERY_SECONDS = 300.0
_REWRITE_SECONDS = 240.0


def open_findings(
    db_url: str, *, reader: Reader | None, max_sales: int, budget_seconds: float
) -> dict[str, Any]:
    """Lit les ventes par voies, réécrit leurs risques au fil de l'eau ; rend les comptes réunis."""
    from src.storage.supabase_client import connect

    lane_count = min(LANES, max_sales)
    sales_each, remaining = divmod(max_sales, lane_count)

    def read_lane(lane: int) -> dict[str, Any]:
        with connect(db_url) as connection:
            return run_pass(
                connection,
                reader=reader,
                max_sales=sales_each + (lane < remaining),
                max_ai_sales_per_day=MAX_SALES,
                budget_seconds=budget_seconds,
                last_call_ends_seconds=budget_seconds,
                lane=(lane, lane_count),
            )

    def rewrite(seconds: float) -> dict[str, Any]:
        """Sur sa propre connexion : une coupure ne perd ni les comptes des lectures, ni la réécriture suivante."""
        try:
            with connect(db_url) as connection:
                return rewrite_outdated_risks(connection, db_url, seconds=seconds)
        except Exception as exc:
            return {"failed": {type(exc).__name__: 1}}

    rewrites: list[dict[str, Any]] = []
    with ThreadPoolExecutor(max_workers=lane_count) as pool:
        lanes = [pool.submit(read_lane, lane) for lane in range(lane_count)]
        while wait(lanes, timeout=_REWRITE_EVERY_SECONDS).not_done:
            rewrites.append(rewrite(_REWRITE_SECONDS))
        rewrites.append(rewrite(LAST_REWRITE_SECONDS))
    counts = _added(_counts_of(lane) for lane in lanes)
    risks = _added(rewrites)
    failed = Counter(counts.pop("failed", {})) + Counter(risks.pop("failed", {}))
    # Ce qui reste est l'affaire de la dernière réécriture seule.
    risks.pop("left", None)
    if left := rewrites[-1].get("left"):
        risks["left"] = left
    return {**counts, "risks": risks, **({"failed": dict(failed)} if failed else {})}


def try_findings(db_url: str, *, reader: Reader | None, max_sales: int, budget_seconds: float) -> dict[str, Any]:
    """Lit quelques ventes par une seule voie, sans toucher aux risques."""
    from src.storage.supabase_client import connect

    with connect(db_url) as connection:
        counts = run_pass(
            connection,
            reader=reader,
            max_sales=max_sales,
            max_ai_sales_per_day=MAX_SALES,
            budget_seconds=budget_seconds,
            last_call_ends_seconds=budget_seconds,
        )
    return {"trial": True, **_added([counts])}


def _counts_of(lane: Future[dict[str, Any]]) -> dict[str, Any]:
    """Une voie arrêtée par une erreur ne cache pas ce que les autres ont lu."""
    error = lane.exception()
    return {"failed": {type(error).__name__: 1}} if error else lane.result()


def _added(several: Iterable[Mapping[str, Any]]) -> dict[str, Any]:
    """La somme des comptes ; un motif d'arrêt (texte) devient le nombre de voies qui le donnent."""
    total: dict[str, Any] = {}
    for counts in several:
        for name, value in counts.items():
            if isinstance(value, int):
                total[name] = total.get(name, 0) + value
            else:
                tally = {value: 1} if isinstance(value, str) else value
                total[name] = dict(Counter(total.get(name, {})) + Counter(tally))
    return total


def main(argv: list[str] | None = None) -> int:
    from src.storage.supabase_client import connect

    parser = argparse.ArgumentParser(description="Première lecture des constats de toutes les ventes à venir")
    parser.add_argument("--max-sales", type=int)
    parser.add_argument("--budget-minutes", type=float, default=MAX_BUDGET_MINUTES)
    parser.add_argument(
        "--trial",
        action="store_true",
        help=f"interrupteur éteint : lecture payée de {TRIAL_SALES} ventes par défaut, {MAX_TRIAL_SALES} au plus, sans toucher aux risques",
    )
    arguments = parser.parse_args(argv)
    default_sales, most_sales = (TRIAL_SALES, MAX_TRIAL_SALES) if arguments.trial else (MAX_SALES, MAX_SALES)
    max_sales = min(max(default_sales if arguments.max_sales is None else arguments.max_sales, 1), most_sales)
    budget_seconds = min(max(arguments.budget_minutes, 1), MAX_BUDGET_MINUTES) * 60
    started = time.monotonic()
    try:
        settings = load_settings()
        if arguments.trial and settings["document_findings_enabled"]:
            print("Findings trial refused: DOCUMENT_FINDINGS_ENABLED is on")
            return 1
        db_url = direct_database_url(settings)
        if arguments.trial:
            counts = try_findings(db_url, reader=haiku_reader(), max_sales=max_sales, budget_seconds=budget_seconds)
        elif not settings["document_findings_enabled"]:
            with connect(db_url) as connection:
                counts = run_pass(connection, dry_run=True, max_sales=max_sales, budget_seconds=600.0)
        else:
            counts = open_findings(db_url, reader=haiku_reader(), max_sales=max_sales, budget_seconds=budget_seconds)
    except Exception as exc:
        print(f"Findings opening stopped: {type(exc).__name__}")
        return 1
    print(json.dumps({**counts, "minutes": round((time.monotonic() - started) / 60, 1)}, ensure_ascii=False))
    return 1 if "failed" in counts or not STOPS_IN_ERROR.isdisjoint(counts.get("stopped", ())) else 0


if __name__ == "__main__":
    sys.exit(main())

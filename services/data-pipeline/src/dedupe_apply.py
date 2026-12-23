"""Balayage des doublons déjà publiés, lancé à part de la collecte (workflow « Dedupe sweep »).

Pourquoi un point d'entrée dédié : la collecte planifiée lance toujours une seule source
(``src.autonomous_runner``), alors que le nettoyage de ``src.main`` n'a lieu que pour
``--source all`` sans limite. ``reconcile_duplicate_sales_in_supabase`` n'y tournait donc jamais.

``python -m src.dedupe_apply`` :

* ``DEDUPE_RECONCILE_MODE=candidates`` (ou ``--candidates``) : lecture seule, même rapport que
  ``python -m src.dedupe_candidates`` ; rien n'est écrit ;
* sinon, tant que ``DEDUPE_RECONCILE_ENABLED`` n'est pas vrai : rien n'est écrit non plus ;
* sinon : vérification que la migration 20261028110000 est appliquée (sans elle, la suppression d'une ligne
  effacerait favoris, notes, alertes et rapports des comptes : le balayage refuse), passerelle du catalogue
  vers le graphe des issues (préalable que la base exige avant toute suppression de fiche), puis fusion et
  suppression des lignes secondaires, au plus ``MAX_MERGES_PER_PASS`` lignes par passage (relancer pour la
  suite), le tout sous le verrou d'écriture du catalogue (``src.catalogue_lock``). Les données des comptes des
  lignes supprimées passent à la fiche conservée côté base (déclencheur ``auction_sales_carry_sale_user_data``).
"""

from __future__ import annotations

import argparse
import logging
from pathlib import Path

from src.catalogue_lock import CatalogueLockLost, CatalogueLockTimeout, catalogue_writer_lock
from src.config import load_settings, write_step_summary
from src.dedupe_candidates import report_duplicate_candidates
from src.merge_guards import MergeGuardRefused, merge_trigger_deployed, merges_cap, refusal_message

LOGGER = logging.getLogger(__name__)


def _write_summary(lines: list[str]) -> None:
    write_step_summary("\n".join(lines) + "\n")


def apply_duplicate_sweep(*, candidates_only: bool = False, output: Path | None = None) -> int:
    """Code de sortie : 0 (fait, ou volontairement sans effet), 1 (configuration ou échec)."""
    settings = load_settings()
    if not settings.get("supabase_url") or not settings.get("supabase_service_role_key"):
        LOGGER.error("Dedupe sweep: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.")
        return 1

    if candidates_only or settings.get("dedupe_reconcile_mode") == "candidates":
        LOGGER.info("Dedupe sweep: candidates mode, nothing is written.")
        return 0 if report_duplicate_candidates(output=output) is not None else 1

    if not settings.get("dedupe_reconcile_enabled"):
        message = (
            "DEDUPE_RECONCILE_ENABLED n'est pas « true » : rien n'a été fusionné ni supprimé. "
            "Relire le rapport « Dedupe candidates report », puis poser la variable de dépôt."
        )
        LOGGER.warning("Dedupe sweep: %s", message)
        # Annotation GitHub : visible sur la page de l'exécution, pas seulement dans le journal.
        print(f"::warning title=Dedupe sweep désactivé::{message}")
        _write_summary(["### Balayage des doublons", f"- {message}"])
        return 0

    cap = merges_cap(settings)
    if cap <= 0:
        LOGGER.warning("Dedupe sweep: DEDUPE_RECONCILE_MAX_MERGES is 0; nothing to do.")
        return 0

    if not merge_trigger_deployed(str(settings.get("supabase_db_url") or "")):
        message = refusal_message()
        LOGGER.error("Dedupe sweep: %s", message)
        print(f"::error title=Dedupe sweep refusé::{message}")
        _write_summary(["### Balayage des doublons", f"- Refusé : {message}"])
        return 1

    # Imports tardifs : le mode sans écriture ci-dessus ne dépend ni de la passerelle ni du client complet.
    from src.outcome_ingestion.catalogue_bridge import (
        OutcomeCatalogueBridgeError,
        bridge_auction_sales_before_cleanup,
    )
    from src.reviewed_aliases import ReviewedAliasRegistryError
    from src.storage.supabase_client import DuplicateMergeInterrupted, reconcile_duplicate_sales_in_supabase

    bridge = None
    try:
        # Le plan de fusion est lu puis écrit sous le verrou : aucune collecte ne change les lignes entre les deux.
        with catalogue_writer_lock(label="dedupe sweep") as lock:
            # La base refuse la suppression d'une fiche non rattachée au graphe des issues.
            bridge = bridge_auction_sales_before_cleanup(settings)
            LOGGER.info(
                "Dedupe sweep: catalogue bridge scanned=%s created=%s reused=%s",
                bridge.scanned_count,
                bridge.created_count,
                bridge.reused_count,
            )
            lock.ensure_held()
            deleted = reconcile_duplicate_sales_in_supabase(max_merges=cap)
    except CatalogueLockTimeout as exc:
        LOGGER.error("Dedupe sweep did not start: %s", exc)
        _write_summary(["### Balayage des doublons", "- Non lancé : le catalogue est resté occupé. Relancer plus tard."])
        return 1
    except CatalogueLockLost as exc:
        LOGGER.error("Dedupe sweep stopped, no duplicate row deleted: %s", exc)
        updated = exc.updated_rows if isinstance(exc, DuplicateMergeInterrupted) else 0
        _write_summary(
            [
                "### Balayage des doublons",
                "- Arrêté : le verrou du catalogue a été perdu en cours de passage. Relancer plus tard.",
                "- Lignes secondaires supprimées : 0",
                f"- Fiches conservées déjà mises à jour : {updated} (sans leurs tables de détail)",
                f"- Fiches nouvellement rattachées au graphe des issues : {bridge.created_count if bridge else 0}",
            ]
        )
        return 1
    except (OutcomeCatalogueBridgeError, ReviewedAliasRegistryError, MergeGuardRefused) as exc:
        LOGGER.error("Dedupe sweep stopped before deleting anything it could not protect: %s", exc)
        _write_summary(["### Balayage des doublons", f"- Arrêté sans suppression sûre : {exc}"])
        return 1

    lines = [
        "### Balayage des doublons",
        f"- Lignes secondaires supprimées : {deleted} (plafond {cap} par passage)",
    ]
    if deleted >= cap:
        lines.append("- Le plafond est atteint : relancer le workflow pour la suite.")
    _write_summary(lines)
    LOGGER.info("Dedupe sweep: %s secondary rows merged and deleted (cap %s per pass).", deleted, cap)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--candidates",
        action="store_true",
        help="Lecture seule : liste les paires, sans rien fusionner ni supprimer.",
    )
    parser.add_argument("--output", type=Path, default=None, help="Écrit aussi le rapport de candidats en JSON.")
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    return apply_duplicate_sweep(candidates_only=args.candidates, output=args.output)


if __name__ == "__main__":
    raise SystemExit(main())

"""Balayage des doublons déjà publiés, lancé à part de la collecte (workflow « Dedupe sweep »).

C'est le seul chemin qui supprime une fiche en double : une collecte n'en supprime aucune, une collecte complète
(``--source all`` sans limite) publie seulement le rapport des paires.

``python -m src.dedupe_apply`` :

* ``DEDUPE_RECONCILE_MODE=candidates`` (ou ``--candidates``) : lecture seule, les paires que
  ``python -m src.dedupe_candidates`` détaille, par leurs seuls identifiants ; rien n'est écrit ;
* sinon, tant que ``DEDUPE_RECONCILE_ENABLED`` n'est pas vrai (le workflow ne le pose qu'avec ``apply`` et
  ``confirm_target``) : rien n'est écrit non plus. Avec une liste de paires
  (``DEDUPE_APPROVED_PAIRS``), dans ces deux cas, le verdict de chacune est affiché, tel que l'écriture le rendrait ;
* sinon, sans la liste des paires approuvées, si une seule est refusée (``src.dedupe_approval``), ou si les fiches
  supprimées ne sont pas exactement celles de la liste : tout est annulé ;
* sinon : vérification des déclencheurs qui reportent les données des comptes (``src.merge_guards``), passerelle du catalogue
  vers le graphe des issues (préalable que la base exige avant toute suppression de fiche), puis fusion et
  suppression des lignes secondaires, au plus ``MAX_MERGES_PER_PASS`` paires par passage, le tout sous le verrou
  d'écriture du catalogue (``src.catalogue_lock``). Les données des comptes des lignes supprimées passent à la fiche
  conservée côté base.

Le journal est public : cet outil n'écrit que des identifiants de fiches, des numéros de paires et des motifs.
"""

from __future__ import annotations

import argparse
import logging
import os

from src.catalogue_lock import CatalogueLockLost, CatalogueLockTimeout, catalogue_writer_lock
from src.config import load_settings, write_step_summary
from src.dedupe_approval import parse_approved_pairs, verdict_lines
from src.merge_guards import (
    MergeGuardRefused,
    merge_triggers_deployed,
    merges_cap,
    refusal_message,
    require_under_cap,
)

LOGGER = logging.getLogger(__name__)


def _write_summary(lines: list[str]) -> None:
    write_step_summary("\n".join(lines) + "\n")


def _refuse(message: str) -> int:
    LOGGER.error("Dedupe sweep: %s", message)
    print(f"::error title=Dedupe sweep refusé::{message}")
    _write_summary(["### Balayage des doublons", f"- Refusé : {message}"])
    return 1


def _report_failure(exc: Exception) -> int:
    """Une erreur de la base ou de lecture peut citer les valeurs d'une fiche : seuls son type et son code s'affichent."""
    code = getattr(exc, "sqlstate", None)
    return _refuse(f"arrêt sur une erreur {type(exc).__name__}{f' (code SQL {code})' if code else ''}. La transaction en cours est annulée.")


def _report_verdict(settings: dict[str, object], text: str) -> int:
    """Le verdict de chaque paire, sans rien écrire : par numéro d'ordre, le journal est public."""
    from src.storage.supabase_client import approved_pairs_verdict

    try:
        pairs = parse_approved_pairs(text)
        require_under_cap(len(pairs), settings)
        refused = approved_pairs_verdict(pairs)
    except MergeGuardRefused as exc:
        return _refuse(str(exc))
    lines = verdict_lines(pairs, refused)
    for line in lines:
        LOGGER.info("Dedupe sweep: %s", line)
    _write_summary([
        "### Verdict des paires approuvées (aucune écriture)",
        f"- Acceptées : {len(pairs) - len(refused)} sur {len(pairs)}",
        *(f"- {line}" for line in lines),
    ])
    if refused:
        print(f"::error title=Dedupe sweep::{len(refused)} paires seraient refusées : rien ne serait fusionné.")
    return 1 if refused else 0


def _report_candidates() -> int:
    """Les paires proposées, par leurs seuls identifiants. « Dedupe candidates report » en donne le détail à relire."""
    from src.storage.supabase_client import plan_duplicate_reconciliation

    plan = plan_duplicate_reconciliation(to_review=True)
    if plan is None:
        LOGGER.error("Dedupe sweep: Supabase is not configured; nothing to report.")
        return 1
    lines = [f"{group.primary.id}:{row.id}" for group in plan.groups for row in group.secondaries]
    for line in lines:
        LOGGER.info("DUPLICATE_CANDIDATE %s", line)
    _write_summary(["### Doublons candidats (aucune écriture)", f"- Paires : {len(lines)}", *(f"- `{line}`" for line in lines)])
    return 0


def apply_duplicate_sweep(*, approved_pairs: str = "", candidates_only: bool = False) -> int:
    """Code de sortie : 0 (fait, ou volontairement sans effet), 1 (configuration ou échec)."""
    try:
        return _sweep(approved_pairs=approved_pairs, candidates_only=candidates_only)
    except Exception as exc:  # noqa: BLE001 - la trace citerait les valeurs de la fiche dans un journal public
        return _report_failure(exc)


def _sweep(*, approved_pairs: str, candidates_only: bool) -> int:
    settings = load_settings()
    if not settings.get("supabase_url") or not settings.get("supabase_service_role_key"):
        LOGGER.error("Dedupe sweep: SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.")
        return 1

    enabled, report_mode = settings.get("dedupe_reconcile_enabled"), settings.get("dedupe_reconcile_mode") == "candidates"
    if approved_pairs.strip() and not candidates_only and (report_mode or not enabled):
        return _report_verdict(settings, approved_pairs)

    if candidates_only or report_mode:
        LOGGER.info("Dedupe sweep: candidates mode, nothing is written.")
        return _report_candidates()

    if not enabled:
        message = (
            "DEDUPE_RECONCILE_ENABLED n'est pas « true » : rien n'a été fusionné ni supprimé. "
            "Relire le rapport « Dedupe candidates report », puis relancer avec apply, confirm_target et approved_pairs."
        )
        LOGGER.warning("Dedupe sweep: %s", message)
        # Annotation GitHub : visible sur la page de l'exécution, pas seulement dans le journal.
        print(f"::warning title=Dedupe sweep désactivé::{message}")
        _write_summary(["### Balayage des doublons", f"- {message}"])
        return 0

    if merges_cap(settings) <= 0:
        LOGGER.warning("Dedupe sweep: DEDUPE_RECONCILE_MAX_MERGES is 0; nothing to do.")
        return 0

    try:
        pairs = parse_approved_pairs(approved_pairs)
    except MergeGuardRefused as exc:
        return _refuse(str(exc))
    if not merge_triggers_deployed(str(settings.get("supabase_db_url") or "")):
        return _refuse(refusal_message())

    # Imports tardifs : le mode sans écriture ci-dessus ne dépend ni de la passerelle ni du client complet.
    from src.outcome_ingestion.catalogue_bridge import bridge_auction_sales_before_cleanup
    from src.storage.supabase_client import reconcile_duplicate_sales_in_supabase

    bridge = None
    try:
        # Les fiches sont lues puis écrites sous le verrou : aucune collecte ne change les lignes entre les deux.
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
            deleted = reconcile_duplicate_sales_in_supabase(approved_pairs=pairs)
    except CatalogueLockTimeout as exc:
        LOGGER.error("Dedupe sweep did not start: %s", exc)
        _write_summary(["### Balayage des doublons", "- Non lancé : le catalogue est resté occupé. Relancer plus tard."])
        return 1
    except CatalogueLockLost as exc:
        LOGGER.error("Dedupe sweep stopped, nothing merged nor deleted: %s", exc)
        _write_summary(
            [
                "### Balayage des doublons",
                "- Arrêté : le verrou du catalogue a été perdu en cours de passage. Relancer plus tard.",
                "- Rien n'a été fusionné ni supprimé.",
                f"- Fiches nouvellement rattachées au graphe des issues : {bridge.created_count if bridge else 0}",
            ]
        )
        return 1
    except MergeGuardRefused as exc:
        return _refuse(f"rien n'a été fusionné ni supprimé. {exc}")

    _write_summary(["### Balayage des doublons", f"- Paires approuvées fusionnées, fiches en double supprimées : {deleted}"])
    LOGGER.info("Dedupe sweep: %s approved pairs merged, as many secondary rows deleted.", deleted)
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--candidates",
        action="store_true",
        help="Lecture seule : liste les paires, sans rien fusionner ni supprimer.",
    )
    args = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(message)s")
    return apply_duplicate_sweep(approved_pairs=os.getenv("DEDUPE_APPROVED_PAIRS", ""), candidates_only=args.candidates)


if __name__ == "__main__":
    raise SystemExit(main())

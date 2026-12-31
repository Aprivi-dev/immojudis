"""Garde-fous de la fusion des lignes de ``auction_sales``.

Un seul chemin supprime une fiche en double : le balayage ``python -m src.dedupe_apply``, sur une liste approuvée
(``src.dedupe_approval``). Ces garde-fous s'appliquent aussi dans ``reconcile_duplicate_sales_in_supabase``, pas
seulement dans l'appelant :

* les déclencheurs qui passent les données des comptes à la fiche conservée (``MERGE_TRIGGERS``) doivent être en place :
  sans eux, supprimer une ligne efface leurs favoris, notes, alertes, rapports ou ventes débloquées ;
* un plafond dur de ``MAX_MERGES_PER_PASS`` lignes supprimées par passage.
"""

from __future__ import annotations

import logging

LOGGER = logging.getLogger(__name__)

# Plafond dur d'écriture par passage : ``DEDUPE_RECONCILE_MAX_MERGES`` peut le baisser, jamais le dépasser.
MAX_MERGES_PER_PASS = 100

# (fiche conservée, fiche supprimée), par leurs identifiants.
Pair = tuple[str, str]

# Statuts des fiches que le balayage lit et que la fusion accepte.
MERGEABLE_STATUSES = ("active", "upcoming", "unknown")

MERGE_TRIGGERS = (
    "auction_sales_carry_sale_user_data",
    "auction_sales_carry_sale_unlocks",
    "auction_sales_carry_favorite_dossier",
)


class MergeGuardRefused(RuntimeError):
    """Une fusion ou une suppression de lignes est refusée faute de garde-fou en place."""


def merge_triggers_deployed(db_url: str | None) -> bool:
    """Vrai si tous les déclencheurs qui transfèrent les données des comptes avant une suppression sont en place.

    Faux au moindre doute (pas d'URL de base, base injoignable, un déclencheur absent ou coupé) : mieux vaut ne rien
    supprimer que d'effacer les favoris et les notes de comptes.
    """
    if not db_url:
        return False
    try:
        from src.storage.supabase_client import connect

        with connect(db_url) as db:
            row = db.execute(
                "select count(*) from pg_catalog.pg_trigger where tgname = any(%s)"
                " and tgrelid = 'public.auction_sales'::regclass and not tgisinternal and tgenabled in ('O', 'A')",
                (list(MERGE_TRIGGERS),),
            ).fetchone()
        return bool(row and row[0] == len(MERGE_TRIGGERS))
    except Exception as exc:  # noqa: BLE001 - fail closed
        LOGGER.error("Merge guard: could not check the merge triggers (%s)", type(exc).__name__)
        return False


def merges_cap(settings: dict[str, object]) -> int:
    configured = settings.get("dedupe_reconcile_max_merges")
    value = int(configured) if isinstance(configured, (int, float, str)) else MAX_MERGES_PER_PASS
    return max(0, min(value, MAX_MERGES_PER_PASS))


def require_under_cap(pairs: int, settings: dict[str, object]) -> None:
    if pairs > (cap := merges_cap(settings)):
        raise MergeGuardRefused(f"{pairs} paires approuvées, au-delà du plafond de {cap} par passage.")


def refusal_message() -> str:
    return (
        f"Un de ces déclencheurs est absent, coupé ou illisible : {', '.join(MERGE_TRIGGERS)}. Une suppression effacerait "
        "des favoris, notes, alertes, rapports ou ventes débloquées. Appliquer les migrations (et vérifier "
        "SUPABASE_DB_URL), puis relancer."
    )


def require_merge_triggers(settings: dict[str, object]) -> None:
    """Lève ``MergeGuardRefused`` si un déclencheur de report des données des comptes manque."""
    if not merge_triggers_deployed(str(settings.get("supabase_db_url") or "")):
        raise MergeGuardRefused(refusal_message())

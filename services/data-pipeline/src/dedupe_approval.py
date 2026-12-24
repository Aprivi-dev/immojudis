"""Paires de doublons approuvées par le propriétaire : rien d'autre n'est fusionné ni supprimé en base.

Une paire s'écrit ``<fiche conservée>:<fiche supprimée>``, telle que le rapport des candidats l'affiche.
"""

from __future__ import annotations

import re
from dataclasses import replace

from src.merge_guards import MergeGuardRefused
from src.storage.duplicate_sweep import DuplicateSweepPlan

Pair = tuple[str, str]

_ID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
_PAIR_RE = re.compile(rf"({_ID}):({_ID})")
_PAIRS_RE = re.compile(rf"{_ID}:{_ID}(?:[\s,]+{_ID}:{_ID})*")


def parse_approved_pairs(text: str) -> frozenset[Pair]:
    """Les paires saisies, séparées par des virgules ou des espaces. La saisie n'est jamais recopiée dans un message."""
    if not _PAIRS_RE.fullmatch(text.strip()):
        raise MergeGuardRefused(
            "La liste des paires approuvées est vide ou mal écrite. Attendu : "
            "<identifiant conservé>:<identifiant supprimé>, séparées par des virgules, copiées du rapport."
        )
    pairs = _PAIR_RE.findall(text)
    removed = {pair[1] for pair in pairs}
    if len(removed) != len(pairs) or removed & {pair[0] for pair in pairs}:
        raise MergeGuardRefused("Une même fiche est supprimée deux fois, ou à la fois conservée et supprimée.")
    return frozenset(pairs)


def keep_approved(plan: DuplicateSweepPlan, approved: frozenset[Pair], *, cap: int) -> DuplicateSweepPlan:
    """Le plan réduit aux paires approuvées. Lève ``MergeGuardRefused`` si une seule n'est plus proposée à l'identique."""
    if len(approved) > cap:
        raise MergeGuardRefused(f"{len(approved)} paires approuvées, au-delà du plafond de {cap} par passage.")
    if plan.truncated:
        raise MergeGuardRefused("Les ventes n'ont pas toutes été lues : les paires ne peuvent pas être confirmées.")
    proposed = [
        (sale, group, {(str(group.primary.id), str(row.id)) for row in group.secondaries})
        for sale, group in zip(plan.impacted_sales, plan.groups, strict=True)
    ]
    if gone := approved.difference(*(pairs for _, _, pairs in proposed)):
        raise MergeGuardRefused(f"Paires qui ne sont plus proposées : {_listed(gone)}. Relire un nouveau rapport.")
    kept = [(sale, group, pairs) for sale, group, pairs in proposed if pairs & approved]
    if missing := set().union(*(pairs for _, _, pairs in kept)) - approved:
        # La fiche conservée réunit déjà en mémoire toutes les annonces du groupe : elle ne s'écrit pas à moitié.
        raise MergeGuardRefused(f"Un groupe s'approuve en entier. Paires manquantes : {_listed(missing)}.")
    return replace(plan, impacted_sales=[sale for sale, _, _ in kept], groups=[group for _, group, _ in kept])


def _listed(pairs: set[Pair] | frozenset[Pair]) -> str:
    return ", ".join(":".join(pair) for pair in sorted(pairs))

"""Propriété d'inclusion de la lecture d'une occupation par l'IA (``scripts/information_agent_occupancy_inclusion.py``).

Sur toutes les phrases connues des relectures de la PR #601 (pièges et déclarations vraies, verdict de main enregistré),
un piège qui donne un fait net sur la branche en donne un sur main aussi, et chaque déclaration vraie nette sur main le
reste.
"""

from __future__ import annotations

import json

from scripts import information_agent_occupancy_inclusion as inclusion


def test_every_clear_trap_of_the_branch_was_already_clear_on_main() -> None:
    rows = json.loads(inclusion.PHRASES_FILE.read_text("utf-8"))
    report = inclusion.measure(rows, inclusion.outcomes(rows))

    assert report["pieges"] >= 260 and report["vraies"] >= 38
    assert report["pieges_nets_branche_hors_main"] == []
    assert report["pieges_nets_branche"] <= report["pieges_nets_main"]
    assert report["vraies_nettes_main_restees_nettes"] == report["vraies_nettes_main"]

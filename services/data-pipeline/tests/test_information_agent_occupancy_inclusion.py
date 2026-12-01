"""Propriété d'inclusion de la lecture d'une occupation (``scripts/information_agent_occupancy_inclusion.py``).

Sur toutes les phrases connues des relectures de la PR #601 (pièges et déclarations vraies, verdicts de main
enregistrés) : (a) un piège net pour le validateur de l'IA sur la branche l'est aussi sur main ; (b) les règles des
pièces lisent au moins toutes les valeurs que main lit (valeurs contraires) ; (c) de bout en bout, un piège qui donne
un candidat net sur la branche en donne un sur main ; chaque déclaration vraie nette sur main le reste.
"""

from __future__ import annotations

import json

from scripts import information_agent_occupancy_inclusion as inclusion


def test_the_branch_adds_no_clear_value_and_loses_no_contrary_value() -> None:
    rows = json.loads(inclusion.PHRASES_FILE.read_text("utf-8"))
    report = inclusion.measure(rows, inclusion.outcomes(rows))

    assert report["pieges"] >= 272 and report["vraies"] >= 38
    assert report["pieges_nets_branche_hors_main"] == []
    assert report["valeurs_des_regles_de_main_perdues"] == []
    assert report["pieges_candidats_nets_branche_hors_main"] == []
    assert report["pieges_nets_branche"] <= report["pieges_nets_main"]
    assert report["pieges_candidats_nets_branche"] <= report["pieges_candidats_nets_main"]
    assert report["vraies_nettes_main_restees_nettes"] == report["vraies_nettes_main"]

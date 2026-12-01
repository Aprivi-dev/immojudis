"""Occupation lue par les règles dans une pièce reçue par l'agent d'information (``information_agent_evidence_facts``).

Une valeur des règles, même gardée hors des faits (cahier des conditions de vente), bloque la publication d'une autre
valeur de la même pièce : une fausse occupation des règles envoie la pièce en relecture.
"""

from __future__ import annotations

import pytest

from src.information_agent_evidence_facts import extract_evidence_facts

OCCUPANCY = "occupancy_status"


def _occupancy(text: str) -> list[object]:
    return [fact.value for fact in extract_evidence_facts([{"page": 1, "text": text}]) if fact.fact_key == OCCUPANCY]


@pytest.mark.parametrize(
    "text",
    [
        "Le bien est libre de toute hypothèque et de toute inscription.",
        "Le bien est vendu libre de tous privilèges.",
        "Le bien est libre de charges et de servitudes.",
    ],
)
def test_free_of_charges_is_not_a_vacancy(text: str) -> None:
    # Revue du 01/12/2026 : même lecture que le validateur de l'IA (``information_agent_occupancy_reading``).
    assert _occupancy(text) == []


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Les lieux sont libres de toute location.", []),
        ("Le bien est libre de toute location et de toute occupation.", ["vacant"]),
        ("Le logement est vide de tout locataire.", []),
        ("Le bien n'est pas loué.", []),
    ],
)
def test_a_negated_occupancy_word_gives_no_value(text: str, expected: list[str]) -> None:
    # Revue du 01/12/2026 : « libre de toute location » donnait « loué », une autre valeur que celle de l'IA dans la
    # même pièce, et la pièce partait en relecture. Mots de négation du validateur de l'IA, juste avant le mot.
    assert _occupancy(text) == expected


def test_a_standard_clause_keeps_its_contrary_rule_value() -> None:
    # « libre de toute occupation ou occupé » (clause type) : la valeur « occupé » des règles reste, elle bloque une
    # publication contraire ; la négation ne compte que juste avant le mot.
    assert _occupancy("L'adjudicataire prendra l'immeuble libre de toute occupation ou occupé.") == [
        "vacant",
        "occupied",
    ]


def test_a_vacancy_is_still_read() -> None:
    assert _occupancy("Le bien est actuellement libre de toute occupation.") == ["vacant"]
    assert _occupancy("Le bien est libre.") == ["vacant"]

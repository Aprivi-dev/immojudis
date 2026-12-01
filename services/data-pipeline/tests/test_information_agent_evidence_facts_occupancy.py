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


def test_a_vacancy_is_still_read() -> None:
    assert _occupancy("Le bien est actuellement libre de toute occupation.") == ["vacant"]
    assert _occupancy("Le bien est libre.") == ["vacant"]

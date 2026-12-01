"""Occupation lue par les règles dans une pièce reçue par l'agent d'information (``information_agent_evidence_facts``).

Une valeur des règles, même gardée hors des faits (cahier des conditions de vente), bloque la publication d'une autre
valeur de la même pièce : une fausse occupation des règles envoie la pièce en relecture.
"""

from __future__ import annotations

import re
from pathlib import Path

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
        # Plus jamais « loué » ; « libres » est lu depuis la relecture de la PR #601 (pluriel des règles).
        ("Les lieux sont libres de toute location.", ["vacant"]),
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


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        # Relecture de la PR #601 : féminin et pluriel, pour que les règles redonnent leur valeur contraire.
        ("Les lieux sont occupés par la partie saisie.", ["occupied"]),
        ("La maison est louée à usage d'habitation.", ["rented"]),
        ("Les maisons sont inoccupées à ce jour.", ["vacant"]),
        ("Les biens sont vendus libres ou occupés.", ["vacant", "occupied"]),
        # « libre de … » en liste blanche, futur et obligation.
        ("Le bien est libre de toute sûreté.", []),
        ("L'adjudicataire aura la libre disposition des biens.", []),
        ("Le bien sera, au jour de la vente, libre.", []),
        ("Les lieux deviendront libres au départ de l'occupant.", []),
        ("Le logement pourra être occupé par l'acquéreur.", []),
        ("Le bien devra être loué.", []),
    ],
)
def test_the_rules_read_agreed_forms_and_skip_foreign_or_future_states(text: str, expected: list[str]) -> None:
    assert _occupancy(text) == expected


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        # Contre-relecture de la PR #601.
        ("Les locataires des appartements voisins se plaignent du bruit.", []),
        ("Libre de location.", ["vacant"]),
        ("Le bien est libre de ses occupants.", ["vacant"]),
        ("Le bien est libre de son occupant.", ["vacant"]),
        ("Le bien est libre de tous baux.", ["vacant"]),
        ("Le bien est libre de tout locataire.", ["vacant"]),
        ("Le bien est libre d' occupation.", ["vacant"]),
    ],
)
def test_neighbours_tenants_and_the_completed_free_of_list(text: str, expected: list[str]) -> None:
    assert _occupancy(text) == expected


@pytest.mark.parametrize(
    "text",
    [
        # Relecture finale de la PR #601 : passé, et formes accordées sans nom de bien.
        "Les anciens locataires ont quitté les lieux en 2021.",
        "Les enchérisseurs sont libres de se faire représenter par l'avocat de leur choix.",
        "Les honoraires de l'avocat poursuivant sont libres.",
        "Les locataires successifs ont tous donné congé.",
        "Les lieux étaient occupés lors du constat de 2017.",
        "Les lieux étaient vacants en 2019, ils sont aujourd'hui loués.",
        # Contrôle aveugle de la PR #601 : doute sur une forme accordée.
        "Les lieux sont vraisemblablement libres.",
        "Les lieux sont a priori libres de toute occupation.",
        "Les appartements semblent inoccupés.",
    ],
)
def test_a_past_state_or_an_agreed_form_without_a_property_gives_no_value(text: str) -> None:
    assert _occupancy(text) == []


def test_the_free_of_occupancy_nouns_are_the_same_in_python_and_typescript() -> None:
    from src.information_agent_occupancy_reading import FREE_OF_OCCUPANCY_NOUNS

    source = (Path(__file__).resolve().parents[3] / "src/lib/information-agent-inbound/fact-extraction.ts").read_text(
        "utf-8"
    )
    nouns = re.search(r"FREE_OF_OCCUPANCY_NOUNS = \[([^\]]*)\]", source)
    assert nouns
    assert tuple(re.findall(r'"([^"]*)"', nouns.group(1))) == FREE_OF_OCCUPANCY_NOUNS


def test_a_vacancy_is_still_read() -> None:
    assert _occupancy("Le bien est actuellement libre de toute occupation.") == ["vacant"]
    assert _occupancy("Le bien est libre.") == ["vacant"]

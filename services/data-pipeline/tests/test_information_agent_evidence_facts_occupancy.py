"""Occupation lue par les règles dans une pièce reçue par l'agent d'information (``information_agent_evidence_facts``).

Une valeur des règles, même gardée hors des faits (cahier des conditions de vente), bloque la publication d'une autre
valeur de la même pièce : les règles gardent donc toutes les valeurs qu'elles lisaient avant les relectures de la PR
#601 (valeurs contraires) ; seules les formes accordées ajoutées (« libres », « occupés », « louée », « locataires »)
sont filtrées.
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
    ("text", "expected"),
    [
        # Relecture du code de la PR #601 : les valeurs que les règles lisaient avant restent, même fausses seules ;
        # elles ne servent que de valeur contraire ou de candidat toujours relu (``rules_only_attachment``).
        ("Le bien est libre de toute hypothèque et de toute inscription.", ["vacant"]),
        ("Le bien est vendu libre de tous privilèges.", ["vacant"]),
        ("Le bien est libre de charges et de servitudes.", ["vacant"]),
        ("Le bien est libre de toute sûreté.", ["vacant"]),
        ("L'adjudicataire aura la libre disposition des biens.", ["vacant"]),
        ("Le bien sera, au jour de la vente, libre.", ["vacant"]),
        ("Le logement pourra être occupé par l'acquéreur.", ["occupied"]),
        ("Le bien devra être loué.", ["rented"]),
        ("Le bien n'est pas loué.", ["rented"]),
        ("Le logement est vide de tout locataire.", ["rented"]),
        ("Libre de location.", ["vacant", "rented"]),
        ("Le bien est libre de toute location et de toute occupation.", ["vacant", "rented"]),
        ("Le bien est libre de tout locataire.", ["vacant", "rented"]),
        ("Les lieux sont libres de toute location.", ["vacant", "rented"]),
    ],
)
def test_the_rules_keep_every_value_they_read_before(text: str, expected: list[str]) -> None:
    assert _occupancy(text) == expected


def test_a_standard_clause_keeps_its_contrary_rule_value() -> None:
    # « libre de toute occupation ou occupé » (clause type) : la valeur « occupé » des règles reste, elle bloque une
    # publication contraire.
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
        ("Le bien est libre de ses occupants.", ["vacant"]),
        ("Le bien est libre de son occupant.", ["vacant"]),
        ("Le bien est libre de tous baux.", ["vacant"]),
        ("Le bien est libre d' occupation.", ["vacant"]),
    ],
)
def test_the_rules_read_agreed_forms(text: str, expected: list[str]) -> None:
    assert _occupancy(text) == expected


@pytest.mark.parametrize(
    "text",
    [
        # Formes accordées filtrées : « libres de … » hors liste blanche, futur, négation, voisins, passé, sans nom de
        # bien, doute.
        "Les biens sont libres de toute sûreté.",
        "Les biens sont libres de tous privilèges.",
        "Les lieux seront, au jour de la vente, libres.",
        "Les lieux deviendront libres au départ de l'occupant.",
        "Les lieux pourront être occupés par l'acquéreur.",
        "Les lieux devront être loués.",
        "Les lieux ne sont pas loués.",
        "Les locataires des appartements voisins se plaignent du bruit.",
        "Les anciens locataires ont quitté les lieux en 2021.",
        "Les enchérisseurs sont libres de se faire représenter par l'avocat de leur choix.",
        "Les honoraires de l'avocat poursuivant sont libres.",
        "Les locataires successifs ont tous donné congé.",
        "Les lieux étaient occupés lors du constat de 2017.",
        "Les lieux étaient vacants en 2019, ils sont aujourd'hui loués.",
        "Les lieux sont vraisemblablement libres.",
        "Les lieux sont a priori libres de toute occupation.",
        "Les appartements semblent inoccupés.",
    ],
)
def test_an_agreed_form_that_is_foreign_future_past_or_doubtful_gives_no_value(text: str) -> None:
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


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Le bien n'est pas libre d'occupation.", []),
        ("Le bien n'est pas encore libre d'occupation.", []),
        ("Le bien n'est plus libre.", []),
        ("Le bien n'est pas libre de location.", ["rented"]),
        ("Le bien n'est pas libre de toute occupation, il est occupé.", ["occupied"]),
        ("Le bien n'est pas meublé, il est libre.", ["vacant"]),
        ("Le bien est libre d'occupation.", ["vacant"]),
    ],
)
def test_a_denied_vacancy_is_not_a_vacancy(text: str, expected: list[str]) -> None:
    assert _occupancy(text) == expected

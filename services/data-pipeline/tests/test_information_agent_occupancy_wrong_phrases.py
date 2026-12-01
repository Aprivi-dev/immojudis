"""Phrases fausses ou hors du bien qu'une occupation proposée par l'IA ne doit jamais rendre en fait net.

Relecture de la PR #601 (01/12/2026) : l'élargissement des formules d'occupation faisait passer ces phrases en fait
net. Chacune est refusée ou part en relecture, comme avant l'élargissement.
"""

from __future__ import annotations

import pytest

from src.information_agent_semantic import validate_semantic_facts

NET = "net"
REJECTED = "rejected"
OCCUPANCY = "occupancy_status"


def _outcome(value: str, sentence: str, citation: str | None = None) -> str | tuple[str, ...]:
    facts = validate_semantic_facts(
        [
            {
                "fact_key": OCCUPANCY,
                "proposed_value": {"value": value},
                "evidence_excerpt": citation if citation is not None else sentence.rstrip("."),
                "source_page": 1,
                "confidence": 0.9,
            }
        ],
        [{"page": 1, "text": sentence}],
    )
    return (facts[0].review_reasons or NET) if facts else REJECTED


WRONG_PHRASES = [
    # 1. Négations au pluriel et formes manquantes.
    ("vacant", "Les appartements ne sont plus vacants."),
    ("vacant", "Les maisons ne sont plus inoccupées."),
    ("vacant", "Les lieux ne sont plus libres depuis l'entrée du locataire."),
    ("occupied", "Les lieux ne sont plus habités."),
    ("occupied", "Les lieux ne sont ni occupés ni loués."),
    ("rented", "Les lieux ne sont ni occupés ni loués."),
    ("vacant", "Les lieux ne sont nullement libres."),
    ("vacant", "Les lieux ne sont point libres."),
    ("vacant", "Les lieux ne sont jamais libres."),
    ("vacant", "Les lieux ne sont ni libres ni vides."),
    # 2. Clauses types au pluriel.
    ("vacant", "Les biens sont vendus libres ou occupés."),
    ("occupied", "Les biens sont vendus libres ou occupés."),
    ("vacant", "Les biens sont vendus dans l'état où ils se trouvent, libres ou occupés."),
    ("occupied", "Les biens sont vendus dans l'état où ils se trouvent, libres ou occupés."),
    ("occupied", "L'adjudicataire prendra les lieux occupés ou libres."),
    ("vacant", "L'adjudicataire prendra les lieux occupés ou libres."),
    ("vacant", "L'adjudicataire entrera en jouissance par la prise de possession réelle si les lieux sont libres."),
    # 3. « bail » seul n'est pas « loué » ; bail terminé, nié, d'un autre logement ou à venir.
    ("rented", "Le bail d'habitation a pris fin le 30 juin 2025."),
    ("rented", "Le bail est arrivé à son terme."),
    ("rented", "Le bail est venu à expiration."),
    ("rented", "Le bail a fait l'objet d'un congé pour vendre."),
    ("rented", "Le bail n'a jamais été signé."),
    ("rented", "Il n'y a ni bail ni occupant."),
    ("rented", "L'occupant prétend disposer d'un bail verbal, non justifié."),
    ("rented", "Le saisi est titulaire d'un bail sur un autre logement."),
    ("rented", "Le bien sera donné à bail."),
    ("rented", "Un bail sera consenti à l'adjudicataire."),
    # 4. « vacant » hors occupation.
    ("vacant", "L'immeuble dépend d'une succession déclarée vacante."),
    ("vacant", "La succession a été déclarée vacante par ordonnance."),
    ("vacant", "Le curateur de la succession, déclarée vacante, poursuit la vente."),
    ("vacant", "La commune applique la taxe sur les logements vacants."),
    # 5. « habité » hors du bien ou passé.
    ("occupied", "Le terrain est situé dans une zone habitée."),
    ("occupied", "La maison se trouve dans un secteur très habité."),
    ("occupied", "La maison a cessé d'être habitée en 2019."),
    ("occupied", "La maison est restée habitée jusqu'en 2019."),
    # 6. Occupé par une chose.
    ("occupied", "La pièce est occupée par des encombrants."),
    ("occupied", "Les lieux sont occupés par du mobilier."),
    ("occupied", "La cour est occupée par des véhicules."),
    ("occupied", "La parcelle est occupée par une construction à démolir."),
    # 7. Futur entrecoupé et exceptions.
    ("vacant", "Les lieux sont libres de toute personne, à l'exception de la partie saisie qui s'y maintient."),
    ("vacant", "Les lieux seront alors libres."),
    ("vacant", "Les lieux deviendront libres au départ de l'occupant."),
    ("vacant", "L'adjudicataire prendra possession des lieux, qui seront ainsi vides de tout occupant."),
    ("vacant", "Le bien sera normalement libre au jour de la vente."),
    ("vacant", "Le bien sera, au jour de la vente, libre de toute occupation."),
    ("vacant", "Le logement deviendra libre au départ du locataire."),
    ("vacant", "Le bien pourra être libre au jour de la vente."),
    # 9. « libre de … » autre que l'occupation.
    ("vacant", "Le bien est libre de toute sûreté."),
    ("vacant", "Le bien est libre de tout engagement."),
    ("vacant", "Le bien est libre de toute saisie."),
    ("vacant", "Le bien est libre de tout nantissement."),
    ("vacant", "Le bien est libre de toute obligation."),
    ("vacant", "Le bien est libre de tout passif."),
    ("vacant", "Le bien est libre de toute garantie."),
    ("vacant", "Le bien est libre de tout recours."),
    ("vacant", "Le bien est libre de toute revendication."),
    ("vacant", "Le bien est libre de toutes sûretés et hypothèques."),
    ("vacant", "L'adjudicataire aura la libre disposition des biens."),
    ("vacant", "L'adjudicataire aura la libre jouissance des biens."),
    ("vacant", "Les biens sont libres de toute réserve de propriété."),
]


@pytest.mark.parametrize(("value", "sentence"), WRONG_PHRASES)
def test_a_wrong_or_foreign_occupancy_phrase_is_never_a_clear_fact(value: str, sentence: str) -> None:
    assert _outcome(value, sentence) != NET


def test_a_negation_of_the_page_sentence_counts_even_outside_the_citation() -> None:
    # 8. La citation choisie par le modèle omet la négation de la phrase de la page.
    sentence = "Les lieux ne sont plus libres de toute personne et de tout bien depuis mars."
    assert _outcome("vacant", sentence, "libres de toute personne et de tout bien") != NET


def test_an_occupancy_reported_from_an_old_dated_lease_stays_in_review() -> None:
    # Doute de la relecture : le bail de 2015 introduit la phrase, l'état en est tiré ; il reste une valeur rapportée.
    assert "reported_or_comparison" in _outcome("rented", "D'après le bail de 2015, le bien est loué.")

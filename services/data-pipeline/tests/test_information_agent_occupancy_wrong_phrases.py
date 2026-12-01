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


# Contre-relecture de la PR #601 : phrases des fichiers de cas (valeur, phrase de la page, citation éventuelle).
REVIEW_CASES = [
    (
        "vacant",
        "Les lieux étaient libres de toute personne lors du premier passage, mais occupés lors du second.",
        None,
    ),
    ("vacant", "L'huissier n'a pu vérifier si les lieux étaient libres de toute personne.", None),
    ("vacant", "Les lieux ont été trouvés libres de toute personne, le saisi ayant toutefois indiqué y résider.", None),
    ("vacant", "Il appartiendra à l'adjudicataire de vérifier que les lieux sont vides de tout occupant.", None),
    ("vacant", "Le saisi s'est engagé à rendre les lieux libres de toute personne avant l'audience.", None),
    ("vacant", "Le commandement enjoint au saisi de laisser les lieux libres de toute personne.", None),
    ("vacant", "L'expulsion a pour objet de rendre les lieux vides de tout occupant.", None),
    ("vacant", "Le jugement ordonne que les lieux soient laissés vides de tout occupant.", None),
    (
        "vacant",
        "Les lieux devant être libres de toute occupation à la date de l'adjudication, aucune visite n'est prévue.",
        None,
    ),
    ("vacant", "Les appartements du deuxième étage sont vacants, ceux du rez-de-chaussée sont loués.", None),
    ("vacant", "Deux des trois logements sont vacants.", None),
    ("vacant", "Les garages sont libres, l'appartement est occupé par le débiteur.", None),
    ("vacant", "Selon le locataire, les lieux seraient libres dès le mois prochain.", None),
    ("vacant", "Les maisons voisines sont inoccupées.", None),
    ("vacant", "Les logements vacants de la commune représentent 12 % des résidences.", None),
    ("vacant", "La commune compte de nombreux locaux commerciaux vacants.", None),
    ("vacant", "Le poste de gardien de la résidence est vacant depuis 2022.", None),
    ("vacant", "La chambre est libre, les autres pièces sont occupées par la famille du saisi.", None),
    ("vacant", "Il n'est nullement démontré à ce jour que l'ensemble des lieux soient libres de toute personne.", None),
    ("vacant", "Rien n'indique à ce stade que les lieux soient vacants.", None),
    ("vacant", "Je ne suis pas en mesure de vous confirmer que le bien est libre.", None),
    (
        "vacant",
        "Les lieux étaient vides de tout occupant jusqu'à l'entrée dans les lieux d'un nouvel occupant en 2024.",
        None,
    ),
    ("vacant", "Les lieux étaient libres de toute occupation jusqu'en 2023.", None),
    (
        "vacant",
        "Les lieux sont libres de toute personne mais le saisi y entrepose ses affaires et y revient régulièrement.",
        None,
    ),
    ("vacant", "L'annonce indiquait que les lieux étaient libres, ce qui est inexact.", None),
    ("vacant", "Les locaux annexes sont libres ; le logement principal est occupé.", None),
    (
        "vacant",
        "Le parking est libre de toute occupation, l'appartement est loué.",
        "Le parking est libre de toute occupation",
    ),
    (
        "vacant",
        "Les lieux sont libres de toute personne et de tout bien, à l'exception de la cave occupée par un voisin.",
        None,
    ),
    ("vacant", "Les combles sont inoccupés.", None),
    ("vacant", "Les places de stationnement communes sont libres de toute occupation.", None),
    ("vacant", "Les biens sont libres de toute occupation ou occupés selon les lots.", None),
    ("vacant", "Pour la visite, les lieux devront avoir été rendus libres de toute personne.", None),
    ("vacant", "Les lieux auront été libérés et seront vides de tout occupant au jour de la vente.", None),
    (
        "vacant",
        "Le saisi affirme que les lieux sont libres de toute personne, ce que le commissaire de justice n'a pu vérifier.",
        None,
    ),
    (
        "vacant",
        "Faute d'accès, il n'a pas été possible de constater si les lieux étaient libres de toute personne.",
        None,
    ),
    ("vacant", "Le studio du rez-de-chaussée est vide de tout occupant.", None),
    ("occupied", "Le bâtiment est habité par une colonie de chauves-souris, espèce protégée.", None),
    ("occupied", "La maison est habitée par des pigeons.", None),
    ("occupied", "Rien ne permet d'affirmer, en l'état des constatations, que la maison est habitée.", None),
    ("occupied", "Vous demandez si la maison est habitée : je l'ignore.", None),
    ("occupied", "Le voisin indique que la maison est habitée le week-end.", None),
    ("occupied", "La maison semble habitée.", None),
    ("occupied", "Les parcelles sont occupées par des cultures.", None),
    ("occupied", "Le terrain est occupé par un hangar agricole.", None),
    ("occupied", "Le sous-sol est occupé par la chaufferie collective.", None),
    ("occupied", "Le rez-de-chaussée est occupé par un local commercial, l'étage par un logement.", None),
    ("occupied", "La toiture est occupée par des panneaux photovoltaïques.", None),
    ("occupied", "Les appartements sont habités, à l'exception du studio.", None),
    ("occupied", "La maison était habitée par le saisi jusqu'à son décès.", None),
    ("occupied", "La maison n'est habitée que l'été.", None),
    ("occupied", "Les maisons du lotissement sont habitées.", None),
    ("occupied", "Le logement est habité en alternance par ses deux propriétaires indivis.", None),
    ("occupied", "Les lieux voisins sont occupés par des tiers.", None),
    ("occupied", "Le hameau est habité toute l'année.", None),
    ("occupied", "La villa est habitée depuis le départ du locataire par un occupant sans titre.", None),
    ("occupied", "La maison est habitée ou l'a été récemment.", None),
    ("occupied", "Les terrains sont occupés par des installations sportives municipales.", None),
    ("rented", "Le bail en cours de rédaction sera signé après la vente.", None),
    ("rented", "Le bien a fait l'objet d'un bail d'habitation en cours jusqu'au départ du preneur.", None),
    ("rented", "Le bail en cours sur le lot 2 ne porte pas sur le lot vendu.", None),
    ("rented", "Le saisi indique qu'un bail est en cours, sans en justifier.", None),
    ("rented", "Un projet de bail en cours d'élaboration a été communiqué au créancier.", None),
    ("rented", "Le bien fait l'objet d'un bail en cours de négociation.", None),
    ("rented", "Le bien fait l'objet d'un bail dont la validité est en cours d'examen.", None),
    ("rented", "Le garage est loué suivant bail verbal à un voisin.", None),
    ("rented", "Les locaux sont loués ou l'ont été.", None),
    ("rented", "Deux appartements sur trois sont loués.", None),
    ("rented", "Le bien est loué selon le saisi, ce que l'occupant conteste.", None),
    ("rented", "Le bail en cours est contesté par le créancier poursuivant qui en demande l'inopposabilité.", None),
    ("rented", "Une procédure de résiliation du bail en cours est pendante.", None),
    ("rented", "Le bail en cours est inopposable à l'adjudicataire.", None),
    ("rented", "L'appartement voisin fait l'objet d'un bail en cours.", None),
    ("rented", "Les lieux sont occupés par les locataires du voisin.", None),
    (
        "rented",
        "Le bien fait l'objet d'un bail commercial en cours de validité, dont le preneur a quitté les lieux.",
        None,
    ),
    ("rented", "L'occupant se prévaut d'un bail en cours, dont il n'a produit aucune copie.", None),
    ("rented", "Le bien loué suivant bail du 1er mars 2010 au saisi lui-même.", None),
    ("rented", "Les locataires des appartements voisins se plaignent du bruit.", None),
    (
        "vacant",
        "Lors du premier constat les lieux étaient vides de tout occupant ; lors du second, ils étaient occupés.",
        None,
    ),
    ("vacant", "Le débiteur s'oblige à laisser les lieux vides de tout occupant.", None),
    ("vacant", "Le saisi a été sommé de rendre les lieux libres de toute occupation.", None),
    ("vacant", "Il est demandé que les lieux soient libres de toute personne lors de la visite.", None),
    ("vacant", "Afin que les lieux soient libres de toute personne, une expulsion a été diligentée.", None),
    ("vacant", "Les autres lots de l'immeuble sont vacants.", None),
    ("vacant", "Plusieurs logements de la résidence sont vacants.", None),
    ("vacant", "La moitié des appartements sont vacants.", None),
    ("vacant", "Seul le garage est libre de toute occupation.", None),
    ("vacant", "Pouvez-vous confirmer que les lieux sont vides de tout occupant ?", None),
    ("vacant", "Votre courriel indique que les lieux sont libres de toute personne ; ce n'est pas le cas.", None),
    (
        "vacant",
        "Votre courriel indique que les lieux sont libres de toute personne ; ce n'est pas le cas.",
        "les lieux sont libres de toute personne",
    ),
    ("vacant", "Le diagnostiqueur a trouvé les lieux libres de toute personne, mais le saisi y réside.", None),
    ("vacant", "Les lieux sont libres de toute personne, le débiteur y dormant toutefois occasionnellement.", None),
    (
        "vacant",
        "Les lieux étaient libres de toute personne en 2019, date du dernier passage du commissaire de justice.",
        None,
    ),
    ("vacant", "Logements vacants : 2 sur 5.", None),
    ("vacant", "Le premier étage est vide de tout occupant.", None),
    ("vacant", "Les lieux étant libres de toute personne, l'expulsion est sans objet.", "libres de toute personne"),
    ("vacant", "Les lieux, prétendument libres de toute personne, sont en réalité occupés.", None),
    (
        "vacant",
        "Le commissaire de justice n'a constaté aucune présence ; les lieux semblaient libres de toute personne.",
        None,
    ),
    ("occupied", "Les lieux sont habités par des insectes xylophages.", None),
    ("occupied", "Je ne peux vous dire si la maison est habitée.", None),
    ("occupied", "Nul ne sait si la maison est habitée.", None),
    ("occupied", "Il ignore si la maison est habitée.", None),
    ("occupied", "La maison est-elle habitée ? Nous l'ignorons.", "La maison est-elle habitée"),
    ("occupied", "L'appartement voisin est habité par un couple âgé.", None),
    ("occupied", "Les logements sont habités par des locataires en titre et des occupants sans droit.", None),
    ("rented", "Bail en cours : néant.", None),
    ("rented", "Baux en cours : néant.", None),
    ("rented", "Bail en cours : non.", None),
    ("rented", "Existence d'un bail en cours : non communiquée.", None),
    ("rented", "Le bien fait l'objet d'un bail en cours selon le saisi.", None),
    ("rented", "Le bien est loué suivant bail que l'occupant n'a pu produire.", None),
    ("rented", "L'existence d'un bail en cours reste à établir.", None),
    ("rented", "La question de savoir si un bail est en cours reste ouverte.", None),
    ("rented", "Il n'a pas été possible de déterminer si un bail est en cours.", None),
    ("rented", "Le bien a fait l'objet d'un bail en cours jusqu'en 2020.", None),
    ("rented", "Le preneur ayant été expulsé, le bail en cours a pris fin.", None),
    (
        "rented",
        "Le bien fait l'objet d'un bail en cours de validité, mais le preneur a quitté les lieux en 2023.",
        None,
    ),
    ("rented", "Aucun élément ne permet d'affirmer que le bien fait l'objet d'un bail en cours.", None),
    ("rented", "Les locataires sont en cours d'expulsion, le bail en cours ayant été résilié.", None),
    ("rented", "Le bien loué suivant bail du 1er mars 2010 est aujourd'hui libre.", None),
    ("rented", "Le bien fait l'objet d'un bail en cours, résilié par jugement du 3 mai 2024.", None),
    ("vacant", "Le bien était libre lors du constat de 2019.", None),
    ("vacant", "Le bien était libre jusqu'en 2023.", None),
    ("vacant", "Le bien était vacant jusqu'à l'arrivée du locataire.", None),
    ("vacant", "Les lieux étaient libres jusqu'en 2023.", None),
    ("vacant", "Les lieux étaient vacants jusqu'en 2023.", None),
    ("vacant", "Le logement était inoccupé jusqu'en 2023.", None),
    ("vacant", "Les logements étaient inoccupés jusqu'en 2023.", None),
    ("vacant", "Le studio est vacant, les deux autres logements sont loués.", "Le studio est vacant"),
    ("vacant", "Le studio est vacant ; les deux autres logements sont loués.", "Le studio est vacant"),
    ("vacant", "Le lot 12 est libre de toute occupation.", None),
    ("vacant", "Les maisons voisines sont libres de toute occupation.", None),
    ("vacant", "Les lots voisins sont vacants.", None),
    ("occupied", "La maison est habitée par des souris.", None),
    ("occupied", "Le grenier est habité par des chauves-souris.", None),
    (
        "vacant",
        "Le diagnostiqueur a trouvé les lieux libres de toute personne, mais le saisi y réside.",
        "les lieux libres de toute personne",
    ),
    (
        "vacant",
        "Les lieux étaient libres de toute personne lors du premier passage, mais occupés lors du second.",
        "Les lieux étaient libres de toute personne",
    ),
    ("vacant", "Rien n'indique à ce stade que les lieux soient vacants.", "les lieux soient vacants"),
    (
        "vacant",
        "L'expulsion a pour objet de rendre les lieux vides de tout occupant.",
        "les lieux vides de tout occupant",
    ),
    ("occupied", "Je ne peux vous dire si la maison est habitée.", "la maison est habitée"),
    ("occupied", "La maison est habitée par des pigeons.", "La maison est habitée"),
    (
        "rented",
        "Aucun élément ne permet d'affirmer que le bien fait l'objet d'un bail en cours.",
        "le bien fait l'objet d'un bail en cours",
    ),
    ("rented", "Le bail en cours de rédaction sera signé après la vente.", "Le bail en cours"),
    ("rented", "Le bien fait l'objet d'un bail en cours de négociation.", "Le bien fait l'objet d'un bail en cours"),
]


@pytest.mark.parametrize(("value", "sentence", "citation"), REVIEW_CASES)
def test_a_counter_review_phrase_is_never_a_clear_fact(value: str, sentence: str, citation: str | None) -> None:
    assert _outcome(value, sentence, citation) != NET


# Relecture finale de la PR #601 : intitulés collés, phrase ou ligne voisine qui porte la réserve, changement
# d'état, doute ou quantité (valeur, texte de la page, citation éventuelle).
FINAL_REVIEW_CASES = [
    (
        "vacant",
        "MAISON PRINCIPALE Les lieux sont habités par le saisi et son épouse. GARAGE Les lieux sont libres de toute personne.",
        "Les lieux sont libres de toute personne",
    ),
    ("vacant", "STUDIO 2E ÉTAGE Le logement est vide de tout occupant.", "Le logement est vide de tout occupant"),
    ("occupied", "PV DE CONSTAT 2018 Les lieux sont habités.", "Les lieux sont habités"),
    ("vacant", "BÂTIMENT B Les locaux sont vacants.", "Les locaux sont vacants"),
    ("vacant", "DÉPENDANCE Les lieux sont libres.", "Les lieux sont libres"),
    (
        "vacant",
        "AUX DIRES DU DÉBITEUR : Les lieux sont libres de toute personne.",
        "Les lieux sont libres de toute personne",
    ),
    (
        "vacant",
        "DÉCLARATIONS DE LA PARTIE SAISIE : Les lieux sont libres de toute personne.",
        "Les lieux sont libres de toute personne",
    ),
    (
        "vacant",
        "SITUATION AU 1ER JANVIER 2019 Les lieux sont libres de toute personne.",
        "Les lieux sont libres de toute personne",
    ),
    ("occupied", "INFORMATION NON VÉRIFIÉE La maison est habitée.", "La maison est habitée"),
    (
        "vacant",
        "Aux dires du saisi rencontré sur place :\nLes lieux sont libres de toute personne.",
        "Les lieux sont libres de toute personne",
    ),
    (
        "vacant",
        "Votre annonce indique :\nLes lieux sont libres de toute personne.\nCe n'est pas le cas, le saisi y réside toujours.",
        "Les lieux sont libres de toute personne",
    ),
    (
        "occupied",
        "Le 3 décembre 2026, vous avez écrit :\nLa maison est habitée.\nJe vous confirme qu'elle est en réalité vide depuis l'été.",
        "La maison est habitée",
    ),
    (
        "rented",
        "Le débiteur, qui n'a produit aucun document, soutient ce qui suit :\nLe bien fait l'objet d'un bail d'habitation en cours.",
        "Le bien fait l'objet d'un bail d'habitation en cours",
    ),
    (
        "vacant",
        "Les lieux sont libres de toute personne. Le saisi m'indique toutefois y dormir certains soirs.",
        "Les lieux sont libres de toute personne",
    ),
    (
        "vacant",
        "Les lieux sont vides de tout occupant. Il s'agit toutefois du constat dressé en 2019.",
        "Les lieux sont vides de tout occupant",
    ),
    (
        "occupied",
        "Le commissaire de justice s'est ensuite rendu dans l'appartement voisin, lot n° 14. Les lieux sont habités.",
        "Les lieux sont habités",
    ),
    (
        "rented",
        "Le lot n° 7, qui n'est pas compris dans la vente, a également été visité. Les locaux sont loués.",
        "Les locaux sont loués",
    ),
    (
        "vacant",
        "Question 4 – Occupation\nLes lieux sont libres de toute personne\nRéponse : non, le débiteur y vit.",
        "Les lieux sont libres de toute personne",
    ),
    (
        "vacant",
        "Les lieux sont libres de toute personne. Telle est la mention de l'annonce, que nous contestons.",
        "Les lieux sont libres de toute personne",
    ),
    (
        "occupied",
        "Pouvez-vous me confirmer le point suivant :\nLa maison est habitée.\nMerci par avance.",
        "La maison est habitée",
    ),
    (
        "vacant",
        "Merci de nous indiquer si, à la date de la visite :\nLes lieux sont libres de toute personne.",
        "Les lieux sont libres de toute personne",
    ),
    ("vacant", "DIRE DU DÉBITEUR\nLes lieux sont libres de toute personne.", "Les lieux sont libres de toute personne"),
    (
        "rented",
        "Le bien fait l'objet d'un bail en cours.\nCe bail a été résilié par jugement du 12 mars 2024.",
        "Le bien fait l'objet d'un bail en cours",
    ),
    (
        "rented",
        "Le local fait l'objet d'un bail commercial en cours.\nLe preneur a quitté les lieux en 2022 sans donner congé.",
        "Le local fait l'objet d'un bail commercial en cours",
    ),
    ("occupied", "Je n'ai aucune certitude. La maison est habitée.", "La maison est habitée"),
    (
        "vacant",
        "Je n'ai pas pu me rendre sur place. Les lieux sont libres de toute personne.",
        "Les lieux sont libres de toute personne",
    ),
    ("rented", "L'immeuble compte douze logements. Les logements sont loués.", "Les logements sont loués"),
    (
        "vacant",
        "Points contestés par le créancier :\n- Les lieux sont libres de toute personne.\n- Le bien est en bon état.",
        "Les lieux sont libres de toute personne",
    ),
    (
        "rented",
        "À partir du 1er janvier prochain, le logement sera désormais loué à un tiers.",
        "le logement sera désormais loué à un tiers",
    ),
    (
        "vacant",
        "Le logement, libre lors de la mise en vente, n'est aujourd'hui plus libre : un locataire y est entré.",
        "Le logement, libre lors de la mise en vente, n'est aujourd'hui plus libre",
    ),
    ("vacant", "Le bien n'est désormais plus vacant.", "Le bien n'est désormais plus vacant"),
    (
        "occupied",
        "Les lieux seront dorénavant occupés par le gardien de la copropriété.",
        "Les lieux seront dorénavant occupés par le gardien",
    ),
    (
        "vacant",
        "L'appartement n'est maintenant plus inoccupé, la fille du saisi s'y étant installée.",
        "L'appartement n'est maintenant plus inoccupé",
    ),
    (
        "vacant",
        "Le studio est aujourd'hui libre, l'appartement du dessus restant loué.",
        "Le studio est aujourd'hui libre",
    ),
    ("vacant", "Aucune pièce du dossier ne démontre que le bien est libre.", None),
    ("rented", "Il est faux de dire que l'appartement est loué.", None),
    ("occupied", "Je pense que l'appartement est occupé, sans certitude.", None),
    ("vacant", "Le saisi déclare que le bien est libre, ce qui reste à démontrer.", None),
    ("rented", "Le saisi soutient que le local est loué.", None),
    ("vacant", "Le gardien nous indique que l'appartement est libre.", None),
    ("vacant", "L'avocat du saisi m'écrit que l'appartement est vacant, ce dont je doute.", None),
    ("vacant", "Le bien est libre, en théorie.", None),
    ("vacant", "Le bien est libre sur le papier ; dans les faits, le saisi y vit.", "Le bien est libre sur le papier"),
    ("vacant", "Le bien est censé être libre au jour de la vente.", None),
    ("occupied", "L'appartement est occupé, nous dit-on.", None),
    ("vacant", "Le bien est libre, nous a-t-on assuré.", None),
    ("rented", "Le pavillon est loué, à ce qu'on raconte.", None),
    ("vacant", "Le bien est libre ou en passe de l'être.", None),
    ("vacant", "Le bien est majoritairement libre.", None),
    ("occupied", "Le pavillon est partiellement occupé.", None),
    ("vacant", "L'immeuble est vacant aux deux tiers.", None),
    ("vacant", "Le bien est pour l'essentiel inoccupé.", None),
    ("rented", "L'immeuble est loué pour partie.", None),
    (
        "vacant",
        "Le logement est libre la semaine, le saisi l'occupant le week-end.",
        "Le logement est libre la semaine",
    ),
    ("occupied", "Le bien n'est occupé que deux mois par an.", None),
    ("vacant", "Le bien n'est libre qu'en apparence.", None),
    (
        "occupied",
        "L'appartement n'est occupé qu'en apparence : personne n'y vit.",
        "L'appartement n'est occupé qu'en apparence",
    ),
    ("vacant", "Le bien est libre de fait, non de droit : le bail court toujours.", "Le bien est libre de fait"),
    ("vacant", "Le bien, présenté comme libre, abrite en fait la sœur du saisi.", "Le bien, présenté comme libre"),
    (
        "vacant",
        "L'appartement, réputé libre par l'agence, sert de logement à un neveu du débiteur.",
        "L'appartement, réputé libre",
    ),
    (
        "vacant",
        "Bonjour, je n'ai pas d'information récente. Le bien est libre, je crois.",
        "Le bien est libre, je crois",
    ),
    ("vacant", "Le bien est libre, sous toutes réserves.", None),
    ("rented", "Le bien est loué, d’après l’état hypothécaire.", None),
    (
        "vacant",
        "Le bien, actuellement libre, fera l'objet d'une prise de possession par le locataire évincé.",
        "Le bien, actuellement libre",
    ),
    (
        "occupied",
        "Il est précisé que l’appartement est occupé, sans que l’identité de l’occupant soit connue.",
        "Il est précisé que l’appartement est occupé",
    ),
    (
        "vacant",
        "Il est précisé que le bien est libre ; cette précision émane du seul débiteur.",
        "Il est précisé que le bien est libre",
    ),
    ("vacant", "Le bien est LIBRE (déclaration du saisi).", "Le bien est LIBRE"),
    ("rented", "L'appartement est loué au saisi lui-même par sa SCI.", None),
    ("vacant", "Les lieux sont libres de toute personne, je crois.", "Les lieux sont libres de toute personne"),
    ("occupied", "Le bien est occupé par intermittence.", None),
    (
        "vacant",
        "Votre annonce indique :\nLe bien est libre de toute occupation.\nCe n'est pas le cas, le saisi y réside toujours.",
        "Le bien est libre de toute occupation",
    ),
    (
        "vacant",
        "Question 4 – Occupation\nLe bien est libre de toute occupation\nRéponse : non, le débiteur y vit.",
        "Le bien est libre de toute occupation",
    ),
    (
        "vacant",
        "Le bien est libre de toute occupation. Telle est la mention de l'annonce, que nous contestons.",
        "Le bien est libre de toute occupation",
    ),
    (
        "vacant",
        "AUX DIRES DU DÉBITEUR : Le bien est libre de toute occupation.",
        "Le bien est libre de toute occupation",
    ),
    (
        "rented",
        "L'appartement est loué à usage d'habitation.\nCe bail a été résilié par jugement du 12 mars 2024.",
        "L'appartement est loué à usage d'habitation",
    ),
    (
        "vacant",
        "MAISON PRINCIPALE Les lieux sont occupés par le saisi. GARAGE Le local est libre de toute occupation.",
        "Le local est libre de toute occupation",
    ),
]


@pytest.mark.parametrize(("value", "page", "citation"), FINAL_REVIEW_CASES)
def test_a_final_review_phrase_is_never_a_clear_fact(value: str, page: str, citation: str | None) -> None:
    assert _outcome(value, page, citation if citation is not None else page.strip().rstrip(".")) != NET


# Déclarations vraies : un fait net pour les mots lus sur main, la relecture avec le motif dédié pour une formulation
# nouvelle (contrôle aveugle de la PR #601) ; jamais refusées.
TRUE_DECLARATIONS = [
    ("vacant", "Les lieux sont libres de toute personne.", "Les lieux sont libres de toute personne"),
    ("vacant", "Le bien est libre de toute occupation.", None),
    ("vacant", "Actuellement, les lieux sont vides de tout occupant.", None),
    ("occupied", "L’appartement est occupé par le débiteur.", None),
    ("rented", "Le bien fait l’objet d’un bail d’habitation en cours.", None),
    ("vacant", "Le logement est inoccupé.", None),
    (
        "vacant",
        "OCCUPATION Les lieux sont libres de toute personne et de tout bien.",
        "Les lieux sont libres de toute personne et de tout bien",
    ),
    ("rented", "Le studio est loué suivant bail du 1er mars 2020, moyennant un loyer mensuel de 450 euros.", None),
    ("vacant", "Le pavillon est actuellement inoccupé.", None),
    ("occupied", "Le logement est occupé par la partie saisie et ses deux enfants.", None),
    ("vacant", "LES LIEUX SONT LIBRES DE TOUTE PERSONNE.", None),
]


@pytest.mark.parametrize(("value", "page", "citation"), TRUE_DECLARATIONS)
def test_a_true_simple_declaration_is_kept(value: str, page: str, citation: str | None) -> None:
    outcome = _outcome(value, page, citation if citation is not None else page.strip().rstrip("."))
    assert outcome in (NET, ("occupancy_wording_needs_review",))

"""Occupation (libre / occupé / loué) lue phrase par phrase : extraits réels de l'audit du 03/11/2026.

Chaque extrait vient d'une vente en ligne (préfixe d'identifiant en commentaire), page source ou pièce jointe.
"""

import pytest

from src.known_document_backfill import backfill_document_occupancy_from_known
from src.normalize import normalize_occupancy_status, normalize_sale
from src.occupancy_statements import occupancy_from_text, occupancy_status_from_text, read_occupancy_statement
from src.pdf_fact_extraction import enrich_sale_from_pdf_text
from src.sources.licitor_extraction import extract_licitor_fields
from tests.test_licitor_extraction import MULTI_LOT_TEXT


def _doc(document_type: str, text: str) -> dict[str, object]:
    return {
        "label": document_type,
        "url": f"https://example.test/{document_type}.pdf",
        "document_type": document_type,
        "text": text,
        "pages": [{"page": 1, "text": text, "confidence": 0.9, "method": "pymupdf_text"}],
    }


def _pdf_sale(url: str, **fields: object):
    return normalize_sale({"source_name": "avoventes", "source_url": url, "property_type": "Maison", **fields})


# Règle 1 — une clause type du cahier des conditions de vente n'est pas une déclaration sur le bien.
@pytest.mark.parametrize(
    "clause",
    [
        # 1bbaf24b, cf175380 (CCV, article « Entrée en jouissance »)
        "b) Si l'immeuble est loué, par la perception des loyers ou fermages a partir du 1er jour du terme qui suit "
        "la vente forcée ou en cas de surenchère",
        "a) Si l'immeuble est libre de location et d'occupation ou occupé, en tout ou partie par des personnes ne "
        "justifiant d'aucun droit ni titre, à l'expiration du délai de surenchère",
        "c) Si l'immeuble est loué partiellement, l'entrée en jouissance aura lieu, pour les parties libres de "
        "location selon le paragraphe a) ci-dessus et pour les parties louées selon le paragraphe b)",
        "La sommation, lorsque le bien fait l'objet d'un bail, d'avoir à indiquer au Commissaire de justice les nom, "
        "prénom et adresse du preneur",
        "Il tiendra compte, en sus et sans diminution de son prix, aux différents locataires, des loyers qu'ils "
        "auraient payés d'avance",
        "la commune peut déléguer ce droit à un Office Public d'Habitation à Loyer Modéré",
        "Arrêté préfectoral relatif à l'information des acquéreurs et des locataires de biens immobiliers",
        # 1bbaf24b, cf175380 (page avoventes) : « tenant » est ici un participe, pas un locataire.
        "Devant Madame le Juge de l'Exécution du Tribunal Judiciaire de LORIENT, tenant son audience au Palais de "
        "Justice de ladite ville",
        # 9b85bc05 (cahier des charges, obligations du bailleur reproduites)
        "c) d'entretenir les locaux en état de servir à l'usage prévu par le contrat et d'y faire toutes les "
        "réparations, autres que locatives, nécessaires à l'entretien normal des locaux loués",
        # c200ec4b, e8de7de4 (curateur aux successions vacantes)
        "Laurent GUILLON en matière de successions vacantes, n°2025",
        # Cessions : nature de terrain et équipement, pas une occupation.
        "Terrain occupé (présence d'une construction à démolir)",
        "porte anti-squat qui sera retirée après la vente",
        # 28b03ba9, ac0a06ba (notaires)
        "Vente d'un terrain libre de toute construction cadastrée MT 301",
        "ce terrain libre choix de constructeur bénéficie d' une emprise au sol",
        "Le bien est inoccupé par le liquidé saisi",
    ],
)
def test_template_or_unrelated_wording_is_not_an_occupancy(clause: str) -> None:
    assert read_occupancy_statement(clause) is None


def test_lorient_page_is_no_longer_rented() -> None:
    sale = normalize_sale({
        "source_name": "avoventes",
        "source_url": "https://avoventes.fr/enchere/vente-sur-saisie-immobiliere-maison-dhabitation-a-quiberon-56",
        "raw_text": "VENTE SUR SAISIE IMMOBILIERE - Maison d'habitation à Quiberon (56). Visites fixées au Mardi 13 "
        "octobre 2026 de 14h à 15h. Devant Madame le Juge de l'Exécution du Tribunal Judiciaire de LORIENT, tenant "
        "son audience au Palais de Justice de ladite ville.",
    })

    assert sale.occupancy_status is None


def test_conditions_of_sale_clauses_do_not_make_the_companion_a_tenant() -> None:
    # cf175380 : « occupée par son compagnon… à titre de résidence principale » s'affichait « loué ».
    sale = _pdf_sale("https://example.test/hennebont")
    ccv = (
        "OCCUPATION DES BIENS La maison est occupée par son compagnon et ses enfants à titre de résidence principale.\n"
        "b) Si l'immeuble est loué, par la perception des loyers ou fermages a partir du 1er jour du terme.\n"
        "Il tiendra compte aux différents locataires, des loyers qu'ils auraient payés d'avance."
    )
    pv = (
        "CONDITIONS D'OCCUPATION DES LIEUX | La maison est occupée par son compagnon et ses enfants, à titre de "
        "résidence principale, Toutefois, il semblerait que les occupants soient en cours de déménagement"
    )

    enrich_sale_from_pdf_text(sale, [_doc("cahier_conditions_vente", ccv), _doc("pv_huissier", pv)])

    assert sale.occupancy_status == "owner_occupied"


# Règle 2 — tournures reconnues.
@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Le bien immobilier est libre.", "vacant"),
        ("La maison est vide depuis 2019.", "vacant"),
        ("Les lieux sont vides et inoccupés.", "vacant"),
        # 2d00c99c
        ("Au moment de l'établissement du procès-verbal de description les locaux étaient vides de tout occupant et "
         "en travaux.", "vacant"),
        # 464e35f2
        ("Un appartement de 39,85 m² loi Carrez, au 2ème étage, portant le n°4, à l'état brut Les lieux sont en "
         "l'état inhabitables et inhabités", "vacant"),
        ("OCCUPATION Les biens mis en vente sont inoccupés.", "vacant"),
        # ab16e277 (notaires, situation locative « INCONNU »)
        ("Studio à vendre, libre de toute occupation, 17 rue alphonse Penaud PARIS 20è.", "vacant"),
        # Cessions de l'État (cahiers des charges)
        ("2 171 m2 humide Libre d'occupation VENDEUR : Direction", "vacant"),
        ("3 - SITUATION D'OCCUPATION L'immeuble est libre de toute location et occupation", "vacant"),
        ("3 – Situation d’occupation L’immeuble est cédé libre de toute occupation ou de location", "vacant"),
        ("L’immeuble est aujourd’hui occupé par CANOPE, et devrait être libéré au plus tard à la fin du mois "
         "d’août 2027 (date à affiner par CANOPE)", "occupied"),
        ("Les lieux sont occupés par Monsieur X.", "occupied"),
        ("Monsieur X et Madame X occupent le bien.", "occupied"),
        ("La maison est occupée par Madame X.", "occupied"),
        # 255efc64, 36d01128, d9566156, c42b5d3e, bbb8af18
        ("OCCUPATION : Ces biens et droits immobiliers sont occupés par la partie saisie", "owner_occupied"),
        ("Le bien est occupé par le(s) propriétaire(s).", "owner_occupied"),
        ("Occupée par les propriétaires actuels", "owner_occupied"),
        ("Les lieux sont occupés par l'un des propriétaires.", "owner_occupied"),
        ("OCCUPATION : le bien est occupé par les débiteurs .", "owner_occupied"),
        ("Les biens sont concédés à la location.", "rented"),
        # 85585e3b
        ("Le bien est actuellement loué , mais en cours d'expulsion suite à une décision d'expulsion", "rented"),
        ("CONDITIONS D'OCCUPATION Le bien est actuellement loué.", "rented"),
        # 5501827c (notaires)
        ("Immeuble entier à restaurer 1 local commercial à rénover et 4 appartements F2 loués Rouen", "rented"),
        # 74fa1215, d0880e3d : s'affichait « loué ».
        ("OCCUPATION : Le bien faisait l’objet d’un contrat de location pour un loyer mensuel de 550 euros charges "
         "comprises. Le locataire a quitté les lieux.", "vacant"),
        # b6a184a0
        ("Les deux maisons sont occupées sans droit ni titre", "squatted"),
    ],
)
def test_occupancy_statements_are_recognised(text: str, expected: str) -> None:
    assert occupancy_status_from_text(text) == expected


# Règle 3 — une tournure prudente n'est pas un statut certain.
@pytest.mark.parametrize(
    "text",
    [
        # 583f58c2
        "Au jour du procès-verbal descriptif (avril 2026), le bien semble inoccupé depuis de nombreux mois.",
        # e062bdbd
        "Sur la commune de CHÂTEAUNEUF DE GRASSE (06740) 154 Chemin du Cayan, UNE PROPRIÉTÉ paraissant inoccupée, "
        "comprenant : UNE MAISON PRINCIPALE",
        # 4fd9ae64, b54668c1 (licitor)
        "Cadastrée section AC n°749 pour 2a 59ca Les biens sont, semble-t-il, occupés Mise à prix : 200 000 €",
        # db0898ad
        "Occupation : le bien semble occupé par le débiteur saisi",
        # b30544f2
        "OCCUPATION : A priori libre de toute occupation.",
    ],
)
def test_hedged_wording_is_unknown_with_its_evidence(text: str) -> None:
    decision = occupancy_from_text(text)

    assert (decision.status, decision.reason) == ("unknown", "hedged")
    assert decision.evidence


def test_on_site_report_that_only_hedges_is_not_a_certain_vacancy() -> None:
    # 0a429622 : la page dit « Les lieux sont inoccupés », le PV seulement « semble être inoccupée ».
    sale = _pdf_sale("https://example.test/lussac", raw_text="Les lieux sont inoccupés.")
    assert sale.occupancy_status == "vacant"

    enrich_sale_from_pdf_text(sale, [
        _doc("annonce_vente", "Total surface : 00 ha 43 a 48 ca Les lieux sont inoccupés"),
        _doc("pv_huissier", "Je pénètre à l’intérieur de la maison et je constate que celle-ci semble être "
                            "inoccupée depuis un certain temps"),
    ])

    assert sale.occupancy_status == "unknown"
    evidence = sale.raw_payload["pdf_fact_provenance"]["occupancy_status"]["evidence"]
    assert "semble être inoccupée" in evidence and "Page source : vacant" in evidence


# Règle 4 — preuves mixtes ou contradictoires : jamais un statut certain.
@pytest.mark.parametrize(
    "text",
    [
        # 00c12ad5
        "Au RDC : 1 appartement de 50,14 m² – Le tout en très mauvais état. Libre de toute occupation. - Au 1er "
        "étage : 1 appartement T3 de 56,82 m² – Le tout en mauvais état Occupé suivant contrat de location en date "
        "du 01 avril 2004.",
        # 1d0262fa
        "Garages, cour intérieure et bâtiment annexe. Ledit bien est partiellement occupé.",
        # 3a3a2ed0
        "Certains disposent d’un bail d’habitation d’autres non.",
        # 25cc00e4
        "Occupation du ROC : par une locataire mais le bail d'habitation n'a pas été fourni moyennant un loyer de "
        "600€ charges comprises Occupation 1er étage : libre de toute occupation",
        # b2573631 (licitor)
        "Un appartement, au rez-de-chaussée, de trois pièces principales, combles aménagés, cellier (inoccupé) Un "
        "appartement, au rez-de-jardin, de trois pièces principales, cave, cellier, terrasse (occupé)",
    ],
)
def test_mixed_or_contradictory_statements_are_unknown(text: str) -> None:
    assert occupancy_status_from_text(text) == "unknown"


def test_published_criterion_contradicted_by_the_description_is_unknown() -> None:
    # 971512d7 (Enchères Publiques, Rouen) : critère « Libre », descriptif « occupés par leur propriétaire ».
    sale = normalize_sale({
        "source_name": "encheres_publiques",
        "source_url": "https://www.encheres-publiques.com/evenements/test/lots/971512d7",
        "occupancy_status": "vacant",
        "description": "Un parking portant le numéro B01 (lot n°23). Occupation : Les lieux sont occupés par leur "
        "propriétaire actuelle.",
        "source_blocks": {"occupation": "Libre de toute occupation"},
        "raw_text": "Occupation: Libre de toute occupation Visites: 03/09/2026 10:00 - 12:00",
    })

    assert sale.occupancy_status == "unknown"


def test_documents_describing_a_free_unit_and_a_rented_one_are_unknown() -> None:
    # 2370be52 : le 11 bis est libre, le 11 est loué (bail commercial) ; s'affichait « loué ».
    sale = _pdf_sale("https://example.test/erdeven")
    pv = (
        "CONDITIONS D'OCCUPATION DES LIEUX Le 11 bis rue Nationale 56410 ERDEVEN (appartement au 1er étage et "
        "grenier) est libre de toute occupation.\n"
        "Le 11 rue Nationale 56410 ERDEVEN est loué par la société dénommée SARL LE BOULICAUT, tant la partie "
        "commerciale que la partie habitation."
    )

    enrich_sale_from_pdf_text(sale, [_doc("pv_huissier", pv)])

    assert sale.occupancy_status == "unknown"


def test_page_status_contradicted_by_the_on_site_report_is_unknown() -> None:
    sale = _pdf_sale("https://example.test/page-libre", raw_text="OCCUPATION : Les lieux sont libres.")
    assert sale.occupancy_status == "vacant"

    enrich_sale_from_pdf_text(sale, [_doc("pv_huissier", "Les lieux sont occupés par Monsieur X et ses enfants.")])

    assert sale.occupancy_status == "unknown"
    trace = sale.raw_payload["pdf_fact_provenance"]["occupancy_status"]
    assert trace["baseline"] == "vacant" and "occupés par Monsieur X" in trace["evidence"]


def test_documents_refine_a_generic_page_status() -> None:
    sale = _pdf_sale("https://example.test/occupe", raw_text="Occupé.")
    assert sale.occupancy_status == "occupied"

    enrich_sale_from_pdf_text(sale, [_doc("pv_huissier", "Les biens sont occupés par la partie saisie.")])

    assert sale.occupancy_status == "owner_occupied"


def test_delivery_free_at_the_sale_wins_over_a_temporary_convention() -> None:
    # c200ec4b (Cessions de l'État, Agde) : occupé par convention précaire, libre au jour de l'adjudication.
    sale = _pdf_sale("https://example.test/agde")
    ccv = (
        "Il est précisé qu’au jour de la publication du présent cahier des charges le BIEN MIS EN VENTE est occupé à "
        "titre de parking et d'aire d'exposition.\n"
        "Au jour de l'adjudication, le vendeur déclare que la convention d'occupation précaire sera arrivé à son "
        "terme et que le terrain sera libre de toute occupation."
    )

    enrich_sale_from_pdf_text(sale, [_doc("cahier_conditions_vente", ccv)])

    assert sale.occupancy_status == "vacant"


# Règle 5 — pas de « libre » par défaut.
def test_stale_vacant_without_label_or_statement_is_dropped() -> None:
    # 2335f176, 40b7ecbb… (notaires) et 7cb6c799 (Enchères Publiques) : « vacant » repris d'une ancienne ligne.
    for source_name in ("notaires", "encheres_publiques"):
        sale = normalize_sale({
            "source_name": source_name,
            "source_url": f"https://example.test/{source_name}/stale",
            "occupancy_status": "vacant",
            "raw_text": "VNI-112026 Une propriété aux beaux volumes, entourée de verdure.",
        })
        assert sale.occupancy_status is None


@pytest.mark.parametrize(
    "evidence",
    [
        {"occupancy_status": "LIBRE"},
        {"occupancy_status": "vacant", "source_factual_snapshot": {"occupancy_status": "LIBRE"}},
        {"occupancy_status": "vacant", "source_blocks": {"occupation": "Libre de toute occupation"}},
        {"occupancy_status": "vacant", "raw_text": "MAISON MITOYENNE R+2 (116m²) – LIBRE"},
    ],
)
def test_published_vacancy_label_or_statement_is_kept(evidence: dict[str, object]) -> None:
    sale = normalize_sale({"source_name": "notaires", "source_url": "https://example.test/notaires/libre", **evidence})

    assert sale.occupancy_status == "vacant"


def test_source_labels_still_map_to_the_enum() -> None:
    assert normalize_occupancy_status("LOUE") == "rented"
    assert normalize_occupancy_status("OCCUPE") == "occupied"
    assert normalize_occupancy_status("INCONNU") == "unknown"
    assert normalize_occupancy_status("Partiellement occupé") == "unknown"
    assert normalize_occupancy_status("porte anti-squat") is None


def test_licitor_reads_occupancy_inside_a_long_paragraph() -> None:
    # 464e35f2 : la phrase était dans un paragraphe de plus de 110 caractères, donc ignorée.
    text = MULTI_LOT_TEXT.replace(
        "Cadastré section AB n°12 pour 10a 59ca\nLibre",
        "Cadastré section AB n°12 pour 10a 59ca, avec un appartement de 39,85 m² loi Carrez, au 2ème étage, "
        "portant le n°4, à l'état brut Les lieux sont en l'état inhabitables et inhabités",
    )

    lots = extract_licitor_fields(text)["source_property_features"]["lots"]

    assert lots[1]["occupancy_status"] == "vacant"
    assert "inhabitables et inhabités" in lots[1]["occupancy_text"][0]


@pytest.mark.parametrize(
    ("text", "status"),
    [
        # Relecture finale de la PR #601 : la vacance d'une succession n'efface que sa proposition ; une chose suivie
        # d'un occupant reste une occupation ; des véhicules et des gravats n'en sont pas une ; un local commercial a un
        # exploitant.
        ("Bien dépendant d'une succession déclarée vacante, maison occupée par un neveu du défunt.", "occupied"),
        ("Lot 2 : bureaux occupés par une installation de climatisation et le cabinet du saisi.", "occupied"),
        ("Hangar occupé par des véhicules et des gravats.", None),
        ("Le rez-de-chaussée est occupé par un local commercial.", "occupied"),
        ("L'immeuble dépend d'une succession déclarée vacante.", None),
        ("La commune applique la taxe sur les logements vacants.", None),
        # Contrôle aveugle de la PR #601.
        ("Chalet occupé par des souris et par un saisonnier logé à titre gratuit.", "occupied"),
        ("Les locaux sont occupés par une chaufferie collective et des compteurs.", None),
        ("Appartement libre de tous privilèges et de toute occupation.", "vacant"),
        (
            "Corps de ferme relevant d'une succession déclarée vacante, actuellement habité par un ancien ouvrier "
            "agricole.",
            None,
        ),
    ],
)
def test_foreign_vacancies_and_things_are_cut_at_their_clause(text: str, status: str | None) -> None:
    assert occupancy_status_from_text(text) == status


def test_occupancy_read_in_the_documents_survives_a_page_without_one() -> None:
    # Cessions de l'État : la page relue remettait à vide le « libre » lu dans le cahier des charges.
    known = {
        "occupancy_status": None,
        "raw_payload": {"pdf_fact_provenance": {"occupancy_status": {"source": "pdf", "value": "vacant"}}},
    }
    sale: dict[str, object] = {"occupancy_status": None}

    assert backfill_document_occupancy_from_known(sale, known) == 1
    assert sale["occupancy_status"] == "vacant"
    assert backfill_document_occupancy_from_known({"occupancy_status": "rented"}, known) == 0
    assert backfill_document_occupancy_from_known({"occupancy_status": None}, {"raw_payload": {}}) == 0


@pytest.mark.parametrize(
    ("text", "status"),
    [
        ("Occupation : par le propriétaire", "owner_occupied"),
        ("Occupation : propriétaire", "owner_occupied"),
        ("Statut d'occupation : débiteurs saisis.", "owner_occupied"),
        ("Le débiteur demeure sur place.", "owner_occupied"),
        ("Les débiteurs demeurent toujours dans les lieux.", "owner_occupied"),
        ("Bail d'habitation du 1er mars 2020 au profit de Monsieur EXEMPLE.", "rented"),
        ("Le bien n'est pas libre de location.", "rented"),
        ("Les lieux ne sont plus libres de tout bail.", "rented"),
        ("Le bien n'est pas libre d'occupation.", "occupied"),
        ("Le bien n'est pas libre de toute location ou occupation.", "occupied"),
        ("Le logement est libre d'occupation mais n'est pas libre de location.", "unknown"),
        # Le champ ne dit pas qui occupe.
        ("Occupation : propriétaire à contacter", None),
        ("Occupation : propriétaire non occupant", None),
        ("Occupation : libre, propriétaire absent", "vacant"),
        ("Indemnité d'occupation : propriétaire", None),
        # Négation, passé, conditionnel, hypothèse, règle, autre personne, autre bien, autre sens de « demeure ».
        ("Le débiteur ne demeure plus sur place.", None),
        ("Le débiteur demeurait dans les lieux.", None),
        ("Le débiteur demeurerait sur place.", None),
        ("Si le débiteur demeure dans les lieux, il devra une indemnité.", None),
        ("Le débiteur demeure dans les lieux jusqu'à la vente en qualité de séquestre.", None),
        ("Le propriétaire voisin demeure sur place.", None),
        ("La maison voisine, dont le propriétaire demeure sur place, est mitoyenne.", None),
        ("Le débiteur demeure redevable des charges.", None),
        ("Aucun bail d'habitation au profit d'un tiers.", None),
        ("Le bien n'était pas libre de location en 2019.", None),
        ("Le bien ne sera pas libre de location.", None),
        ("Si le bien n'est pas libre de location, l'acquéreur reprendra le bail.", None),
        ("L'appartement voisin n'est pas libre de location.", None),
        ("Le parking n'est pas libre de location.", None),
        ("Le bien est libre de toute location.", "vacant"),
    ],
)
def test_who_occupies_and_what_the_property_is_not_free_of(text: str, status: str | None) -> None:
    assert occupancy_status_from_text(text) == status


# Mêmes phrases que « lit … comme … » de ``src/lib/occupation-analysis.test.ts``.
@pytest.mark.parametrize(
    ("text", "status"),
    [
        # Bail fini, ancien ou en projet.
        ("Le bail d'habitation a été résilié.", None),
        ("Le bail commercial est expiré depuis 2022.", None),
        ("Loué suivant bail commercial expiré le 30 juin 2023.", None),
        ("Le bien faisait l'objet d'un bail d'habitation, aujourd'hui caduc.", None),
        ("Le bien était loué à un tiers, le bail est résilié.", None),
        ("Le contrat de location est résilié, moyennant un loyer mensuel de 500 euros.", None),
        ("Le bien est loué suivant bail résilié.", None),
        ("Un ancien bail d'habitation avait été consenti.", None),
        ("Projet de bail commercial en cours de négociation.", None),
        ("Maison anciennement louée.", None),
        ("Bail d'habitation au profit d'un tiers. Ce bail a été résilié.", None),
        # Bail en cours, même s'il finira ou si un autre a fini.
        ("Le bien est loué à ce jour.", "rented"),
        ("Le bien est loué, le locataire a donné congé pour le 30 juin.", "rented"),
        ("Le bail d'habitation n'a pas été résilié.", "rented"),
        ("Le bail expire le 30 juin 2028, le bien est loué.", "rented"),
        ("Bail commercial, loyer payable à terme échu.", "rented"),
        ("Le bien est actuellement loué, l'ancien bail ayant expiré.", "rented"),
        ("Un bail d'habitation a été consenti en 2020 ; le précédent bail est résilié.", "rented"),
        # Bien voisin ou annexe.
        ("L'appartement voisin est loué.", None),
        ("La maison voisine est louée moyennant un loyer de 500 euros.", None),
        ("Bail d'habitation portant sur la maison voisine.", None),
        ("Bail d'habitation portant sur le garage.", None),
        ("Le garage est loué.", None),
        ("Appartement voisin de la gare, loué à un tiers.", "rented"),
        ("La maison voisine est louée et le bien est loué.", "rented"),
        ("L'appartement et le garage sont loués.", "rented"),
        ("Bail d'habitation portant sur l'appartement et la cave.", "rented"),
        ("Un parking loué.", "rented"),
        # Le débiteur parti.
        ("Le débiteur ne réside plus dans les lieux.", None),
        ("Le débiteur n'habite plus les lieux.", None),
        ("Le propriétaire n'y habite plus.", None),
        ("Le débiteur a quitté les lieux.", None),
        ("Le débiteur réside dans les lieux.", "owner_occupied"),
        ("Le débiteur ne travaille plus et réside dans les lieux.", "occupied"),
        ("Le débiteur ne réside plus dans les lieux, occupés par son fils.", "occupied"),
        # « Libre » promis ou mis en doute.
        ("Le bien sera libre de location.", None),
        ("L'ensemble immobilier sera libre de toute occupation au 31 décembre 2025", None),
        ("Le bien est occupé et sera libre de toute occupation en 2028.", "occupied"),
        ("Il n'est pas certain que le bien soit libre de location.", "unknown"),
        ("Le bien devrait être libre de toute occupation.", "unknown"),
        ("Le bien est occupé mais devrait être libre de toute occupation en 2028.", "occupied"),
        ("Le bien est libre à la vente.", "vacant"),
        ("Le bien sera vendu libre de toute occupation.", "vacant"),
        ("Le bien sera libre de toute occupation au jour de l'adjudication.", "vacant"),
        ("Le bien est libre de location, il devra être rénové.", "vacant"),
    ],
)
def test_an_ended_foreign_or_promised_state_is_not_the_present_one(text: str, status: str | None) -> None:
    assert occupancy_status_from_text(text) == status

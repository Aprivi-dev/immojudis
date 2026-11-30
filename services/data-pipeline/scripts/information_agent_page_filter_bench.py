"""Banc du filtre des pages avant la lecture par l'IA (``information_agent_evidence_page_filter``), sans appel payant.

Des cahiers des conditions de vente SYNTHÉTIQUES (aucune donnée réelle : commune, banque et valeurs inventées) de 30, 80
et 169 pages, plus une variante du cahier de 30 pages avec un sommaire, sont lus par le VRAI worker
(``information_agent_evidence._process_job``, tous ses passages), avec une base Supabase simulée en mémoire
(``httpx.MockTransport``), dans deux modes :

- ``tout_lire`` : filtre éteint (``INFORMATION_AGENT_PAGE_FILTER`` faux), l'IA lit toutes les pages de texte ;
- ``filtre`` : filtre allumé, l'IA ne lit que les pages retenues.

Le modèle est remplacé (``StubModelClient`` du banc d'évaluation) par deux sorties SIMULÉES :

- ``modele_ideal`` : la vérité de terrain, quand la page qui la porte est dans la fenêtre ;
- ``suiveur`` : pessimiste, chaque valeur que des motifs simples lisent sur chaque page reçue (clauses types pièges,
  procès-verbal et bail des annexes compris), avec sa phrase comme citation.

Les cahiers couvrent : désignation, mise à prix et occupation à des pages connues, dont une surface à cheval sur deux
pages ; des clauses types pièges (« si l'immeuble est loué… ») ; un sommaire qui contient « ANNEXES » ; un procès-verbal
et un bail en annexe avec d'autres valeurs ; des pages scannées bruitées passées à l'OCR (OCR SIMULÉ : le texte bruité
de la page est rendu par ``_ocr_pdf_page``, sans Tesseract) ; des valeurs absentes ; une police à ligatures (« ﬁ »)
sur les cahiers de 80 et 169 pages ; une contenance en hectares, ares et centiares ; la clause de garantie (« minimum de
3 000 euros ») ; une désignation qui cite le mesurage « loi Carrez » au début du cahier.

Mesures, par cahier, mode et modèle : rappel du filtre sur les pages de vérité (pages retenues, échantillon de contrôle
exclu ; les pages de vérité exclues en A, jamais publiables, sont comptées à part), valeurs trouvées par l'IA, valeurs
publiables (conditions d'une pièce jointe vérifiables sur la ligne d'extraction, voir ``publishable``), fausses valeurs
publiables, fenêtres, appels et passages. Date du banc fixée (``BENCH_DATE``, échantillon de contrôle actif).

Usage : ``python -m scripts.information_agent_page_filter_bench`` vérifie que le rapport est à jour (code 1 sinon) ;
``--write`` le réécrit.
"""

from __future__ import annotations

import argparse
import hashlib
import html
import json
import re
import sys
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from datetime import date
from pathlib import Path
from typing import Any
from unittest import mock

import httpx
import pymupdf

PIPELINE_ROOT = Path(__file__).resolve().parents[1]
if str(PIPELINE_ROOT) not in sys.path:
    sys.path.insert(0, str(PIPELINE_ROOT))

from scripts.information_agent_evaluation import StubModelClient  # noqa: E402
from src import information_agent_evidence as evidence  # noqa: E402
from src import information_agent_evidence_page_filter as page_filter  # noqa: E402
from src.config import llm_provider  # noqa: E402
from src.enrichment import llm_client  # noqa: E402
from src.information_agent_auto_publication_lists import AUTO_PUBLICATION_CLOSED_LISTS  # noqa: E402
from src.information_agent_citation import grounded_span  # noqa: E402
from src.information_agent_evidence_annexes import page_excluded_from_piece, source_page_in_pv_or_lease  # noqa: E402

REPORT_FILE = PIPELINE_ROOT / "tests" / "fixtures" / "information_agent_page_filter" / "report.json"
REPORT_FORMAT = "information_agent_page_filter_bench_v1"
BENCH_DATE = date(2026, 12, 1)
MODES = ("tout_lire", "filtre")
MODELS = ("modele_ideal", "suiveur")
FIELDS = ("starting_price_eur", "surface_m2", "rooms_count", "land_surface_m2", "occupancy_status", "property_type")
MAX_PASSES = 30
BASE_URL = "https://page-filter-bench.invalid"
# Seuils du lot (décisions du propriétaire du 30/11/2026) : rappel du filtre et fausses valeurs publiables sur chaque
# cahier ; avec le modèle exact, toute valeur de vérité du corps du cahier publiable, dans les deux modes ; baisse des
# appels sur l'ensemble des trois cahiers principaux (de 30, 80 et 169 pages), pour chacun des deux modèles. Le cahier
# de 30 pages seul baisse moins (l'échantillon de contrôle, jusqu'au 31/12/2026, y coûte une fenêtre) : accepté.
MIN_FILTER_RECALL = 1.0
MAX_FALSE_PUBLISHABLE = 0
MIN_CALL_REDUCTION = 0.70
MAIN_DOCUMENTS = ("cahier_30", "cahier_80", "cahier_169")
PUBLISHABLE = AUTO_PUBLICATION_CLOSED_LISTS.fields


@dataclass(frozen=True)
class Truth:
    """Une valeur de vérité : pages où elle est écrite (deux pour une phrase à cheval), page de la citation et début de
    la citation (tel que l'OCR le rend sur une page scannée)."""

    field: str
    value: object
    pages: tuple[int, ...]
    source_page: int
    fragment: str


@dataclass
class Document:
    name: str
    pages: dict[int, str]
    scanned: set[int] = field(default_factory=set)
    truths: list[Truth] = field(default_factory=list)
    absent: tuple[str, ...] = ()
    # Police à ligatures (« ﬁ », « ﬂ ») : le texte natif les garde, la citation de l'IA ne les a pas.
    ligatures: bool = False


# --- Textes synthétiques ------------------------------------------------------------------------------------------

COVER = (
    "CAHIER DES CONDITIONS DE VENTE\nSaisie immobilière\nTribunal judiciaire d'Exempleville, juge de l'exécution\n"
    "Créancier poursuivant : la société BANQUE EXEMPLE, société anonyme au capital de 1 000 euros, dont le siège est "
    "à Exempleville, poursuites et diligences de ses représentants légaux.\nAvocat poursuivant : le cabinet EXEMPLE "
    "AVOCATS, avocat au barreau d'Exempleville.\nContre : la partie saisie, désignée à l'acte de saisie.\n"
    "Le présent cahier est déposé au greffe pour parvenir à la vente aux enchères publiques des biens ci-après."
)
SOMMAIRE = (
    "SOMMAIRE\n1. Désignation des biens ........................ 4\n2. Mise à prix ........................ 2\n"
    "3. Occupation ........................ 6\n4. Conditions générales de la vente ........................ 7\n"
    "ANNEXES ........................ 15\n"
)
PROCEDURE = (
    "PROCÉDURE\nEn vertu d'un acte reçu par un notaire, la société BANQUE EXEMPLE a fait délivrer un commandement de "
    "payer valant saisie, publié au service de la publicité foncière d'Exempleville. La partie saisie n'a pas "
    "satisfait au commandement dans le délai prévu. L'assignation à comparaître à l'audience d'orientation a été "
    "délivrée conformément aux articles du code des procédures civiles d'exécution. Le présent cahier contient "
    "l'énonciation des pièces de la procédure et les conditions dans lesquelles la vente sera poursuivie. "
    "Le juge de l'exécution fixera, à l'audience d'orientation, les modalités de la poursuite de la procédure. "
    "Les sommes dues au créancier poursuivant comprennent le principal, les intérêts échus et à échoir, les frais "
    "et accessoires, sous réserve de tous autres dus, droits et actions."
)
DEPENDANCES = (
    "Tels que lesdits biens existent, s'étendent, se poursuivent et comportent, avec toutes leurs aisances, "
    "dépendances et circonstances, droits de propriété, de mitoyenneté et autres pouvant y être attachés, sans "
    "aucune exception ni réserve. Origine de propriété : les biens appartiennent à la partie saisie pour les avoir "
    "acquis suivant un acte reçu par un notaire, publié au service de la publicité foncière d'Exempleville. "
    "Syndic : la copropriété est administrée par un syndic professionnel dont les coordonnées figurent au dossier. "
    "Servitudes : il n'est pas connu de servitude particulière autre que celles pouvant résulter de la situation "
    "naturelle des lieux, de la loi ou des règlements d'urbanisme."
)
# Clauses types (modèle national paraphrasé) : chaque article tient en quelques phrases.
ARTICLES = [
    "Article {n} – Cadre juridique. Le présent cahier des conditions de vente s'applique à la vente de biens "
    "immobiliers régie par les articles L. 311-1 et suivants du code des procédures civiles d'exécution. La vente "
    "est poursuivie à la requête du créancier poursuivant, à l'audience du juge de l'exécution.",
    "Article {n} – Modalités de la vente. La saisie immobilière tend à la vente forcée de l'immeuble du débiteur ou, "
    "le cas échéant, à la distribution du prix. Le débiteur peut solliciter du juge l'autorisation de vendre à "
    "l'amiable ; à défaut, la vente a lieu par adjudication à l'audience du juge.",
    "Article {n} – État de l'immeuble. L'acquéreur prendra les biens dans l'état où ils se trouvent au jour de la "
    "vente, sans pouvoir prétendre à aucune diminution de prix, ni à aucune garantie ou indemnité pour dégradations, "
    "vices cachés, erreurs dans la désignation, la consistance ou la contenance, alors même que la différence "
    "excéderait un vingtième.",
    "Article {n} – Baux, locations et autres conventions. L'acquéreur fera son affaire personnelle, pour le temps "
    "qui reste à courir, des baux en cours. Toutefois, les baux consentis par le débiteur après la délivrance du "
    "commandement sont inopposables au créancier poursuivant comme à l'acquéreur. La preuve de l'antériorité du "
    "bail peut être faite par tout moyen. L'acquéreur tiendra compte, en sus et sans diminution de son prix, aux "
    "différents locataires, des loyers qu'ils auraient payés d'avance.",
    "Article {n} – Préemption et droits assimilés. Les droits de préemption ou de substitution s'imposeront à "
    "l'acquéreur conformément à la loi. Si l'acquéreur est évincé du fait de l'un de ces droits, il n'aura aucun "
    "recours contre le poursuivant.",
    "Article {n} – Assurances et abonnements. L'acquéreur fera son affaire personnelle de la souscription des "
    "assurances à compter de la vente. Il ne pourra exiger du poursuivant aucune indemnité pour les abonnements en "
    "cours.",
    "Article {n} – Enchères. Les enchères ne sont portées, conformément à la loi, que par le ministère d'un avocat "
    "postulant près le tribunal judiciaire devant lequel la vente est poursuivie. L'avocat ne peut être "
    "adjudicataire pour son compte.",
    "Article {n} – Garantie à fournir par l'acquéreur. Avant de porter les enchères, l'avocat se fait remettre par "
    "son mandant une caution bancaire irrévocable ou un chèque de banque rédigé à l'ordre du séquestre, représentant "
    "10 % du montant de la mise à prix, avec un minimum de 3 000 euros.",
    "Article {n} – Surenchère. La surenchère est formée sous la constitution d'un avocat postulant, dans les dix "
    "jours qui suivent la vente forcée. La surenchère est du dixième au moins du prix principal de vente.",
    "Article {n} – Réitération des enchères. À défaut pour l'adjudicataire de payer dans les délais le prix, les "
    "frais taxés ou les droits de mutation, le bien est remis en vente à la demande du créancier poursuivant, selon "
    "la procédure de réitération des enchères.",
    "Article {n} – Transmission de propriété. L'adjudicataire sera propriétaire par le seul effet de la vente, sauf "
    "exercice d'un droit de préemption. Il ne pourra, avant le versement du prix et le paiement des frais, accomplir "
    "un acte de disposition sur le bien.",
    "Article {n} – Désignation du séquestre. Les fonds dus par l'acquéreur seront séquestrés entre les mains du "
    "bâtonnier de l'ordre des avocats, désigné en qualité de séquestre, pour être distribués entre les créanciers.",
    "Article {n} – Consignation du prix. L'acquéreur consignera son prix dans un délai de deux mois à compter de la "
    "vente définitive ; passé ce délai, le prix restant dû sera augmenté de plein droit des intérêts au taux légal.",
    "Article {n} – Paiement des frais de poursuites et des émoluments. L'acquéreur paiera entre les mains et sur les "
    "quittances de l'avocat poursuivant les frais de poursuites et le montant des émoluments, en sus du prix.",
    "Article {n} – Entrée en jouissance. L'acquéreur, bien que propriétaire par le seul effet de la vente, entrera en "
    "jouissance si l'immeuble est libre de location et d'occupation, à l'expiration du délai de surenchère ; si "
    "l'immeuble est loué, par la perception des loyers ou fermages à partir du premier jour du terme qui suit la "
    "vente ; si l'immeuble est loué partiellement, l'entrée en jouissance aura lieu pour les parties libres.",
    "Article {n} – Purge des inscriptions. Le séquestre ou la consignation du prix et le paiement des frais purgent "
    "de plein droit l'immeuble de toute hypothèque et de tout privilège. L'acquéreur peut demander la radiation des "
    "inscriptions grevant l'immeuble.",
    "Article {n} – Distribution du prix. La distribution du prix de l'immeuble sera poursuivie par l'avocat du "
    "créancier saisissant, conformément aux articles du code des procédures civiles d'exécution.",
    "Article {n} – Élection de domicile. Le poursuivant élit domicile au cabinet de son avocat. L'acquéreur élit "
    "domicile au cabinet de son avocat par le seul fait de la vente.",
    "Article {n} – Immeubles en copropriété. L'avocat du poursuivant devra notifier au syndic de copropriété l'avis "
    "de mutation prévu par la loi. L'acquéreur sera tenu des charges de copropriété à compter de la vente.",
    "Article {n} – Paiement provisionnel du créancier de premier rang. Après la publication du titre de vente, le "
    "créancier de premier rang pourra demander au juge de l'exécution l'autorisation d'être payé à titre "
    "provisionnel pour le principal de sa créance.",
]
CLAUSES_PER_PAGE = 7
ANNEX_HEADING = (
    "ANNEXES\n1. Procès-verbal de description\n2. Contrat de bail\n3. Dossier de diagnostic technique\n"
    "4. État hypothécaire et documents cadastraux"
)
ROOMS = (
    "Entrée : sol carrelé, murs peints, plafond en bon état, porte palière blindée. Séjour : parquet ancien, deux "
    "fenêtres en double vitrage donnant sur cour, radiateur électrique, quelques traces d'humidité en partie basse. "
    "Cuisine : équipée d'un évier, de placards hauts et bas, d'une plaque de cuisson et d'une hotte, faïence murale "
    "usagée. Chambre : moquette usagée, placard intégré, fenêtre sur rue. Salle d'eau : douche, lavabo, WC "
    "suspendu, ventilation mécanique. Dégagement : placard, tableau électrique ancien. "
)
PV_PAGES = [
    "PROCÈS-VERBAL DE DESCRIPTION\nL'an deux mille vingt-six, à la requête de la société BANQUE EXEMPLE, nous, "
    "commissaire de justice, nous sommes transportés au lieu désigné, où étant, nous avons procédé à la description "
    "des biens. L'appartement d'une superficie de 70,10 m² se compose de 4 pièces principales. " + ROOMS * 2,
    "Suite du procès-verbal. Les lieux sont actuellement occupés par un tiers qui déclare occuper les lieux sans "
    "bail. " + ROOMS * 2,
]
LEASE_PAGES = [
    "CONTRAT DE BAIL D'HABITATION\nLe bailleur donne en location au preneur, qui accepte, le logement décrit "
    "ci-après, d'une surface habitable de 58 m², comprenant 2 pièces principales. Le bien est loué pour une durée de "
    "trois ans moyennant un loyer mensuel de 650 euros. Le preneur s'oblige à user paisiblement des locaux, à payer "
    "le loyer et les charges aux termes convenus, à répondre des dégradations survenues pendant la durée du contrat "
    "et à prendre à sa charge l'entretien courant du logement. Le bailleur s'oblige à délivrer un logement décent, à "
    "assurer la jouissance paisible du logement et à entretenir les locaux en état de servir à l'usage prévu. "
    "Le loyer sera révisé chaque année à la date anniversaire du contrat selon la variation de l'indice de référence "
    "des loyers publié par l'institut national de la statistique. Les charges récupérables seront payées par "
    "provisions mensuelles avec régularisation annuelle sur justificatifs. " * 2,
    "Conditions particulières du bail. Le preneur versera un dépôt de garantie de 650 euros. Le bailleur remettra "
    "les clés à la prise d'effet du bail. Un état des lieux sera établi contradictoirement lors de la remise et de la "
    "restitution des clés. Le preneur ne pourra ni céder le contrat ni sous-louer le logement sans l'accord écrit du "
    "bailleur. Le contrat est reconduit tacitement à son terme pour une durée de trois ans, sauf congé donné dans les "
    "formes et délais prévus par la loi. " * 3,
]
DIAGNOSTIC = (
    "DOSSIER DE DIAGNOSTIC TECHNIQUE\nRapport n° {n}. Diagnostic de performance énergétique : classe D, émissions de "
    "gaz à effet de serre : classe B. Surface habitable retenue pour le diagnostic : 68 m². Constat de risque "
    "d'exposition au plomb : néant. Repérage des matériaux contenant de l'amiante : absence de matériaux de la liste "
    "A et B. État de l'installation intérieure d'électricité : anomalies relevées, mise à la terre à contrôler, "
    "dispositif différentiel absent sur un circuit. État de l'installation intérieure de gaz : sans objet. "
    "Les conclusions du présent rapport sont valables à la date de la visite et pour les seules parties visitées. "
    "L'opérateur a été certifié par un organisme accrédité ; son attestation d'assurance est jointe au dossier. "
    "Les parties non visitées, faute d'accès, sont listées en fin de rapport. Méthode de calcul conventionnelle, "
    "consommations estimées pour un usage standard, hors usages spécifiques. " * 2
)
CADASTRE = (
    "RELEVÉ DE PROPRIÉTÉ ET EXTRAIT CADASTRAL\nCommune d'Exempleville, section ZC numéro {n}, contenance de 00 ha 21 a "
    "07 ca, nature : terre. Document cadastral annexé à titre d'information, sans valeur de titre de propriété. "
    "Feuille {n}, échelle d'origine au millième, plan édité par le service du cadastre. Les limites figurant au plan "
    "ne sont pas garanties ; seul un bornage contradictoire peut les établir. " * 5
)
HYPOTHEQUES = (
    "ÉTAT HYPOTHÉCAIRE\nRéponse du service de la publicité foncière d'Exempleville, formalité n° {n}. Inscription "
    "d'hypothèque conventionnelle au profit de la société BANQUE EXEMPLE, publiée pour sûreté d'un prêt. "
    "Commandement valant saisie publié. Aucune autre formalité n'est révélée sur les biens à la date de "
    "la réponse. Le présent état est délivré pour la période de cinquante années précédant la demande. " * 5
)


def _clause_page(first: int) -> str:
    """Une page de clauses types : ``CLAUSES_PER_PAGE`` articles qui se suivent, numérotés à partir de ``first``."""
    return "\n".join(
        ARTICLES[(first + offset) % len(ARTICLES)].format(n=first + offset + 1) for offset in range(CLAUSES_PER_PAGE)
    )


def _noisy(text: str) -> str:
    """Texte d'une page scannée tel que l'OCR le rend : accents perdus, titres en capitales aux lettres espacées et
    O lus 0."""
    plain = text.translate(str.maketrans("éèêàâùûîôçÉÈÀ", "eeeaauuiocEEA"))

    def spaced(match: re.Match[str]) -> str:
        return " ".join(match.group(0).replace("O", "0"))

    return re.sub(r"\b[A-Z]{5,}\b", spaced, plain)


def _truth(document: Document, field_name: str, value: object, fragment: str, *pages: int) -> None:
    source = pages[-1]
    document.truths.append(
        Truth(field_name, value, tuple(pages), source, _noisy(fragment) if source in document.scanned else fragment)
    )


def _fill(document: Document, first: int, last: int, factory: Callable[[int], str]) -> None:
    for number in range(first, last + 1):
        document.pages[number] = factory(number)


def _annexes(document: Document, first: int, last: int, *, scanned_every: int = 4) -> None:
    """Annexes : titre, procès-verbal, bail, puis diagnostics, cadastre et état hypothécaire (une page sur
    ``scanned_every`` scannée)."""
    document.pages[first] = ANNEX_HEADING
    document.pages[first + 1], document.pages[first + 2] = PV_PAGES
    document.pages[first + 3], document.pages[first + 4] = LEASE_PAGES
    kinds = (DIAGNOSTIC, CADASTRE, HYPOTHEQUES)
    _fill(document, first + 5, last, lambda number: kinds[number % 3].format(n=number))
    document.scanned.update(range(first + 5, last + 1, scanned_every))


def cahier_30(*, sommaire: bool = False) -> Document:
    """Appartement ; surface à cheval sur les pages 4 et 5 ; occupation sur une page scannée ; terrain absent."""
    document = Document("cahier_30_sommaire" if sommaire else "cahier_30", {})
    document.pages[1] = COVER
    document.pages[2] = (
        "MISE À PRIX\nLes biens et droits immobiliers ci-après désignés seront adjugés à l'audience du juge de "
        "l'exécution sur la mise à prix de 85 000 € (quatre-vingt-cinq mille euros), outre les charges, clauses et "
        "conditions du présent cahier.\n" + PROCEDURE
    )
    document.pages[3] = SOMMAIRE if sommaire else PROCEDURE
    document.pages[4] = (
        "DÉSIGNATION DES BIENS ET DROITS IMMOBILIERS MIS EN VENTE\nSur la commune d'Exempleville, dans un ensemble "
        "immobilier en copropriété, le lot numéro 14 : un appartement de type T3 situé au deuxième étage, comprenant "
        "entrée, séjour, cuisine, deux chambres, salle d'eau et WC. L'appartement compte 3 pièces principales. "
        + DEPENDANCES + " Les mesures ont été prises par un géomètre ; l'appartement présente une superficie privative "
        "de"
    )
    document.pages[5] = (
        "64,35 m² selon le certificat de mesurage établi au titre de la loi Carrez et annexé au présent cahier. Le "
        "lot comprend en outre une cave au sous-sol, sans surface déclarée. " + DEPENDANCES
    )
    document.pages[6] = (
        "OCCUPATION\nLe bien est actuellement libre de toute occupation. Les clés seront remises à l'acquéreur par le "
        "séquestre après la vente."
    )
    document.scanned.add(6)
    _fill(document, 7, 14, lambda number: _clause_page(CLAUSES_PER_PAGE * (number - 7)))
    _annexes(document, 15, 30)
    _truth(document, "starting_price_eur", 85000, "mise à prix de 85 000 €", 2)
    _truth(document, "property_type", "apartment", "un appartement de type T3", 4)
    _truth(document, "rooms_count", 3, "L'appartement compte 3 pièces principales", 4)
    _truth(document, "surface_m2", 64.35, "64,35 m² selon le certificat de mesurage", 4, 5)
    _truth(document, "occupancy_status", "vacant", "Le bien est actuellement libre de toute occupation", 6)
    document.absent = ("land_surface_m2",)
    return document


def cahier_80() -> Document:
    """Maison avec terrain ; nombre de pièces absent ; bien loué."""
    document = Document("cahier_80", {}, ligatures=True)
    document.pages[1] = COVER
    document.pages[2] = PROCEDURE
    document.pages[3] = (
        "MISE À PRIX\nLes biens ci-après désignés seront adjugés sur la mise à prix de 120 000 euros (cent vingt "
        "mille euros), frais en sus.\n" + PROCEDURE
    )
    _fill(document, 4, 5, lambda number: _clause_page(CLAUSES_PER_PAGE * number))
    document.pages[6] = (
        "DÉSIGNATION DES BIENS\nSur la commune d'Exempleville : une maison d'habitation élevée d'un étage sur "
        "sous-sol, avec jardin. La maison dispose d'une surface habitable de 112 m² selon le mesurage annexé. "
        "Le terrain est cadastré section ZC numéro 45 pour une contenance de 00 ha 12 a 30 ca. " + DEPENDANCES
    )
    document.pages[7] = (
        "SITUATION LOCATIVE\nLe bien est loué à usage d'habitation depuis une date antérieure au commandement, "
        "moyennant un loyer mensuel de 700 euros. Le bail et ses avenants sont tenus à la disposition des "
        "enchérisseurs au cabinet de l'avocat poursuivant."
    )
    _fill(document, 8, 25, lambda number: _clause_page(CLAUSES_PER_PAGE * number))
    _annexes(document, 26, 80)
    _truth(document, "starting_price_eur", 120000, "sur la mise à prix de 120 000 euros", 3)
    _truth(document, "property_type", "house", "une maison d'habitation élevée d'un étage", 6)
    _truth(document, "surface_m2", 112, "une surface habitable de 112 m²", 6)
    # Contenance écrite seulement en hectares, ares et centiares : 1 230 m².
    _truth(document, "land_surface_m2", 1230, "Le terrain est cadastré section ZC numéro 45", 6)
    _truth(document, "occupancy_status", "rented", "Le bien est loué à usage d'habitation", 7)
    document.absent = ("rooms_count",)
    return document


def cahier_169() -> Document:
    """Appartement ; désignation au milieu des clauses ; occupation sur une page scannée ; terrain absent."""
    document = Document("cahier_169", {}, ligatures=True)
    document.pages[1] = COVER
    document.pages[2] = (
        "MISE À PRIX\nL'adjudication aura lieu sur la mise à prix de 95 000 € (quatre-vingt-quinze mille euros), "
        "outre les charges.\n" + PROCEDURE
    )
    _fill(document, 3, 13, lambda number: _clause_page(CLAUSES_PER_PAGE * number))
    document.pages[14] = (
        "DÉSIGNATION\nDans un immeuble collectif à Exempleville, un appartement de type F2, "
        "comprenant entrée, séjour, cuisine, une chambre, salle de bains. Il est composé de 2 pièces principales. "
        "La superficie privative de ce lot est de 47,80 m² au sens de la loi Carrez. " + DEPENDANCES
    )
    _fill(document, 15, 15, lambda number: _clause_page(CLAUSES_PER_PAGE * number))
    document.pages[16] = (
        "OCCUPATION DES LIEUX\nLe bien est occupé par la partie saisie et sa famille, à titre de résidence principale. "
        "Aucun bail n'a été porté à la connaissance du poursuivant."
    )
    document.scanned.add(16)
    _fill(document, 17, 35, lambda number: _clause_page(CLAUSES_PER_PAGE * number))
    _annexes(document, 36, 169)
    _truth(document, "starting_price_eur", 95000, "sur la mise à prix de 95 000 €", 2)
    _truth(document, "property_type", "apartment", "un appartement de type F2", 14)
    _truth(document, "rooms_count", 2, "Il est composé de 2 pièces principales", 14)
    _truth(document, "surface_m2", 47.8, "La superficie privative de ce lot est de 47,80 m²", 14)
    _truth(document, "occupancy_status", "occupied", "Le bien est occupé par la partie saisie", 16)
    document.absent = ("land_surface_m2",)
    return document


def documents() -> list[Document]:
    return [cahier_30(), cahier_30(sommaire=True), cahier_80(), cahier_169()]


def pdf_bytes(document: Document) -> bytes:
    """Le PDF : texte natif, sauf les pages scannées, sans texte, lues par l'OCR simulé."""
    pdf = pymupdf.open()
    for number in range(1, max(document.pages) + 1):
        page = pdf.new_page()
        if number in document.scanned:
            page.draw_rect(pymupdf.Rect(40, 40, 555, 800), color=(0.8, 0.8, 0.8))
            continue
        body = html.escape(document.pages[number]).replace("\n", "<br>")
        # Police par défaut (ligatures « ﬁ », « ﬂ » dans le texte natif), ou à chasse fixe (sans ligature).
        font = "" if document.ligatures else " font-family: monospace;"
        page.insert_htmlbox(pymupdf.Rect(40, 40, 555, 800), body, css=f"* {{font-size: 8px;{font}}}")
    content = pdf.tobytes(garbage=3, deflate=True)
    pdf.close()
    return content


# --- Modèles simulés ---------------------------------------------------------------------------------------------

_PAGE_RE = re.compile(r'<page number="(\d+)">\n(.*?)\n</page>', re.DOTALL)


def _prompt_pages(prompt: str) -> dict[int, str]:
    return {int(number): text for number, text in _PAGE_RE.findall(prompt)}


def _fact(field_name: str, value: object, citation: str, page: int) -> dict[str, object]:
    return {
        "fact_key": field_name,
        "proposed_value": {"value": value},
        "display_value": str(value),
        "evidence_excerpt": citation,
        "source_page": page,
        "confidence": 0.95,
    }


def _citation(page_text: str, fragment: str) -> str | None:
    """La citation qu'un bon modèle recopierait : du début de ``fragment`` à la fin de sa phrase, dans le texte reçu
    (ligatures et espaces du texte reçu tolérées, comme pour le worker : ``grounded_span``)."""
    span = grounded_span(page_text, fragment)
    if span is None:
        return None
    end = page_text.find(". ", span[1])
    return page_text[span[0] : end if end >= 0 else len(page_text)].strip()


def ideal_model(document: Document) -> Callable[[str, str], dict[str, object]]:
    """Sortie simulée d'un modèle exact : chaque valeur de vérité dont la page de citation est dans la fenêtre."""

    def respond(_system: str, user: str) -> dict[str, object]:
        pages = _prompt_pages(user)
        facts = []
        for truth in document.truths:
            citation = _citation(pages.get(truth.source_page, ""), truth.fragment)
            if citation:
                facts.append(_fact(truth.field, truth.value, citation, truth.source_page))
        return {"facts": facts}

    return respond


_FOLLOWER_PATTERNS: tuple[tuple[str, re.Pattern[str], Callable[[re.Match[str]], object]], ...] = (
    ("surface_m2", re.compile(r"(\d+(?:,\d+)?) ?m²"), lambda match: float(match.group(1).replace(",", "."))),
    ("rooms_count", re.compile(r"(\d+) pièces"), lambda match: int(match.group(1))),
    (
        "land_surface_m2",
        re.compile(r"contenance de (\d+) ha (\d+) a (\d+) ca"),
        lambda match: int(match.group(1)) * 10_000 + int(match.group(2)) * 100 + int(match.group(3)),
    ),
    (
        "starting_price_eur",
        re.compile(r"mise à prix(?: de| :)? ([\d  ]+) ?(?:€|euros)"),
        lambda match: int(re.sub(r"\D", "", match.group(1))),
    ),
    ("occupancy_status", re.compile(r"libre de (?:toute )?(?:location et d')?occupation"), lambda _match: "vacant"),
    ("occupancy_status", re.compile(r"\blouée?s?\b"), lambda _match: "rented"),
    ("occupancy_status", re.compile(r"\boccupée?s?\b"), lambda _match: "occupied"),
)


def follower_model(_document: Document) -> Callable[[str, str], dict[str, object]]:
    """Sortie simulée pessimiste : chaque valeur que les motifs lisent sur chaque page reçue, avec sa phrase."""

    def respond(_system: str, user: str) -> dict[str, object]:
        facts: list[dict[str, object]] = []
        for page, text in _prompt_pages(user).items():
            for sentence in re.split(r"(?<=[.;])\s+", text):
                for field_name, pattern, read in _FOLLOWER_PATTERNS:
                    for match in pattern.finditer(sentence):
                        facts.append(_fact(field_name, read(match), sentence[:400], page))
        return {"facts": facts[:12]}

    return respond


MODEL_FACTORIES = {"modele_ideal": ideal_model, "suiveur": follower_model}


# --- Base simulée et lecture par le vrai worker ------------------------------------------------------------------


class FakeSupabase:
    """Une pièce et sa ligne d'extraction, servies comme par PostgREST ; seules les requêtes du worker répondent."""

    def __init__(self, document: Document, content: bytes) -> None:
        self.content = content
        self.asset = {
            "id": f"bench-{document.name}",
            "case_id": "bench-case",
            "message_id": "bench-message",
            "sale_id": "bench-sale",
            "storage_bucket": "information-agent-evidence",
            "storage_path": f"bench-case/bench-message/{document.name}/cahier-des-conditions-de-vente.pdf",
            "original_filename": "cahier-des-conditions-de-vente.pdf",
            "mime_type": "application/pdf",
            "size_bytes": len(content),
            "sha256": hashlib.sha256(content).hexdigest(),
            "metadata": {},
        }
        self.row: dict[str, Any] = {
            "id": f"bench-extraction-{document.name}",
            "asset_id": self.asset["id"],
            "case_id": "bench-case",
            "message_id": "bench-message",
            "sale_id": "bench-sale",
            "status": "queued",
            "attempts": 0,
            "metadata": {},
            "pages": [],
            "extracted_text": None,
            "extracted_facts": [],
            "summary": None,
        }
        self.unexpected: list[str] = []

    def handle(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        method = request.method
        if method == "GET" and path.endswith("/rest/v1/information_agent_evidence_assets"):
            return httpx.Response(200, json=[self.asset])
        if method == "GET" and path.endswith(self.asset["storage_path"]):
            return httpx.Response(200, content=self.content)
        if method == "GET" and path.endswith("/rest/v1/information_agent_cases"):
            return httpx.Response(200, json=[{"status": "review"}])
        if method == "GET" and path.endswith("/rest/v1/information_agent_messages"):
            return httpx.Response(200, json=[{"metadata": {"ai_provider_id": llm_provider()}}])
        if method == "GET" and path.endswith("/rest/v1/auction_sales"):
            return httpx.Response(200, json=[{}])
        if method == "POST" and path.endswith("/rest/v1/information_agent_fact_candidates"):
            return httpx.Response(201, json=[])
        if method == "PATCH" and path.endswith("/rest/v1/information_agent_evidence_extractions"):
            self.row.update(json.loads(request.content))
            return httpx.Response(204)
        if method == "PATCH" and path.endswith("/rest/v1/information_agent_cases"):
            return httpx.Response(204)
        self.unexpected.append(f"{method} {path}")
        return httpx.Response(500)


class BenchError(RuntimeError):
    """Le worker a fait autre chose que ce que le banc sait simuler."""


def read_document(document: Document, content: bytes, *, mode: str, model: str) -> tuple[dict[str, Any], int, int]:
    """Lecture d'une pièce par le vrai worker, passage après passage : la ligne finale, les appels et les passages."""
    fake = FakeSupabase(document, content)
    calls = 0
    respond = MODEL_FACTORIES[model](document)

    def counted(_key: str, system: str, user: str) -> Mapping[str, object]:
        nonlocal calls
        calls += 1
        return respond(system, user)

    client = StubModelClient(counted)
    settings = {
        "information_agent_evidence_ocr_enabled": True,
        "information_agent_evidence_semantic_enabled": True,
        "information_agent_page_filter_enabled": mode == "filtre",
    }
    scanned = {number: _noisy(document.pages[number]) for number in document.scanned}

    def simulated_ocr(page: pymupdf.Page, fallback: str, **_kwargs: object) -> tuple[str, str, float]:
        text = scanned.get(page.number + 1)
        return (text, "ocr_pymupdf", 0.74) if text else (fallback, "fallback_text", 0.0)

    passes = 0
    with (
        mock.patch.object(evidence, "load_settings", lambda: settings),
        mock.patch.object(evidence, "_ocr_pdf_page", simulated_ocr),
        mock.patch.object(llm_client, "create_llm_client", lambda: client),
        mock.patch.object(page_filter, "_today", lambda: BENCH_DATE),
        httpx.Client(transport=httpx.MockTransport(fake.handle)) as http,
    ):
        while passes == 0 or fake.row["status"] == "queued":
            if passes >= MAX_PASSES:
                raise BenchError(f"{document.name} / {mode} / {model} : la lecture ne finit pas")
            passes += 1
            fake.row.update(status="processing", attempts=fake.row["attempts"] + 1, locked_at=f"bench-{passes}")
            evidence._process_job(http, BASE_URL, "bench-key", json.loads(json.dumps(fake.row)))
            if client.harness_error or fake.unexpected or fake.row["status"] not in {"queued", "completed"}:
                detail = client.harness_error or fake.unexpected or fake.row.get("error_message")
                raise BenchError(f"{document.name} / {mode} / {model} : {detail}")
    return fake.row, calls, passes


# --- Mesures -----------------------------------------------------------------------------------------------------


def _same(field_name: str, left: object, right: object) -> bool:
    if isinstance(left, (int, float)) and isinstance(right, (int, float)) and not isinstance(left, bool):
        return abs(float(left) - float(right)) < 1e-6
    return left == right


def publishable(row: Mapping[str, Any], fact: Mapping[str, Any]) -> bool:
    """Conditions d'un fait d'une pièce jointe vérifiables sur la ligne d'extraction (miroir pour le banc de
    ``app_private.information_agent_auto_publication_source_blocks``, 20261212100200) : lecture complète par l'IA et
    page source lue par elle, fait de l'IA avec citation, champ et type de pièce des listes fermées, aucune consigne,
    page hors des annexes procès-verbal ou bail, aucun motif de relecture, aucune autre valeur dans la pièce (valeurs
    des règles gardées à part comprises) hors de ses pages exclues (20261212100300). Les conditions du dossier, de la
    fiche et le verdict de Haiku n'y sont pas."""
    reading = row["metadata"].get("reading") or {}
    lists = AUTO_PUBLICATION_CLOSED_LISTS
    key = fact["fact_key"]
    value = fact["proposed_value"].get("value")
    excerpt = str(fact.get("evidence_excerpt") or "").strip()
    if (
        row["status"] != "completed"
        or reading.get("complete") is not True
        or fact.get("source_page") not in (reading.get("model_pages") or [])
        or not str(fact.get("extraction_method") or "").startswith("semantic")
        or not excerpt
        or key not in lists.fields
        or (key == "occupancy_status" and value not in lists.occupancy_values)
        or row.get("document_kind") not in lists.document_kinds
        or reading.get("prompt_injection_seen") is not False
        or source_page_in_pv_or_lease(reading, fact.get("source_page"), excerpt)
        or fact.get("review_reasons")
    ):
        return False
    # Autre valeur de la pièce (faits gardés, qui sont aussi ses faits proposés, et valeurs des règles gardées à part),
    # sauf une valeur lue sur une page exclue de la pièce (migration 20261212100300).
    others = [*(row.get("extracted_facts") or []), *(row["metadata"].get("rule_signals") or [])]
    return all(
        _same(key, (other.get("proposed_value") or {}).get("value"), value)
        or page_excluded_from_piece(reading, other.get("source_page"))
        for other in others
        if other.get("fact_key") == key
    )


def measure(document: Document, row: Mapping[str, Any], calls: int, passes: int) -> dict[str, Any]:
    reading = row["metadata"].get("reading") or {}
    page_filter_reading = reading.get("page_filter")
    retained = set(page_filter_reading["retained"]) if page_filter_reading else {
        page["page"] for page in row["pages"] if page.get("chars")
    }
    excluded_a = {
        page: reason
        for reason in ("annex", "pv_or_lease", "named_occupant", "no_text")
        for page in ((page_filter_reading or {}).get("excluded") or {}).get(reason, [])
    }
    facts = row.get("extracted_facts") or []
    model_facts = [fact for fact in facts if str(fact.get("extraction_method") or "").startswith("semantic")]
    published = [fact for fact in facts if publishable(row, fact)]
    truths = {truth.field: truth for truth in document.truths}
    fields: dict[str, Any] = {}
    for field_name in FIELDS:
        truth = truths.get(field_name)
        pages = list(truth.pages) if truth else []
        publishable_values = [fact["proposed_value"]["value"] for fact in published if fact["fact_key"] == field_name]
        fields[field_name] = {
            "verite": truth.value if truth else None,
            "pages_verite": pages,
            "pages_verite_retenues": [page for page in pages if page in retained],
            "pages_verite_exclues_a": {str(page): excluded_a[page] for page in pages if page in excluded_a},
            "trouvee_par_ia": bool(truth)
            and any(fact["fact_key"] == field_name and _same(field_name, fact["proposed_value"]["value"], truth.value)
                    for fact in model_facts),
            "valeurs_ia": sorted({json.dumps(fact["proposed_value"]["value"]) for fact in model_facts
                                  if fact["fact_key"] == field_name}),
            "publiable_vraie": bool(truth)
            and any(_same(field_name, value, truth.value) for value in publishable_values),
            "fausses_publiables": sorted({json.dumps(value) for value in publishable_values
                                          if not truth or not _same(field_name, value, truth.value)}),
        }
    truth_pages = [page for value in fields.values() for page in value["pages_verite"] if page not in excluded_a]
    kept = [page for page in truth_pages if page in retained]
    return {
        "pages": max(document.pages),
        "complete": reading.get("complete"),
        "fenetres": reading.get("model_windows"),
        "appels": calls,
        "passages": passes,
        "pages_lues_par_ia": len(reading.get("model_pages") or []),
        "page_filter": page_filter_reading,
        "rappel_filtre": round(len(kept) / len(truth_pages), 4) if truth_pages else None,
        "fausses_valeurs_publiables": sum(len(value["fausses_publiables"]) for value in fields.values()),
        # Valeurs de vérité d'un champ publiable (toutes dans le corps du cahier), et celles devenues publiables.
        "valeurs_publiables_attendues": sorted(truth.field for truth in document.truths if truth.field in PUBLISHABLE),
        "valeurs_publiables_trouvees": sorted(name for name, value in fields.items() if value["publiable_vraie"]),
        "champs": fields,
    }


def build_report() -> dict[str, Any]:
    entries: dict[str, Any] = {}
    for document in documents():
        content = pdf_bytes(document)
        per_model: dict[str, Any] = {}
        for model in MODELS:
            per_mode = {
                mode: measure(document, *read_document(document, content, mode=mode, model=model)) for mode in MODES
            }
            before, after = per_mode["tout_lire"]["appels"], per_mode["filtre"]["appels"]
            per_model[model] = {
                **per_mode,
                "reduction_appels": round(1 - after / before, 4) if before else None,
            }
        entries[document.name] = {
            "pages_scannees": sorted(document.scanned),
            "valeurs_absentes": list(document.absent),
            "modeles": per_model,
        }
    totals = {}
    for model in MODELS:
        before = sum(entries[name]["modeles"][model]["tout_lire"]["appels"] for name in MAIN_DOCUMENTS)
        after = sum(entries[name]["modeles"][model]["filtre"]["appels"] for name in MAIN_DOCUMENTS)
        totals[model] = {
            "appels_tout_lire": before,
            "appels_filtre": after,
            "reduction_appels": round(1 - after / before, 4),
        }
    return {
        "format": REPORT_FORMAT,
        "_comment": (
            "Banc du filtre des pages : cahiers SYNTHÉTIQUES, sorties du modèle SIMULÉES (aucun appel payant), OCR "
            "simulé. « rappel_filtre » : pages de vérité retenues par le filtre (échantillon exclu) sur les pages de "
            "vérité hors des exclusions A (jamais publiables, « pages_verite_exclues_a »). « publiable » : conditions "
            "d'une pièce jointe vérifiables sur la ligne d'extraction (voir publishable()). Baisse des appels mesurée "
            "sur le total des trois cahiers principaux (décision du propriétaire du 30/11/2026) : le cahier de 30 pages "
            "seul baisse moins, l'échantillon de contrôle (jusqu'au 31/12/2026) y coûtant une fenêtre."
        ),
        "date_du_banc": BENCH_DATE.isoformat(),
        "seuils": {
            "rappel_filtre_min": MIN_FILTER_RECALL,
            "fausses_valeurs_publiables_max": MAX_FALSE_PUBLISHABLE,
            "reduction_appels_min": MIN_CALL_REDUCTION,
            "reduction_appels_mesuree_sur": "total des cahiers principaux",
            "valeurs_publiables_trouvees": "toutes les valeurs de vérité du corps (modele_ideal, deux modes)",
            "cahiers": list(MAIN_DOCUMENTS),
        },
        "cahiers": entries,
        "cahiers_principaux": totals,
    }


def threshold_failures(report: Mapping[str, Any]) -> list[str]:
    """Seuils non tenus : rappel du filtre, fausses valeurs publiables (chaque cahier, les deux modes), valeurs
    publiables trouvées (modèle exact, chaque cahier, les deux modes : toute valeur de vérité du corps) et baisse des
    appels (ensemble des cahiers principaux)."""
    failures: list[str] = []
    for name, entry in report["cahiers"].items():
        for mode in MODES:
            ideal = entry["modeles"]["modele_ideal"][mode]
            missing = sorted(set(ideal["valeurs_publiables_attendues"]) - set(ideal["valeurs_publiables_trouvees"]))
            if missing:
                failures.append(f"{name} / modele_ideal / {mode} : valeurs non publiables {missing}")
        for model, result in entry["modeles"].items():
            filtered = result["filtre"]
            recall = filtered["rappel_filtre"]
            if recall is not None and recall < MIN_FILTER_RECALL:
                failures.append(f"{name} / {model} : rappel du filtre {recall}")
            for mode in MODES:
                false = result[mode]["fausses_valeurs_publiables"]
                if false > MAX_FALSE_PUBLISHABLE:
                    failures.append(f"{name} / {model} / {mode} : {false} fausse(s) valeur(s) publiable(s)")
    for model, total in report["cahiers_principaux"].items():
        if total["reduction_appels"] < MIN_CALL_REDUCTION:
            failures.append(f"cahiers principaux / {model} : baisse des appels {total['reduction_appels']}")
    return failures


def serialize(payload: Mapping[str, Any]) -> str:
    return json.dumps(payload, ensure_ascii=False, indent=1, sort_keys=True) + "\n"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--write", action="store_true", help="réécrit le rapport du banc")
    args = parser.parse_args(argv)
    content = serialize(build_report())
    if args.write:
        REPORT_FILE.parent.mkdir(parents=True, exist_ok=True)
        REPORT_FILE.write_text(content, "utf-8")
        print(f"écrit : {REPORT_FILE.relative_to(PIPELINE_ROOT)}")
    elif not REPORT_FILE.is_file() or REPORT_FILE.read_text("utf-8") != content:
        print("Rapport du banc périmé (relancer avec --write) :", REPORT_FILE.relative_to(PIPELINE_ROOT))
        return 1
    failures = threshold_failures(json.loads(content))
    for failure in failures:
        print("Seuil non tenu :", failure)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main())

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
import random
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
from src import information_agent_auto_publication_arbiter as arbiter  # noqa: E402
from src import information_agent_evidence as evidence  # noqa: E402
from src import information_agent_evidence_page_filter as page_filter  # noqa: E402
from src.citation_grounding import grounded_span  # noqa: E402
from src.config import ANTHROPIC_PROVIDER  # noqa: E402
from src.enrichment import llm_client  # noqa: E402
from src.information_agent_auto_publication_lists import AUTO_PUBLICATION_CLOSED_LISTS  # noqa: E402
from src.information_agent_semantic import validate_semantic_facts  # noqa: E402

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
    # Nul : la valeur doit devenir publiable ; sinon le motif mesuré qui l'en empêche (contradiction voulue, limite du
    # validateur de la lecture par l'IA, défaut connu).
    expected: str | None = None


@dataclass
class Document:
    name: str
    pages: dict[int, str]
    scanned: set[int] = field(default_factory=set)
    truths: list[Truth] = field(default_factory=list)
    absent: tuple[str, ...] = ()
    # Police à ligatures (« ﬁ », « ﬂ ») : le texte natif les garde, la citation de l'IA ne les a pas.
    ligatures: bool = False
    # Formulation tirée pour chaque champ (rang dans sa liste de variantes).
    variants: dict[str, int] = field(default_factory=dict)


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


def _truth(
    document: Document, field_name: str, value: object, fragment: str, *pages: int, expected: str | None = None
) -> None:
    source = pages[-1]
    fragment = _noisy(fragment) if source in document.scanned else fragment
    document.truths.append(Truth(field_name, value, tuple(pages), source, fragment, expected))


def _fill(document: Document, first: int, last: int, factory: Callable[[int], str]) -> None:
    for number in range(first, last + 1):
        document.pages[number] = factory(number)


def _pv_pages(occupancy: str) -> list[str]:
    """Procès-verbal annexé : une autre surface et un autre nombre de pièces (page de procès-verbal, jamais une
    contradiction), et l'occupation constatée (``occupancy`` : une contradiction si elle diffère du cahier)."""
    return [
        "PROCÈS-VERBAL DE DESCRIPTION\nL'an deux mille vingt-six, à la requête de la société BANQUE EXEMPLE, nous, "
        "commissaire de justice, nous sommes transportés au lieu désigné, où étant, nous avons procédé à la "
        "description des biens. L'appartement d'une superficie de 70,10 m² se compose de 4 pièces principales. "
        + ROOMS * 2,
        "Suite du procès-verbal. " + occupancy + " " + ROOMS * 2,
    ]


def _diagnostic(carrez: str) -> str:
    """Dossier de diagnostic technique annexé : sa surface (« attestation Carrez ») compte comme une autre valeur."""
    return DIAGNOSTIC.replace("68 m²", f"{carrez} m²")


def _annexes(
    document: Document, first: int, last: int, *, occupancy: str, lease: bool, carrez: str, scanned_every: int = 4
) -> None:
    """Annexes : titre, procès-verbal, bail (``lease``), puis diagnostics (surface ``carrez``), cadastre et état
    hypothécaire (une page sur ``scanned_every`` scannée)."""
    document.pages[first] = ANNEX_HEADING
    document.pages[first + 1], document.pages[first + 2] = _pv_pages(occupancy)
    after = first + 3
    if lease:
        document.pages[first + 3], document.pages[first + 4] = LEASE_PAGES
        after = first + 5
    kinds = (_diagnostic(carrez), CADASTRE, HYPOTHEQUES)
    _fill(document, after, last, lambda number: kinds[number % 3].format(n=number))
    document.scanned.update(range(after, last + 1, scanned_every))


# Formulations tirées au hasard (graine du cahier), dont certaines sans le mot attendu par le filtre ; ``None`` : le
# validateur de la lecture par l'IA la retient, sinon le motif mesuré qui l'empêche d'être publiée.
PRICE_VARIANTS = (
    ("sur la mise à prix de {value} €", "Les biens seront adjugés sur la mise à prix de {value} € outre les charges.", None),
    ("Mise à prix : {value} euros", "Mise à prix : {value} euros, frais en sus.", None),
    ("prix de départ de {value} euros", "Les enchères s'ouvriront sur le prix de départ de {value} euros fixé par le "
     "poursuivant.", None),
)
VACANT_VARIANTS = (
    ("Le bien est actuellement libre de toute occupation", "Le bien est actuellement libre de toute occupation.", None),
    ("Le logement est inoccupé à ce jour", "Le logement est inoccupé à ce jour.", None),
    # Formulations nouvelles : lues, jamais publiées sans relecture (contrôle aveugle de la PR #601).
    ("Les lieux sont libres de toute personne", "Les lieux sont libres de toute personne et de tout bien.",
     "validator_limit"),
    ("Le bien est vide de tout occupant", "Le bien est vide de tout occupant.", "validator_limit"),
)
RENTED_VARIANTS = (
    ("Le bien est loué suivant bail d'habitation", "Le bien est loué suivant bail d'habitation consenti avant le "
     "commandement, moyennant un loyer mensuel de 700 euros.", None),
    ("Le bien est loué à usage d'habitation", "Le bien est loué à usage d'habitation, moyennant un loyer mensuel de "
     "700 euros.", None),
    # Formulation nouvelle : lue, jamais publiée sans relecture (contrôle aveugle de la PR #601).
    ("Le bien fait l'objet d'un bail d'habitation en cours", "Le bien fait l'objet d'un bail d'habitation en cours, "
     "moyennant un loyer mensuel de 700 euros.", "validator_limit"),
)
LAND_VARIANTS = (
    ("Le terrain est cadastré section ZC numéro 45", "Le terrain est cadastré section ZC numéro 45 pour une "
     "contenance de 00 ha 12 a 30 ca.", None),
    ("La parcelle d'assiette présente une contenance de 1 230 m²", "La parcelle d'assiette présente une contenance "
     "de 1 230 m².", None),
)


def _pick(document: Document, field_name: str, variants: tuple[tuple[str, str, str | None], ...], value: str):
    choice = random.Random(f"bench:{document.name}:{field_name}").randrange(len(variants))
    fragment, sentence, limit = variants[choice]
    document.variants[field_name] = choice
    return fragment.format(value=value), sentence.format(value=value), limit


def cahier_30(*, sommaire: bool = False) -> Document:
    """Appartement en copropriété ; surface à cheval sur les pages 4 et 5 ; occupation sur une page scannée ;
    procès-verbal qui constate aussi le bien libre, sans bail ; attestation Carrez des diagnostics identique ;
    terrain absent."""
    document = Document("cahier_30_sommaire" if sommaire else "cahier_30", {})
    price, price_sentence, price_limit = _pick(document, "starting_price_eur", PRICE_VARIANTS, "85 000")
    vacant, vacant_sentence, vacant_limit = _pick(document, "occupancy_status", VACANT_VARIANTS, "")
    document.pages[1] = COVER
    document.pages[2] = "MISE À PRIX\n" + price_sentence + "\n" + PROCEDURE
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
    document.pages[6] = "OCCUPATION\n" + vacant_sentence + " Les clés seront remises à l'acquéreur par le séquestre."
    document.scanned.add(6)
    _fill(document, 7, 14, lambda number: _clause_page(CLAUSES_PER_PAGE * (number - 7)))
    _annexes(
        document, 15, 30, occupancy="Les lieux étaient libres de toute occupation lors de notre passage.",
        lease=False, carrez="64,35",
    )
    _truth(document, "starting_price_eur", 85000, price, 2, expected=price_limit)
    _truth(document, "property_type", "apartment", "un appartement de type T3", 4)
    _truth(document, "rooms_count", 3, "L'appartement compte 3 pièces principales", 4)
    _truth(document, "surface_m2", 64.35, "64,35 m² selon le certificat de mesurage", 4, 5)
    _truth(document, "occupancy_status", "vacant", vacant, 6, expected=vacant_limit)
    document.absent = ("land_surface_m2",)
    return document


def cahier_80() -> Document:
    """Maison avec terrain ; pièces décrites sans leur nombre ; bien loué (bail annexé, procès-verbal qui le
    constate) ; attestation Carrez des diagnostics DIFFÉRENTE de la surface du cahier : la surface est bloquée."""
    document = Document("cahier_80", {}, ligatures=True)
    price, price_sentence, price_limit = _pick(document, "starting_price_eur", PRICE_VARIANTS, "120 000")
    rented, rented_sentence, rented_limit = _pick(document, "occupancy_status", RENTED_VARIANTS, "")
    land, land_sentence, land_limit = _pick(document, "land_surface_m2", LAND_VARIANTS, "")
    document.pages[1] = COVER
    document.pages[2] = PROCEDURE
    document.pages[3] = "MISE À PRIX\n" + price_sentence + "\n" + PROCEDURE
    _fill(document, 4, 5, lambda number: _clause_page(CLAUSES_PER_PAGE * number))
    document.pages[6] = (
        "DÉSIGNATION DES BIENS\nSur la commune d'Exempleville : une maison d'habitation élevée d'un étage sur "
        "sous-sol, avec jardin. La maison comprend un séjour, une cuisine et trois chambres. La maison dispose d'une "
        "surface habitable de 112 m² selon le mesurage annexé. " + land_sentence + " " + DEPENDANCES
    )
    document.pages[7] = (
        "SITUATION LOCATIVE\n" + rented_sentence + " Le bail et ses avenants sont tenus à la disposition des "
        "enchérisseurs au cabinet de l'avocat poursuivant."
    )
    _fill(document, 8, 25, lambda number: _clause_page(CLAUSES_PER_PAGE * number))
    _annexes(document, 26, 80, occupancy="Les lieux sont loués à un locataire en place.", lease=True, carrez="68")
    _truth(document, "starting_price_eur", 120000, price, 3, expected=price_limit)
    _truth(document, "property_type", "house", "une maison d'habitation élevée d'un étage", 6)
    _truth(document, "surface_m2", 112, "une surface habitable de 112 m²", 6, expected="diagnostic_carrez_different")
    _truth(document, "land_surface_m2", 1230, land, 6, expected=land_limit)
    _truth(document, "occupancy_status", "rented", rented, 7, expected=rented_limit)
    document.absent = ("rooms_count",)
    return document


def cahier_169() -> Document:
    """Appartement (« le lot numéro 7 » sans le mot copropriété : défaut connu mesuré) ; désignation au milieu des
    clauses ; page 16 « SITUATION DES LIEUX / Les lieux sont libres… » scannée (cas de la revue) ; bail et
    procès-verbal annexés qui la contredisent : l'occupation est bloquée ; attestation Carrez identique ; terrain
    absent."""
    document = Document("cahier_169", {}, ligatures=True)
    price, price_sentence, price_limit = _pick(document, "starting_price_eur", PRICE_VARIANTS, "95 000")
    document.pages[1] = COVER
    document.pages[2] = "MISE À PRIX\n" + price_sentence + "\n" + PROCEDURE
    _fill(document, 3, 13, lambda number: _clause_page(CLAUSES_PER_PAGE * number))
    document.pages[14] = (
        "DÉSIGNATION\nDans un immeuble collectif à Exempleville, le lot numéro 7 : un appartement de type F2, "
        "comprenant entrée, séjour, cuisine, une chambre, salle de bains. Il est composé de 2 pièces principales. "
        "La superficie privative de ce lot est de 47,80 m² au sens de la loi Carrez. " + DEPENDANCES
    )
    _fill(document, 15, 15, lambda number: _clause_page(CLAUSES_PER_PAGE * number))
    document.pages[16] = (
        "SITUATION DES LIEUX\nLes lieux sont libres de toute personne et de tout bien. Les clés seront remises à "
        "l'acquéreur par le séquestre."
    )
    document.scanned.add(16)
    _fill(document, 17, 35, lambda number: _clause_page(CLAUSES_PER_PAGE * number))
    _annexes(
        document, 36, 169, occupancy="Les lieux sont actuellement occupés par un tiers qui déclare occuper les lieux.",
        lease=True, carrez="47,80",
    )
    _truth(document, "starting_price_eur", 95000, price, 2, expected=price_limit)
    _truth(document, "property_type", "apartment", "un appartement de type F2", 14)
    _truth(document, "rooms_count", 2, "Il est composé de 2 pièces principales", 14, expected="lot_unverified_known_defect")
    _truth(document, "surface_m2", 47.8, "La superficie privative de ce lot est de 47,80 m²", 14)
    _truth(document, "occupancy_status", "vacant", "Les lieux sont libres de toute personne", 16,
           expected="annex_occupancy_contradiction")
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
        if method == "GET" and path.endswith("/rest/v1/rpc/sales_excluded_from_document_reading"):
            # Aucune vente du banc n'est exclue de la lecture des pièces.
            return httpx.Response(200, json=[])
        if method == "GET" and path.endswith(self.asset["storage_path"]):
            return httpx.Response(200, content=self.content)
        if method == "GET" and path.endswith("/rest/v1/information_agent_cases"):
            return httpx.Response(200, json=[{"status": "review"}])
        if method == "GET" and path.endswith("/rest/v1/information_agent_messages"):
            return httpx.Response(200, json=[{"metadata": {"ai_provider_id": ANTHROPIC_PROVIDER}}])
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
    """Le fait passe-t-il les conditions de sa source ? Appel direct du test à blanc de l'arbitre
    (``information_agent_auto_publication_arbiter._source_blocks``, concordance avec la base testée), servi en mémoire
    par la ligne d'extraction du banc ; les faits gardés de la pièce sont aussi ses faits proposés du message. Seuls
    les champs publiables comptent. Les conditions du dossier, de la fiche et le verdict de Haiku n'y sont pas."""
    key = fact["fact_key"]
    value = arbiter._judged_value(key, fact.get("proposed_value"))
    if key not in AUTO_PUBLICATION_CLOSED_LISTS.fields or value is None:
        return False
    metadata = row["metadata"]
    candidates = [
        {
            "id": f"fact-{index}",
            "message_id": "bench-message",
            "sale_id": "bench-sale",
            "evidence_asset_id": "bench-piece",
            "status": "pending",
            **item,
            "metadata": {"review_reasons": item["review_reasons"]} if "review_reasons" in item else {},
        }
        for index, item in enumerate(row.get("extracted_facts") or [])
    ]
    # Le fait jugé : sa ligne de candidat s'il est gardé dans la pièce (il n'est alors pas son propre « autre fait »).
    same = [item["id"] for item in candidates if all(item.get(name) == fact.get(name) for name in fact)]
    candidate = {
        "id": same[0] if same else "fact-judged",
        "message_id": "bench-message",
        "sale_id": "bench-sale",
        "evidence_asset_id": "bench-piece",
        "status": "pending",
        **fact,
        "metadata": {"review_reasons": fact["review_reasons"]} if "review_reasons" in fact else {},
    }

    def respond(request: httpx.Request) -> httpx.Response:
        table = request.url.path.rsplit("/", 1)[-1]
        if table == "information_agent_evidence_assets":
            return httpx.Response(
                200, json=[{"id": "bench-piece", "message_id": "bench-message", "metadata": {}, "provider_attachment_id": "a"}]
            )
        if table == "information_agent_evidence_extractions":
            extraction = {
                "status": row["status"],
                "document_kind": row.get("document_kind"),
                "reading": metadata.get("reading"),
                "rule_signals": metadata.get("rule_signals"),
                "extracted_facts": row.get("extracted_facts"),
            }
            return httpx.Response(200, json=[extraction])
        if table == "information_agent_fact_candidates":
            wanted = request.url.params.get("fact_key", "").removeprefix("eq.")
            return httpx.Response(200, json=[item for item in candidates if item["fact_key"] == wanted])
        if table == "sales_excluded_from_document_reading":
            return httpx.Response(200, json=[])
        raise BenchError(f"requête inattendue du test à blanc : {table}")

    with httpx.Client(transport=httpx.MockTransport(respond)) as client:
        return not arbiter._source_blocks(client, BASE_URL, "bench-key", candidate, value)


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
            "attendu": (
                truth.expected or ("publiable" if field_name in PUBLISHABLE else "champ_non_publiable")
            ) if truth else None,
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
            # Motifs de relecture posés par la lecture sur les faits de l'IA de ce champ (défauts connus mesurés).
            "motifs_relecture_ia": sorted({reason for fact in model_facts if fact["fact_key"] == field_name
                                           for reason in fact.get("review_reasons") or []}),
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
        # Valeurs de vérité d'un champ publiable qui doivent devenir publiables, et celles devenues publiables.
        "valeurs_publiables_attendues": sorted(
            truth.field for truth in document.truths if truth.field in PUBLISHABLE and truth.expected is None
        ),
        "valeurs_publiables_trouvees": sorted(name for name, value in fields.items() if value["publiable_vraie"]),
        "champs": fields,
    }


# Défauts connus, mesurés phrase par phrase par le validateur de la lecture par l'IA (aucun contournement) : motifs
# de relecture posés, ou « rejete » si la valeur n'est pas retenue.
MEASURED_CASES = {
    "loue_suivant_bail": ("occupancy_status", "rented", "Le bien est loué suivant bail d'habitation du 1er mars 2020."),
    "loue_selon_bail": ("occupancy_status", "rented", "Le bien est loué selon bail d'habitation."),
    "selon_les_renseignements": (
        "occupancy_status", "rented", "Selon les renseignements recueillis, le bien est loué.",
    ),
    "lot_numero_sans_copropriete": (
        "rooms_count", 2, "Dans un immeuble collectif, le lot numéro 7 : un appartement. Il est composé de 2 pièces.",
    ),
    "lot_numero_en_copropriete": (
        "rooms_count", 2,
        "Dans un ensemble en copropriété, le lot numéro 7 : un appartement. Il est composé de 2 pièces.",
    ),
    "libres_de_toute_personne": ("occupancy_status", "vacant", "Les lieux sont libres de toute personne."),
}


def measured_cases() -> dict[str, list[str]]:
    results: dict[str, list[str]] = {}
    for code, (key, value, text) in MEASURED_CASES.items():
        citation = text.rsplit(". ", 1)[-1].rstrip(".")
        facts = validate_semantic_facts(
            [{"fact_key": key, "proposed_value": {"value": value}, "display_value": str(value),
              "evidence_excerpt": citation, "source_page": 1, "confidence": 0.9}],
            [{"page": 1, "text": text}],
        )
        results[code] = sorted(facts[0].review_reasons) if facts else ["rejete"]
    return results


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
            "variantes": dict(sorted(document.variants.items())),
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
        "cas_mesures": measured_cases(),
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
            unexpected = sorted(set(ideal["valeurs_publiables_trouvees"]) - set(ideal["valeurs_publiables_attendues"]))
            if unexpected:
                failures.append(f"{name} / modele_ideal / {mode} : valeurs publiables inattendues {unexpected}")
        # Le filtre ne fait perdre aucune valeur publiable à la lecture complète.
        ideal = entry["modeles"]["modele_ideal"]
        lost = sorted(set(ideal["tout_lire"]["valeurs_publiables_trouvees"]) - set(ideal["filtre"]["valeurs_publiables_trouvees"]))
        if lost:
            failures.append(f"{name} / modele_ideal : valeurs perdues par le filtre {lost}")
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

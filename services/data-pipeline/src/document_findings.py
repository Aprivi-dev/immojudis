"""Constats tirés des pièces d'une vente : les mots que partagent la lecture, le contrôle, la décision et l'écriture.

Treize sujets ; pour chacun, ce que les pièces établissent sur le bien vendu : ``present`` (constaté), ``absent`` (cherché et
non trouvé) ou ``to_check``. Le chemin d'une lecture, dans l'ordre :

1. ``src.document_findings_pages`` : les pages à lire, leur pièce datée (``src.document_findings_dates``), les paquets ;
2. ``src.document_findings_ai`` : la consigne, le message d'un paquet, la forme de la réponse ;
3. ``src.document_findings_checks`` : chaque citation retrouvée dans sa page, et ce qu'elle dément ;
4. ``src.document_findings_decision`` : un état par sujet, toutes pièces réunies ;
5. ``src.document_findings_synthesis`` : les passages d'un même sujet rapprochés par le modèle, et ce qu'il peut y changer ;
6. ``src.document_findings_rows`` : ce qui est gardé en base, phrases filtrées ;
7. ``src.document_findings_pass`` : le choix des ventes, les appels et l'écriture.
"""

from __future__ import annotations

import unicodedata
from dataclasses import dataclass
from functools import lru_cache

from src.sold_lot import SoldLot

# L'ordre de la consigne et de la colonne ``findings`` ; la base en ferme la liste (migration 20270108000100).
SUBJECTS = (
    "amiante", "plomb", "termites", "electricite", "gaz", "assainissement", "dpe", "desordres", "servitude", "occupation",
    "copropriete", "peril", "inondation",
)  # fmt: skip

PRESENT = "present"
ABSENT = "absent"
TO_CHECK = "to_check"
# Jamais gardés tels quels : diagnostic cité comme fait ou joint, sans son résultat ; constat que rien dans les pages ne
# permet de retrouver.
ANNOUNCED = "announced"
LOST = "lost"

# Nature d'une pièce, telle que le modèle la lit et que la décision la classe.
DIAGNOSTICS = "diagnostics_techniques"
RISK_REPORT = "etat_des_risques"
SITE_REPORT = "proces_verbal_descriptif"
ORDER = "arrete"
LETTER = "courrier"
MEETING = "assemblee_copropriete"
LEASE = "bail"
CONDITIONS = "cahier_conditions_vente"
LISTING = "annonce"
OTHER = "autre"

# L'annonce de la vente est lue comme une pièce, sans numéro, page, date ni lien à montrer.
LISTING_INDEX = 0


@dataclass(frozen=True)
class Piece:
    index: int
    kind: str
    # Date écrite dans la pièce (AAAA-MM-JJ), ``None`` si elle manque ou si elle est douteuse.
    date: str | None = None
    document_type: str = OTHER
    label: str | None = None
    url: str | None = None


@dataclass(frozen=True)
class Page:
    """Une page, ou une partie d'une page trop longue, telle qu'elle est envoyée au modèle."""

    piece: Piece
    number: int
    text: str


@dataclass(frozen=True)
class SoldProperty:
    """Ce que la vente dit du bien vendu, pour que le modèle et les contrôles le distinguent d'un autre."""

    property_type: str | None = None
    title: str | None = None
    description: str | None = None
    # Parcelles écrites dans l'annonce (« AB 12 »).
    parcels: tuple[str, ...] = ()
    lot: SoldLot | None = None
    # L'annonce a plusieurs lots et rien ne dit lequel est vendu ici.
    lot_is_unclear: bool = False


@dataclass(frozen=True)
class Opinion:
    """Un constat du modèle après contrôle, avec la page qui le prouve."""

    subject: str
    state: str
    page: Page
    reason: str | None = None
    in_common_areas: bool = False
    # Recopiée de la page, et la phrase entière qui la contient.
    quote: str = ""
    sentence: str = ""
    element: str | None = None
    place: str | None = None


@dataclass(frozen=True)
class Verdict:
    """L'état d'un sujet pour la vente, et les constats qui le prouvent, le meilleur d'abord."""

    state: str
    reason: str | None
    proofs: tuple[Opinion, ...]


def bounded(text: str, limit: int) -> str:
    """Le début du texte, espaces réduits, coupé à la fin d'un mot : toujours une suite de mots de la page."""
    words = " ".join(text.split())
    if len(words) <= limit:
        return words
    return words[: limit + 1].rpartition(" ")[0] or words[:limit]


@lru_cache(maxsize=256)
def folded(text: str) -> str:
    """Sans accents, en minuscules, apostrophes droites ; même longueur que le texte, donc mêmes positions."""
    characters = []
    for character in text:
        base = "'" if character in "’‘`´" else unicodedata.normalize("NFD", character)[0].lower()
        characters.append(base if len(base) == 1 else character)
    return "".join(characters)

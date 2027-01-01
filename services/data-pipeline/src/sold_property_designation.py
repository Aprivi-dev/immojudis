"""Une référence cadastrale désigne-t-elle le bien vendu ? Le signe positif exigé par ``src.document_parcels``.

Deux conditions, lues dans le texte qui précède la référence :

1. la phrase a pour sujet un bien, et la référence se rattache à lui (:func:`describes_a_property`) : « une maison sise à
   Exempleville, cadastrée », « les lots 12 et 45 d'un ensemble immobilier cadastré ». « Le jardin touche la parcelle
   cadastrée » ou « le débiteur possède un terrain cadastré » ne désignent pas le bien vendu ;
2. la pièce parle à cet endroit du bien vendu : rubrique de désignation ou de description (:func:`titles`), ou phrase qui
   nomme la vente (:func:`names_the_sale`).

Une rubrique dure jusqu'au titre suivant, pages comprises. Celles de :data:`OTHER_MATTER` (origine de propriété, servitudes,
urbanisme…) ne prouvent jamais rien.
"""

from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass
from typing import Literal

from src.occupancy_statements import fold
from src.reference_data.names import normalize_commune_name

Rubric = Literal["sold_property", "other_matter", "neutral"]
SOLD_PROPERTY: Rubric = "sold_property"
OTHER_MATTER: Rubric = "other_matter"
NEUTRAL: Rubric = "neutral"

# --- rubriques -------------------------------------------------------------------------------------------------------

# Même longueur que le texte d'origine : les positions restent valables.
_WITHOUT_ACCENTS = str.maketrans("ÀÂÄÇÉÈÊËÎÏÔÖÙÛÜàâäçéèêëîïôöùûü’", "AAACEEEEIIOOUUUaaaceeeeiioouuu'")
_TITLE = re.compile(
    r"\b(?:"
    r"(?P<origin>origines? de (?:la )?propri|effet relatif)"
    r"|(?P<matter>etablissement de propriete|titres? de propriete|servitudes?|voisinage|mitoyennete|urbanisme|historique"
    r"|environnement|abords|autres biens|anciens? proprietaires?|anciennes? designations?|releve de propriete)"
    r"|(?P<division>etat descriptif de division|reglement de copropriete)"
    r"|(?P<sold>designations?(?: cadastrales?| generale| sommaire)?(?: et (?:description|situation))?"
    r"(?: (?:du |des |de la |de l')(?:biens?|immeubles?|lots?|propriete|parcelles?|terrains?|locaux|maison|appartement"
    r"|ensemble immobilier)(?: (?:immobiliers?|vendus?|saisis?|(?:mis )?en vente|mis en vente|a vendre))*)?"
    r"|(?P<description>(?:proces[- ]verbal (?:de )?)?descripti(?:on|f)(?: (?:du |des |de l')(?:biens?|immeubles?|lieux))?)"
    r")(?![a-z])(?! (?:de|du|des|d'|loue|donne|voisin|hypothequ|ancien))"
    r"|(?P<neutral>mise a prix|conditions?|clauses|charges|procedure|poursuites?|publicite|enonciations?|diagnostics?"
    r"|occupation|occupants?|situation|etat (?:locatif|hypothecaire|des lieux)|baux|bail|jouissance|renseignements|visites?"
    r"|annexes?|frais|impots|taxes|assurances?|encheres|surenchere|paiement|inscriptions|qualites|chapitre|article|titre"
    r"|requete|creanciers?|debiteurs?|comparution|fiscalite|syndic|preemption)\b"
    r")",
    re.I,
)
_SPACED_TITLE = re.compile(r"(?:\b[A-Z]\s){5,}")  # « O R I G I N E » : un titre, sans savoir lequel
_UNKNOWN_TITLE = re.compile(r"(?:^|[.!?;:\n])\s*(?P<title>[A-Z][A-Z' -]{11,60})(?=\s*(?:[.:\n]|$))")
_STARTS_A_SENTENCE = re.compile(r"(?:^|[.!?;:\n]\s*|(?:^|\s)(?:[IVX]{1,5}|\d{1,2}|[A-H])\s?[-–.)°/][-–.)°/ ]*)$")
_ENDS_A_TITLE = re.compile(r"\s*(?:[:.\n]|[-–]\s|$)")


@dataclass(frozen=True)
class Title:
    start: int
    end: int
    rubric: Rubric
    # « Description » et les titres neutres, souvent répétés en haut de page, ne ferment pas une origine de propriété.
    closes_other_matter: bool


def titles(text: str) -> list[Title]:
    """Les titres de rubrique d'une page, dans l'ordre."""
    plain = text.translate(_WITHOUT_ACCENTS)
    return sorted((*_known_titles(plain), *_other_titles(plain)), key=lambda title: title.start)


def _known_titles(plain: str) -> Iterator[Title]:
    for match in _TITLE.finditer(plain):
        start, end = match.span()
        in_capitals = match.group().isupper()
        alone = match.group()[0].isupper() and bool(_STARTS_A_SENTENCE.search(plain[max(0, start - 12) : start]))
        if match["origin"]:
            yield Title(start, end, OTHER_MATTER, closes_other_matter=False)
        elif match["matter"] and (in_capitals or alone):
            yield Title(start, end, OTHER_MATTER, closes_other_matter=False)
        elif match["sold"] and (in_capitals or (alone and _ENDS_A_TITLE.match(plain, end))):
            yield Title(start, end, SOLD_PROPERTY, closes_other_matter=not match["description"])
        elif (match["neutral"] or match["division"]) and in_capitals:
            yield Title(start, end, NEUTRAL, closes_other_matter=False)


def _other_titles(plain: str) -> Iterator[Title]:
    for match in _SPACED_TITLE.finditer(plain):
        yield Title(match.start(), match.end(), OTHER_MATTER, closes_other_matter=False)
    for match in _UNKNOWN_TITLE.finditer(plain):
        title = match["title"].lower()
        if not (_TITLE.search(title) or re.search(rf"\b(?:{_NOUN}|commune|ville|departement|cadastr\w*)\b", title)):
            yield Title(match.start("title"), match.end("title"), NEUTRAL, closes_other_matter=False)


def rubric_after(rubric: Rubric, title: Title) -> Rubric:
    return rubric if rubric == OTHER_MATTER and not title.closes_other_matter else title.rubric


# --- la phrase a le bien pour sujet (sur le texte replié, ``fold``) --------------------------------------------------

_NOUN = (
    r"maisons?|villas?|pavillons?|appartements?|studios?|immeubles?|ensembles?|batiments?|terrains?|parcelles?|proprietes?"
    r"|biens?|lots?|local|locaux|garages?|hangars?|fermes?|corps de ferme|granges?|chalets?|chateau|domaine|box|parkings?"
    r"|emplacements?|caves?|bois|pres?|terres?|jardins?|cours?|dependances?|entrepots?|hotels?|volumes?|constructions?"
)
_DETERMINER = r"(?:(?:une?|des|les?|la|l'|cet?|cette|ledit|ladite|lesdite?s|deux|trois|quatre|cinq|\d{1,2})\s*)?"
_ADJECTIVE = r"(?:(?:grande?|petite?|vaste|belle|bel)\s+)?"
_SHARE = (
    r"(?:(?:la |le )?(?:moitie|tiers|quart|totalite|pleine propriete|nue-propriete|droits)(?: indivis(?:e|es)?)?"
    r" (?:de |d'|du |des )(?:la |l')?)?"
)
# « Le garage », « la parcelle » en tête de phrase : une partie du bien, ou un terrain dont on parle, pas une désignation.
_DEFINITE_PART = (
    r"(?!(?:le|la|les|l')\s*(?:parcelle|terrain|garage|jardin|hangar|cave|cour|bois|pre|terre|dependance|parking|box"
    r"|emplacement|grange|entrepot|construction|batiment)s?\b(?<!les parcelles))"
)
_SUBJECT = re.compile(rf"{_DEFINITE_PART}(?:dans )?{_SHARE}{_DETERMINER}{_SHARE}{_DETERMINER}{_ADJECTIVE}(?:{_NOUN})\b")
# « Le tout cadastré », « Figurant au cadastre », « Cadastré : » : le bien est celui de la phrase ou du titre d'avant.
_CADASTRE_SUBJECT = re.compile(
    r"(?:(?:le tout|l'ensemble|lequel|laquelle|lesquels|et|est|sont|figurant|figure|porte)\s+)*"
    r"(?:$|cadastre|au cadastre|references? cadastrales?|section|numero)"
)
_LABEL = re.compile(
    r"(?:lot unique|cadastre|nature(?: du bien)?|(?:designation|description)[^:]{0,40}"
    r"|biens? (?:vendu|saisi|mis en vente|a vendre)s?) ?: ?"
)
_PLACE = re.compile(r"(?:a|au|aux|sur|dans|en|commune|ville|departement)\b")
# Un autre bien nommé entre le sujet et la référence : elle est peut-être la sienne, sauf après ces liaisons.
_SECOND_NOUN = re.compile(
    r"\b(?:maisons?|villas?|immeubles?|ensembles?|batiments?|terrains?|parcelles?|proprietes?|fonds|biens?|garages?"
    r"|hangars?|jardins?|terres?|bois|cours?|constructions?|chemins?|passages?|allees?|voies?|murs?)\b"
)
_SHARED_WAY = re.compile(r"chemin|passage|allee|voie|mur")
_INDEFINITE = r"(?:une?|des|deux|trois|quatre|\d{1,2})"
_LINK = re.compile(
    rf"(?:(?:,|\+|:|\bet|\bou|\bavec|\bainsi que|\bcomprenant|\bcomportant|\bcomposee?s? de|\bconsistant en|\best|\bsont)"
    rf"\s*(?:{_INDEFINITE}\s+)?|(?:\bdans|\bdepend(?:ant)? de|\bfaisant partie de)\s*{_DETERMINER}"
    rf"|(?:\bcomposee?s? d'|\bdepend(?:ant)? d'|\bfaisant partie d')\s*(?:une?\s+)?"
    rf"|\b(?:edifiee?|construite?|batie?|elevee?|implantee?)s? (?:sur )?{_INDEFINITE}\s+"
    r"|\b(?:parcelles?|lots?|pieces?|usage) de (?:la )?)"
    rf"{_ADJECTIVE}$"
)
_LOT_OF_A_BUILDING = re.compile(r"\blots?\b[^.;]*\b(?:d'un |de l'|du )$")
_ADDRESS_BEFORE = re.compile(
    r"(?:\d ?(?:bis|ter)?,? ?|\b(?:rue|avenue|chemin|route|place|impasse|allee|lieu-?dit)\b.{0,12})$"
)
# Une proposition relative, un terrain d'origine ou celui d'un autre.
_OTHER_SUBJECT = re.compile(r"(?<!ainsi )\b(?:que|qu'|qui)\b|\bmere\b|\ben face\b|\bautrui\b|\bchez\b")


def describes_a_property(lead: str, city: str) -> bool:
    """``lead``, du début de la phrase à la référence, a un bien pour sujet et la référence se rattache à lui."""
    folded = fold(lead).lstrip(" :.,-*•")
    if sale := _SALE_OF.search(folded):
        folded = folded[sale.end() :]
    while label := _LABEL.match(folded):
        folded = folded[label.end() :]
    folded = _after_the_place(folded, city)
    subject = _SUBJECT.match(folded) or _CADASTRE_SUBJECT.match(folded)
    if subject is None:
        return False
    rest = folded[subject.end() :]
    return not _OTHER_SUBJECT.search(rest) and all(
        _is_linked(folded[: subject.end() + noun.start()], noun.group()) for noun in _SECOND_NOUN.finditer(rest)
    )


def _after_the_place(folded: str, city: str) -> str:
    """« À Exempleville, 3 rue du Bac, une maison » : seule la commune de la vente peut ouvrir la phrase."""
    if _PLACE.match(folded):
        for separator in re.finditer(r"[,:)][ ,:]*", folded):
            place, rest = folded[: separator.end()], folded[separator.end() :]
            if f" {city} " in f" {normalize_commune_name(place)} " and _SUBJECT.match(rest):
                return rest
    return folded


def _is_linked(before: str, noun: str) -> bool:
    if _ADDRESS_BEFORE.search(before):
        return True
    if _SHARED_WAY.match(noun):
        return False
    return bool(_LINK.search(before)) or (
        noun.startswith(("ensemble", "immeuble", "batiment")) and bool(_LOT_OF_A_BUILDING.search(before))
    )


# --- la phrase nomme la vente ----------------------------------------------------------------------------------------

_SALE_OF = re.compile(
    r"\b(?:vente|adjudication) (?:aux encheres(?: publiques)?|publique|judiciaire|forcee|immobiliere|par adjudication"
    rf"|sur (?:saisie|licitation|surenchere)(?: immobiliere)?)[^.;:]{{0,40}}?(?: de | du | des | d'| portant sur |: ?)"
    rf"(?={_SHARE}{_DETERMINER}{_ADJECTIVE}(?:{_NOUN})\b)"
)
_SOLD_NOUN = re.compile(
    rf"\b(?:{_NOUN})(?: immobiliers?)? (?:vendue?s?|saisie?s?|mise?s? (?:en vente|aux encheres)|a vendre"
    r"|(?:faisant l'|qui font l')?objets? de la (?:presente )?vente)\b(?! (?:en (?:19|20)|le \d|a |par ))"
)


def names_the_sale(lead: str) -> bool:
    """« la vente aux enchères publiques d'une maison », « le bien saisi est »."""
    folded = fold(lead)
    return bool(_SALE_OF.search(folded) or _SOLD_NOUN.search(folded))

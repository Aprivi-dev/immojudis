"""Qualité de la position d'une vente : drapeaux, distance à la commune, comparaison du nom de voie.

Fonctions pures (aucun réseau, aucune base) ; l'orchestration est dans ``src.geocode``.

Drapeaux de position (``quality_flags``), exposés à la garde de la vue aérienne :

* ``implausible_coordinates``  : les coordonnées de la source sont impossibles pour la vente (hors du
  département, ou à plus de ``IMPLAUSIBLE_DISTANCE_KM`` du centre de sa commune) ; le point est retiré.
* ``unverified_source_coordinates`` : les coordonnées de la source sont possibles mais suspectes (à plus de
  ``SUSPECT_DISTANCE_KM`` du centre de leur commune) et aucune adresse n'a pu les confirmer ; le point reste.
* ``geocode_outside_department`` : le géocodage a trouvé un point hors du département de la vente ; il a été refusé.
* ``geocode_commune_mismatch`` : le géocodage a trouvé un point dans une autre commune que celle de la vente (rue
  homonyme) ; il a été refusé.

Un drapeau décrit la position actuelle : dès qu'une position vérifiée remplace ou confirme le point, ils sont retirés
(``clear_position_flags``). Le recalcul des ventes repart d'une liste vide et ne garde que ces trois drapeaux, et
``probable_duplicate``.

``probable_duplicate`` n'est pas un drapeau de position : il vient d'un rapprochement entre plusieurs lignes
(``src.probable_duplicates``), que le recalcul d'une seule ligne ne sait pas refaire. La vente est probablement la
copie d'une autre : la vue aérienne « bâtiment » de la fiche est refusée, car deux copies peuvent porter des points
différents. Il n'est jamais retiré par ``clear_position_flags`` ; seul le prochain passage de
``src.probable_duplicates`` le retire, quand la condition a disparu.
"""

from __future__ import annotations

import math
import re
from collections.abc import Iterable
from difflib import SequenceMatcher
from itertools import pairwise

from src.text_folding import strip_accents

IMPLAUSIBLE_COORDINATES = "implausible_coordinates"
UNVERIFIED_SOURCE_COORDINATES = "unverified_source_coordinates"
GEOCODE_OUTSIDE_DEPARTMENT = "geocode_outside_department"
GEOCODE_COMMUNE_MISMATCH = "geocode_commune_mismatch"
POSITION_FLAGS = frozenset(
    {IMPLAUSIBLE_COORDINATES, UNVERIFIED_SOURCE_COORDINATES, GEOCODE_OUTSIDE_DEPARTMENT, GEOCODE_COMMUNE_MISMATCH}
)
PROBABLE_DUPLICATE = "probable_duplicate"
# Ce que le recalcul d'une ligne garde de la liste lue en base (il ne peut pas le redéduire du texte de la vente).
PRESERVED_FLAGS = POSITION_FLAGS | {PROBABLE_DUPLICATE}

# Une commune française dépasse rarement 12 km du centre à sa limite ; aucune ne dépasse 40 km (Arles, la plus
# étendue de métropole, fait environ 40 km dans sa plus grande longueur : son centre est à moins de 30 km de
# toute limite).
SUSPECT_DISTANCE_KM = 12.0
IMPLAUSIBLE_DISTANCE_KM = 40.0

EARTH_RADIUS_KM = 6371.0088

# Précision annoncée (``raw_payload.geo_precision``) d'un point, selon ce que désigne le résultat de la BAN ou
# l'adresse de la vente (``src.geocode_query.address_type``).
GEO_PRECISION_BY_TYPE = {
    "housenumber": "address",
    "street": "street",
    "locality": "street",
    "municipality": "municipality",
}


def preserved_position_flags(flags: object) -> list[str]:
    """Les drapeaux de position (et ``probable_duplicate``) d'une liste lue en base, dans l'ordre, sans doublon."""
    if not isinstance(flags, list):
        return []
    return list(dict.fromkeys(flag for flag in flags if isinstance(flag, str) and flag in PRESERVED_FLAGS))


def remove_flags(flags: list[str], names: Iterable[str]) -> list[str]:
    removed = set(names)
    return [flag for flag in flags if flag not in removed]


def distance_km(latitude_a: float, longitude_a: float, latitude_b: float, longitude_b: float) -> float:
    """Distance orthodromique (haversine) en kilomètres."""
    phi_a, phi_b = math.radians(latitude_a), math.radians(latitude_b)
    delta_phi = phi_b - phi_a
    delta_lambda = math.radians(longitude_b - longitude_a)
    h = math.sin(delta_phi / 2) ** 2 + math.cos(phi_a) * math.cos(phi_b) * math.sin(delta_lambda / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(h)))


def classify_distance_to_commune(distance: float) -> str | None:
    """``implausible`` / ``unverified`` / ``None`` (cohérent) selon la distance au centre de la commune."""
    if distance > IMPLAUSIBLE_DISTANCE_KM:
        return "implausible"
    if distance > SUSPECT_DISTANCE_KM:
        return "unverified"
    return None


# --- nom de voie ---------------------------------------------------------------------------------

_STREET_TYPES = frozenset(
    {
        "rue", "avenue", "av", "boulevard", "bd", "bld", "chemin", "ch", "route", "rte", "impasse", "imp",
        "place", "pl", "allee", "all", "quai", "cours", "square", "passage", "pass", "voie", "sentier", "faubourg",
        "fbg", "fg", "rond", "point", "esplanade", "promenade", "parvis", "montee", "traverse", "clos", "ruelle",
        "venelle", "mail", "cite", "villa", "chaussee", "lotissement", "residence", "hameau", "lieu", "dit",
        "cheminement", "sente", "boucle", "carrefour",
    }
)
_LEADING_STREET_TYPES = frozenset(
    {
        "rue", "avenue", "av", "boulevard", "bd", "bld", "chemin", "ch", "route", "rte", "impasse", "imp",
        "place", "pl", "allee", "all", "quai", "cours", "square", "passage", "voie", "sentier", "faubourg",
        "fbg", "fg", "esplanade", "promenade", "parvis", "montee", "traverse", "ruelle", "venelle", "mail",
        "chaussee", "cheminement", "sente", "boucle", "carrefour",
    }
)
# « Grande Rue », « Vieux Chemin de Nice » : l'adjectif précède le type de voie.
_STREET_ADJECTIVES = frozenset(
    {
        "grand", "grande", "petit", "petite", "vieux", "vieille", "ancien", "ancienne", "nouveau", "nouvelle",
        "haut", "haute", "bas", "basse",
    }
)
_LEADING_ARTICLES = frozenset({"la", "le", "les"})
# La Canebière, à Marseille : une voie dont le nom officiel n'a aucun type de voie.
_CANEBIERE = re.compile(r"\b(?:la\s+)?canebi[eè]re\b", re.IGNORECASE)
_MARSEILLE = re.compile(r"\bmarseille\b|\b130(?:0[1-9]|1[0-6])\b", re.IGNORECASE)
# « RN 7 », « RD906 » : route désignée par son numéro. La BAN écrit aussi « N 7 » et « D 906 », trop ambigus dans une
# annonce (« D 12 » peut être une parcelle) pour y nommer une voie.
_ROAD_NUMBER = re.compile(
    r"^(?P<road>r\.?\s*)?(?P<network>[nd])\.?\s*(?:n[°o]\s*)?(?P<number>\d{1,4})\b", re.IGNORECASE
)
_ROAD_NETWORKS = {"n": "nationale", "d": "departementale"}
_NUMBERED_ROAD = re.compile(r"\broute (nationale|departementale) (?:(?:n|no|numero) )?(\d{1,4})\b")
# « section RD 12 », « RD 12, parcelle 45 » : une référence du cadastre, pas une route.
_CADASTRE_WORD = r"\b(?:section|parcelle|cadastr)\w*"
_ROAD_ANYWHERE = r"\br\.?\s*[nd]\.?\s*(?:n[°o]\s*)?\d{1,4}\b"
_CADASTRAL_ROAD = re.compile(
    rf"(?P<before>{_CADASTRE_WORD}\W*(?:n[°o]\W*)?){_ROAD_ANYWHERE}|{_ROAD_ANYWHERE}(?=\W*{_CADASTRE_WORD})", re.IGNORECASE
)
_STOP_WORDS = frozenset({"de", "du", "des", "la", "le", "les", "l", "d", "et", "au", "aux", "en", "a"})
# Titres et prénoms de rues : leur omission ou leur ajout ne change pas la voie (« rue Jaurès » / « rue Jean Jaurès »
# n'en font pas partie : un prénom ordinaire ne se devine pas).
_TITLES = frozenset(
    {
        "saint", "sainte", "general", "marechal", "president", "docteur", "professeur", "abbe", "commandant",
        "colonel", "capitaine", "lieutenant", "pasteur", "maire", "pere", "frere", "sergent", "amiral",
        "ingenieur", "maitre", "me", "dr", "pr", "gal", "mal", "cdt", "cne", "lt", "col",
    }
)
# Abréviations courantes des adresses (« Av. », « Bd », « Chem. », « St »…) ramenées au mot entier : « Av. Foch » et
# « Avenue Foch » donnent les mêmes mots. « Col » (col de montagne) n'y figure pas exprès.
_ABBREVIATIONS = {
    "st": "saint",
    "ste": "sainte",
    "av": "avenue",
    "ave": "avenue",
    "bd": "boulevard",
    "bld": "boulevard",
    "bvd": "boulevard",
    "boul": "boulevard",
    "pl": "place",
    "rte": "route",
    "chem": "chemin",
    "ch": "chemin",
    "imp": "impasse",
    "all": "allee",
    "fbg": "faubourg",
    "fg": "faubourg",
    "pass": "passage",
    "sq": "square",
    "esp": "esplanade",
    "crs": "cours",
    "mal": "marechal",
    "gal": "general",
    "dr": "docteur",
    "pr": "professeur",
    "cdt": "commandant",
    "cne": "capitaine",
}
# « Maréchal de France » est un grade, pas une partie du nom de la voie (« Av. Koenig Maréchal de France » est
# l'avenue du Maréchal Koenig).
_RANK_SUFFIX_AFTER = frozenset({"marechal"})
# « 12 D 906 » est le numéro 12 de la départementale 906, pas le numéro « 12 D ».
_LEADING_NUMBERS = re.compile(
    r"^\s*(?:n[°o]\s*)?\d+\s*(?:bis|ter|quater|[a-c]|d(?!\.?\s*\d))?\b(?:\s*(?:,|et|-|/|à|a)\s*\d+\s*(?:bis|ter|quater|[a-d])?\b)*[\s,.-]*",
    re.IGNORECASE,
)
_STREET_NUMBER = re.compile(r"(\d+)\s*(bis|ter|quater|[a-d])?\b")
_NUMBER_LINKS = frozenset({"-", "et", "à", "a"})
_POSTAL_CODE = re.compile(r"\b\d{5}\b")


def _fold(text: str) -> str:
    return strip_accents(text).lower()


def _words(text: str) -> list[str]:
    return [_ABBREVIATIONS.get(word, word) for word in re.findall(r"[a-z0-9]+", _fold(text))]


def _drop_rank_suffix(words: list[str]) -> list[str]:
    """Retire « de France » quand il suit « Maréchal » (« Av. Koenig Maréchal de France »)."""
    kept: list[str] = []
    index = 0
    while index < len(words):
        word = words[index]
        if kept and kept[-1] in _RANK_SUFFIX_AFTER:
            if word == "france":
                index += 1
                continue
            if word == "de" and index + 1 < len(words) and words[index + 1] == "france":
                index += 2
                continue
        kept.append(word)
        index += 1
    return kept


def _spell_out_road_number(segment: str, *, require_road_prefix: bool) -> str:
    """« RN 7 » -> « route nationale 7 », pour que les deux écritures donnent les mêmes mots."""
    match = _ROAD_NUMBER.match(segment)
    if match is None or (require_road_prefix and not match["road"]):
        return segment
    return f"route {_ROAD_NETWORKS[match['network'].lower()]} {match['number']}{segment[match.end():]}"


def _starts_with_a_street(words: list[str]) -> bool:
    if words and words[0] in _LEADING_STREET_TYPES:
        return True
    if words and words[0] in _LEADING_ARTICLES:
        words = words[1:]
    if not words:
        return False
    return words[0] in _STREET_ADJECTIVES and len(words) > 1 and words[1] in _LEADING_STREET_TYPES


def starts_with_a_street(text: str) -> bool:
    """Le texte commence par un nom de voie (« rue Hugo », « , av. Foch », « Grande Rue »)."""
    return _starts_with_a_street(_words(text))


def has_street_number(text: str) -> bool:
    """Le texte commence par un numéro de voie (« 12 bis, avenue Foch », « 12 et 14 rue Hugo »)."""
    return _LEADING_NUMBERS.match(text) is not None


def is_street_number(text: str) -> bool:
    """Le texte n'est qu'un numéro de voie (« 12 bis », « N° 12 », « 12 - 14 »), pas un code postal."""
    return _LEADING_NUMBERS.fullmatch(text) is not None and _POSTAL_CODE.search(text) is None


def clarify_street_names(address: str, commune: str | None = None) -> str:
    """Lève les deux ambiguïtés que seule l'adresse entière tranche, avant de la découper.

    Une référence du cadastre écrite comme une route est retirée, et « La Canebière » reçoit un type de voie, sauf
    quand ``commune`` (nom ou code postal) ou le code postal de l'adresse la situe ailleurs qu'à Marseille.
    """
    address = _CADASTRAL_ROAD.sub(lambda match: match["before"] or "", address)
    elsewhere = bool(commune or _POSTAL_CODE.search(address)) and not _MARSEILLE.search(f"{address} {commune or ''}")
    return address if elsewhere else _CANEBIERE.sub("rue La Canebière", address)


def street_name_tokens(
    text: str | None, *, require_street_type: bool, commune: str | None = None
) -> frozenset[str] | None:
    """Mots significatifs du nom de voie, ou ``None`` quand il n'y a pas de voie à comparer.

    ``"5 rue du Château, 33000 Bordeaux"`` -> ``{"chateau"}`` ; ``"Rue du Château d'Eau"`` -> ``{"chateau", "eau"}``.
    Avec ``require_street_type``, une adresse qui ne commence pas par une voie (lieu-dit, « Résidence Les Pins »)
    n'a pas de voie comparable ; « Grande Rue », « La Canebière » (à Marseille, voir ``clarify_street_names``) et
    « RN 7 » en sont. Une route numérotée ne donne qu'un mot : « RN 7 » -> ``{"nationale 7"}``.
    """
    if not text:
        return None
    if require_street_type:
        text = clarify_street_names(str(text), commune)
    return segment_street_tokens(str(text), require_street_type=require_street_type)


def _segment_words(text: str, *, require_road_prefix: bool) -> list[str]:
    """Mots de la voie d'un morceau d'adresse, sans numéro ni ce qui suit le code postal, abréviations développées."""
    segment = _POSTAL_CODE.split(text, maxsplit=1)[0]
    segment = _LEADING_NUMBERS.sub("", segment, count=1)
    segment = _spell_out_road_number(segment.split(",", 1)[0], require_road_prefix=require_road_prefix)
    return _drop_rank_suffix(_words(segment))


def segment_street_tokens(text: str, *, require_street_type: bool) -> frozenset[str] | None:
    """``street_name_tokens`` pour un morceau d'une adresse déjà passée par ``clarify_street_names``."""
    words = _segment_words(text, require_road_prefix=require_street_type)
    if require_street_type and not _starts_with_a_street(words):
        return None
    phrase = " ".join(words)
    roads = {f"{network} {number}" for network, number in _NUMBERED_ROAD.findall(phrase)}
    names = _NUMBERED_ROAD.sub(" ", phrase).split()
    tokens = roads | {word for word in names if word not in _STREET_TYPES and word not in _STOP_WORDS}
    return frozenset(tokens) or None


def leading_street_numbers(text: str) -> frozenset[str]:
    """Numéros de voie en tête du texte, avec leur suffixe : « 12-14 rue Hugo » -> ``{"12", "14"}``, « 10 Bis » -> ``{"10bis"}``.

    Plusieurs numéros ne se lisent que reliés par « - », « et » ou « à » et croissants : « 5, 12 rue Hugo » et
    « 12/2 rue Hugo » (un bâtiment, une boîte) ne disent pas lequel est celui de la voie, donc aucun n'est rendu.
    """
    match = _LEADING_NUMBERS.match(text)
    if match is None:
        return frozenset()
    lead = match.group().lower()
    found = list(_STREET_NUMBER.finditer(lead))
    links = [lead[left.end() : right.start()].strip() for left, right in pairwise(found)]
    values = [int(number.group(1)) for number in found]
    if any(link not in _NUMBER_LINKS for link in links) or values != sorted(values):
        return frozenset()
    return frozenset(f"{int(number.group(1))}{number.group(2) or ''}" for number in found)


def exact_street(text: str, *, commune: str) -> tuple[str, frozenset[str]] | None:
    """Type de voie et mots du nom, pour une comparaison à l'identique ; ``None`` si le texte ne commence pas par une voie.

    Plus strict que ``segment_street_tokens`` : rien n'est jugé négligeable sauf les articles et le nom de la commune
    écrit à la fin (« 10 rue Exemple Bordeaux »). ``commune`` : nom normalisé (``commune_lookup_name``).
    """
    words = _segment_words(text, require_road_prefix=False)
    if not _starts_with_a_street(words):
        return None
    street_type = next(word for word in words if word in _LEADING_STREET_TYPES)
    words.remove(street_type)
    city = _words(commune)
    if city and words[-len(city) :] == city and set(words[: -len(city)]) - _STOP_WORDS:
        words = words[: -len(city)]
    names = frozenset(words) - _STOP_WORDS
    return (street_type, names) if names else None


def _numbered_roads(tokens: frozenset[str] | None) -> set[str]:
    return {token for token in tokens or () if " " in token}


def _has_digit(token: str) -> bool:
    return any(character.isdigit() for character in token)


def _same_token(left: str, right: str) -> bool:
    if _has_digit(left) or _has_digit(right):
        return left == right
    return left == right or (len(left) > 4 and len(right) > 4 and SequenceMatcher(None, left, right).ratio() >= 0.85)


def street_names_match(query_tokens: frozenset[str] | None, result_tokens: frozenset[str] | None, score: float) -> bool:
    """Le nom de voie trouvé est-il celui demandé ?

    Sans voie d'un côté ou de l'autre, rien ne permet de refuser : vrai. Sinon les mots doivent se retrouver, aux
    fautes de frappe près ; les mots en trop ou en moins sont tolérés s'ils ne sont que des titres (« Général »,
    « Saint »), ou, quand la BAN est sûre d'elle (score 0,85 et plus), si la moitié des mots se retrouve (prénom
    omis). Un score de 0,6 ne suffit pas : « 5 rue du Château » ne devient pas « rue du Château d'Eau ».

    Un nombre n'est jamais négligeable : « RN 7 » n'est que la route nationale 7 (ni « rue Nationale », ni « RN 6 »),
    et deux voies qui portent des nombres différents ne sont pas la même.
    """
    if _numbered_roads(query_tokens) != _numbered_roads(result_tokens) and query_tokens:
        return False
    if not query_tokens or not result_tokens:
        return True
    unmatched_query = {token for token in query_tokens if not any(_same_token(token, other) for other in result_tokens)}
    unmatched_result = {token for token in result_tokens if not any(_same_token(token, other) for other in query_tokens)}
    extra = unmatched_query | unmatched_result
    if not extra:
        return True
    if any(map(_has_digit, unmatched_query)) and any(map(_has_digit, unmatched_result)):
        return False
    if all(token in _TITLES or (len(token) == 1 and not token.isdigit()) for token in extra):
        return True
    shared = len(query_tokens) - len(unmatched_query)
    union = shared + len(unmatched_query) + len(unmatched_result)
    return score >= 0.85 and shared > 0 and shared / union >= 0.5

"""Une page déjà connue d'une vente décrit-elle toujours le même bien ?

Une source précise souvent son adresse (« 12 » puis « 12 bis », « Gal » puis « Général », nom de résidence ajouté) :
c'est la même vente. Elle réutilise parfois une adresse de page pour un autre bien : la vente ne doit alors rien en
recevoir. Une page inconnue de la vente relève de la règle stricte de ``publication_identity.conflicting_identity``.
"""

from __future__ import annotations

import re

from src.dedupe import (
    different_lots,
    is_vague,
    locality,
    street_remainder,
    surface_for_comparison,
    whole_euros,
)
from src.models import AuctionSale
from src.sale_schedule import civil_day

STREET_TYPES = (
    "rue|avenue|boulevard|chemin|route|impasse|allee|allees|place|quai|cours|faubourg|passage|square|voie|sentier|"
    "ruelle|traverse|chaussee|promenade|esplanade"
)
NUMBER_SUFFIX = r"(?:\s?(?:bis|ter|quater|[a-d]))?"
# « 12 », « 12 bis », « 12 14 », « 12 a 16 » juste avant le nom de la voie, ou en tête d'adresse.
_NUMBERS = re.compile(rf"\b(\d{{1,4}}){NUMBER_SUFFIX}(?:\s(?:a|et|au)?\s?(\d{{1,4}}){NUMBER_SUFFIX})?(?=\s(?:{STREET_TYPES})\b)")
_LEADING_NUMBERS = re.compile(rf"^(\d{{1,4}}){NUMBER_SUFFIX}(?:\s(?:a|et|au)?\s?(\d{{1,4}}){NUMBER_SUFFIX})?\b")
# « bâtiment A », « lot n° 14 », « appartement 7 » : une place dans l'immeuble, jamais un numéro de voie.
PLACE_NAMES = {
    "batiment": "batiment", "bat": "batiment", "lot": "lot", "appartement": "appartement", "appart": "appartement",
    "appt": "appartement", "apt": "appartement", "escalier": "escalier", "esc": "escalier", "porte": "porte",
}
_PLACE = re.compile(rf"\b({'|'.join(PLACE_NAMES)})\s(?:n\s|no\s|numero\s)?(\d{{1,4}}[a-z]?|[a-z])\b")
_NOT_A_NAME = frozenset({"bis", "ter", "quater", "et", "au"})
_SURFACE_GAP = 0.2


def is_another_property(before: AuctionSale, after: AuctionSale) -> bool:
    """La page lue ``before`` puis ``after`` a changé de bien."""
    return (
        different_lots(before, after)
        or _changes_place(before, after)
        or _changes_commune(before, after)
        or (_changes_street(before, after) and not _same_facts(before, after))
        or _changes_nature(before, after)
    )


def _places(sale: AuctionSale) -> dict[str, set[str]]:
    places: dict[str, set[str]] = {}
    for name, value in _PLACE.findall(street_remainder(sale)):
        places.setdefault(PLACE_NAMES[name], set()).add(value)
    return places


def _changes_place(before: AuctionSale, after: AuctionSale) -> bool:
    """Deux bâtiments, lots ou appartements connus et différents. Une place inconnue d'un côté ne dit rien."""
    first, second = _places(before), _places(after)
    return any(first[name].isdisjoint(second[name]) for name in first.keys() & second.keys())


def _changes_commune(before: AuctionSale, after: AuctionSale) -> bool:
    (first_postal, first_city), (second_postal, second_city) = locality(before), locality(after)
    if not first_city or not second_city:
        return bool(first_postal and second_postal and first_postal != second_postal)
    if first_city == second_city:
        return False
    if first_postal and second_postal and first_postal != second_postal:
        return True
    # « Villeneuve » puis « Villeneuve sur Mer », au même code postal : la commune se précise.
    first_words, second_words = set(first_city.split()), set(second_city.split())
    return not (first_words <= second_words or second_words <= first_words)


def _numbers_and_words(sale: AuctionSale) -> tuple[tuple[int, int] | None, frozenset[str]]:
    street = " ".join(_PLACE.sub(" ", street_remainder(sale)).split())
    match = _NUMBERS.search(street) or _LEADING_NUMBERS.search(street)
    numbers = None
    if match:
        first, last = int(match.group(1)), int(match.group(2) or match.group(1))
        numbers = (min(first, last), max(first, last))
    words = {word for word in re.findall(r"[a-z]{2,}", street) if word not in _NOT_A_NAME}
    return numbers, frozenset(words)


def _changes_street(before: AuctionSale, after: AuctionSale) -> bool:
    (first_numbers, first_words), (second_numbers, second_words) = _numbers_and_words(before), _numbers_and_words(after)
    if not first_words or not second_words:
        return False
    if not (first_words <= second_words or second_words <= first_words):
        return True
    if first_numbers is None or second_numbers is None:
        return False
    return first_numbers[1] < second_numbers[0] or second_numbers[1] < first_numbers[0]


def _same_facts(before: AuctionSale, after: AuctionSale) -> bool:
    """Même jour d'audience, même mise à prix et même surface, tous connus : l'adresse seule est corrigée."""
    facts = [
        (civil_day(sale.sale_date), whole_euros(sale.starting_price_eur), surface_for_comparison(sale))
        for sale in (before, after)
    ]
    return all(facts[0]) and facts[0] == facts[1]


def _changes_nature(before: AuctionSale, after: AuctionSale) -> bool:
    """Deux au moins du type, de la surface et de la mise à prix changent, sans aucune pièce en commun.

    Un seul écart est une correction ou une baisse de mise à prix.
    """
    documents = [{item.get("url") for item in sale.documents} for sale in (before, after)]
    if documents[0] & documents[1]:
        return False
    types = [None if is_vague("property_type", sale.property_type) else sale.property_type for sale in (before, after)]
    surfaces = [surface_for_comparison(sale) for sale in (before, after)]
    prices = [whole_euros(sale.starting_price_eur) for sale in (before, after)]
    changes = (
        all(types) and types[0] != types[1],
        all(surfaces) and abs(surfaces[0] - surfaces[1]) / max(surfaces) > _SURFACE_GAP,
        all(prices) and prices[0] != prices[1],
    )
    return sum(map(bool, changes)) >= 2

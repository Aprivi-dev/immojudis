"""Le bien que nomme une annonce : son type, son lot dans la vente et son étage.

Deux annonces du même immeuble partagent tout le reste (adresse, audience, souvent la mise à prix). Toutes les règles qui
réunissent deux annonces lisent donc ces faits ici. « Lot n° 45 » peut être un lot de la copropriété, dont l'annonce tait le
nom : ce doute ne sépare pas deux annonces à la même adresse (``names_another_home``), et n'en réunit aucune sans adresse
(``may_name_another_home``).
"""

from __future__ import annotations

import re
import unicodedata
from functools import lru_cache
from typing import NamedTuple

from src.models import AuctionSale
from src.occupancy_statements import fold
from src.sold_lot import (
    MOST_LOTS_OF_A_SALE,
    sale_lot_letters_named,
    sale_lot_numbers_named,
    sale_lot_ordinals_named,
)
from src.text_fact_scope import select_unit_floor, unit_floor_claims

GENERIC_TYPES = frozenset({"", "other", "unknown", "autre", "mixed"})
# Deux types qui ne nomment jamais le même bien, en plus du stationnement. Les autres (maison et immeuble, maison et
# terrain…) se confondent d'un site à l'autre.
_NEVER_ONE_PROPERTY = frozenset(
    map(frozenset, (("apartment", "commercial"), ("house", "commercial"), ("land", "apartment"), ("land", "commercial")))
)

# « lot deux », « lot unique », « en un seul lot » : ce que ``sold_lot`` ne lit pas.
_LOT_WORDS = {
    word: number
    for number, word in enumerate(("un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix"), 1)
}
_LOT_IN_WORDS_RE = re.compile(rf"\blot\s+(?:(?:no?|numero)\s+)?({'|'.join(_LOT_WORDS)})\b")
ONLY_LOT = "unique"
_ONLY_LOT_RE = re.compile(r"\blot\s+unique\b|\b(?:seul|unique)\s+lot\b")
# Une annonce appelle l'un ce que l'autre appelle l'autre.
_GROUND_FLOORS = frozenset({0, "rez-de-jardin"})
# Un même texte se compare à tous ceux de la même adresse ou de la même audience : il ne se lit qu'une fois.
_TEXTS_KEPT = 2048


class _Lots(NamedTuple):
    of_the_sale: frozenset[int | str]
    # Numéros qui peuvent être ceux de la copropriété.
    unsure: frozenset[int]
    only_one: bool


def types_compatible(first: AuctionSale, second: AuctionSale) -> bool:
    """Types identiques, ou l'un des deux vague (autre, inconnu, mixte). Un parking n'est que parking."""
    if same_type_named(first, second):
        return True
    left, right = (first.property_type or "").lower(), (second.property_type or "").lower()
    if "parking" in (left, right):
        return False
    return left in GENERIC_TYPES or right in GENERIC_TYPES


def same_type_named(first: AuctionSale, second: AuctionSale) -> bool:
    return (first.property_type or "").lower() == (second.property_type or "").lower()


def types_contradict(first: AuctionSale, second: AuctionSale) -> bool:
    """À la même adresse précise : deux types connus qui ne peuvent pas être deux noms du même bien."""
    kinds = frozenset((sale.property_type or "").lower() for sale in (first, second))
    if same_type_named(first, second) or kinds & GENERIC_TYPES:
        return False
    return "parking" in kinds or kinds in _NEVER_ONE_PROPERTY


def names_another_home(first: AuctionSale, second: AuctionSale) -> bool:
    """Deux lots de la vente ou deux étages différents, sans doute possible : deux biens, même à la même adresse."""
    lots, others = _lots(first), _lots(second)
    if lots.of_the_sale and others.of_the_sale and _share_no_lot(first, second):
        return True
    return other_floors(first, second) and not _GROUND_FLOORS.issuperset({_floor(first), _floor(second)})


def may_name_another_home(first: AuctionSale, second: AuctionSale) -> bool:
    """Le doute compris : deux numéros de lot différents, même de nature inconnue, ou deux étages écrits autrement."""
    return _share_no_lot(first, second) or other_floors(first, second)


def names_the_same_lots(first: AuctionSale, second: AuctionSale) -> bool:
    lots = cited_lots(first) - {ONLY_LOT}
    return bool(lots) and lots == cited_lots(second) - {ONLY_LOT}


def other_floors(first: AuctionSale, second: AuctionSale) -> bool:
    floors = _floor(first), _floor(second)
    return None not in floors and floors[0] != floors[1]


def _share_no_lot(first: AuctionSale, second: AuctionSale) -> bool:
    lots = [cited_lots(sale) - {ONLY_LOT} for sale in (first, second)]
    return all(lots) and lots[0].isdisjoint(lots[1])


def cited_lots(sale: AuctionSale) -> frozenset[int | str]:
    """Les lots que l'annonce nomme, en chiffres ou en lettres, sauf ceux qu'elle dit de la copropriété."""
    lots = _lots(sale)
    return lots.of_the_sale | lots.unsure | ({ONLY_LOT} if lots.only_one else set())


def _lots(sale: AuctionSale) -> _Lots:
    lots = _lots_in(sale_text(sale))
    if number := str(sale.raw_payload.get("lot_number") or "").strip():
        return lots._replace(of_the_sale=lots.of_the_sale | {int(number) if number.isdecimal() else number.lower()})
    return lots


@lru_cache(maxsize=_TEXTS_KEPT)
def _lots_in(text: str) -> _Lots:
    folded = fold(text)
    ranked = {
        *sale_lot_ordinals_named(folded),
        *(_LOT_WORDS[word] for word in _LOT_IN_WORDS_RE.findall(folded)),
        *sale_lot_letters_named(text),
    }
    numbers = sale_lot_numbers_named(folded) - ranked
    # Un seul grand numéro, et tous ceux de l'annonce peuvent être ceux de la copropriété (« lot 45, et lot 3 : une cave »).
    unsure = numbers if any(number > MOST_LOTS_OF_A_SALE for number in numbers) else set()
    return _Lots(frozenset(ranked | (numbers - unsure)), frozenset(unsure), bool(_ONLY_LOT_RE.search(folded)))


def sale_text(sale: AuctionSale) -> str:
    parts = (sale.title, sale.address, sale.description, sale.raw_text)
    # Un titre « Appartement » suivi d'une adresse « 12 rue… » ne nomme pas l'appartement 12.
    return unicodedata.normalize("NFC", "\n;\n".join(part for part in parts if part))


def _floor(sale: AuctionSale) -> int | str | None:
    return unit_floor(sale, sale_text(sale))


def unit_floor(sale: AuctionSale, text: str) -> int | str | None:
    return _floor_in(text, sale.property_type)


@lru_cache(maxsize=_TEXTS_KEPT)
def _floor_in(text: str, property_type: str | None) -> int | str | None:
    claim = select_unit_floor(unit_floor_claims(text, property_type))
    return claim.value if claim else None

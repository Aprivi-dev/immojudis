"""Le lot vendu d'une annonce à plusieurs lots, et les lots qu'une phrase nomme.

Règles communes à la lecture des pièces (``src.document_reading``), à la lecture en images (``src.document_vision``) et
à l'agent d'information : quel lot la vente porte (:func:`sold_lot_from_sale`), quels lots un texte nomme, et si une
citation parle d'un autre lot que lui (:func:`names_another_lot`). Le texte du seul lot vendu, dans l'annonce, est
donné par ``src.lot_scope``.
"""

from __future__ import annotations

import re
from collections.abc import Mapping
from dataclasses import dataclass

from src.normalize import clean_text
from src.occupancy_statements import fold


@dataclass(frozen=True)
class SoldLot:
    """The lot sold by a sale of a multi-lot listing, when the listing designates it for certain."""

    number: int
    lot_count: int | None = None
    label: str | None = None
    property_type: str | None = None
    city: str | None = None


def sold_lot_from_sale(property_type: object, city: object, lot_selection: object) -> SoldLot | None:
    """The lot of a sale whose listing has several (``source_lot_selection``, src.lot_scope).

    None for a one-lot sale and for an uncertain lot: the reading then works as before v3, without
    a « Bien vendu » line nor a lot rule (same principle as ``multi_lot_sale`` in
    pdf_fact_extraction: an unbound lot is never invented).
    """
    if not isinstance(lot_selection, Mapping) or lot_selection.get("status") != "selected":
        return None
    try:
        number = int(lot_selection.get("lot_number"))  # type: ignore[arg-type]
    except (TypeError, ValueError):
        return None
    try:
        lot_count: int | None = int(lot_selection.get("lot_count"))  # type: ignore[arg-type]
    except (TypeError, ValueError):
        lot_count = None
    if number < 1 or (lot_count is not None and (lot_count < 2 or number > lot_count)):
        return None
    return SoldLot(
        number=number,
        lot_count=lot_count,
        label=clean_text(lot_selection.get("lot_label")),
        property_type=clean_text(property_type),
        city=clean_text(city),
    )


_LOT_ORDINAL_WORDS = {
    "premier": 1, "premiere": 1, "second": 2, "seconde": 2, "deuxieme": 2, "troisieme": 3,
    "quatrieme": 4, "cinquieme": 5, "sixieme": 6, "septieme": 7, "huitieme": 8, "neuvieme": 9,
    "dixieme": 10,
}  # fmt: skip
_LOT_NUMBERS = re.compile(
    r"\blots?\s*(?:n(?:umeros?|os?)?\.?\s*)?(?P<numbers>\d{1,3}(?:\s*(?:,|et|&|a|-)\s*\d{1,3})*)\b"
)
_LOT_ORDINAL = re.compile(
    r"\b(?:(?P<digits>\d{1,2})\s*(?:er|ere|re|e|eme|nd|nde)|(?P<word>"
    + "|".join(_LOT_ORDINAL_WORDS)
    + r"))\s+lot\b"
)


# « lots 3 à 8 », « 3 à 5, 9 » ; pas « lots 1 et 2 à 14 heures », « à 12.500 € », « à 20,50 m² » ni « à 5 km » : une heure,
# un prix, une mesure.
_LOT_RANGE = re.compile(r"(\d+)\s*a\s*(\d+)\b(?!\s*(?:\d|eur|m2|metres|km?\b|h\b|heures?|min\b|minutes?|%)|[.,]\d)")
_LONGEST_LOT_RANGE = 30


def _fold_prices(text: str) -> str:
    """The folded text, which would otherwise lose « € »."""
    return fold(text.replace("€", " euros "))


def lot_numbers_named(text: str) -> set[int]:
    """Lot numbers a quote names: « lot 2 », « lot n° 2 », « lots 1 et 2 », « lots 3 à 8 », « 2ème lot », « second lot »."""
    folded = _fold_prices(text)
    return set().union(
        *(_numbers(match) for pattern in (_LOT_NUMBERS, _LOT_ORDINAL) for match in pattern.finditer(folded))
    )


def _numbers(match: re.Match[str]) -> set[int]:
    if match.re is _LOT_ORDINAL:
        return {int(match["digits"]) if match["digits"] else _LOT_ORDINAL_WORDS[match["word"]]}
    numbers = {int(value) for value in re.findall(r"\d+", match["numbers"])}
    if match.group().startswith("lots"):
        for bounds in _LOT_RANGE.finditer(match.string, match.start("numbers")):
            first, last = int(bounds[1]), int(bounds[2])
            if bounds.end() <= match.end() and last - first < _LONGEST_LOT_RANGE:
                numbers.update(range(first, last + 1))
    return numbers


# A lot number written next to these words is a co-ownership lot (« lots n° 1 et 2 de l'état descriptif de
# division », « lot 3 et les 120 tantièmes »), not a lot of the sale.
_CO_OWNERSHIP_LOT_CONTEXT = re.compile(r"copropriete|etat descriptif|tantiemes")
CO_OWNERSHIP_LOT_WINDOW_CHARS = 30


def sale_lot_numbers_named(text: str) -> set[int]:
    """Like :func:`lot_numbers_named`, without the numbers that a nearby word marks as co-ownership lots."""
    folded = _fold_prices(text)
    return _numbers_of_the_sale(_LOT_NUMBERS, folded) | _numbers_of_the_sale(_LOT_ORDINAL, folded)


def sale_lot_ordinals_named(text: str) -> set[int]:
    """The lots named by their rank in the sale: « premier lot », « 2ème lot ». A co-ownership lot has a number, no rank."""
    return _numbers_of_the_sale(_LOT_ORDINAL, _fold_prices(text))


def _numbers_of_the_sale(pattern: re.Pattern[str], folded: str) -> set[int]:
    return set().union(*(_numbers(match) for match in pattern.finditer(folded) if not _is_co_ownership_lot(match)))


# Read in the original case and only before a punctuation mark or the end of a line: « lot a usage », « LOT A VENDRE » and
# « lot N. 3 » name no letter.
_LOT_LETTERS = re.compile(
    r"\b(?i:lots?)[ ]+(?:(?i:n[°º]|no|num[ée]ro)[ ]*)?(?P<letters>[A-H](?:[ ]*(?:,|et|&)[ ]*[A-H])*)"
    r"(?=[ ]*(?:$|[:;,.)]|[-–—](?!\d)))",
    re.M,
)


def sale_lot_letters_named(text: str) -> set[str]:
    """The lots of the sale that a text names with a capital letter, in lower case: « Lot A : », « Lots A et B »."""
    return {
        letter.lower()
        for match in _LOT_LETTERS.finditer(text)
        if not _is_co_ownership_lot(match)
        for letter in re.findall(r"[A-H]", match["letters"])
    }


def _is_co_ownership_lot(match: re.Match[str]) -> bool:
    text = match.string
    before = text[max(0, match.start() - CO_OWNERSHIP_LOT_WINDOW_CHARS) : match.start()]
    after = text[match.end() : match.end() + CO_OWNERSHIP_LOT_WINDOW_CHARS]
    return any(_CO_OWNERSHIP_LOT_CONTEXT.search(fold(near)) for near in (before, after))


# Above this number, « lot n° 45 » alone is more likely a co-ownership lot than a lot of the sale.
MOST_LOTS_OF_A_SALE = 9


def names_another_lot(quote: str, lot: SoldLot) -> bool:
    """The quote names another lot of the sale and not the lot sold (« Le lot 2 est loué » on lot 1).

    Only numbers of the sale's own lots count (1 to ``lot_count``): « lot n° 45 » of a co-ownership
    is not a lot of the sale, nor a number that « copropriété », « état descriptif » or « tantièmes »
    follows or precedes closely (« lots n° 1 et 2 de l'état descriptif de division »).
    """
    highest = lot.lot_count or MOST_LOTS_OF_A_SALE
    named = {number for number in sale_lot_numbers_named(quote) if 1 <= number <= highest}
    return bool(named) and lot.number not in named

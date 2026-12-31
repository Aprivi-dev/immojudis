"""Le bien que nomme le texte d'une annonce : son lot dans la vente et son étage.

Deux annonces du même immeuble partagent tout le reste (adresse, audience, souvent la mise à prix). Toutes les règles qui
réunissent deux annonces lisent donc ces deux faits ici.
"""

from __future__ import annotations

import re
import unicodedata

from src.models import AuctionSale
from src.occupancy_statements import fold
from src.sold_lot import sale_lot_letters_named, sale_lot_numbers_named
from src.text_fact_scope import select_unit_floor, unit_floor_claims

# « lot deux », « lot unique », « en un seul lot » : ce que ``sold_lot`` ne lit pas.
_LOT_WORDS = {
    word: number
    for number, word in enumerate(("un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix"), 1)
}
_LOT_IN_WORDS_RE = re.compile(rf"\blot\s+(?:(?:no?|numero)\s+)?({'|'.join(_LOT_WORDS)})\b")
ONLY_LOT = "unique"
_ONLY_LOT_RE = re.compile(r"\blot\s+unique\b|\b(?:seul|unique)\s+lot\b")


def names_another_home(first: AuctionSale, second: AuctionSale) -> bool:
    """Deux lots de la vente ou deux étages différents : deux biens, même à la même adresse."""
    lots = [cited_lots(sale) - {ONLY_LOT} for sale in (first, second)]
    if all(lots) and lots[0].isdisjoint(lots[1]):
        return True
    floors = [unit_floor(sale, sale_text(sale)) for sale in (first, second)]
    return None not in floors and floors[0] != floors[1]


def cited_lots(sale: AuctionSale) -> set[int | str]:
    """Les lots de la vente que l'annonce nomme, en chiffres ou en lettres ; pas ceux de la copropriété."""
    text = sale_text(sale)
    folded = fold(text)
    lots: set[int | str] = {
        *sale_lot_numbers_named(folded),
        *(_LOT_WORDS[word] for word in _LOT_IN_WORDS_RE.findall(folded)),
        *sale_lot_letters_named(text),
    }
    if _ONLY_LOT_RE.search(folded):
        lots.add(ONLY_LOT)
    if number := str(sale.raw_payload.get("lot_number") or "").strip():
        lots.add(int(number) if number.isdecimal() else number.lower())
    return lots


def sale_text(sale: AuctionSale) -> str:
    parts = (sale.title, sale.address, sale.description, sale.raw_text)
    # Un titre « Appartement » suivi d'une adresse « 12 rue… » ne nomme pas l'appartement 12.
    return unicodedata.normalize("NFC", "\n;\n".join(part for part in parts if part))


def unit_floor(sale: AuctionSale, text: str) -> int | str | None:
    claim = select_unit_floor(unit_floor_claims(text, sale.property_type))
    return claim.value if claim else None

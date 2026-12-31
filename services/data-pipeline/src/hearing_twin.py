"""La même vente annoncée par deux sites : même tribunal, même jour d'audience à Paris, même mise à prix.

Ces trois faits ne prouvent rien seuls : deux lots d'un dossier les partagent souvent. Il faut donc, en plus :

* aucune autre annonce de l'un des deux sites avec ces trois faits, où que soit son bien, et aucune d'un troisième site
  dans la même commune ;
* la même commune, arrondissement compris ;
* rien de connu qui les sépare, et aucune des deux masquée, interrompue ou close (``_differs``).

La paire est alors proposée au propriétaire avec ses indices et ses doutes (``merge_hearing_twins``). Elle n'est réunie sans
relecture (``find_twin``) que s'il ne reste aucun doute (``_doubts``) : un doublon laissé vaut mieux que deux biens réunis.
Une remise en vente ou une surenchère a une autre audience : elle n'entre jamais ici.
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Iterator, Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import date
from decimal import Decimal

from src.admission import _QUARANTINE_PAYLOAD_KEYS, quarantine_reason
from src.dedupe import (
    _STRICT_SURFACE_TOLERANCE,
    _choose_primary,
    _in_known_different_departments,
    _is_multi_lot,
    _merge_into,
    different_measures,
    street_class,
    street_remainder,
    surface_for_comparison,
    whole_euros,
)
from src.dedupe_close_addresses import (
    abbreviated,
    cited_references,
    contradicts,
    known_courts,
    lawyer_names,
    numbers_and_name,
    sale_text,
)
from src.dedupe_streetless import GENERIC_TYPES, absorb_streetless, same_commune, types_compatible
from src.models import AuctionSale
from src.occupancy_statements import fold
from src.page_identity import NUMBER_SUFFIX, PLACE_NAMES, STREET_TYPES, changes_commune, changes_street
from src.sale_schedule import INTERRUPTED, civil_day
from src.sold_lot import sale_lot_numbers_named
from src.source_withdrawal import sale_source_names

HEARING_TWIN_CONFIDENCE = "hearing_twin"
_SAME_SURFACE = Decimal("0.02")
# Une somme de pièces, ou la mesure d'une partie du bien : pas une surface que l'annonce donne pour le bien.
_DEDUCED_SURFACE_FLAGS = frozenset({"surface_calculated_from_rooms", "partial_surface_measurement"})
# Masquée, interrompue ou close : ce que la vente est devenue ne se décide pas avec une annonce venue d'ailleurs.
_NOT_ON_SALE = INTERRUPTED | {"quarantined", "adjudicated", "past"}

_STREET_RE = re.compile(
    rf"\b(?:(?P<numbers>\d{{1,4}}{NUMBER_SUFFIX}(?:\s(?:(?:a|et)\s)?\d{{1,4}}{NUMBER_SUFFIX})*)\s)?"
    rf"(?P<name>(?:{STREET_TYPES})\s.+)"
)
# Ce qui suit le nom de la voie et désigne l'ensemble immobilier ou la place dans l'immeuble.
_AFTER_THE_STREET = frozenset({
    *PLACE_NAMES, "residence", "lotissement", "domaine", "immeuble", "ensemble", "copropriete", "etage", "lieudit", "hameau",
})

# « lot deux », « lot unique », « en un seul lot » : ce que ``sold_lot`` ne lit pas.
_LOT_WORDS = {
    word: number
    for number, word in enumerate(("un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix"), 1)
}
_LOT_IN_WORDS_RE = re.compile(rf"\blot\s+(?:(?:no?|numero)\s+)?({'|'.join(_LOT_WORDS)})\b")
_ONLY_LOT_RE = re.compile(r"\blot\s+unique\b|\b(?:seul|unique)\s+lot\b")

Hearing = tuple[date, int]

_RUN_SALES: ContextVar[Sequence[AuctionSale] | None] = ContextVar("run_sales", default=None)


@contextmanager
def whole_run(sales: Sequence[AuctionSale]) -> Iterator[None]:
    """Dans ce bloc, ``sales`` est tout ce que le passage a collecté : une vente se publie en les connaissant toutes."""
    token = _RUN_SALES.set(sales)
    try:
        yield
    finally:
        _RUN_SALES.reset(token)


def run_sales() -> Sequence[AuctionSale] | None:
    """Toutes les ventes du passage ; ``None`` tant que la collecte n'est pas finie."""
    return _RUN_SALES.get()


def hearing_of(sale: AuctionSale) -> Hearing | None:
    """Le jour et la mise à prix à l'euro ; ``None`` si l'un manque."""
    day, price = civil_day(sale.sale_date), whole_euros(sale.starting_price_eur)
    return (day, price) if day and price else None


def find_twin(sale: AuctionSale, stored: Iterable[AuctionSale], collected: Iterable[AuctionSale]) -> AuctionSale | None:
    """La vente de ``stored`` qui est ``sale`` sans relecture. ``collected`` : les annonces lues avec elle."""
    hearing = hearing_of(sale)
    stored = [row for row in stored if hearing and hearing_of(row) == hearing]
    if not stored:
        return None
    unstored = [
        other for other in collected if hearing_of(other) == hearing and not any(_same_page(other, row) for row in stored)
    ]
    twin = _only_partner(sale, [*stored, *unstored])
    if twin is None or all(twin is not row for row in stored) or _differs(sale, twin) or _doubts(sale, twin):
        return None
    return twin


def merge_hearing_twins(sales: list[AuctionSale]) -> tuple[list[AuctionSale], dict[str, str]]:
    """Réunit les paires à proposer, et dit les indices et les doutes de chacune par ``source_url`` de la vente conservée."""
    hearings: dict[Hearing, list[AuctionSale]] = {}
    for sale in sales:
        if hearing := hearing_of(sale):
            hearings.setdefault(hearing, []).append(sale)
    partners = {id(sale): _only_partner(sale, group) for group in hearings.values() for sale in group}
    merged_away: set[int] = set()
    reasons: dict[str, str] = {}
    for sale in sales:
        other = partners.get(id(sale))
        if other is None or id(sale) in merged_away or partners[id(other)] is not sale:
            continue
        partners[id(other)] = None
        if _differs(sale, other):
            continue
        reason = _to_review(sale, other)
        kept, removed = _merged(sale, other)
        reasons[kept.source_url] = reason
        merged_away.add(id(removed))
    return [sale for sale in sales if id(sale) not in merged_away], reasons


def _merged(first: AuctionSale, second: AuctionSale) -> tuple[AuctionSale, AuctionSale]:
    """(la vente conservée, l'autre) : celle qui a une voie garde son lieu et sa position."""
    streetless = [sale for sale in (first, second) if street_class(sale) == "none"]
    if len(streetless) == 1:
        removed = streetless[0]
        kept = second if removed is first else first
        absorb_streetless(kept, removed)
        kept.dedupe_confidence = HEARING_TWIN_CONFIDENCE
    else:
        kept = _choose_primary(first, second)
        removed = second if kept is first else first
        _merge_into(kept, removed, confidence=HEARING_TWIN_CONFIDENCE)
    return kept, removed


def _only_partner(sale: AuctionSale, others: Iterable[AuctionSale]) -> AuctionSale | None:
    """La seule annonce d'un autre site qui peut être ``sale`` ; ``None`` dès que deux annonces y prétendent."""
    hearing = hearing_of(sale)
    if hearing is None:
        return None
    rivals = [other for other in others if hearing_of(other) == hearing and not _same_page(other, sale)]
    rivals = [other for other in rivals if not _in_different_courts(other, sale)]
    if any(_share_a_site(other, sale) for other in rivals):
        return None
    candidates = [other for other in rivals if not changes_commune(other, sale)]
    if len(candidates) != 1:
        return None
    partner = candidates[0]
    return None if any(_share_a_site(other, partner) for other in rivals if other is not partner) else partner


def _same_page(first: AuctionSale, second: AuctionSale) -> bool:
    return first is second or not {first.source_url, *first.source_urls}.isdisjoint(
        {second.source_url, *second.source_urls}
    )


def _share_a_site(first: AuctionSale, second: AuctionSale) -> bool:
    return bool(_sites(first) & _sites(second))


def _sites(sale: AuctionSale) -> set[str]:
    return sale_source_names(sale.source_name, sale.observations)


def _in_different_courts(first: AuctionSale, second: AuctionSale) -> bool:
    courts = known_courts(first), known_courts(second)
    return all(courts) and courts[0].isdisjoint(courts[1])


def _differs(first: AuctionSale, second: AuctionSale) -> bool:
    """Un seul fait connu qui sépare les deux annonces, ou un fait obligatoire inconnu."""
    if any(_is_set_aside(sale) or _is_multi_lot(sale) for sale in (first, second)):
        return True
    if not known_courts(first) & known_courts(second) or not same_commune(first, second):
        return True
    if _in_known_different_departments(first, second) or not types_compatible(first, second):
        return True
    if different_measures(first, second) or (_surface_gap(first, second) or 0) > _STRICT_SURFACE_TOLERANCE:
        return True
    first_lots, second_lots = _cited_lots(first), _cited_lots(second)
    if first_lots and second_lots and first_lots.isdisjoint(second_lots):
        return True
    return _in_another_street(first, second) or contradicts(first, second)


def _is_set_aside(sale: AuctionSale) -> bool:
    """Le masquage noté sur la vente compte même si son statut dit encore « à venir »."""
    marked = any(sale.raw_payload.get(key) for key in _QUARANTINE_PAYLOAD_KEYS)
    return marked or sale.status in _NOT_ON_SALE or quarantine_reason(sale) is not None


def _to_review(first: AuctionSale, second: AuctionSale) -> str:
    """Ce que le propriétaire doit savoir de la paire, sans nommer ni la voie ni l'avocat : le rapport est public."""
    clues, doubts = ", ".join(_clues(first, second)), ", ".join(_doubts(first, second))
    return " ; à vérifier : ".join(filter(None, (clues, doubts)))


def _doubts(first: AuctionSale, second: AuctionSale) -> list[str]:
    """Ce qui manque pour réunir la paire sans relecture. Tous les lots d'un dossier ont le même avocat et le même numéro,
    ceux d'un immeuble la même voie et la même parcelle : seule la surface les distingue."""
    kinds = {(sale.property_type or "").lower() for sale in (first, second)}
    surfaces = _surface_of_the_property(first), _surface_of_the_property(second)
    doubts = {
        "aucun indice de dossier ni d'adresse": not _clues(first, second),
        "type de bien inconnu": len(kinds) > 1 or bool(kinds & GENERIC_TYPES),
        "surface inconnue": not all(surfaces),
        "surfaces à plus de 2 %": all(surfaces) and abs(surfaces[0] - surfaces[1]) > _SAME_SURFACE * max(surfaces),
        "lots cités différemment": _cited_lots(first) != _cited_lots(second),
    }
    return [name for name, found in doubts.items() if found]


def _clues(first: AuctionSale, second: AuctionSale) -> list[str]:
    """Ce qui rattache les deux annonces au même dossier ou à la même adresse."""
    _, first_files, first_parcels = cited_references(sale_text(first))
    _, second_files, second_parcels = cited_references(sale_text(second))
    clues = {
        "même voie": _in_the_same_street(first, second),
        "même référence cadastrale": bool(first_parcels & second_parcels),
        "même avocat": _same_lawyer(first, second),
        "même numéro de rôle": bool(first_files & second_files),
    }
    return [name for name, found in clues.items() if found]


def _surface_of_the_property(sale: AuctionSale) -> Decimal | None:
    """La surface publiée du bâti, ou du terrain si c'est un terrain qui est vendu ; ``None`` si elle est déduite."""
    measures_land, is_land = sale.app_surface_kind == "land", sale.property_type == "land"
    if measures_land != is_land or sale.surface_scope == "partial" or _DEDUCED_SURFACE_FLAGS & set(sale.quality_flags):
        return None
    return sale.app_surface_m2


def _cited_lots(sale: AuctionSale) -> set[int | str]:
    """Les lots de la vente que l'annonce nomme, en chiffres ou en lettres ; pas ceux de la copropriété."""
    text = fold(sale_text(sale))
    lots: set[int | str] = {*sale_lot_numbers_named(text), *(_LOT_WORDS[word] for word in _LOT_IN_WORDS_RE.findall(text))}
    if _ONLY_LOT_RE.search(text):
        lots.add("unique")
    if number := str(sale.raw_payload.get("lot_number") or "").strip():
        lots.add(int(number) if number.isdecimal() else number.lower())
    return lots


def _surface_gap(first: AuctionSale, second: AuctionSale) -> float | None:
    surfaces = surface_for_comparison(first), surface_for_comparison(second)
    return float(abs(surfaces[0] - surfaces[1]) / max(surfaces)) if all(surfaces) else None


def _same_lawyer(first: AuctionSale, second: AuctionSale) -> bool:
    """« Me Durand » et « Maître Claire Durand »."""
    names = lawyer_names(first), lawyer_names(second)
    return all(names) and (names[0] <= names[1] or names[1] <= names[0])


def _in_the_same_street(first: AuctionSale, second: AuctionSale) -> bool:
    places = street_remainder(first), street_remainder(second)
    if "none" in (street_class(first), street_class(second)):
        return False
    streets = [_street(place) for place in places]
    if None in streets:
        return places[0] == places[1]  # le même lieu-dit ou la même résidence, sans voie
    (first_numbers, first_name), (second_numbers, second_name) = streets
    if not _compatible_numbers(first_numbers, second_numbers):
        return False
    numbered = bool(first_numbers and second_numbers)
    return first_name == second_name or (numbered and _same_name_misspelt(first_name, second_name))


def _in_another_street(first: AuctionSale, second: AuctionSale) -> bool:
    if "none" in (street_class(first), street_class(second)) or _in_the_same_street(first, second):
        return False
    streets = _street(street_remainder(first)), _street(street_remainder(second))
    if None not in streets and not _compatible_numbers(streets[0][0], streets[1][0]):
        return True
    return changes_street(first, second)


def _street(place: str) -> tuple[tuple[str, ...], str] | None:
    """Les numéros et le nom de la voie, sans la résidence ni le bâtiment écrits avant ou après."""
    match = _STREET_RE.search(place)
    if match is None:
        return None
    words = match["name"].split()
    end = next((index for index, word in enumerate(words) if index > 1 and word in _AFTER_THE_STREET), len(words))
    name = " ".join(words[:end])
    numbered = numbers_and_name(f"{match['numbers']} {name}") if match["numbers"] else None
    return numbered or ((), name)


def _compatible_numbers(first: tuple[str, ...], second: tuple[str, ...]) -> bool:
    """Un numéro en commun, ou aucun d'un côté. « 12 » peut être « 12bis », que « 12ter » contredit."""
    if not first or not second:
        return True
    pairs = [(re.fullmatch(r"(\d+)(\D*)", left), re.fullmatch(r"(\d+)(\D*)", right)) for left in first for right in second]
    return any(
        left[1] == right[1] and (left[2] == right[2] or not left[2] or not right[2]) for left, right in pairs
    )


def _same_name_misspelt(first: str, second: str) -> bool:
    """Un mot abrégé ou mal écrit. Seul, il pourrait être une autre voie : ne vaut qu'avec le même numéro."""
    if abbreviated(first, second):
        return True
    left, right = first.split(), second.split()
    changed = [pair for pair in zip(left, right, strict=False) if pair[0] != pair[1]]
    return len(left) == len(right) and len(changed) == 1 and _is_slip_or_initial(*changed[0])


def _is_slip_or_initial(first: str, second: str) -> bool:
    """« v » pour « victor », ou une seule lettre ajoutée, oubliée, changée ou deux échangées dans un mot assez long."""
    short, long = sorted((first, second), key=len)
    if not (short + long).isalpha():
        return False
    if len(short) == 1:
        return long.startswith(short)
    if len(short) < 5:
        return False
    start = next((index for index, letters in enumerate(zip(short, long, strict=False)) if len(set(letters)) > 1), len(short))
    left, right = short[start:], long[start:]
    if len(short) < len(long):
        return left == right[1:]
    return left[1:] == right[1:] or (left[:2] == right[1::-1] and left[2:] == right[2:])

"""Rapprochement de deux annonces dont l'adresse diffère à peine, quand tout le reste est identique.

Réservé au balayage (``src.storage.duplicate_sweep``), qui lit toutes les ventes publiées et ne supprime une fiche que sur
approbation : une collecte ne voit pas toutes les ventes d'une audience, et réunirait sans relecture.

Trois écarts d'adresse, dans la même commune du même département :

* un numéro nommé par la plage de l'autre annonce (« 24 » et « 22/24 »), jamais un numéro compris entre ses bornes ;
* même numéro et une voyelle oubliée qui laisse trois consonnes de suite (« Prte » pour « Porte »), donc pas un autre mot.
  Toute autre lettre d'écart peut être une autre voie (« Pasteur » / « Pastour », « Martin » / « Marin », « Marine » /
  « Marne ») ;
* même voie et numéros différents, seulement avec la même surface écrite au centième.

Tout le reste doit être connu et identique (instant de l'audience, mise à prix, type, surface), sans aucune donnée
contradictoire, et aucune autre vente de l'audience ne doit pouvoir être l'une des deux.
"""

from __future__ import annotations

import re
from datetime import date
from itertools import combinations

from src.cadastre_references import parse_cadastral_references
from src.dedupe import (
    _STRICT_SURFACE_TOLERANCE,
    _choose_primary,
    _commune_address_keys,
    _distinct_shared_listings,
    _is_multi_lot,
    _lawyer_words,
    _merge_into,
    _same_locality_known_on_both_sides,
    _stated_courts,
    different_lots,
    locality,
    surface_for_comparison,
    whole_euros,
)
from src.dedupe_streetless import GENERIC_TYPES, UNKNOWN_COURTS, types_compatible
from src.models import AuctionSale
from src.page_identity import NUMBER_SUFFIX, STREET_TYPES
from src.sale_schedule import civil_day, has_known_time
from src.source_withdrawal import sale_source_names
from src.text_fact_scope import select_unit_floor, unit_floor_claims
from src.text_folding import to_ascii

CLOSE_ADDRESS_CONFIDENCE = "close_address"

_NUMBER = rf"\d{{1,4}}{NUMBER_SUFFIX}"
_NUMBERED_STREET_RE = re.compile(
    rf"(?P<numbers>{_NUMBER}(?:\s(?:(?:a|et)\s)?{_NUMBER})*)\s(?P<name>(?:{STREET_TYPES})\s.+)"
)
_RANGE_LINK_RE = re.compile(r"\b(?:a|et)\s(?=\d)")
_NUMBER_RE = re.compile(r"(\d+)\s?([a-z]*)")
# Une voyelle dont l'oubli met au moins trois consonnes à la suite.
_VOWEL_BETWEEN_CONSONANTS_RE = re.compile(
    r"(?<=[b-df-hj-np-tv-xz])[aeiouy](?=[b-df-hj-np-tv-xz]{2})|(?<=[b-df-hj-np-tv-xz]{2})[aeiouy](?=[b-df-hj-np-tv-xz])"
)

_NUMBER_SIGN_RE = re.compile(r"\bn\s?[°º]s?\s*", re.I)
_LOTS_RE = re.compile(
    r"\blots?\s+(?:de\s+copropriete\s+)?(?:(?:ns?|nos?|numeros?)\W*)?(\d{1,4}(?:\s*(?:,|et|&|/)\s*\d{1,4})*)\b", re.I
)
_COURT_FILE_RE = re.compile(r"\b(?:R\.?\s?G\b|repertoire\s+general)[^\d\n]{0,25}(\d{2,4})\s*/\s*(\d{1,6})\b", re.I)
_CADASTRE_RE = re.compile(r"\b(?:cadastr\w*|sections?)\W+((?:(?!\bd'|\bcontenance\b)[^.;\n]){1,80})", re.I)
_LAW_FIRM_WORDS = frozenset({"selarl", "selas", "scp", "sarl", "aarpi", "cabinet", "associes", "associe", "barreau"})


def merge_close_addresses(sales: list[AuctionSale]) -> list[AuctionSale]:
    """Réunit les paires sûres. Toutes se décident avant la première fusion : l'ordre de lecture n'y change rien."""
    hearings: dict[tuple[date, int], list[AuctionSale]] = {}
    for sale in sales:
        day, price = civil_day(sale.sale_date), whole_euros(sale.starting_price_eur)
        if day is not None and price is not None:
            hearings.setdefault((day, price), []).append(sale)
    pairs = [
        pair
        for hearing in hearings.values()
        for pair in combinations(hearing, 2)
        if _same_sale_at_close_addresses(*pair) and not _has_another_candidate(pair, hearing)
    ]
    merged_away: set[int] = set()
    for first, second in pairs:
        preferred = _choose_primary(first, second)
        secondary = second if preferred is first else first
        _merge_into(preferred, secondary, confidence=CLOSE_ADDRESS_CONFIDENCE)
        merged_away.add(id(secondary))
    return [sale for sale in sales if id(sale) not in merged_away]


def _same_sale_at_close_addresses(first: AuctionSale, second: AuctionSale) -> bool:
    return _same_facts(first, second) and _close_addresses(first, second) and not _contradicts(first, second)


def _same_facts(first: AuctionSale, second: AuctionSale) -> bool:
    """Audience à l'heure près, mise à prix, type et surface : tous connus, tous identiques."""
    if first.sale_date is None or first.sale_date != second.sale_date or not has_known_time(first.sale_date):
        return False
    if first.starting_price_eur != second.starting_price_eur:
        return False
    kind = (first.property_type or "").lower()
    if kind in GENERIC_TYPES or kind != (second.property_type or "").lower():
        return False
    surface = surface_for_comparison(first)
    same_nature = (first.app_surface_kind == "land") == (second.app_surface_kind == "land")
    return bool(surface) and surface == surface_for_comparison(second) and same_nature


def _close_addresses(first: AuctionSale, second: AuctionSale) -> bool:
    postal_codes = {code for code in (locality(first)[0], locality(second)[0]) if code}
    if len(postal_codes) > 1:
        return False
    first_streets, second_streets = _streets_by_commune(first), _streets_by_commune(second)
    return any(
        _close_streets(first_streets[commune], second_streets[commune], first)
        for commune in first_streets.keys() & second_streets.keys()
    )


def _streets_by_commune(sale: AuctionSale) -> dict[str, str]:
    """Voie normalisée par commune, quartier compris ; seulement quand le département est connu."""
    split = (key.split("|", 1) for key in _commune_address_keys(sale) if "@" in key)
    return {commune: street for street, commune in split}


def _close_streets(first: str, second: str, sale: AuctionSale) -> bool:
    left, right = _numbers_and_name(first), _numbers_and_name(second)
    if first == second or left is None or right is None:
        return False
    (left_numbers, left_name), (right_numbers, right_name) = left, right
    if left_name != right_name:
        return left_numbers == right_numbers and _vowel_forgotten(left_name, right_name)
    return bool(left_numbers & right_numbers) or _measured_to_the_hundredth(sale)


def _numbers_and_name(street: str) -> tuple[frozenset[str], str] | None:
    """Les numéros que l'adresse nomme et la voie ; rien si elle ne commence pas par un numéro ou une plage croissante."""
    match = _NUMBERED_STREET_RE.fullmatch(street)
    if match is None:
        return None
    numbers = _NUMBER_RE.findall(_RANGE_LINK_RE.sub("", match["numbers"]))
    values = [int(number) for number, _suffix in numbers]
    if values != sorted(values):  # « 24/2 » : un numéro et un bâtiment, pas une plage
        return None
    return frozenset(f"{int(number)}{suffix}" for number, suffix in numbers), match["name"]


def _vowel_forgotten(first: str, second: str) -> bool:
    left, right = first.split(), second.split()
    changed = [pair for pair in zip(left, right, strict=False) if pair[0] != pair[1]]
    if len(left) != len(right) or len(changed) != 1:
        return False
    short, full = sorted(changed[0], key=len)
    return any(
        full[: vowel.start()] + full[vowel.end() :] == short for vowel in _VOWEL_BETWEEN_CONSONANTS_RE.finditer(full)
    )


def _measured_to_the_hundredth(sale: AuctionSale) -> bool:
    tenths = surface_for_comparison(sale) * 10
    return tenths != tenths.to_integral_value()


def _contradicts(first: AuctionSale, second: AuctionSale) -> bool:
    """Une seule donnée comparable qui diffère écarte la paire."""
    if sale_source_names(first.source_name, first.observations) & sale_source_names(
        second.source_name, second.observations
    ):
        return True  # deux annonces d'une même source, même déjà réunies à d'autres : deux lots
    if _distinct_shared_listings(first, second) or different_lots(first, second):
        return True
    if _is_multi_lot(first) or _is_multi_lot(second):
        return True
    first_courts, second_courts = _courts(first), _courts(second)
    if not first_courts | second_courts or (first_courts and second_courts and not first_courts & second_courts):
        return True
    first_lawyers, second_lawyers = _lawyer_names(first), _lawyer_names(second)
    if first_lawyers and second_lawyers and not first_lawyers & second_lawyers:
        return True
    first_text, second_text = _text(first), _text(second)
    first_floor, second_floor = _floor(first, first_text), _floor(second, second_text)
    if None not in (first_floor, second_floor) and first_floor != second_floor:
        return True
    return any(
        not (named <= other or other <= named)
        for named, other in zip(_references(first_text), _references(second_text), strict=True)
        if named and other
    )


def _courts(sale: AuctionSale) -> set[str]:
    return (_stated_courts(sale) or {sale.tribunal_code or ""}) - UNKNOWN_COURTS


def _lawyer_names(sale: AuctionSale) -> set[str]:
    return {word for word in _lawyer_words(sale.lawyer_name) - _LAW_FIRM_WORDS if len(word) > 2}


def _text(sale: AuctionSale) -> str:
    return "\n".join(part for part in (sale.title, sale.description, sale.raw_text) if part)


def _floor(sale: AuctionSale, text: str) -> int | str | None:
    claim = select_unit_floor(unit_floor_claims(text, sale.property_type))
    return claim.value if claim else None


def _references(text: str) -> tuple[set[object], ...]:
    """Numéros de lot, numéros de dossier du tribunal et parcelles que le texte cite."""
    text = to_ascii(_NUMBER_SIGN_RE.sub("no ", text.replace("’", "'")))
    return (
        {int(number) for lots in _LOTS_RE.findall(text) for number in re.findall(r"\d+", lots)},
        {(year[-2:], int(number)) for year, number in _COURT_FILE_RE.findall(text)},
        {(ref.section, ref.number) for passage in _CADASTRE_RE.findall(text) for ref in parse_cadastral_references(passage)},
    )


def _has_another_candidate(pair: tuple[AuctionSale, AuctionSale], hearing: list[AuctionSale]) -> bool:
    return any(
        _may_be(other, sale) for other in hearing if all(other is not member for member in pair) for sale in pair
    )


def _may_be(other: AuctionSale, sale: AuctionSale) -> bool:
    """À jour et mise à prix égaux : même commune, et rien dans le type ni la surface ne l'écarte."""
    if not _same_locality_known_on_both_sides(other, sale) or not types_compatible(other, sale):
        return False
    surface, reference = surface_for_comparison(other), surface_for_comparison(sale)
    return not surface or abs(surface - reference) / max(surface, reference) <= _STRICT_SURFACE_TOLERANCE

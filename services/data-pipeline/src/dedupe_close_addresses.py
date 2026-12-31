"""Rapprochement de deux annonces dont l'adresse diffère à peine et dont les faits comparables concordent.

Réservé au balayage (``src.storage.duplicate_sweep``), qui lit toutes les ventes publiées et ne supprime une fiche que sur
approbation : une collecte ne voit pas toutes les ventes d'une audience, et réunirait sans relecture.

Trois écarts d'adresse, dans la même commune du même département :

* un numéro nommé par la plage de l'autre annonce (« 24 » et « 22/24 »), jamais un numéro compris entre ses bornes ;
* même numéro et un mot abrégé en un début imprononçable (« Prte » pour « Porte »), donc pas un autre mot. Toute autre
  lettre d'écart peut être une autre voie (« Pasteur » / « Pastour », « Marine » / « Marne », « Forts » / « Forêts ») ;
* même voie, numéros voisins du même côté, seulement avec la même surface écrite au centième.

L'instant de l'audience, la mise à prix, le type et la surface doivent être connus et identiques. Tribunal, avocat, étage,
bâtiment, escalier, porte, appartement et autres places, lot, nombre de pièces, occupation, terrain, Carrez, dossier et
parcelle ne sont comparés que s'ils sont
connus des deux côtés : un seul écart écarte la paire. Aucune autre vente de l'audience ne doit pouvoir être l'une des deux.
"""

from __future__ import annotations

import re
import unicodedata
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
from src.occupancy_statements import CERTAIN_STATUSES, OCCUPIED, same_occupancy_family
from src.page_identity import NUMBER_SUFFIX, PLACE_NAMES, STREET_TYPES
from src.sale_schedule import civil_day, has_known_time
from src.source_withdrawal import sale_source_names
from src.text_fact_scope import fold_aligned, select_unit_floor, unit_floor_claims
from src.text_folding import to_ascii

CLOSE_ADDRESS_CONFIDENCE = "close_address"

_NUMBER = rf"\d{{1,4}}{NUMBER_SUFFIX}"
_NUMBERED_STREET_RE = re.compile(
    rf"(?P<numbers>{_NUMBER}(?:\s(?:(?:a|et)\s)?{_NUMBER})*)\s(?P<name>(?:{STREET_TYPES})\s.+)"
)
_RANGE_LINK_RE = re.compile(r"\b(?:a|et)\s(?=\d)")
_NUMBER_RE = re.compile(r"(\d+)\s?([a-z]*)")
_VOWEL_RE = re.compile(r"[aeiouy]")
# Trois consonnes en tête, sans les débuts de mots réels (« Str », « Chr », « Thr », « Phl »…) ni les chiffres romains.
_UNPRONOUNCEABLE_START_RE = re.compile(r"(?!s|[cpt]h)[b-df-hj-np-tv-wz]{3}(?=.*[aeiouy])")
# De 19 à 23 : deux immeubles plus loin sur le même trottoir (les numéros y vont de deux en deux). Au-delà, l'écart n'est
# plus une hésitation sur l'entrée d'un même ensemble.
_NEIGHBOURING_NUMBERS = 4

_NUMBER_SIGN_RE = re.compile(r"\bn\s?[°º]s?\s*", re.I)
_LOTS_RE = re.compile(
    r"\blots?\s+(?:de\s+copropriete\s+)?(?:(?:ns?|nos?|numeros?)\W*)?(\d{1,4}(?:\s*(?:,|et|&|/)\s*\d{1,4})*)\b", re.I
)
_COURT_FILE_RE = re.compile(r"\b(?:R\.?\s?G\b|repertoire\s+general)[^\d\n]{0,25}(\d{2,4})\s*/\s*(\d{1,6})\b", re.I)
_CADASTRE_RE = re.compile(r"\b(?:cadastr\w*|sections?|parcelles?)\W+((?:(?!\bd'|\bcontenance\b)[^.;\n]){1,80})", re.I)
# Ce qui désigne un bien dans un immeuble ou un terrain. Les lots se lisent à part (``_LOTS_RE``).
_PLACE_NAMES = {
    **{noun: name for noun, name in PLACE_NAMES.items() if name != "lot"},
    "cage": "escalier", "logement": "appartement",
    **{noun: noun for noun in ("entree", "local", "box", "villa", "cave", "parking", "parcelle")},
    "locaux": "local",
}
_PLACE_NOUN_RE = re.compile(rf"\b({'|'.join(_PLACE_NAMES)})(s?)\b\.?")
# Une lettre, un numéro ou un côté. « à usage » et « a été » ne nomment rien, ni « appartement 3 pièces », « villa T3 » ou
# « Appartement » suivi à la ligne de « 12 bis rue… ».
_BEFORE_A_STREET = rf"(?:\s*(?:bis|ter|quater)\b)?[\s,]*(?:{STREET_TYPES.replace('ee', '[ée]e')}|bd|av)\b"
_PLACE_VALUE = (
    r"(?<!\w)(?:(?i:(?:à|de)\s+)?(?i:gauche|droite?)\b"
    r"|(?![TF]\d)(?:[A-Zb-xz]\d{0,3}|\d{1,4}[A-Za-z]?)\b(?!['’])"
    r"(?!\s*(?i:pi[èe]ces?|p\b|chambres?|places?|voitures?|v[ée]hicules?|niveaux?|m²|m2|ares?\b|ha\b|hectares?|[.,]\d"
    rf"|usage|r[ée]nover|r[ée]habiliter|d[ée]molir|vendre|{_BEFORE_A_STREET})))"
)
_PLACE_NUMBER_SIGN = r"\s*(?:(?i:ns?\s?[°º]s?|nos?\b|num[ée]ros?)\s*)?"
_ONE_PLACE_RE = re.compile(rf"{_PLACE_NUMBER_SIGN}({_PLACE_VALUE})")
_PLACES_RE = re.compile(rf"{_PLACE_NUMBER_SIGN}{_PLACE_VALUE}(?:\s*(?:,|/|&|\bet\b){_PLACE_NUMBER_SIGN}{_PLACE_VALUE})*")
_LAW_FIRM_WORDS = frozenset({"selarl", "selas", "scp", "sarl", "aarpi", "cabinet", "associes", "associe", "barreau"})


def merge_close_addresses(sales: list[AuctionSale]) -> tuple[list[AuctionSale], dict[str, str]]:
    """Réunit les paires proposées, et dit l'écart d'adresse de chacune par ``source_url`` de la vente conservée.

    Toutes se décident avant la première fusion : l'ordre de lecture n'y change rien.
    """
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
    gaps: dict[str, str] = {}
    for first, second in pairs:
        preferred = _choose_primary(first, second)
        secondary = second if preferred is first else first
        if gap := _address_gap(preferred, secondary):
            gaps[preferred.source_url] = gap
        _merge_into(preferred, secondary, confidence=CLOSE_ADDRESS_CONFIDENCE)
        merged_away.add(id(secondary))
    return [sale for sale in sales if id(sale) not in merged_away], gaps


def _same_sale_at_close_addresses(first: AuctionSale, second: AuctionSale) -> bool:
    return _same_facts(first, second) and bool(_address_gap(first, second)) and not contradicts(first, second)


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


def _address_gap(first: AuctionSale, second: AuctionSale) -> str | None:
    """L'écart entre deux adresses proches, sans nommer la voie (le rapport est public) ; ``None`` si elles ne le sont pas."""
    postal_codes = {code for code in (locality(first)[0], locality(second)[0]) if code}
    if len(postal_codes) > 1:
        return None
    first_streets, second_streets = _streets_by_commune(first), _streets_by_commune(second)
    gaps = (
        _street_gap(first_streets[commune], second_streets[commune], first)
        for commune in sorted(first_streets.keys() & second_streets.keys())
    )
    return next(filter(None, gaps), None)


def _streets_by_commune(sale: AuctionSale) -> dict[str, str]:
    """Voie normalisée par commune, quartier compris ; seulement quand le département est connu."""
    split = (key.split("|", 1) for key in _commune_address_keys(sale) if "@" in key)
    return {commune: street for street, commune in split}


def _street_gap(first: str, second: str, sale: AuctionSale) -> str | None:
    left, right = numbers_and_name(first), numbers_and_name(second)
    if first == second or left is None or right is None:
        return None
    (left_numbers, left_name), (right_numbers, right_name) = left, right
    if left_name != right_name:
        same_street = left_numbers == right_numbers and abbreviated(left_name, right_name)
        return "voie écrite autrement, même numéro" if same_street else None
    if set(left_numbers) & set(right_numbers) or (
        _neighbours(left_numbers, right_numbers) and _measured_to_the_hundredth(sale)
    ):
        return f"{_written(left_numbers)} / {_written(right_numbers)}, même voie"
    return None


def _written(numbers: tuple[str, ...]) -> str:
    return f"{'plage' if len(numbers) > 1 else 'numéro'} {'/'.join(numbers)}"


def _neighbours(first: tuple[str, ...], second: tuple[str, ...]) -> bool:
    gaps = [
        abs(int(re.sub(r"\D", "", left)) - int(re.sub(r"\D", "", right))) for left in first for right in second
    ]
    return min(gaps) <= _NEIGHBOURING_NUMBERS and all(gap % 2 == 0 for gap in gaps)


def numbers_and_name(street: str) -> tuple[tuple[str, ...], str] | None:
    """Les numéros que l'adresse nomme et la voie ; rien si elle ne commence pas par un numéro ou une plage croissante."""
    match = _NUMBERED_STREET_RE.fullmatch(street)
    if match is None:
        return None
    numbers = _NUMBER_RE.findall(_RANGE_LINK_RE.sub("", match["numbers"]))
    values = [int(number) for number, _suffix in numbers]
    if values != sorted(values):  # « 24/2 » : un numéro et un bâtiment, pas une plage
        return None
    return tuple(f"{int(number)}{suffix}" for number, suffix in numbers), match["name"]


def abbreviated(first: str, second: str) -> bool:
    left, right = first.split(), second.split()
    changed = [pair for pair in zip(left, right, strict=False) if pair[0] != pair[1]]
    if len(left) != len(right) or len(changed) != 1:
        return False
    short, full = sorted(changed[0], key=len)
    if not _UNPRONOUNCEABLE_START_RE.match(short) or _UNPRONOUNCEABLE_START_RE.match(full):
        return False
    return any(full[: vowel.start()] + full[vowel.end() :] == short for vowel in _VOWEL_RE.finditer(full))


def _measured_to_the_hundredth(sale: AuctionSale) -> bool:
    tenths = surface_for_comparison(sale) * 10
    return tenths != tenths.to_integral_value()


def contradicts(first: AuctionSale, second: AuctionSale) -> bool:
    """Une seule donnée comparable qui diffère écarte la paire."""
    if sale_source_names(first.source_name, first.observations) & sale_source_names(
        second.source_name, second.observations
    ):
        return True  # deux annonces d'une même source, même déjà réunies à d'autres : deux lots
    if _distinct_shared_listings(first, second) or different_lots(first, second):
        return True
    if _is_multi_lot(first) or _is_multi_lot(second):
        return True
    first_courts, second_courts = known_courts(first), known_courts(second)
    if not first_courts | second_courts or (first_courts and second_courts and not first_courts & second_courts):
        return True
    first_lawyers, second_lawyers = lawyer_names(first), lawyer_names(second)
    if first_lawyers and second_lawyers and not first_lawyers & second_lawyers:
        return True
    fields = ["rooms_count", "carrez_surface_m2"]
    if not first.app_surface_kind == second.app_surface_kind == "land":  # sinon c'est la surface vendue, déjà comparée
        fields.append("land_surface_m2")
    for field in fields:
        known, other = getattr(first, field), getattr(second, field)
        if known and other and known != other:
            return True
    if _different_occupancy(first.occupancy_status, second.occupancy_status):
        return True
    first_text, second_text = sale_text(first), sale_text(second)
    first_floor, second_floor = unit_floor(first, first_text), unit_floor(second, second_text)
    if None not in (first_floor, second_floor) and first_floor != second_floor:
        return True
    first_places, second_places = named_places(first_text), named_places(second_text)
    if any(
        not (first_places[name] <= second_places[name] or second_places[name] <= first_places[name])
        for name in first_places.keys() & second_places.keys()
    ):
        return True
    return any(
        not (named <= other or other <= named)
        for named, other in zip(cited_references(first_text), cited_references(second_text), strict=True)
        if named and other
    )


def known_courts(sale: AuctionSale) -> set[str]:
    return (_stated_courts(sale) or {sale.tribunal_code or ""}) - UNKNOWN_COURTS


def lawyer_names(sale: AuctionSale) -> set[str]:
    return {word for word in _lawyer_words(sale.lawyer_name) - _LAW_FIRM_WORDS if len(word) > 2}


def _different_occupancy(first: str | None, second: str | None) -> bool:
    """« Occupé » ne contredit pas « loué », qui le précise ; « loué » contredit « occupé par le propriétaire »."""
    if first == second or first not in CERTAIN_STATUSES or second not in CERTAIN_STATUSES:
        return False
    return not (OCCUPIED in (first, second) and same_occupancy_family(first, second))


def sale_text(sale: AuctionSale) -> str:
    parts = (sale.title, sale.address, sale.description, sale.raw_text)
    # Un titre « Appartement » suivi d'une adresse « 12 rue… » ne nomme pas l'appartement 12.
    return unicodedata.normalize("NFC", "\n;\n".join(part for part in parts if part))


def unit_floor(sale: AuctionSale, text: str) -> int | str | None:
    claim = select_unit_floor(unit_floor_claims(text, sale.property_type))
    return claim.value if claim else None


def named_places(text: str) -> dict[str, set[str]]:
    """Bâtiments, escaliers, portes, appartements… que le texte nomme ; une liste ne se lit qu'après un pluriel."""
    places: dict[str, set[str]] = {}
    # Le nom se lit sans accent ; la valeur, dans le texte d'origine, où « à » n'est pas « A ».
    for noun in _PLACE_NOUN_RE.finditer(fold_aligned(text)):
        plural = noun.group(2) or noun.group(1) == "locaux"
        named = (_PLACES_RE if plural else _ONE_PLACE_RE).match(text, noun.end())
        if named is None:
            continue
        values = {value.split()[-1].upper().lstrip("0") for value in _ONE_PLACE_RE.findall(named.group())}
        places.setdefault(_PLACE_NAMES[noun.group(1)], set()).update(
            "DROITE" if value == "DROIT" else value for value in values
        )
    return places


def cited_references(text: str) -> tuple[set[object], ...]:
    """Lots, dossiers du tribunal et parcelles que le texte cite."""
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

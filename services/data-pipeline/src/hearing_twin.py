"""La même vente annoncée par deux sites : même tribunal, même jour d'audience à Paris, même mise à prix.

Ces trois faits ne prouvent rien seuls : deux lots d'un dossier les partagent souvent. Il faut donc, en plus :

* aucune autre annonce de l'un des deux sites avec ces trois faits, où que soit son bien, et aucune d'un troisième site
  dans la même commune ;
* la même commune, arrondissement compris ;
* rien de connu qui les sépare (``_differs``).

Si aucune des deux n'est masquée, interrompue ou close (``is_set_aside``), la paire est alors proposée au propriétaire avec ses indices et ses doutes (``merge_hearing_twins``). Elle n'est réunie sans
relecture que s'il ne reste aucun doute (``_is_certain``), à la publication (``find_twin``) comme entre deux annonces du même
passage (``merge_run_sales``) : un doublon laissé vaut mieux que deux biens réunis. Une fiche masquée, interrompue ou close
reçoit aussi la sienne à la publication, et reste ce qu'elle est : la vente ne revient pas en ligne sous un autre site.
Une remise en vente ou une surenchère a une autre audience : elle n'entre jamais ici.
"""

from __future__ import annotations

import logging
import re
from collections import Counter
from collections.abc import Callable, Iterable, Iterator, Mapping, Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import date
from decimal import Decimal
from typing import Any

from src.admission import QUARANTINE_PAYLOAD_KEYS, quarantine_reason
from src.base_reads import was_reread
from src.dedupe import (
    SURFACE_TOLERANCE,
    Pair,
    _address_dedupe_keys,
    _choose_primary,
    _in_known_different_departments,
    _is_multi_lot,
    _merge_into,
    different_measures,
    merge_duplicate_sales,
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
)
from src.dedupe_streetless import absorb_streetless, same_commune
from src.listing_minimum import detail_unread
from src.models import AuctionSale
from src.named_home import GENERIC_TYPES, cited_lots, other_floors, sale_text, types_compatible
from src.page_identity import NUMBER_SUFFIX, PLACE_NAMES, STREET_TYPES, changes_commune, changes_street
from src.sale_finalization import derive_sale_facts
from src.sale_schedule import INTERRUPTED, civil_day
from src.source_withdrawal import sale_source_names
from src.tribunal import fill_tribunal

LOGGER = logging.getLogger(__name__)

HEARING_TWIN_CONFIDENCE = "hearing_twin"
_SAME_SURFACE = 0.02
# Une somme de pièces, ou la mesure d'une partie du bien : pas une surface que l'annonce donne pour le bien.
_DEDUCED_SURFACE_FLAGS = frozenset({"surface_calculated_from_rooms", "partial_surface_measurement"})
_NOT_ON_SALE = INTERRUPTED | {"adjudicated", "past"}

_STREET_RE = re.compile(
    rf"\b(?:(?P<numbers>\d{{1,4}}{NUMBER_SUFFIX}(?:\s(?:(?:a|et)\s)?\d{{1,4}}{NUMBER_SUFFIX})*)\s)?"
    rf"(?P<name>(?:{STREET_TYPES})\s.+)"
)
# Ce qui suit le nom de la voie et désigne l'ensemble immobilier ou la place dans l'immeuble.
_AFTER_THE_STREET = frozenset({
    *PLACE_NAMES, "residence", "lotissement", "domaine", "immeuble", "ensemble", "copropriete", "etage", "lieudit", "hameau",
})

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
    """La vente de ``stored`` qui est ``sale`` sans relecture. ``collected`` : les annonces lues avec elle.

    Chacune des deux peut être masquée, interrompue ou close (``is_set_aside``) : l'appelant en décide.
    """
    hearing = hearing_of(sale)
    stored = [row for row in stored if hearing and hearing_of(row) == hearing]
    if not stored:
        return None
    unstored = [
        other for other in collected if hearing_of(other) == hearing and not any(_same_page(other, row) for row in stored)
    ]
    twin = _only_partner(sale, [*stored, *unstored])
    return twin if any(twin is row for row in stored) and _is_certain(sale, twin) else None


def _is_certain(first: AuctionSale, second: AuctionSale) -> bool:
    return not _differs(first, second) and not _doubts(first, second)


def is_page_read(sale: AuctionSale) -> bool:
    """La fiche de l'annonce a été lue à ce passage : sinon ses faits manquent, ou viennent de la base."""
    return was_reread(sale.raw_payload) and not detail_unread(sale)


def merge_run_sales(
    observations: Iterable[AuctionSale],
    known: Mapping[str, Mapping[str, Any]] | None = None,
    *,
    free_to_join: Callable[[list[Pair]], list[Pair]] = lambda pairs: pairs,
) -> list[AuctionSale]:
    """Les ventes d'un passage dont la collecte est finie. ``known`` : la fiche en ligne de chaque adresse déjà connue.

    Ce qu'une fiche en ligne a déjà réuni reste ensemble, et deux fiches en ligne restent deux : chaque annonce met à jour la
    sienne. Deux annonces encore inconnues se réunissent par la règle de la publication ; si l'une est en ligne, la
    publication décide, avec la fiche verrouillée sous les yeux. ``free_to_join`` écarte les paires que la base tient à part.
    """
    rows = _rows_by_page(known or {})

    def published_apart(first: AuctionSale, second: AuctionSale) -> bool:
        online = _online_rows(first, rows), _online_rows(second, rows)
        return all(online) and online[0].isdisjoint(online[1])

    return merge_duplicate_sales(
        observations,
        then=lambda sales: _merge_new_twins(_merge_published_together(sales, rows), rows, free_to_join),
        published_apart=published_apart,
    )


def _rows_by_page(known: Mapping[str, Mapping[str, Any]]) -> dict[str, str]:
    """L'adresse principale de la fiche qui porte chaque page ; une page qui a fondé sa propre fiche n'en suit pas d'autre."""
    founders = {str(row.get("source_url")) for row in known.values()}
    return {page: page if page in founders else str(row.get("source_url") or page) for page, row in known.items()}


def _merge_published_together(sales: list[AuctionSale], rows: Mapping[str, str]) -> list[AuctionSale]:
    """Réunit les annonces d'une même fiche en ligne, même si la règle ne les réunirait plus. À une autre audience ou à un
    autre prix, l'une des deux est en retard : la publication les écrit alors l'une après l'autre dans la même fiche."""
    together: dict[tuple[str, Hearing], list[AuctionSale]] = {}
    merged_away: set[int] = set()
    for sale in sales:
        online, hearing = _online_rows(sale, rows), hearing_of(sale)
        if len(online) != 1 or hearing is None:
            continue
        group = together.setdefault((*online, hearing), [])
        partner = next(
            (other for other in group if not _share_a_site(other, sale) and not _at_two_addresses(other, sale)), None
        )
        if partner is None:
            group.append(sale)
            continue
        kept, removed = _merged(partner, sale, confidence="persisted_identity")
        merged_away.add(id(removed))
        group[:] = [kept if other is partner else other for other in group]
    return [sale for sale in sales if id(sale) not in merged_away]


def _online_rows(sale: AuctionSale, rows: Mapping[str, str]) -> set[str]:
    return {rows[url] for url in (sale.source_url, *sale.source_urls) if url in rows}


def _merge_new_twins(
    sales: list[AuctionSale], rows: Mapping[str, str], free_to_join: Callable[[list[Pair]], list[Pair]]
) -> list[AuctionSale]:
    new = Counter(hearing_of(sale) for sale in sales if not _online_rows(sale, rows))
    compared = [(sale, _with_its_court(sale)) for sale in sales if hearing_of(sale) and new[hearing_of(sale)] > 1]
    originals = {id(located): sale for sale, located in compared}
    # Les textes ne se lisent que pour les paires encore possibles : c'est ce qui coûte.
    pairs = [
        tuple(originals[id(located)] for located in pair) for pair in _pairs([located for _sale, located in compared])
        if not any(_online_rows(sale, rows) for sale in pair) and all(map(is_page_read, pair)) and not _at_two_addresses(*pair)
    ]
    twins = [pair for pair in pairs if _is_certain_once_published(*pair)]
    merged_away = {
        id(_merged(*pair, confidence=HEARING_TWIN_CONFIDENCE)[1]) for pair in (free_to_join(twins) if twins else [])
    }
    return [sale for sale in sales if id(sale) not in merged_away]


def _is_certain_once_published(first: AuctionSale, second: AuctionSale) -> bool:
    ready = _prepared(first, derive_sale_facts), _prepared(second, derive_sale_facts)
    return not any(map(is_masked, ready)) and _is_certain(*ready)


def _at_two_addresses(first: AuctionSale, second: AuctionSale) -> bool:
    """Deux adresses précises écrites autrement. La publication, qui sait ce que chaque page disait, les réunit sans
    changer celle de la fiche ; réunies avant elle, l'une semblerait contredire l'autre, déjà parue."""
    keys = set(_address_dedupe_keys(first)), set(_address_dedupe_keys(second))
    return all(keys) and keys[0].isdisjoint(keys[1])


def _with_its_court(sale: AuctionSale) -> AuctionSale:
    return _prepared(sale, fill_tribunal)


def _prepared(sale: AuctionSale, prepare: Callable[[AuctionSale], object]) -> AuctionSale:
    """Copie avec les faits qu'aura la vente à sa publication : la même règle y lit les mêmes faits."""
    ready = sale.model_copy(deep=True)
    try:
        prepare(ready)
    except Exception as exc:  # noqa: BLE001 - la préparation de chaque vente, plus loin, note et isole l'échec
        LOGGER.warning("Listing not compared with the other sites error=%s", type(exc).__name__)
        return sale.model_copy(deep=True, update={"tribunal_code": None})
    return ready


def merge_hearing_twins(
    sales: list[AuctionSale], *, with_doubts: bool = True
) -> tuple[list[AuctionSale], dict[str, str]]:
    """Réunit les paires à proposer, et dit les indices et les doutes de chacune par ``source_url`` de la vente conservée."""
    merged_away: set[int] = set()
    reasons: dict[str, str] = {}
    for first, second in _pairs(sales):
        if is_set_aside(first) or is_set_aside(second) or _differs(first, second):
            continue
        if not with_doubts and _doubts(first, second):
            continue
        reason = _to_review(first, second)
        kept, removed = _merged(first, second, confidence=HEARING_TWIN_CONFIDENCE)
        reasons[kept.source_url] = reason
        merged_away.add(id(removed))
    return [sale for sale in sales if id(sale) not in merged_away], reasons


def _pairs(sales: list[AuctionSale]) -> list[Pair]:
    """Les annonces dont chacune est la seule que l'autre peut être. Se décide avant la première fusion."""
    hearings: dict[Hearing, list[AuctionSale]] = {}
    for sale in sales:
        if hearing := hearing_of(sale):
            hearings.setdefault(hearing, []).append(sale)
    partners = {id(sale): _only_partner(sale, group) for group in hearings.values() for sale in group}
    pairs = []
    for sale in sales:
        other = partners.pop(id(sale), None)
        if other is not None and partners.get(id(other)) is sale:
            pairs.append((sale, other))
    return pairs


def _merged(first: AuctionSale, second: AuctionSale, *, confidence: str) -> tuple[AuctionSale, AuctionSale]:
    """(la vente conservée, l'autre) : celle qui a une voie garde son lieu et sa position."""
    streetless = [sale for sale in (first, second) if street_class(sale) == "none"]
    if len(streetless) == 1:
        removed = streetless[0]
        kept = second if removed is first else first
        absorb_streetless(kept, removed)
        kept.dedupe_confidence = confidence
    else:
        kept = _choose_primary(first, second)
        removed = second if kept is first else first
        _merge_into(kept, removed, confidence=confidence)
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
    if _is_multi_lot(first) or _is_multi_lot(second):
        return True
    if not known_courts(first) & known_courts(second) or not same_commune(first, second):
        return True
    if _in_known_different_departments(first, second) or not types_compatible(first, second):
        return True
    gap = _gap(surface_for_comparison(first), surface_for_comparison(second))
    if different_measures(first, second) or (gap or 0) > SURFACE_TOLERANCE:
        return True
    return _in_another_street(first, second) or contradicts(first, second)


def is_set_aside(sale: AuctionSale) -> bool:
    """Masquée, interrompue ou close : elle n'est pas proposée à la vente."""
    return sale.status in _NOT_ON_SALE or is_masked(sale)


def is_masked(sale: AuctionSale) -> bool:
    """Le masquage noté sur la vente compte même si son statut dit encore « à venir »."""
    marked = any(sale.raw_payload.get(key) for key in QUARANTINE_PAYLOAD_KEYS)
    return marked or sale.status == "quarantined" or quarantine_reason(sale) is not None


def _to_review(first: AuctionSale, second: AuctionSale) -> str:
    """Ce que le propriétaire doit savoir de la paire, sans nommer ni la voie ni l'avocat : le rapport est public."""
    clues, doubts = ", ".join(_clues(first, second)), ", ".join(_doubts(first, second))
    return " ; à vérifier : ".join(filter(None, (clues, doubts)))


def _doubts(first: AuctionSale, second: AuctionSale) -> list[str]:
    """Ce qui manque pour réunir la paire sans relecture. Tous les lots d'un dossier ont le même avocat et le même numéro,
    ceux d'un immeuble la même voie et la même parcelle : seule la surface les distingue."""
    kinds = {(sale.property_type or "").lower() for sale in (first, second)}
    gap = _gap(_surface_of_the_property(first), _surface_of_the_property(second))
    doubts = {
        "aucun indice de dossier ni d'adresse": not _clues(first, second),
        "type de bien inconnu": len(kinds) > 1 or bool(kinds & GENERIC_TYPES),
        "surface inconnue": gap is None,
        "surfaces à plus de 2 %": gap is not None and gap > _SAME_SURFACE,
        "lots cités différemment": cited_lots(first) != cited_lots(second),
        "étages cités différemment": other_floors(first, second),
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


def _gap(first: Decimal | None, second: Decimal | None) -> float | None:
    """L'écart de deux surfaces, en part de la plus grande."""
    return float(abs(first - second) / max(first, second)) if first and second else None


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

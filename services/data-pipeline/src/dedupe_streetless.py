"""Rattachement d'une annonce sans voie à la même vente publiée ailleurs avec son adresse.

Vench et Petites Affiches ne donnent souvent que la commune (« UN APPARTEMENT à Nice »), alors que Licitor,
Avoventes, Info-Enchères ou Enchères immobilières publient la même vente avec l'adresse et l'avocat. Les clés de
``src.dedupe`` exigent une voie numérotée : elles ne rapprochent jamais ces annonces.

Réservé au balayage (``src.storage.duplicate_sweep``), qui propose la paire au propriétaire : une surface inconnue ou une
mise à prix voisine ne suffisent pas à réunir sans relecture (``src.hearing_twin``).

La règle ci-dessous n'agit que pour une annonce dont l'adresse se réduit à la commune (``street_class`` = ``none``)
et seulement vers une vente d'une autre source qui a une voie. Tout doit concorder :

* même tribunal (code canonique) ;
* même jour d'audience (jour civil à Paris) ;
* même commune : même code INSEE (géocodé, ou résolu sans ambiguïté par ``find_commune`` à partir du nom et du
  code postal, ou du nom unique dans le département), ou même nom de commune normalisé avec le même code postal.
  Paris, Lyon et Marseille (75056, 69123, 13055) : ``find_commune`` renvoie le même code pour tout arrondissement,
  le code INSEE ne prouve donc rien ; les deux côtés doivent porter le MÊME code postal d'arrondissement, et la paire
  est refusée s'il manque d'un côté (aussi sur le chemin « tribunal inconnu ») ;
* mise à prix à 1 % près ;
* type de bien compatible.

Tribunal inconnu d'un seul côté : la paire reste acceptée si tout le reste concorde strictement, soit même INSEE
(connu ou résolu), même jour, même mise à prix à l'euro près, type compatible. Deux tribunaux connus doivent être
égaux ; deux tribunaux inconnus ne rapprochent rien. Cela ne change pas l'attribution du tribunal des ventes.

Un candidat ambigu ne rapproche rien : l'annonce doit avoir un seul candidat, et la vente un seul rapprochement.
Les gardes de ``src.dedupe`` s'appliquent en plus (annonces Vench / Petites Affiches de numéros différents,
multi-lots, lots ou étages différents, surfaces très éloignées).

La vente qui a l'adresse garde son adresse, sa position et tous ses champs : l'annonce sans voie n'apporte que ce
qui manque (avocat, contact, pièces, heure d'audience, ...), jamais de coordonnées ni de score.
"""

from __future__ import annotations

import re
from copy import deepcopy
from typing import Any

from src.dedupe import (
    _JOINTLY_MERGED_FIELDS,
    _city_from_address,
    _distinct_shared_listings,
    _is_multi_lot,
    _merge_into,
    _mergeable_fields,
    _postal_code_from_text,
    _prices_close,
    different_lots,
    different_measures,
    is_empty,
    locality,
    same_lawyer,
    street_class,
    surface_for_comparison,
    whole_euros,
)
from src.models import AuctionSale
from src.municipality_location import find_commune
from src.named_home import names_another_home
from src.normalize import clean_text
from src.reference_data.names import commune_lookup_name
from src.sale_schedule import INTERRUPTED, History, Statement, civil_day, settle
from src.sale_schedule import apply as apply_schedule

STREETLESS_CONFIDENCE = "streetless"
STREETLESS_PRICE_TOLERANCE = 0.01
_SURFACE_VETO = 0.2
UNKNOWN_COURTS = frozenset({"", "other", "unknown"})
#: Communes à arrondissements : un seul code INSEE pour des codes postaux (et des quartiers) différents.
_ARRONDISSEMENT_COMMUNES = frozenset({"75056", "69123", "13055"})
_ARRONDISSEMENT_NAMES = frozenset({"paris", "lyon", "marseille"})
GENERIC_TYPES = frozenset({"", "other", "unknown", "autre", "mixed"})

# Ce que l'annonce sans voie n'apporte jamais : position (un centre de commune n'est pas l'adresse) et valeurs
# calculées à partir d'une annonce pauvre. Ces champs reprennent ceux de la vente qui a l'adresse.
_NEVER_IMPORTED = (
    "latitude",
    "longitude",
    "quality_flags",
    "score_factors",
    "score_version",
    "score_confidence",
    "investment_score",
    "investment_summary",
)
# Fusionnés en liste ou en dictionnaire par ``_merge_into`` (ajout, pas d'écrasement) : hors du rétablissement.
_MERGED_COLLECTIONS = frozenset({"documents", "visit_dates", "raw_payload", "sale_date", *_NEVER_IMPORTED})
_NOT_RECORDED_AS_CONFLICT = frozenset({"title", "description"})


def _court(sale: AuctionSale) -> str | None:
    code = (clean_text(sale.tribunal_code) or "").lower()
    return None if code in UNKNOWN_COURTS else code


def _insee(sale: AuctionSale) -> str | None:
    geocode = sale.raw_payload.get("geocode") if isinstance(sale.raw_payload, dict) else None
    if isinstance(geocode, dict) and geocode.get("accepted") is True and geocode.get("citycode"):
        return str(geocode["citycode"]).strip().upper() or None
    return None


def _commune_name(sale: AuctionSale) -> str:
    """Nom de commune normalisé, sans département entre parenthèses ni arrondissement (« Paris 8ème » : paris)."""
    address = clean_text(sale.address)
    postal_code = clean_text(sale.postal_code) or (_postal_code_from_text(address) if address else None)
    city = clean_text(sale.city) or (_city_from_address(address, postal_code) if address else None)
    return commune_lookup_name(city)


def _resolved_insee(sale: AuctionSale) -> str | None:
    """Code INSEE de la commune d'après le nom et le code postal (ou le nom unique du département).

    ``find_commune`` ne renvoie une commune que si elle est unique : ambigu, le résultat est vide.
    """
    commune = find_commune(sale.city, sale.postal_code, sale.department)
    return str(commune["code_insee"]).strip().upper() if commune else None


def _commune_insee(sale: AuctionSale) -> str | None:
    """Code INSEE géocodé, sinon résolu par le référentiel des communes."""
    return _insee(sale) or _resolved_insee(sale)


def _arrondissement_postal_code(sale: AuctionSale) -> str | None:
    """Code postal d'arrondissement connu, ni absent ni générique (« 75000 », « 69000 », « 13000 »)."""
    postal_code = locality(sale)[0]
    if not postal_code or not re.fullmatch(r"\d{5}", postal_code) or postal_code.endswith("000"):
        return None
    return postal_code


def _same_insee(first: AuctionSale, second: AuctionSale) -> bool:
    first_insee, second_insee = _commune_insee(first), _commune_insee(second)
    if not first_insee or first_insee != second_insee:
        return False
    if first_insee in _ARRONDISSEMENT_COMMUNES:
        first_postal = _arrondissement_postal_code(first)
        return first_postal is not None and first_postal == _arrondissement_postal_code(second)
    return True


def same_commune(first: AuctionSale, second: AuctionSale) -> bool:
    """Même code INSEE (géocodé ou résolu), ou même nom de commune normalisé avec le même code postal."""
    if _same_insee(first, second):
        return True
    (first_postal, _), (second_postal, _) = locality(first), locality(second)
    first_name, second_name = _commune_name(first), _commune_name(second)
    if first_name in _ARRONDISSEMENT_NAMES and first_postal and first_postal.endswith("000"):
        return False  # « 75000 Paris » : un code générique ne désigne aucun arrondissement
    return bool(first_postal and first_postal == second_postal and first_name and first_name == second_name)


def types_compatible(first: AuctionSale, second: AuctionSale) -> bool:
    """Types identiques, ou l'un des deux vague (autre, inconnu, mixte). Un parking n'est que parking."""
    left, right = (first.property_type or "").lower(), (second.property_type or "").lower()
    if left == right:
        return True
    if "parking" in (left, right):
        return False
    return left in GENERIC_TYPES or right in GENERIC_TYPES


def core_match(streetless: AuctionSale, other: AuctionSale) -> bool:
    """Les concordances (tribunal, jour, commune, mise à prix, type), sans les gardes d'exclusion."""
    day = civil_day(streetless.sale_date)
    if day is None or day != civil_day(other.sale_date):
        return False
    if not _prices_close(streetless.starting_price_eur, other.starting_price_eur, STREETLESS_PRICE_TOLERANCE):
        return False
    if not types_compatible(streetless, other):
        return False
    first_court, second_court = _court(streetless), _court(other)
    if first_court and second_court:
        return first_court == second_court and same_commune(streetless, other)
    if first_court or second_court:
        # Tribunal inconnu d'un seul côté : tout le reste doit concorder strictement.
        price = whole_euros(streetless.starting_price_eur)
        return price is not None and price == whole_euros(other.starting_price_eur) and _same_insee(streetless, other)
    return False


def _vetoed(streetless: AuctionSale, anchor: AuctionSale) -> bool:
    """Un seul désaccord connu écarte la paire (et ne la rend pas ambiguë)."""
    if streetless.source_name == anchor.source_name:
        return True
    if _distinct_shared_listings(streetless, anchor):
        return True
    if _is_multi_lot(streetless) or _is_multi_lot(anchor):
        return True
    if different_lots(streetless, anchor) or different_measures(streetless, anchor) or names_another_home(streetless, anchor):
        return True
    first_surface, second_surface = surface_for_comparison(streetless), surface_for_comparison(anchor)
    if first_surface and second_surface:
        gap = abs(float(first_surface) - float(second_surface)) / max(float(first_surface), float(second_surface))
        if gap > _SURFACE_VETO:
            return True
    return False


def merge_streetless_sales(sales: list[AuctionSale]) -> list[AuctionSale]:
    """Rattache chaque annonce sans voie à l'unique vente qui a sa voie et concorde, sinon ne fait rien."""
    by_day: dict[Any, list[AuctionSale]] = {}
    for sale in sales:
        if (day := civil_day(sale.sale_date)) is not None:
            by_day.setdefault(day, []).append(sale)

    candidates: dict[int, list[AuctionSale]] = {}
    suitors: dict[int, list[AuctionSale]] = {}
    for bucket in by_day.values():
        streetless = [sale for sale in bucket if street_class(sale) == "none"]
        for sale in streetless:
            matches = [other for other in bucket if other is not sale and core_match(sale, other)]
            candidates[id(sale)] = matches
            for other in matches:
                suitors.setdefault(id(other), []).append(sale)

    merged_away: set[int] = set()
    for bucket in by_day.values():
        for sale in bucket:
            matches = candidates.get(id(sale))
            if matches is None or len(matches) != 1:
                continue
            anchor = matches[0]
            if id(anchor) in merged_away or len(suitors.get(id(anchor), [])) != 1:
                continue
            if street_class(anchor) != "street" or _vetoed(sale, anchor):
                continue
            absorb_streetless(anchor, sale)
            merged_away.add(id(sale))
    return [sale for sale in sales if id(sale) not in merged_away]


def absorb_streetless(anchor: AuctionSale, streetless: AuctionSale) -> AuctionSale:
    """Fusionne ``streetless`` dans ``anchor`` en ne remplissant que les champs vides de ``anchor``.

    Seule exception : une annulation, un retrait ou un report, que ``_merge_into`` a retenu avec sa date.
    """
    before = {
        field: getattr(anchor, field)
        for field in _mergeable_fields()
        if field not in _MERGED_COLLECTIONS and not is_empty(getattr(anchor, field))
    }
    never_imported = {field: deepcopy(getattr(anchor, field)) for field in _NEVER_IMPORTED}
    schedule_before = Statement.of(anchor)
    lawyer_before = (anchor.lawyer_name, anchor.lawyer_contact)
    conflicts_before = deepcopy(anchor.raw_payload.get("source_conflicts"))

    _merge_into(anchor, streetless, confidence=STREETLESS_CONFIDENCE)

    for field, value in before.items():
        if field not in _JOINTLY_MERGED_FIELDS:
            setattr(anchor, field, value)
    if any(lawyer_before) and not same_lawyer(lawyer_before[0], anchor.lawyer_name):
        anchor.lawyer_name, anchor.lawyer_contact = lawyer_before
    for field, value in never_imported.items():
        setattr(anchor, field, value)
    if anchor.status not in INTERRUPTED:
        # Même jour, une seule heure connue : l'heure d'audience manquante est le seul écart accepté.
        kept = settle(schedule_before, Statement.of(streetless), History(), prevails=False)
        apply_schedule(anchor, kept, schedule_before, streetless.source_url)

    if conflicts_before is None:
        anchor.raw_payload.pop("source_conflicts", None)
    else:
        anchor.raw_payload["source_conflicts"] = conflicts_before
    _record_kept_values(anchor, streetless, before)
    return anchor


def _record_kept_values(anchor: AuctionSale, streetless: AuctionSale, before: dict[str, Any]) -> None:
    """Garde la trace des valeurs de l'annonce sans voie qui diffèrent de celles, conservées, de la vente."""
    conflicts = anchor.raw_payload.setdefault("source_conflicts", [])
    for field, kept in before.items():
        alternative = getattr(streetless, field)
        if field in _NOT_RECORDED_AS_CONFLICT or is_empty(alternative) or alternative == kept:
            continue
        if isinstance(kept, (list, dict)):
            continue
        conflict = {
            "field": field,
            "selected": str(kept),
            "observed_primary": str(kept),
            "alternative": str(alternative),
            "selected_source": anchor.source_url,
            "alternative_source": streetless.source_url,
            "observed_primary_source": anchor.source_url,
        }
        if conflict not in conflicts:
            conflicts.append(conflict)
    if not conflicts:
        anchor.raw_payload.pop("source_conflicts", None)

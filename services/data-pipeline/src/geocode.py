from __future__ import annotations

import logging
import time
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import httpx

from src.cadastre_references import PROVIDER as CADASTRE_PROVIDER
from src.cadastre_references import resolve_sale_cadastre
from src.commune_insee import (
    geocode_rejection_reason,
    record_sale_commune,
    sale_arrondissement_code,
    stored_geocode_rejection_reason,
)
from src.config import load_settings
from src.department_bounds import coordinates_in_department
from src.geocode_query import (
    address_postal_codes,
    build_geocode_query,
    clean_address_for_geocoding,
    geocode_postcode,
    has_street_or_place,
    is_filterable_postcode,
    municipality_postcode,
)
from src.models import AuctionSale, add_quality_flag
from src.municipality_location import PROVIDER as MUNICIPALITY_PROVIDER
from src.municipality_location import (
    commune_name_for_postal_code,
    find_commune,
    is_municipality_point,
    locate_sale_by_municipality,
    restore_municipality_placeholder,
    take_municipality_placeholder,
)
from src.normalize import clean_text, extract_department
from src.position_quality import (
    GEO_PRECISION_BY_TYPE,
    GEOCODE_COMMUNE_MISMATCH,
    GEOCODE_OUTSIDE_DEPARTMENT,
    IMPLAUSIBLE_COORDINATES,
    POSITION_FLAGS,
    UNVERIFIED_SOURCE_COORDINATES,
    classify_distance_to_commune,
    distance_km,
    remove_flags,
    street_name_tokens,
    street_names_match,
)
from src.reference_data.names import commune_lookup_name
from src.source_coordinates import (
    ban_attempt_view,
    is_source_coordinates_evidence,
    promote_source_coordinates,
    reset_source_promotion,
)
from src.timestamps import assumed_utc_timestamp

LOGGER = logging.getLogger(__name__)
NEGATIVE_GEOCODE_CACHE_TTL = timedelta(days=14)
# A house number or street match below this score is usually another street of the same name.
ADDRESS_MIN_SCORE = 0.6
ADDRESS_RESULT_TYPES = frozenset({"housenumber", "street"})
RATE_LIMIT_BACKOFF_SECONDS = (1, 2, 4)
# Communes déléguées (ou associées) que la BAN ne connaît pas comme commune : nom de recherche -> commune actuelle.
# Annecy-le-Vieux, Cran-Gevrier, Meythet, Pringy et Seynod sont des communes déléguées d'Annecy depuis 2017,
# Cherbourg-Octeville de Cherbourg-en-Cotentin depuis 2016. Au-delà de cette liste, le code postal qui désigne une
# seule commune de ``reference_communes`` sert de repli. Sert à la recherche du centre de la commune
# (``_geocode_commune_fallback``) et à la commune déduite du seul nom (``_fill_location_from_city``).
DELEGATED_COMMUNE_ALIASES = {
    "annecy le vieux": "Annecy",
    "cran gevrier": "Annecy",
    "meythet": "Annecy",
    "pringy": "Annecy",
    "seynod": "Annecy",
    "cherbourg octeville": "Cherbourg-en-Cotentin",
}
# Paris, Lyon et Marseille : la BAN renvoie la ville puis ses arrondissements (limit=3 suffit à les atteindre).
ARRONDISSEMENT_SEARCH_LIMIT = 3


@dataclass(frozen=True)
class GeocodeResult:
    latitude: Decimal
    longitude: Decimal
    score: float
    label: str | None
    result_type: str | None
    city: str | None
    citycode: str | None
    postcode: str | None
    provider: str = "ban_geoplateforme"
    # Nom de la voie trouvée (« Rue du Château d'Eau »), seulement pour un numéro ou une rue.
    street: str | None = None


def restore_accepted_geocode(sale: AuctionSale) -> bool:
    """Copy an accepted BAN result stored in ``raw_payload['geocode']`` into the coordinates.

    Empty coordinates take any accepted result; an existing point only gives way to one that prevails over it
    (``_ban_evidence_prevails_over_point``): re-reading a page brings back the raw point of the source.

    A commune-level result (``type`` municipality) used to stay in the evidence while
    ``latitude``/``longitude`` were empty. The point keeps its precision in ``geo_precision``
    (``municipality`` for a commune centroid) so the app can show it as approximate.

    A result that no longer holds for the department or commune of the sale is never copied; refusing it (flag,
    ``accepted`` false) is the job of ``reject_incoherent_stored_geocode``, which the callers run first.
    """
    evidence = _accepted_ban_evidence(sale)
    point = _stored_point(evidence) if evidence is not None else None
    if evidence is None or point is None or stored_geocode_rejection_reason(sale, evidence) is not None:
        return False
    has_point = sale.latitude is not None and sale.longitude is not None
    if has_point and not _ban_evidence_prevails_over_point(sale, evidence):
        return False
    precision = GEO_PRECISION_BY_TYPE.get(str(evidence.get("type") or ""))
    if precision != "municipality" and sale.raw_payload.get("invalid_address_evidence"):
        # Les coordonnées d'une adresse écartée (prix, bloc de cabinet) ont été retirées exprès.
        return False
    if _municipality_result_has_richer_query(sale, evidence):
        # Un centre de commune trouvé avec une requête sans la rue ne vaut plus : le géocodage est à refaire.
        return False
    sale.latitude, sale.longitude = point
    if precision:
        sale.raw_payload["geo_precision"] = precision
    return True


def _ban_evidence_prevails_over_point(sale: AuctionSale, evidence: dict) -> bool:
    """Le résultat BAN stocké vaut mieux que le point actuel de la vente, qui n'est pas le sien.

    Comme pour un géocodage neuf, la BAN prime sur le point brut de la source et sur un centre de commune. Le résultat
    doit être un numéro ou une rue, trouvé avec l'adresse actuelle de la vente et dans la même voie. Un point qui porte
    une autre précision (parcelle, adresse, rue) vient d'une autre preuve : il reste.
    """
    if coordinates_are_verified(sale):
        return False
    if sale.raw_payload.get("geo_precision") and not is_municipality_point(sale):
        return False
    return (
        evidence.get("type") in ADDRESS_RESULT_TYPES
        and _evidence_answers_current_address(sale, evidence)
        and _stored_street_matches(sale, evidence)
    )


def drop_precision_of_another_point(sale: AuctionSale) -> None:
    """Retire ``geo_precision`` quand elle vient du résultat BAN stocké et que le point de la vente n'est pas le sien.

    La fusion de deux sources peut garder le point de l'une et la preuve BAN de l'autre. Une précision que cette preuve
    ne donne pas (parcelle) reste, comme celle d'un point de la source promu, qui a sa propre preuve.
    """
    evidence = _accepted_ban_evidence(sale)
    if evidence is None or _stored_point(evidence) is None or sale.latitude is None or sale.longitude is None:
        return
    if _is_evidence_point(sale, evidence):
        return
    if sale.raw_payload.get("geo_precision") == GEO_PRECISION_BY_TYPE.get(str(evidence.get("type") or "")):
        sale.raw_payload.pop("geo_precision", None)


def _stored_street_matches(sale: AuctionSale, evidence: dict) -> bool:
    """Le nom de voie de la preuve stockée est celui de l'adresse ; faux quand rien ne permet de le contrôler.

    La preuve ne garde pas le nom de voie seul : il se lit dans son libellé (« 12 Rue Foch 33000 Bordeaux »), avant le
    code postal. Plus strict que ``_result_street_matches``, qui accepte un résultat neuf sans voie à comparer : ici un
    point existe déjà, il reste dans le doute.
    """
    label = str(evidence.get("label") or "")
    wanted = _address_street_tokens(sale)
    found = street_name_tokens(label, require_street_type=False) if address_postal_codes(label) else None
    if wanted is None or found is None:
        return False
    return street_names_match(wanted, found, float(evidence.get("score") or 0))


def reject_incoherent_stored_geocode(sale: AuctionSale) -> bool:
    """Relit un résultat BAN accepté et stocké avec la règle d'un résultat neuf, sans réseau ; vrai s'il est refusé.

    Pourquoi : une preuve acceptée avant le contrôle de commune et de département (ou avant une correction de la ville
    ou du code postal de la vente) restait servie telle quelle, rien ne la relisait (audit du 07/12/2026, N-D10). Elle
    est refusée comme un résultat neuf (``src.commune_insee.stored_geocode_rejection_reason``) : ``accepted`` faux avec
    son motif, journal sans adresse. La requête et la date de la tentative BAN restent celles d'origine (le cache
    négatif de 14 jours en part). Si le point affiché était le sien, il est retiré avec sa précision et le drapeau de
    position est posé : l'appelant reprend la suite habituelle (nouvelle requête BAN, sinon centre de la commune),
    jamais un point d'adresse dans une autre commune. Un point qui ne vient pas de cette preuve reste, sans drapeau.
    """
    evidence = _accepted_ban_evidence(sale)
    reason = stored_geocode_rejection_reason(sale, evidence) if evidence is not None else None
    if evidence is None or reason is None:
        return False
    LOGGER.warning(
        "Stored BAN result refused on re-check (%s) for %s: %s", reason, sale.source_url, evidence.get("citycode")
    )
    served = coordinates_are_verified(sale)
    evidence.update(accepted=False, rejection_reason=reason)
    if served:
        _doubt_position(sale, reason)
        sale.latitude = None
        sale.longitude = None
        sale.raw_payload.pop("geo_precision", None)
    return True


def _accepted_ban_evidence(sale: AuctionSale) -> dict | None:
    evidence = sale.raw_payload.get("geocode") if isinstance(sale.raw_payload, dict) else None
    if not isinstance(evidence, dict):
        return None
    if evidence.get("provider") != "ban_geoplateforme" or evidence.get("accepted") is not True:
        return None
    return evidence


def _stored_point(evidence: dict) -> tuple[Decimal, Decimal] | None:
    """Les coordonnées d'un résultat BAN stocké ; ``None`` si elles sont absentes, illisibles ou hors du globe."""
    try:
        latitude = Decimal(str(evidence["latitude"]))
        longitude = Decimal(str(evidence["longitude"]))
        on_globe = Decimal(-90) <= latitude <= Decimal(90) and Decimal(-180) <= longitude <= Decimal(180)
    except (KeyError, ArithmeticError, ValueError):
        return None
    return (latitude, longitude) if on_globe else None


def geocode_sale(sale: AuctionSale) -> AuctionSale:
    """Fill latitude/longitude: cadastral parcels first, then the BAN geocoding service."""
    # Le centre de commune posé sans réseau (src.municipality_location) n'est pas une coordonnée de la source :
    # la BAN le remplace si elle trouve mieux, et la vente le garde si elle ne trouve rien.
    placeholder = take_municipality_placeholder(sale)
    refused = reject_incoherent_stored_geocode(sale)
    try:
        return _geocode_sale(sale)
    finally:
        if placeholder is not None:
            restore_municipality_placeholder(sale, placeholder)
        if refused:
            # La BAN n'a rien donné de mieux (nouveau refus, cache négatif, géocodage coupé) : le centre de la commune.
            _locate_by_municipality_keeping_ban_attempt(sale)
        # Code commune (INSEE) de la vente, pour le contrôle d'inondation et les loyers : jamais bloquant.
        record_sale_commune(sale)


def _locate_by_municipality_keeping_ban_attempt(sale: AuctionSale) -> None:
    """Centre de la commune pour une vente sans point ; une tentative BAN sans succès reste la preuve stockée.

    Cette trace (résultat refusé ou sans résultat, avec la date de sa tentative) est le cache négatif de 14 jours :
    une preuve ``reference_communes`` la remplacerait, ``take_municipality_placeholder`` la retirerait au passage
    suivant et la BAN serait rappelée. C'est l'état que laisse ``restore_municipality_placeholder`` après un échec de
    la BAN. Le seul repli sur le centre de commune de ce module : géocodage (``geocode_sale``) et chemin sans
    géocodage (``locate_sale_by_cadastre``, recalcul compris).
    """
    attempt = sale.raw_payload.get("geocode")
    failed_ban_attempt = (
        isinstance(attempt, dict) and attempt.get("provider") == "ban_geoplateforme" and attempt.get("accepted") is False
    )
    if locate_sale_by_municipality(sale) and failed_ban_attempt:
        sale.raw_payload["geocode"] = attempt


def _geocode_sale(sale: AuctionSale) -> AuctionSale:
    settings = load_settings()
    # A parcel named by the source (cessions de l'État) is more precise than any
    # commune centroid; a stored resolution is reused without a request.
    if resolve_sale_cadastre(sale, settings=settings, network=bool(settings["geocode_enabled"])):
        clear_position_flags(sale)
        return sale
    restore_accepted_geocode(sale)
    if (
        coordinates_are_verified(sale)
        and _coordinates_match_department(sale)
        and not _municipality_result_has_richer_query(sale, sale.raw_payload.get("geocode"))
    ):
        clear_position_flags(sale)
        return sale
    verify_source_coordinates(sale)

    if not settings["geocode_enabled"]:
        return sale

    _fill_location_from_city(sale, settings)
    query = _build_query(sale)
    if not query:
        return sale
    if _has_recent_negative_geocode_cache(sale, query):
        return sale

    api_url = str(settings["geocode_api_url"])
    min_score = float(settings["geocode_min_score"])
    street_mismatch = False
    try:
        result = geocode_address(query=query, api_url=api_url, min_score=min_score, postcode=geocode_postcode(sale))
        if result is not None and not _result_street_matches(sale, result):
            # Un score de 0,6 suffit à la BAN pour une autre voie du même nom (« rue du Château » -> « Château d'Eau »).
            LOGGER.info("Ignoring BAN result on another street for %s: %s", sale.source_url, result.label)
            result = None
            street_mismatch = True
        if result is None and sale.city and (sale.latitude is None or sale.longitude is None):
            # The address failed: a commune centroid is better than no point at all,
            # as long as the sale keeps saying it is approximate.
            result = _geocode_commune_fallback(sale, api_url=api_url, min_score=min_score)
            if result is not None and not _result_matches_department(result, sale):
                _reject_result(sale, query=query, result=result, reason="outside_department")
                return sale
    except Exception as exc:
        LOGGER.warning("Geocoding failed for %s: %s", sale.source_url, exc)
        return sale

    if result is None:
        _store_negative_geocode_cache(sale, query=query, reason="street_mismatch" if street_mismatch else "no_result")
        return sale

    if not _accept_result(sale, query=query, result=result):
        return sale
    # The commune code found by BAN completes cadastral references published without one.
    resolve_sale_cadastre(sale, settings=settings)
    return sale


def _accept_result(sale: AuctionSale, *, query: str, result: GeocodeResult) -> bool:
    """Pose le point d'un résultat BAN déjà jugé acceptable (score, rue) ; refuse un point hors du département."""
    reason = geocode_rejection_reason(
        sale, citycode=result.citycode, latitude=result.latitude, longitude=result.longitude, postcode=result.postcode
    )
    if reason is not None:
        _reject_result(sale, query=query, result=result, reason=reason)
        return False

    sale.latitude = result.latitude
    sale.longitude = result.longitude
    precision = GEO_PRECISION_BY_TYPE.get(result.result_type or "")
    if precision:
        sale.raw_payload["geo_precision"] = precision
    else:
        sale.raw_payload.pop("geo_precision", None)
    _store_geocode_evidence(sale, query=query, result=result, accepted=True)
    # Le point vient d'être corrigé par un résultat accepté : les drapeaux de l'ancienne position n'ont plus lieu d'être.
    clear_position_flags(sale)
    return True


def apply_address_result(sale: AuctionSale, *, query: str, result: GeocodeResult | None) -> bool:
    """Résultat BAN d'une adresse obtenu hors de ``geocode_sale`` (géocodage en lot) ; vrai si le point est posé.

    Mêmes règles d'acceptation que ``geocode_sale`` (score minimal, rue concordante, département), en plus strict sur un
    point : un résultat au niveau de la commune ne remplace jamais le point que la vente a déjà (centre de commune,
    point de la source) ; il compte pour « rien de mieux ». Sans résultat, le cache négatif est posé pour cette requête.
    """
    reason = "no_result"
    if result is not None and GEO_PRECISION_BY_TYPE.get(result.result_type or "") in {None, "municipality"}:
        result, reason = None, "municipality_only"
    elif result is not None and not _result_street_matches(sale, result):
        LOGGER.info("Ignoring BAN result on another street for %s: %s", sale.source_url, result.label)
        result, reason = None, "street_mismatch"
    if result is None:
        _store_negative_geocode_cache(sale, query=query, reason=reason)
        return False
    return _accept_result(sale, query=query, result=result)


def locate_sale_by_cadastre(sale: AuctionSale, *, network: bool = True) -> AuctionSale:
    """Parcel location only (runs without BAN geocoding, e.g. in autonomous runs).

    ``network`` faux : aucune requête au cadastre, même quand le géocodage est actif (recalcul sans géocodage,
    ``src.recompute_scoring``) ; seule une résolution déjà stockée sert.
    """
    settings = load_settings()
    reject_incoherent_stored_geocode(sale)
    if resolve_sale_cadastre(sale, settings=settings, network=network and bool(settings["geocode_enabled"])):
        clear_position_flags(sale)
    elif not restore_accepted_geocode(sale):
        # Les coordonnées de la source ne sont jamais passées par la BAN : au moins un contrôle de cohérence.
        verify_source_coordinates(sale)
        # Sans parcelle ni résultat BAN déjà accepté : au moins le centre de la commune, sans réseau.
        _locate_by_municipality_keeping_ban_attempt(sale)
    else:
        verify_source_coordinates(sale)
    record_sale_commune(sale)
    return sale


def sale_needs_position(sale: AuctionSale) -> bool:
    """Vente sans point, ou dont le point n'est que le centre de sa commune (repli sans réseau ou repli BAN).

    L'enrichissement retente alors la BAN pour trouver mieux ; son cache négatif de 14 jours évite de la rappeler à
    chaque passage.
    """
    return sale.latitude is None or sale.longitude is None or is_municipality_point(sale)


def clear_position_flags(sale: AuctionSale) -> None:
    """Retire les drapeaux de position : le point actuel est vérifié (BAN, parcelle) ou confirmé."""
    sale.quality_flags = remove_flags(sale.quality_flags, POSITION_FLAGS)


def _restore_precision_from_evidence(sale: AuctionSale) -> None:
    """Pose ``geo_precision`` quand le point est celui d'un résultat accepté qui l'a perdue (centre de commune compris)."""
    payload = sale.raw_payload
    if not isinstance(payload, dict) or payload.get("geo_precision"):
        return
    if sale.latitude is None or sale.longitude is None:
        return
    evidence = payload.get("geocode")
    if not isinstance(evidence, dict) or evidence.get("accepted") is not True:
        return
    if evidence.get("provider") not in {"ban_geoplateforme", MUNICIPALITY_PROVIDER}:
        return
    precision = GEO_PRECISION_BY_TYPE.get(str(evidence.get("type") or ""))
    if precision and _is_evidence_point(sale, evidence):
        payload["geo_precision"] = precision


def verify_source_coordinates(sale: AuctionSale) -> str | None:
    """Contrôle de cohérence d'un point que ni la BAN ni le cadastre n'ont confirmé (sans réseau).

    Renvoie ``"implausible"`` (point hors du département de la vente, ou à plus de 40 km du centre de sa commune :
    il est retiré et ``implausible_coordinates`` posé), ``"unverified"`` (à plus de 12 km du centre de sa commune :
    il reste, avec ``unverified_source_coordinates``) ou ``None`` (cohérent : aucun drapeau de coordonnées source).
    Un point confirmé par la BAN ou le cadastre, ou un centre de commune, n'est pas une coordonnée de la source.
    """
    _restore_precision_from_evidence(sale)
    # La précision d'un point de la source est recalculée à chaque contrôle (src.source_coordinates).
    reset_source_promotion(sale)
    if sale.latitude is None or sale.longitude is None or not isinstance(sale.raw_payload, dict):
        return None
    if coordinates_are_verified(sale) or sale.raw_payload.get("geo_precision") == "parcel":
        clear_position_flags(sale)
        return None
    if is_municipality_point(sale):
        sale.quality_flags = remove_flags(sale.quality_flags, {UNVERIFIED_SOURCE_COORDINATES})
        return None

    latitude, longitude = float(sale.latitude), float(sale.longitude)
    department = sale.department or extract_department(sale.postal_code)
    status: str | None = None
    detail: dict[str, object] = {}
    commune: dict | None = None
    kilometres = 0.0
    if not _coordinates_in_department(sale.latitude, sale.longitude, department or ""):
        status = "implausible"
        detail = {"reason": "outside_department", "department": department}
    else:
        commune = find_commune(sale.city, sale.postal_code, sale.department)
        if commune is not None:
            kilometres = distance_km(latitude, longitude, float(commune["latitude"]), float(commune["longitude"]))
            status = classify_distance_to_commune(kilometres)
            detail = {"reason": "far_from_commune", "distance_km": round(kilometres, 1), "citycode": commune["code_insee"]}

    flags = remove_flags(sale.quality_flags, {IMPLAUSIBLE_COORDINATES, UNVERIFIED_SOURCE_COORDINATES})
    if status == "implausible":
        LOGGER.warning("Ignoring implausible coordinates for %s", sale.source_url)
        sale.raw_payload["rejected_source_coordinates"] = {"latitude": latitude, "longitude": longitude, **detail}
        sale.latitude = None
        sale.longitude = None
        sale.raw_payload.pop("geo_precision", None)
        add_quality_flag(flags, IMPLAUSIBLE_COORDINATES)
    elif status == "unverified":
        add_quality_flag(flags, UNVERIFIED_SOURCE_COORDINATES)
    sale.quality_flags = flags
    if status is None and commune is not None and department:
        # Point cohérent, dans le département et à moins de 12 km de sa commune : s'il n'est pas sur le centre de la
        # commune, c'est un vrai point, que l'application peut classer précis.
        promote_source_coordinates(sale, distance_km=kilometres, commune_code=commune["code_insee"])
    return status


def _result_street_matches(sale: AuctionSale, result: GeocodeResult) -> bool:
    """Le nom de voie trouvé est celui de l'adresse (vrai quand l'un des deux est introuvable ou sans voie)."""
    if result.result_type not in ADDRESS_RESULT_TYPES:
        return True
    found = street_name_tokens(result.street, require_street_type=False)
    return street_names_match(_address_street_tokens(sale), found, result.score)


def _address_street_tokens(sale: AuctionSale) -> frozenset[str] | None:
    return street_name_tokens(clean_address_for_geocoding(sale.address), require_street_type=True)


def _geocode_commune_fallback(sale: AuctionSale, *, api_url: str, min_score: float) -> GeocodeResult | None:
    """Centre de la commune (ou de l'arrondissement) de la vente quand l'adresse n'a rien donné.

    * Paris, Lyon, Marseille : la BAN renvoie la ville entière en premier ; avec ``limit=3``, le résultat dont le
      code commune est celui de l'arrondissement (751xx, 132xx, 693xx) ou, à défaut, dont le code postal est celui
      de la vente est préféré au centre de la ville.
    * commune déléguée absente de la BAN (« Annecy-le-Vieux ») : on cherche la commune actuelle ; à défaut d'alias,
      le code postal qui ne désigne qu'une seule commune de ``reference_communes`` donne son nom.
    * aucun filtre ``postcode`` pour un Cedex ou un code générique (fini par 000).
    """
    postcode = municipality_postcode(sale)
    lookup = commune_lookup_name(sale.city)
    query = str(sale.city)
    arrondissement = sale_arrondissement_code(sale)
    big_city = lookup in {"paris", "lyon", "marseille"}
    if big_city:
        query = lookup.title()
    elif lookup in DELEGATED_COMMUNE_ALIASES:
        query = DELEGATED_COMMUNE_ALIASES[lookup]
    search: dict[str, object] = {}
    if big_city:
        search = {
            "limit": ARRONDISSEMENT_SEARCH_LIMIT,
            "wanted_citycode": arrondissement,
            "wanted_postcode": sale.postal_code,
        }
    result = geocode_address(
        query=query,
        api_url=api_url,
        min_score=min_score,
        postcode=postcode,
        result_type="municipality",
        **search,
    )
    if result is not None or big_city or lookup in DELEGATED_COMMUNE_ALIASES or not is_filterable_postcode(postcode):
        return result
    name = commune_name_for_postal_code(postcode)
    if not name or name == lookup:
        return None
    return geocode_address(
        query=name, api_url=api_url, min_score=min_score, postcode=postcode, result_type="municipality"
    )


# Motif de refus d'un résultat BAN -> drapeau de position posé sur la vente.
_REJECTION_FLAGS = {
    "outside_department": GEOCODE_OUTSIDE_DEPARTMENT,
    "commune_mismatch": GEOCODE_COMMUNE_MISMATCH,
}


def _reject_result(sale: AuctionSale, *, query: str, result: GeocodeResult, reason: str) -> None:
    """Refuse un résultat BAN neuf : il est gardé comme preuve refusée, avec son motif."""
    LOGGER.warning("Ignoring BAN result (%s) for %s: %s", reason, sale.source_url, result.citycode)
    _doubt_position(sale, reason)
    _store_geocode_evidence(sale, query=query, result=result, accepted=False, rejection_reason=reason)


def _doubt_position(sale: AuctionSale, reason: str) -> None:
    # Le drapeau pose un doute sur la position : la précision d'un point de la source ne tient plus.
    reset_source_promotion(sale)
    add_quality_flag(sale.quality_flags, _REJECTION_FLAGS[reason])


def coordinates_are_verified(sale: AuctionSale) -> bool:
    if sale.latitude is None or sale.longitude is None or not isinstance(sale.raw_payload, dict):
        return False
    evidence = sale.raw_payload.get("geocode")
    if not isinstance(evidence, dict):
        return False
    if evidence.get("provider") not in {"ban_geoplateforme", CADASTRE_PROVIDER} or evidence.get("accepted") is not True:
        return False
    return _is_evidence_point(sale, evidence)


def _is_evidence_point(sale: AuctionSale, evidence: dict) -> bool:
    """Le point de la vente (présent) est celui de la preuve ; faux si la preuve n'a pas de point lisible."""
    try:
        return (
            abs(float(sale.latitude) - float(evidence["latitude"])) <= 0.000001
            and abs(float(sale.longitude) - float(evidence["longitude"])) <= 0.000001
        )
    except (KeyError, TypeError, ValueError):
        return False


def geocode_address(
    query: str,
    api_url: str = "https://data.geopf.fr/geocodage/search/",
    min_score: float = 0.45,
    postcode: str | None = None,
    result_type: str | None = None,
    limit: int = 1,
    wanted_citycode: str | None = None,
    wanted_postcode: str | None = None,
) -> GeocodeResult | None:
    """Meilleur résultat de la BAN ; avec ``limit`` > 1, celui du code commune (puis du code postal) voulu d'abord."""
    features = _fetch_features(api_url, query=query, postcode=postcode, result_type=result_type, limit=limit)
    if not features:
        return None
    return _result_from_feature(_preferred_feature(features, wanted_citycode, wanted_postcode), min_score)


def _preferred_feature(features: list[dict], wanted_citycode: str | None, wanted_postcode: str | None) -> dict:
    """L'entité dont le code commune est ``wanted_citycode``, sinon le code postal ``wanted_postcode``, sinon la 1re."""
    for wanted, key in ((wanted_citycode, "citycode"), (wanted_postcode, "postcode")):
        if not wanted:
            continue
        for feature in features:
            if clean_text((feature.get("properties") or {}).get(key)) == wanted:
                return feature
    return features[0]


def search_municipalities(
    city: str,
    api_url: str = "https://data.geopf.fr/geocodage/search/",
    min_score: float = 0.45,
    limit: int = 5,
) -> list[GeocodeResult]:
    features = _fetch_features(api_url, query=city, postcode=None, result_type="municipality", limit=limit)
    results = (_result_from_feature(feature, min_score) for feature in features)
    return [result for result in results if result is not None]


def _fetch_features(
    api_url: str,
    *,
    query: str,
    postcode: str | None,
    result_type: str | None,
    limit: int,
) -> list[dict]:
    params: dict[str, str | int] = {"q": query, "limit": limit}
    if postcode:
        params["postcode"] = postcode
    if result_type:
        params["type"] = result_type
    response = httpx.get(api_url, params=params, timeout=10)
    for delay in RATE_LIMIT_BACKOFF_SECONDS:
        if getattr(response, "status_code", None) != 429:
            break
        LOGGER.warning("BAN rate limit reached; retrying in %ss", delay)
        time.sleep(delay)
        response = httpx.get(api_url, params=params, timeout=10)
    response.raise_for_status()
    return response.json().get("features") or []


def result_from_feature(feature: dict, min_score: float) -> GeocodeResult | None:
    """Résultat d'une entité de la BAN (GeoJSON), ou ``None`` sous le score minimal : la règle de ``geocode_sale``."""
    return _result_from_feature(feature, min_score)


def geocode_attempt_is_cached(sale: AuctionSale, query: str) -> bool:
    """Une tentative BAN pour cette même requête date de moins de 14 jours (sans résultat, refusée ou au niveau commune)."""
    return _has_recent_negative_geocode_cache(sale, query) or _has_recent_commune_result(sale, query)


def _has_recent_commune_result(sale: AuctionSale, query: str) -> bool:
    geocode = sale.raw_payload.get("geocode") if isinstance(sale.raw_payload, dict) else None
    if not isinstance(geocode, dict) or geocode.get("provider") != "ban_geoplateforme":
        return False
    if geocode.get("accepted") is not True or geocode.get("query") != query:
        return False
    attempted_at = assumed_utc_timestamp(geocode.get("attempted_at"))
    return attempted_at is not None and _utc_now() - attempted_at <= NEGATIVE_GEOCODE_CACHE_TTL


def _result_from_feature(feature: dict, min_score: float) -> GeocodeResult | None:
    properties = feature.get("properties") or {}
    score = float(properties.get("score") or 0)
    if score < min_score:
        return None
    result_type = clean_text(properties.get("type"))
    if result_type in ADDRESS_RESULT_TYPES and score < ADDRESS_MIN_SCORE:
        return None

    coordinates = (feature.get("geometry") or {}).get("coordinates") or []
    if len(coordinates) < 2:
        return None

    longitude, latitude = coordinates[:2]
    street = (
        clean_text(properties.get("street") or properties.get("name")) if result_type in ADDRESS_RESULT_TYPES else None
    )
    return GeocodeResult(
        latitude=Decimal(str(latitude)),
        longitude=Decimal(str(longitude)),
        score=score,
        label=clean_text(properties.get("label")),
        result_type=result_type,
        city=clean_text(properties.get("city")),
        citycode=clean_text(properties.get("citycode")),
        postcode=_single_postcode(properties.get("postcode")),
        street=street,
    )


def _single_postcode(value: object) -> str | None:
    """A commune with several postcodes has no single one to show."""
    if isinstance(value, (list, tuple)):
        codes = {code for item in value if (code := clean_text(item))}
        return codes.pop() if len(codes) == 1 else None
    return clean_text(value)


def _fill_location_from_city(sale: AuctionSale, settings: dict) -> None:
    """Recover department and postal code from the commune when the source gave neither."""
    if sale.department or sale.postal_code or not sale.city:
        return
    try:
        results = search_municipalities(
            sale.city,
            api_url=str(settings["geocode_api_url"]),
            min_score=max(float(settings["geocode_min_score"]), ADDRESS_MIN_SCORE),
        )
    except Exception as exc:
        LOGGER.warning("City lookup failed for %s: %s", sale.source_url, exc)
        return
    if not results:
        return
    # Seules comptent les communes qui portent le nom de la vente (ou de la commune actuelle d'une commune déléguée) :
    # le meilleur résultat de la BAN pour « Ste Foy » est Sainte-Foy-la-Grande (33), qui n'est pas « Sainte-Foy ».
    # Aucune commune de ce nom, ou ce nom dans plusieurs départements parmi les résultats : ambigu. Limite : seuls
    # les résultats de la BAN (5 au plus) sont vus ; un homonyme absent de ces résultats n'est pas détecté.
    lookup = commune_lookup_name(sale.city)
    wanted = commune_lookup_name(DELEGATED_COMMUNE_ALIASES.get(lookup, lookup))
    homonyms = [result for result in results if commune_lookup_name(result.city) == wanted]
    departments = {_department_of_result(result) for result in homonyms}
    if len(departments) != 1 or None in departments:
        # Saint-Denis, Beaulieu… without a postal code there is no way to pick one.
        LOGGER.info("Ambiguous commune %r for %s", sale.city, sale.source_url)
        return
    best = homonyms[0]
    sale.department = departments.pop()
    sale.postal_code = best.postcode
    sale.raw_payload["location_inferred_from_city"] = {
        "provider": best.provider,
        "city": sale.city,
        "citycode": best.citycode,
        "department": sale.department,
        "postal_code": best.postcode,
    }


def _department_of_result(result: GeocodeResult) -> str | None:
    citycode = result.citycode or ""
    if citycode[:2] in {"2A", "2B"}:
        return citycode[:2]
    if len(citycode) == 5 and citycode.isdigit():
        return citycode[:3] if citycode[:2] in {"97", "98"} else citycode[:2]
    return extract_department(result.postcode)


def _result_matches_department(result: GeocodeResult, sale: AuctionSale) -> bool:
    department = sale.department or extract_department(sale.postal_code)
    found = _department_of_result(result)
    return not department or not found or department == found


def _build_query(sale: AuctionSale) -> str | None:
    return build_geocode_query(sale)


def _evidence_answers_current_address(sale: AuctionSale, evidence: dict) -> bool:
    """La preuve stockée a été trouvée avec l'adresse actuelle de la vente.

    Une page relue sans code postal retrouve le sien après le choix du point (``record_sale_commune``) : la requête de
    la preuve peut donc le porter alors que la vente ne l'a pas encore. Même voie et même ville, c'est la même adresse.
    Un code postal que la vente porte déjà doit être celui de la requête.
    """
    found_with = evidence.get("query")
    if found_with == _build_query(sale):
        return True
    if sale.postal_code or not sale.city:
        return False
    return any(
        found_with == _build_query(sale.model_copy(update={"postal_code": code}))
        for code in address_postal_codes(found_with)
    )


def _municipality_result_has_richer_query(sale: AuctionSale, evidence: object) -> bool:
    """Le résultat BAN accepté est un centre de commune, et l'adresse actuelle donne une autre requête avec une voie.

    C'est le cas d'un géocodage fait avant l'arrivée de la rue (« 30000 Nîmes » pour « 2 rue des Chapeliers, 30000
    NÎMES ») ou avant le nettoyage de la requête : il est à refaire, pas à figer.
    """
    if not isinstance(evidence, dict) or evidence.get("provider") != "ban_geoplateforme":
        return False
    if evidence.get("accepted") is not True:
        return False
    if GEO_PRECISION_BY_TYPE.get(str(evidence.get("type") or "")) != "municipality":
        return False
    if not has_street_or_place(sale.address, commune=sale.city or sale.postal_code):
        return False
    return bool(_build_query(sale)) and not _evidence_answers_current_address(sale, evidence)


def _coordinates_match_department(sale: AuctionSale) -> bool:
    department = sale.department or extract_department(sale.postal_code)
    if sale.latitude is None or sale.longitude is None:
        return True
    return _coordinates_in_department(sale.latitude, sale.longitude, department or "")


def _coordinates_in_department(latitude: Decimal, longitude: Decimal, department: str) -> bool:
    return coordinates_in_department(latitude, longitude, department)


def _store_geocode_evidence(
    sale: AuctionSale,
    *,
    query: str,
    result: GeocodeResult,
    accepted: bool,
    rejection_reason: str | None = None,
) -> None:
    sale.raw_payload["geocode"] = {
        "provider": result.provider,
        "query": query,
        "accepted": accepted,
        "attempted_at": _utc_now().isoformat().replace("+00:00", "Z"),
        "rejection_reason": rejection_reason,
        "score": result.score,
        "label": result.label,
        "type": result.result_type,
        "city": result.city,
        "citycode": result.citycode,
        "postcode": result.postcode,
        "latitude": float(result.latitude),
        "longitude": float(result.longitude),
    }


def _store_negative_geocode_cache(sale: AuctionSale, *, query: str, reason: str) -> None:
    attempted_at = _utc_now().isoformat().replace("+00:00", "Z")
    current = sale.raw_payload.get("geocode")
    if is_source_coordinates_evidence(current):
        # Le point de la source garde sa preuve : la tentative BAN s'y ajoute (cache négatif de 14 jours).
        current.update(ban_query=query, ban_attempted_at=attempted_at, ban_rejection_reason=reason)
        return
    sale.raw_payload["geocode"] = {
        "provider": "ban_geoplateforme",
        "query": query,
        "accepted": False,
        "attempted_at": attempted_at,
        "rejection_reason": reason,
    }


def _has_recent_negative_geocode_cache(sale: AuctionSale, query: str) -> bool:
    """Une tentative BAN sans résultat pour cette même requête date de moins de 14 jours.

    Une requête différente (adresse corrigée, texte parasite retiré) n'est jamais couverte par le cache.
    """
    geocode = sale.raw_payload.get("geocode") if isinstance(sale.raw_payload, dict) else None
    geocode = ban_attempt_view(geocode) or geocode
    if not isinstance(geocode, dict):
        return False
    if geocode.get("provider") != "ban_geoplateforme":
        return False
    if geocode.get("accepted") is not False:
        return False
    if geocode.get("query") != query:
        return False
    attempted_at = assumed_utc_timestamp(geocode.get("attempted_at"))
    if attempted_at is None:
        return False
    return _utc_now() - attempted_at <= NEGATIVE_GEOCODE_CACHE_TTL


def _utc_now() -> datetime:
    return datetime.now(UTC)

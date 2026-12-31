"""Un diagnostic de la base DPE de l'ADEME est-il celui du bien vendu ? Règle pure : ni réseau, ni base.

Un diagnostic est retenu seulement si tout est vrai ; dans le doute, rien n'est retenu (jamais « le plus proche ») :

* même numéro et même suffixe (bis, ter, A…), même voie, même commune ou arrondissement. Une vente au « 12-14 » accepte
  un diagnostic du 12 ou du 14, et garde lequel ;
* code postal identique quand les deux sont connus ;
* diagnostic ni expiré, ni remplacé par un autre ;
* maison : c'est le seul diagnostic valide à cette adresse, il dit « maison », et sa surface est à 10 % près de celle de
  l'annonce quand les deux sont connues ;
* appartement : surface à 5 % près de celle de l'annonce, étage, bâtiment, escalier et porte non contredits, et c'est le
  seul diagnostic d'appartement dans ce cas.

Un diagnostic qui POURRAIT être à l'adresse (adresse absente, sans numéro, ou écrite autrement par le diagnostiqueur)
compte comme un second candidat : il interdit de retenir l'autre, et n'est jamais retenu.

Tout autre type de bien, une adresse sans numéro ou un appartement sans surface ne se rapprochent pas.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass, field
from datetime import date
from typing import Any

from src.commune_insee import arrondissement_from_postal_code, commune_codes
from src.dedupe_close_addresses import named_places
from src.geocode_query import numbered_street
from src.models import AuctionSale
from src.named_home import sale_text, unit_floor
from src.null_text import is_null_text
from src.position_quality import exact_street
from src.reference_data.names import commune_lookup_name

# Écrite dans chaque ligne et relue par la vue public.auction_sale_dpe_matches (migration 20270105002100), qui ignore
# les autres versions : changer la règle demande une migration de la vue.
MATCH_RULE_VERSION = "dpe-2"
# Ce que vaut un rapprochement : la maison est seule à son adresse ; l'appartement ne l'est que parmi les logements
# de l'immeuble qui ont un diagnostic.
HOUSE_CONFIDENCE = 0.9
APARTMENT_CONFIDENCE = 0.8
SURFACE_TOLERANCE = 0.05
# Une maison se retrouve à son adresse ; sa surface ne sert qu'à écarter une dépendance ou une maison sur cour.
HOUSE_SURFACE_TOLERANCE = 0.10
# Sous ce score, la BAN n'est pas sûre de l'adresse qu'elle a donnée au diagnostic.
MIN_BAN_SCORE = 0.6
DPE_CLASSES = frozenset("ABCDEFG")
PRECISE_POSITIONS = frozenset({"address", "parcel"})
UNIT_PLACES = ("batiment", "escalier", "porte", "appartement")
_BARE_BUILDING = re.compile(r"[A-Za-z]\d{0,2}|\d{1,3}[A-Za-z]?")  # le champ « bâtiment » rempli d'un seul « B »

# Champs du jeu de données lus par la règle. Absents du schéma publié, le rapprochement n'a plus de sens.
REQUIRED_FIELDS = (
    "numero_dpe",
    "etiquette_dpe",
    "date_etablissement_dpe",
    "date_fin_validite_dpe",
    "adresse_ban",
    "code_postal_ban",
    "nom_commune_ban",
    "code_insee_ban",
    "type_batiment",
    "surface_habitable_logement",
)
RAW_ADDRESS_FIELDS = ("adresse_brut", "adresse_brute")
PLACE_FIELDS = ("complement_adresse_batiment", "complement_adresse_logement")
OPTIONAL_FIELDS = (
    "etiquette_ges",
    "score_ban",
    "numero_dpe_remplace",
    "numero_etage_appartement",
    *RAW_ADDRESS_FIELDS,
    *PLACE_FIELDS,
)


@dataclass(frozen=True)
class MatchTarget:
    """Ce que la vente permet de chercher."""

    numbers: frozenset[str]
    street: tuple[str, frozenset[str]]
    property_type: str  # « maison » ou « appartement », comme dans le jeu de l'ADEME
    surface_m2: float | None
    floor: int | None = None
    places: Mapping[str, Collection[str]] = field(default_factory=dict)  # {"batiment": {"B"}}


@dataclass(frozen=True)
class _Candidate:
    row: dict[str, Any]
    number: str | None  # ``None`` : peut-être à l'adresse de la vente, sans certitude


@dataclass(frozen=True)
class RetainedDiagnostic:
    """Les seuls champs gardés d'un diagnostic : ni adresse, ni position, ni réponse brute."""

    diagnostic_number: str
    established_at: date
    valid_until: date
    dpe_class: str
    ges_class: str | None
    surface_m2: float | None
    property_type: str
    floor: str | None
    address_number: str | None
    confidence: float


def match_target(sale: AuctionSale) -> MatchTarget | None:
    """La vente telle que la règle la cherche ; ``None`` quand aucun diagnostic ne pourrait lui être attribué."""
    if (
        sale.raw_payload.get("geo_precision") not in PRECISE_POSITIONS
        or sale.raw_payload.get("invalid_address_evidence")
        or sale.latitude is None
        or sale.longitude is None
        or "multi_lot_sale" in sale.quality_flags  # un diagnostic ne décrit pas plusieurs lots
    ):
        return None
    property_type = {"house": "maison", "apartment": "appartement"}.get(sale.property_type or "")
    address = numbered_street(sale.address, commune=commune_lookup_name(sale.city))
    surface = _dwelling_surface(sale)
    if property_type is None or address is None or (property_type == "appartement" and surface is None):
        return None
    floor, places = _unit(sale) if property_type == "appartement" else (None, {})
    return MatchTarget(*address, property_type, surface, floor, places)


def match_input_key(sale: AuctionSale) -> str:
    """Empreinte de ce que la règle lit sur la vente : une autre empreinte, la vente est relue."""
    commune = _stored_commune(sale)
    floor, places = _unit(sale) if sale.property_type == "apartment" else (None, {})
    inputs = [
        MATCH_RULE_VERSION,
        sale.address,
        sale.city,
        sale.postal_code,
        commune.get("insee"),
        commune.get("arrondissement_insee"),
        sale.property_type,
        _dwelling_surface(sale),
        sale.raw_payload.get("geo_precision"),
        *(None if value is None else round(float(value), 4) for value in (sale.latitude, sale.longitude)),
        "multi_lot_sale" in sale.quality_flags,
        bool(sale.raw_payload.get("invalid_address_evidence")),
        floor,
        sorted((name, sorted(values)) for name, values in places.items()),
    ]
    return hashlib.sha256(json.dumps(inputs, ensure_ascii=False).encode()).hexdigest()[:32]


def retained_diagnostic(
    sale: AuctionSale, target: MatchTarget, results: Iterable[dict[str, Any]], *, today: date
) -> tuple[str, RetainedDiagnostic | None]:
    """``("matched", diagnostic)``, ou la raison pour laquelle aucun diagnostic n'est retenu."""
    named: dict[str, dict[str, Any]] = {}
    unnamed: list[dict[str, Any]] = []
    for row in results:
        number = text_value(row.get("numero_dpe"))
        if number:
            named[number] = row
        else:
            unnamed.append(row)
    replaced = {text_value(row.get("numero_dpe_remplace")) for row in named.values()}
    at_address = [
        candidate for row in (*named.values(), *unnamed) if (candidate := _candidate_at_target(sale, target, row))
    ]
    if not at_address:
        return "none_at_address", None
    valid = [
        candidate
        for candidate in at_address
        if text_value(candidate.row.get("numero_dpe")) not in replaced - {None}
        and (date_value(candidate.row.get("date_fin_validite_dpe")) or date.min) >= today
    ]
    if not valid:
        return "expired", None
    if target.property_type == "maison":
        candidates = valid
        if len(valid) == 1 and _building_type(valid[0].row) != "maison":
            return "type_mismatch", None
        if len(valid) == 1 and _surface_differs(target, valid[0].row, HOUSE_SURFACE_TOLERANCE):
            return "surface_mismatch", None
    else:
        apartments = [candidate for candidate in valid if _building_type(candidate.row) == "appartement"]
        if not apartments:
            return "type_mismatch", None
        same_size = [entry for entry in apartments if not _surface_differs(target, entry.row, SURFACE_TOLERANCE)]
        if not same_size:
            return "surface_mismatch", None
        candidates = [candidate for candidate in same_size if not _is_another_unit(target, candidate.row)]
        if not candidates:
            return "unit_mismatch", None
    row, number = candidates[0].row, candidates[0].number
    unmeasured = target.property_type == "appartement" and _positive_float(row.get("surface_habitable_logement")) is None
    if len(candidates) != 1 or number is None or unmeasured:
        return "ambiguous", None

    dpe_class = energy_class(row.get("etiquette_dpe"))
    established_at = date_value(row.get("date_etablissement_dpe"))
    ban_score = _positive_float(row.get("score_ban"))
    if dpe_class is None or established_at is None or (ban_score is not None and ban_score < MIN_BAN_SCORE):
        return "unusable", None
    return "matched", RetainedDiagnostic(
        diagnostic_number=str(text_value(row.get("numero_dpe"))),
        established_at=established_at,
        valid_until=date_value(row.get("date_fin_validite_dpe")) or date.min,
        dpe_class=dpe_class,
        ges_class=energy_class(row.get("etiquette_ges")),
        surface_m2=_positive_float(row.get("surface_habitable_logement")),
        property_type=target.property_type,
        floor=text_value(row.get("numero_etage_appartement")),
        address_number=number if len(target.numbers) > 1 else None,
        confidence=HOUSE_CONFIDENCE if target.property_type == "maison" else APARTMENT_CONFIDENCE,
    )


def _candidate_at_target(sale: AuctionSale, target: MatchTarget, row: dict[str, Any]) -> _Candidate | None:
    """Le diagnostic à l'adresse de la vente, avec son numéro ; sans numéro s'il pourrait y être ; ``None`` s'il est ailleurs."""
    commune = commune_lookup_name(sale.city)
    ban_text = text_value(row.get("adresse_ban"))
    ban = numbered_street(ban_text, commune=commune)
    # L'adresse écrite par le diagnostiqueur, avant que la BAN ne la range (« 10 bis » peut y devenir « 10 »).
    raw_text = next(filter(None, (text_value(row.get(key)) for key in RAW_ADDRESS_FIELDS)), None)
    raw = numbered_street(raw_text, commune=commune)
    raw_here = None if raw is None else raw[1] == target.street and not raw[0].isdisjoint(target.numbers)
    doubt = _Candidate(row, None)
    if ban_text is None:
        return None if raw_here is False else doubt
    if not _same_commune(sale, row):
        return None
    if ban is None:
        on_the_street = exact_street(ban_text, commune=commune) == target.street
        return doubt if raw_here or (raw_here is None and on_the_street) else None
    numbers, street = ban
    if street != target.street or len(numbers) != 1 or not numbers <= target.numbers:
        return doubt if raw_here else None
    contradicted = raw is not None and (numbers.isdisjoint(raw[0]) or raw[1][1].isdisjoint(street[1]))
    if contradicted or text_value(row.get("numero_dpe")) is None:
        return doubt
    return _Candidate(row, next(iter(numbers)))


def _same_commune(sale: AuctionSale, row: dict[str, Any]) -> bool:
    stored = _stored_commune(sale)
    sale_code = text_value(stored.get("insee"))
    found = commune_codes(row.get("code_insee_ban"))
    postal_code = text_value(row.get("code_postal_ban"))
    sale_postal_code = (sale.postal_code or "").replace(" ", "")
    if sale_code and found:
        commune, arrondissement = found
        if commune == sale_code:
            wanted = stored.get("arrondissement_insee") or arrondissement_from_postal_code(commune, sale.postal_code)
            arrondissement = arrondissement or arrondissement_from_postal_code(commune, postal_code)
            if wanted or arrondissement:
                return arrondissement == wanted
            # Deux codes postaux connus et différents : deux rues du même nom dans une commune nouvelle.
            return not (sale_postal_code and postal_code and sale_postal_code != postal_code)
    # Code inconnu d'un côté, ou commune fusionnée (ancien et nouveau code) : le nom ET le code postal tranchent.
    return (
        bool(sale.city and postal_code)
        and postal_code == sale_postal_code
        and commune_lookup_name(sale.city) == commune_lookup_name(text_value(row.get("nom_commune_ban")))
    )


def _stored_commune(sale: AuctionSale) -> dict[str, Any]:
    commune = sale.raw_payload.get("commune")
    return commune if isinstance(commune, dict) else {}


def _dwelling_surface(sale: AuctionSale) -> float | None:
    """Surface du logement écrite pour la vente ; jamais celle du terrain."""
    shown = sale.app_surface_m2 if sale.app_surface_kind not in (None, "land") else None
    surface = sale.habitable_surface_m2 or sale.carrez_surface_m2 or shown
    return float(surface) if surface else None


def _surface_differs(target: MatchTarget, row: dict[str, Any], tolerance: float) -> bool:
    """Les deux surfaces sont connues, et s'écartent de plus de ``tolerance``."""
    surface = _positive_float(row.get("surface_habitable_logement"))
    if surface is None or target.surface_m2 is None:
        return False
    return abs(surface - target.surface_m2) > target.surface_m2 * tolerance + 1e-9


def _unit(sale: AuctionSale) -> tuple[int | None, dict[str, set[str]]]:
    """Étage chiffré et bâtiment, escalier, porte ou appartement que les textes de la vente nomment."""
    text = sale_text(sale)
    floor = unit_floor(sale, text)
    places = named_places(text)
    return floor if isinstance(floor, int) else None, {name: places[name] for name in UNIT_PLACES if name in places}


def _is_another_unit(target: MatchTarget, row: dict[str, Any]) -> bool:
    """Un étage, un bâtiment, un escalier ou une porte connus des deux côtés, et différents."""
    floor = _whole_number(row.get("numero_etage_appartement"))
    if floor is not None and target.floor is not None and floor != target.floor:
        return True
    texts = {key: text_value(row.get(key)) or "" for key in PLACE_FIELDS}
    places = named_places("\n".join(texts.values()))
    building = _BARE_BUILDING.fullmatch(texts["complement_adresse_batiment"])
    if building and "batiment" not in places:
        places["batiment"] = {building.group().upper().lstrip("0")}
    return any(
        name in places and name in target.places and places[name].isdisjoint(target.places[name]) for name in UNIT_PLACES
    )


def _building_type(row: dict[str, Any]) -> str:
    return (text_value(row.get("type_batiment")) or "").casefold()


def energy_class(value: object) -> str | None:
    text = (text_value(value) or "").upper()
    return text if text in DPE_CLASSES else None


def text_value(value: object) -> str | None:
    if value is None:
        return None
    text = str(value).replace("\x00", "").strip()
    return None if is_null_text(text) else text or None


def date_value(value: object) -> date | None:
    try:
        return date.fromisoformat((text_value(value) or "")[:10])
    except ValueError:
        return None


def _whole_number(value: object) -> int | None:
    try:
        number = float(text_value(value) or "")
    except ValueError:
        return None
    return int(number) if number.is_integer() else None


def _positive_float(value: object) -> float | None:
    try:
        number = float(str(value).replace(",", "."))
    except ValueError:
        return None
    return number if math.isfinite(number) and number > 0 else None

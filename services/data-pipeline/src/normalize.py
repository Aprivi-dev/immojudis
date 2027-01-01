from __future__ import annotations

import re
from collections.abc import Callable, Iterable, Iterator
from datetime import UTC, datetime
from decimal import Decimal, InvalidOperation
from urllib.parse import urlparse

from dateutil import parser

from src.admission import is_date_only, licitor_lot_count, sale_date_has_passed
from src.config import FRANCE_DEPARTMENTS
from src.department_inference import department_from_geocode_evidence
from src.department_names import department_from_name, department_slug
from src.french_dates import MONTH_NUMBERS, civil_time_to_utc
from src.hearing_timezone import PARIS_TIMEZONE, hearing_timezone
from src.internal_contact_readings import internal_contact_readings
from src.land_parcels import read_parcel_land_surface
from src.listing_location import recover_listing_address, reject_monetary_address
from src.lot_scope import fact_view as _fact_view
from src.lot_scope import is_lot_scoped
from src.models import INTERNAL_CONTACTS_KEY, OTHER_HEARING_RESULT_KEY, AuctionSale, add_quality_flag
from src.multi_unit_type import is_multi_unit_building_text
from src.null_text import clean_text
from src.occupancy_statements import (
    OCCUPANCY_ENUM,
    occupancy_from_text,
    occupancy_status_from_text,
    page_text,
    reconcile_occupancy,
    vacancy_lacks_evidence,
)
from src.price_mentions import has_rival_prices, is_dvf_comparable_price, is_lot_scoped_price, is_lowered_price
from src.room_counts import (
    _parse_count_token,
    extract_bedrooms_count_from_text,
    extract_rooms_count_from_text,
    parse_bedrooms_count,
    parse_parking_count,
    parse_rooms_count,
    source_rooms_counter,
)
from src.sale_date_plausibility import reject_implausible_sale_date
from src.surface_text_recovery import built_value_names_other_object, extra_built_surface_from_text
from src.text_fact_scope import private_amenity_mentioned
from src.text_folding import strip_accents
from src.title_surface import surface_confirmed_by_title
from src.tribunal_labels import clean_city_label

_ENGLISH_MONTHS = (
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
)  # fmt: skip
# Mois français vers anglais, que dateutil comprend.
FRENCH_MONTHS = {name: _ENGLISH_MONTHS[number - 1] for name, number in MONTH_NUMBERS.items()}

FRENCH_WEEKDAYS = (
    "lundi",
    "mardi",
    "mercredi",
    "jeudi",
    "vendredi",
    "samedi",
    "dimanche",
)

# Mots du libellé qui nomment le type, lus en mots entiers (un « s » final admis), sans accent, apostrophes
# unifiées ; le premier de la table l'emporte. « Localisation », « copropriété » ou « Maisons-Alfort » ne nomment
# aucun type.
PROPERTY_TYPE_MAP = {
    # Lot d'une résidence hôtelière, classé « local commercial » par les DVF ; avant « appartement » ou « immeuble »
    # que le même libellé peut citer.
    "chambre d'hotel": "commercial",
    "chambres d'hotel": "commercial",
    "apartment": "apartment",
    "appartement": "apartment",
    "studio": "apartment",
    "house": "house",
    "maison": "house",
    "maisonnette": "house",
    "villa": "house",
    "chalet": "house", "pavillon": "house",  # « un CHALET de 180m2 », « Un pavillon … à usage de laboratoire »
    "building": "building",
    "batiment": "building",
    "immeuble": "building",
    "land": "land",
    "terrain": "land",
    "commercial": "commercial",
    "commerciale": "commercial",
    "magasin": "commercial",
    "local a usage d'habitation": "apartment",  # logement, pas un commerce
    "local": "commercial",
    "locaux": "commercial",
    "commerce": "commercial",
    "parking": "parking",
    "stationnement": "parking",
    "propriete agricole": "mixed",
    "propriete": "mixed",
    "ensemble immobilier": "mixed",
    "mixed": "mixed",
    "autres": "other",
    "autre": "other",
    "other": "other",
    "unknown": "unknown",
}

_PROPERTY_TYPE_WORDS = tuple(
    (re.compile(rf"(?<![\w-]){re.escape(needle)}s?(?![\w-])"), normalized)
    for needle, normalized in PROPERTY_TYPE_MAP.items()
)

PROPERTY_TYPE_CODE_MAP = {
    "app": "apartment",
    "mai": "house",
    "ter": "land",
    "imb": "building",
    "loc": "commercial",
    "com": "commercial",
    "gar": "parking",
    "pkg": "parking",
}

VALID_STATUSES = {"upcoming", "past", "adjudicated", "unknown", "postponed", "cancelled", "withdrawn"}
SURFACE_VALUE_PATTERN = r"([0-9]+(?:[\s.][0-9]{3})*(?:[,.]\s*[0-9]+)?|[0-9]+(?:[,.]\s*[0-9]+)?)"
LATIN_LETTERS_PATTERN = r"A-Za-zÀ-ÖØ-öø-ÿŒœŸ"
_STREET_TYPES_PATTERN = (
    r"rue|avenue|av\.?|boulevard|bd\.?|chemin|route|impasse|all[ée]e|"
    r"place|quai|cours|faubourg|passage|square|voie|lotissement|hameau"
)
_ADDRESS_CONTAMINATION_PATTERN = re.compile(
    r"\b(?:on\s+ne\s+peut\s+ench[eéè]rir|afficher\s+le\s+plan|"
    r"exactitude\s+non\s+garantie|ne\s+peut\s+ench[eéè]rir|"
    r"adresse\s+du\s+bien|localisation\s+du\s+bien)\b",
    re.I,
)
_LAWYER_CONTAMINATION_PATTERN = re.compile(
    r"\b(?:ch[eè]que(?:s)?|carpa|consignation|outre\s+une\s+somme|"
    r"somme\s+de|garantie|caution|ordre\s+de|ench[eéè]r)\b",
    re.I,
)
_VISIT_DATE_PATTERN = re.compile(
    rf"(?P<weekday>{'|'.join(FRENCH_WEEKDAYS)})\s*(?P<day>\d{{1,2}})\s*"
    rf"(?P<month>{'|'.join(FRENCH_MONTHS)})\s*(?P<year>\d{{4}})"
    rf"(?P<time>\s*(?:à|a)\s*\d{{1,2}}\s*h(?:\s*\d{{2}})?)?",
    re.I,
)


# Contenance cadastrale : « 12 a 50 ca », « 1 ha 05 a 20 ca », « 1 ha 20 ca », « 50 ca » (minuscules : la lecture des
# pièces par Claude, ``document_vision``, la lit sur un texte replié). Sans distinction de casse pour une citation
# (``citation_grounding``).
CONTENANCE_PATTERN = r"(?:(\d+)\s*ha\s*)?(?:(\d+)\s*a\s*)?(\d+)\s*ca\b"
CONTENANCE_RE = re.compile(CONTENANCE_PATTERN)


def contenance_m2(match: re.Match[str]) -> int:
    """Mètres carrés d'une contenance lue par ``CONTENANCE_PATTERN``."""
    hectares, ares, centiares = (int(group or 0) for group in match.groups())
    return hectares * 10_000 + ares * 100 + centiares


# A card that turns cancelled, postponed or withdrawn keeps its date and price: only
# its status tells the detail page must be read again.
INTERRUPTED_SALE_STATUSES = frozenset({"cancelled", "postponed", "withdrawn"})


def make_sale_signature(sale_date: object, price: object, status: object = None) -> str:
    """Stable change-signature for a listing: date (YYYY-MM-DD) + rounded price,
    plus the status when the sale is cancelled, postponed or withdrawn.
    Used identically on the DB side and the scrape side to decide whether a
    known listing is unchanged (so its detail page can be skipped)."""
    date_part = str(sale_date)[:10] if sale_date else ""
    try:
        price_part = str(int(round(float(price)))) if price not in (None, "") else ""
    except (TypeError, ValueError):
        price_part = ""
    signature = f"{date_part}|{price_part}"
    interrupted = normalize_status(status) if status else None
    return f"{signature}|{interrupted}" if interrupted in INTERRUPTED_SALE_STATUSES else signature


MIN_PLAUSIBLE_PRICE_EUR = Decimal("100")
# A number optionally scaled by « k€ » or « M€ » (parse_price applies the factor).
_PRICE_TOKEN = r"[0-9][0-9\s.,]*(?:\s*(?:[kM]\s*€|millions?\s+d['’]\s*euros?))?"
_STARTING_PRICE_PATTERNS = tuple(
    re.compile(rf"{label}(?P<price>{_PRICE_TOKEN})\s*(?:€|euros?)?", re.I)
    for label in (
        r"(?P<label>mise\s+[àa]\s+prix(?:\s+initiale)?)\s*:?\s*",
        r"(?P<label>prix\s+de\s+vente)\s*:\s*",
        r"(?P<label>prix\s+plancher)\s*:?\s*",
        r"(?P<label>premi[èe]re\s+offre\s+(?:possible\s+)?(?:à\s+partir\s+de\s+)?)",
    )
)
_PRICE_SCALES = (
    (re.compile(r"\s*(?:M\s*€|millions?\b)", re.I), Decimal("1000000")),
    (re.compile(r"\s*(?:k\s*€|k\s*euros?\b)", re.I), Decimal("1000")),
)


def normalize_listing_address(value: object | None) -> str | None:
    """Keep a property address separate from page chrome and legal notices.

    A few source pages concatenate the legal notice, map controls and the
    address into one text node. Returning that prose as an address makes it
    reach geocoding, market comparables and the premium procedure panel. When
    the contamination contains a recognizable street address, keep that
    street; otherwise return ``None`` so callers can display a confirmation
    state instead of an invented location.
    """
    text = clean_text(value)
    if not text:
        return None
    contaminated = bool(_ADDRESS_CONTAMINATION_PATTERN.search(text))
    if not contaminated:
        return text
    match = re.search(
        rf"\b(?P<number>\d{{1,5}}\s*(?:bis|ter|quater)?\s*)"
        rf"(?P<type>{_STREET_TYPES_PATTERN})\s*"
        rf"(?P<name>[^\n|;]*?)(?=\s*(?:\||;|Afficher\s+le\s+plan|Exactitude\s+non\s+garantie|$))",
        text,
        re.I,
    )
    if not match:
        return None
    candidate = clean_text(match.group(0).strip(" ,-|"))
    if not candidate:
        return None
    candidate = re.sub(r"(?i)(\d)(?=(?:bis|ter|quater)?\s*(?:" + _STREET_TYPES_PATTERN + r")\b)", r"\1 ", candidate, count=1)
    candidate = re.sub(r"(?i)(" + _STREET_TYPES_PATTERN + r")(?!\s)(?=[A-Za-zÀ-ÿ])", r"\1 ", candidate, count=1)
    return clean_text(candidate.strip(" ,-|"))


def normalize_lawyer_name(value: object | None) -> str | None:
    """Reject payment/procedure prose accidentally captured as an advocate."""
    text = clean_text(value)
    if not text:
        return None
    if not _LAWYER_CONTAMINATION_PATTERN.search(text) and not re.search(
        r"\b(?:on\s+ne\s+peut|afficher\s+le\s+plan|exactitude\s+non\s+garantie)\b",
        strip_accents(text).lower(),
    ) and len(text) <= 180:
        return text
    # Preserve a clearly labelled short entity if a source appended a payment
    # clause after it; never return the payment instruction itself.
    match = re.match(
        r"\s*((?:ma[iî]tre|me|scp|selarl|selas|cabinet|office|[ée]tude)\b[^|;\n]{2,120})",
        text,
        re.I,
    )
    if match and not _LAWYER_CONTAMINATION_PATTERN.search(match.group(1)):
        return clean_text(match.group(1).rstrip(" ,.-"))
    return None


def normalize_lawyer_contact(value: object | None) -> str | None:
    """Keep actionable contact details and drop CARPA/payment instructions."""
    text = clean_text(value)
    if not text:
        return None
    if not _LAWYER_CONTAMINATION_PATTERN.search(text):
        return text
    actionable = [
        *re.findall(r"[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}", text, re.I),
        *re.findall(r"(?:\+33\s?(?:\(0\)\s?)?|0)[1-9](?:[\s.()-]?\d{2}){4}", text),
        *re.findall(r"https?://[^\s<>\"']+", text, re.I),
    ]
    return " · ".join(dict.fromkeys(actionable)) or None


def normalize_visit_text(value: object | None) -> str | None:
    """Normalize compact French visit text and remove dangling conjunctions."""
    text = clean_text(value)
    if not text or not re.search(r"\w", text):  # « : » d'un champ « VISITES : » vide n'est pas une visite
        return None
    text = re.sub(r"(?:\s*[,;|]\s*)?\b(?:et|ou)\b\s*$", "", text, flags=re.I).strip(" ,;|")

    def replace_date(match: re.Match[str]) -> str:
        weekday = match.group("weekday")
        day = match.group("day")
        month = match.group("month")
        year = match.group("year")
        time = match.group("time")
        if not time:
            return f"{weekday} {day} {month} {year}"
        time_match = re.search(r"(?:à|a)\s*(\d{1,2})\s*h(?:\s*(\d{2}))?", time, re.I)
        if not time_match:
            return f"{weekday} {day} {month} {year}"
        minute = time_match.group(2) or ""
        return f"{weekday} {day} {month} {year} à {time_match.group(1)}h{minute}"

    return clean_text(_VISIT_DATE_PATTERN.sub(replace_date, text))


def normalize_department(value: object | None) -> str | None:
    """Return a French department code (« 33 », « 2A », « 974 ») from a loose field: a code, or an exact name."""
    text = clean_text(value)
    if not text:
        return None
    for token in re.findall(r"\b(?:\d{2,5}|2[AB])\b", text.upper()):
        if len(token) == 5:
            return extract_department(token)
        if len(token) == 3 and token.startswith(("97", "98")):
            return token
        if token in FRANCE_DEPARTMENTS:
            return token
    # « Corse » seul nomme la région, pas l'un de ses deux départements.
    return None if department_slug(text) == "corse" else department_from_name(text)


def parse_price(value: object | None) -> Decimal | None:
    """Parse a euro amount (« 125 000,50 € », « 1,5 M€ », « 85 k€ »); under 100 € is not a price."""
    price = _parse_price_amount(value)
    return price if price is not None and price >= MIN_PLAUSIBLE_PRICE_EUR else None


def _parse_price_amount(value: object | None) -> Decimal | None:
    if isinstance(value, Decimal):
        return value
    if isinstance(value, int):
        return Decimal(value)
    if isinstance(value, float):
        return Decimal(str(value))
    text = clean_text(value)
    if not text:
        return None
    match = re.search(r"([0-9][0-9\s.,]*)", text)
    if not match:
        return None
    number = _normalize_numeric_token(match.group(1))
    try:
        amount = Decimal(number)
    except InvalidOperation:
        return None
    rest = text[match.end() :]
    for scale_pattern, factor in _PRICE_SCALES:
        if scale_pattern.match(rest):
            return amount * factor
    return amount


def extract_starting_price(raw_sale: dict[str, object]) -> Decimal | None:
    return resolve_starting_price(raw_sale)[0]


def resolve_starting_price(raw_sale: dict[str, object]) -> tuple[Decimal | None, bool]:
    """Return the starting price and whether the explicit and textual values disagree."""
    explicit = parse_price(
        _field_or_source_block(
            raw_sale,
            "starting_price_eur",
            "mise_a_prix",
            "detail_mise_a_prix",
            "mise_a_prix_initiale",
            "prix_plancher",
            "premiere_offre_possible",
        )
    )
    text = " ".join(
        filter(
            None,
            (
                clean_text(raw_sale.get("raw_text")),
                clean_text(raw_sale.get("description")),
                clean_text(raw_sale.get("title")),
                _source_blocks_text(raw_sale),
            ),
        )
    )
    text_price, lot_scoped, lowered = _starting_price_in_text(text)
    if explicit is None:
        return text_price, lowered or has_rival_prices(text, _stated_prices(text, _STARTING_PRICE_PATTERNS[:1]))
    if text_price is None or lowered:
        return explicit, False
    # The text corrects two mistakes of the explicit value only, an extra zero and cents read as euros, and only when
    # both describe the same lot. Any other difference keeps the explicit value and is flagged.
    same_lot = not lot_scoped and "multi_lot_sale" not in (raw_sale.get("quality_flags") or [])
    if same_lot and explicit in (text_price * Decimal("10"), text_price * Decimal("100")):
        return text_price, False
    return explicit or text_price, bool(explicit) and explicit != text_price


def _starting_price_in_text(text: str) -> tuple[Decimal | None, bool, bool]:
    """The first starting price the text states, whether it is attached to one lot, and whether it is only the price
    after a sale without bids: such a price is kept, and flagged, when the text states no other."""
    lowered: tuple[Decimal, bool, bool] | None = None
    for price, start, end in _stated_prices(text, _STARTING_PRICE_PATTERNS):
        lot_scoped = is_lot_scoped_price(text, start, end)
        if not is_lowered_price(text, start, end):
            return price, lot_scoped, False
        lowered = lowered or (price, lot_scoped, True)
    return lowered or (None, False, False)


def _stated_prices(text: str, patterns: Iterable[re.Pattern[str]]) -> Iterator[tuple[Decimal, int, int]]:
    for match in (match for pattern in patterns for match in pattern.finditer(text)):
        price = parse_price(match.group("price"))
        if price is not None and not is_dvf_comparable_price(text, *match.span(), match.group("label")):
            yield price, *match.span()


_ADJUDICATION_MIN_EUR = Decimal("1000")
_ADJUDICATION_MIN_RATIO = Decimal("0.1")
_ADJUDICATION_PRICE = r"([0-9][0-9\s.,]*?\s*(?:[kM]\s*€|millions?\s+d['’]\s*euros?\b|€|euros?\b))"
# « adjugé le 12/03/2025 pour 150 000 € » : la date qui suit le mot ne doit pas être lue comme un prix.
_ADJUDICATION_DATE = r"(?:(?:le|du|en\s+date\s+du)\s+)?\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}"
_ADJUDICATION_PATTERNS = (
    rf"\badjug[ée]e?s?\b\s*(?:{_ADJUDICATION_DATE})?\s*(?:(?:pour|[àa]|au\s+prix\s+de)\s+)?:?\s*{_ADJUDICATION_PRICE}",
    rf"\bprix\s+d['’]adjudication\s*:?\s*{_ADJUDICATION_PRICE}",
    rf"\badjudication\s*:?\s*{_ADJUDICATION_PRICE}",
)


def extract_adjudication_price(raw_sale: dict[str, object]) -> Decimal | None:
    if raw_sale.get(OTHER_HEARING_RESULT_KEY):
        return None
    explicit = parse_price(
        _field_or_source_block(
            raw_sale,
            "adjudication_price_eur",
            "prix_adjudication",
            "prix_adjuge",
            "prix_adjude",
        )
    )
    starting_price = extract_starting_price(raw_sale)
    if explicit is not None:
        return explicit if _is_plausible_adjudication_price(explicit, starting_price) else None
    # A fee clause ending in “prix d’adjudication” must not consume a
    # separate block containing the starting price.
    texts = [raw_sale.get("raw_text"), raw_sale.get("description")]
    texts.extend(value for _, value in _walk_source_blocks(raw_sale.get("source_blocks"))
                 if not isinstance(value, (dict, list)))
    for pattern in _ADJUDICATION_PATTERNS:
        for value in texts:
            text = clean_text(value)
            if not text:
                continue
            for match in re.finditer(pattern, text, re.I):
                price = parse_price(match.group(1))
                if price is not None and _is_plausible_adjudication_price(price, starting_price):
                    return price
    return None


def _is_plausible_adjudication_price(price: Decimal, starting_price: Decimal | None) -> bool:
    """A result far below the reserve is a misread number (a day, a lot count), not a price."""
    if price < _ADJUDICATION_MIN_EUR:
        return False
    return starting_price is None or price >= starting_price * _ADJUDICATION_MIN_RATIO


# Un exposant au-delà ne décrit aucune surface : la valeur est rejetée plutôt que lue.
_SURFACE_MAX_EXPONENT = 6


def parse_surface(value: object | None) -> Decimal | None:
    text = clean_text(value)
    if not text:
        return None
    match = re.search(r"([0-9][0-9\s.,]*)", text)
    if not match:
        return None
    token = match.group(1).rstrip()
    # « 1,4E+2 » (export tableur) vaut 140 m², pas 1,4 : un exposant collé au nombre est lu, la mantisse avec « , »
    # ou « . » comme séparateur décimal (« 1.400E2 » vaut 140). Un exposant négatif ou trop grand, ou une mantisse
    # qui n'en est pas une, fait rejeter la valeur, comme un exposant signé détaché (« 1,4 E+2 ») ; « 45 E2 » n'en
    # est pas un.
    rest = text[match.start(1) + len(token):]
    if re.match(r"\s+[eE][+-]\d", rest):
        return None
    exponent = re.match(r"[eE]([+-]?)(\d+)(?![0-9.,])", rest)
    try:
        if exponent is None:
            return Decimal(_normalize_numeric_token(match.group(1)))
        power = int(exponent.group(2))
        if exponent.group(1) == "-" or power > _SURFACE_MAX_EXPONENT or not re.fullmatch(r"\d+(?:[.,]\d+)?", token):
            return None
        return Decimal(format(Decimal(token.replace(",", ".")).scaleb(power), "f"))
    except InvalidOperation:
        return None


def _normalize_numeric_token(value: str) -> str:
    number = value.replace(" ", "")
    if "," in number:
        return number.replace(".", "").replace(",", ".")
    if re.fullmatch(r"\d{1,3}(?:\.\d{3})+", number):
        return number.replace(".", "")
    return number


def parse_decimal(value: object | None) -> Decimal | None:
    text = clean_text(value)
    if not text:
        return None
    try:
        return Decimal(text.replace(",", "."))
    except InvalidOperation:
        return None


def parse_confidence(value: object | None) -> Decimal | None:
    confidence = parse_decimal(value)
    if confidence is None:
        return None
    if confidence > 1 and confidence <= 100:
        return confidence / Decimal("100")
    if confidence < 0:
        return Decimal("0")
    if confidence > 1:
        return Decimal("1")
    return confidence


def source_sale_timezone(raw_sale: dict[str, object]) -> str:
    """The timezone the source declares, otherwise that of the place of the sale (src.hearing_timezone)."""
    declared = clean_text(_field_or_source_block(raw_sale, "sale_timezone", "sale_timezone", "audience_timezone"))
    if declared:
        return declared
    postal_code = extract_postal_code(
        _field_or_source_block(raw_sale, "postal_code", "code_postal"), _field_or_source_block(raw_sale, "address", "adresse")
    )
    department = normalize_department(_field_or_source_block(raw_sale, "department", "departement"))
    return hearing_timezone(_published_tribunal(raw_sale), extract_department(postal_code) or department)


def _published_tribunal(raw_sale: dict[str, object]) -> str | None:
    return clean_text(_field_or_source_block(
        raw_sale, "tribunal", "tribunal", "detail_au_tribunal_judiciaire_de", "au_tribunal_judiciaire_de"
    ))


def parse_french_datetime(
    value: object | None, *, local_timezone: str = PARIS_TIMEZONE, end_of_day: bool = False
) -> datetime | None:
    """Parse French civil times of ``local_timezone``; keep explicit offsets and date-only storage.

    ``end_of_day`` reads the end of a sale window: a day published without a time ends at the following local
    midnight instead of taking the date-only storage. A published time, « 00:00 » included, reads the same.
    """
    text = clean_text(value)
    if not text:
        return None
    iso_match = re.search(
        r"\b(\d{4}-\d{2}-\d{2}(?:[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:?\d{2})?)?)\b",
        text,
    )
    if iso_match:
        try:
            parsed = parser.isoparse(iso_match.group(1).replace(" ", "T"))
        except (ValueError, TypeError, OverflowError):
            parsed = None
        if parsed is not None:
            if parsed.tzinfo is None:
                # Published French sale times are local civil times. Preserve the
                # existing date-only convention until dates have their own field.
                return civil_time_to_utc(
                    parsed, has_time=bool(re.search(r"[T\s]\d{2}:\d{2}", iso_match.group(1))),
                    local_timezone=local_timezone, end_of_day=end_of_day,
                )
            return parsed.astimezone(UTC)
    lowered = text.lower()
    for weekday in FRENCH_WEEKDAYS:
        lowered = re.sub(rf"\b{weekday}\b", "", lowered)
    lowered = re.sub(r"\s+(?:à|a)\s+(?=\d)", " ", lowered)  # « 10 SEPTEMBRE 2026 A 14H00 »
    lowered = re.sub(
        r"\b([0-2]?\d)\s*(?:heures?|h)\s*([0-5]\d)?\b",
        lambda m: f"{m.group(1)}:{m.group(2) or '00'}", lowered,
    )
    for fr, en in FRENCH_MONTHS.items():
        lowered = lowered.replace(fr, en)
    # Keep venue names (including hyphens) out of dateutil's date grammar.
    months = "|".join(sorted(set(FRENCH_MONTHS.values())))
    dated = list(re.finditer(
        rf"\b\d{{1,2}}\s+(?:{months})\s+\d{{4}}"
        r"(?:\s*,?\s*\d{1,2}:\d{2}(?::\d{2})?\s*(?:Z|UTC|GMT|[+-]\d{2}:?\d{2})?)?",
        lowered, re.I,
    ))
    if len(dated) == 1:  # dateutil would read stray numbers (« Grasse, 37, ») as the year
        candidate = dated[0].group(0).strip()
        clock = re.search(r"\b\d{1,2}:\d{2}\b", f"{lowered[dated[0].end():]} {lowered[: dated[0].start()]}")
        lowered = f"{candidate} {clock.group(0)}" if clock and ":" not in candidate else candidate
    # dateutil recognizes these timezone names only in their canonical case.
    # Lowercasing the French text above must not turn an explicit UTC/GMT
    # instant into a naive Paris civil time.
    lowered = re.sub(r"\b(utc|gmt|z)\b", lambda match: match.group(1).upper(), lowered, flags=re.I)
    parsed = _parse_complete_date(lowered)
    if parsed is None:
        return None
    if parsed.tzinfo is None:
        return civil_time_to_utc(
            parsed, has_time=bool(re.search(r"\d{1,2}:\d{2}", lowered)), local_timezone=local_timezone,
            end_of_day=end_of_day,
        )
    return parsed.astimezone(UTC)


_DATE_SENTINELS = (datetime(1900, 1, 1), datetime(1901, 2, 2))


def _parse_complete_date(text: str) -> datetime | None:
    """Parse with dateutil, but only when the text itself gives day, month and year.

    dateutil fills missing parts from ``default``. Parsing against two different
    defaults and comparing the results shows which parts came from the text,
    without mistaking a real 1 January for a missing component.
    """
    try:
        first, second = (parser.parse(text, dayfirst=True, fuzzy=True, default=d) for d in _DATE_SENTINELS)
    except (ValueError, TypeError, OverflowError):
        return None
    if (first.year, first.month, first.day) != (second.year, second.month, second.day):
        return None
    return first


# Un libellé dont le nom principal est un box, un garage ou un stationnement : « Un box », « Garage », « Place de
# stationnement n° 12 ». « Appartement avec box » ou « maison et garage » gardent leur type (le nom principal est
# le logement) ; un libellé qui parle aussi d'un logement, d'un local ou d'un terrain n'est pas un stationnement.
_PARKING_HEAD_RE = re.compile(
    r"^(?:(?:un|une|le|la|l|ce|cette|des|les)\s+)?(?:(?:\d+|deux|trois|quatre|cinq|six|sept|huit|neuf|dix)\s+)?"
    r"(?:box(?:es)?|garages?|parkings?|stationnements?|(?:places?|emplacements?|lots?)\s+(?:couverts?\s+)?(?:de\s+|d['’]\s*)?"
    r"(?:parking|stationnement|garage|pour\s+(?:voitures?|vehicules?)))\b"  # « Dix emplacements couverts pour voiture »
)
_NOT_PARKING_RE = re.compile(
    r"\b(?:appartements?|maisons?|villas?|studios?|immeubles?|commerces?|commerciaux?|locaux|local|terrains?|"
    r"parcelles?|pavillons?|batiments?)\b"
)


def is_parking_label(value: object | None) -> bool:
    text = strip_accents(clean_text(value) or "").lower()
    return bool(text and _PARKING_HEAD_RE.match(text) and not _NOT_PARKING_RE.search(text))


def normalize_property_type(value: object | None) -> str:
    text = re.sub(r"\s*['’]\s*", "'", strip_accents(clean_text(value) or "").lower())
    if text in PROPERTY_TYPE_CODE_MAP:
        return PROPERTY_TYPE_CODE_MAP[text]
    if is_parking_label(text):
        return "parking"
    if re.search(r"\b(?:batiments?|hangars?|exploitation|stabulation|locaux?)\b", text) and re.search(
        r"\b(?:terrains?|parcelles?|pres?)\b", text
    ):
        return "mixed"
    if re.search(r"\b(?:exploitation\s+agricole|batiments?\s+agricoles?|hangars?|stabulation|salle\s+de\s+traite)\b", text):
        return "commercial"
    if re.search(r"\b(?:terrains?|parcelles?|pres?)\b", text) and not re.search(
        r"\b(?:appartement|maison|villa|studio|immeuble|commerce|commercial|local|hotels?)\b", text
    ):
        return "land"
    if is_multi_unit_building_text(text):
        # « Immeuble de 4 appartements » : un immeuble, pas un appartement.
        return "building"
    for pattern, normalized in _PROPERTY_TYPE_WORDS:
        if pattern.search(text):
            return normalized
    return "other"


def normalize_sale_property_type(raw_sale: dict[str, object]) -> str:
    property_type = normalize_property_type(
        _field_or_source_block(
            raw_sale,
            "property_type",
            "nature_du_bien",
            "detail_nature_du_bien",
            "type_bien",
            "sous_categorie",
        )
    )
    # Some source pages classify an apartment under "Terrain" while their
    # specific listing title identifies the dwelling. Do not value the shared
    # cadastral parcel as the surface of the apartment.
    detail_title = clean_text(_source_block_lookup(raw_sale, "titre_detail", "detail_titre", "asset_title"))
    if property_type == "land" and detail_title and re.match(
        r"^(?:un[e]?\s+)?(?:appartement|studio|maison|villa)\b", detail_title, re.I
    ):
        return normalize_property_type(detail_title)
    if property_type in {"apartment", "mixed", "other", "unknown"} and any(
        is_multi_unit_building_text(strip_accents(clean_text(raw_sale.get(key)) or "").lower())
        for key in ("title", "description")
    ):
        return "building"
    if property_type in {"land", "mixed", "other", "unknown"} and any(
        is_parking_label(label)
        for label in (raw_sale.get("title"), _source_block_lookup(raw_sale, "titre_detail", "detail_titre"))
    ):
        # Un box ou une place de stationnement classés « Terrain » par la source (le lot partage une parcelle).
        return "parking"
    if property_type not in {"other", "unknown"}:
        return property_type

    for text in _property_type_fallback_texts(raw_sale):
        fallback_type = normalize_property_type(text)
        if fallback_type not in {"other", "unknown"}:
            return fallback_type
    return property_type


def _property_type_fallback_texts(raw_sale: dict[str, object]) -> Iterator[object | None]:
    """Textes où la source nomme le bien, du plus sûr au moins sûr, lus chacun à part.

    Ni le texte entier de la page, ni l'en-tête de l'avocat (« Maison de l'Avocat »), ni les ventes voisines
    ou les mutations DVF citées : 6 chambres d'hôtel y étaient devenues des maisons, et une « Maison T6 » un
    appartement parce que les textes étaient lus d'un bloc. Seule exception : la désignation en tête d'annonce
    (« Vente aux enchères Autres … »), cherchée dans le texte de la page mais bornée par ce motif. Sans titre ni
    description qui le nomme, le type reste celui de la source.
    """
    yield raw_sale.get("title")
    yield _source_block_lookup(raw_sale, "titre_detail", "detail_titre", "asset_title", "titre", "title")
    # Titre affiché quand celui de la source est générique (« Autres ») : la désignation du bien en tête d'annonce.
    yield _extract_asset_title_from_text(_normalization_text(raw_sale))
    yield _field_or_source_block(raw_sale, "description", "description", "detail_description")


def normalize_occupancy_status(value: object | None) -> str | None:
    """Map free-text occupancy (FR/EN) to the auction_sales enum.

    The DB CHECK constraint only accepts vacant/occupied/rented/owner_occupied/
    squatted/unknown (or NULL). Unrecognised values return None (NULL) rather
    than letting raw text reach the insert and fail the constraint.
    """
    text = strip_accents(clean_text(value) or "").lower()
    if not text or text in OCCUPANCY_ENUM:
        return text or None
    # A sentence is read as a statement (03/11/2026): « semble inoccupé », « partiellement occupé » -> unknown.
    if (status := occupancy_status_from_text(value)) or len(text) > 40:
        return status
    # Order matters: check the most specific labels before the generic "occup".
    if re.search(r"(?<!anti-)(?<!anti )\bsquat", text):
        return "squatted"
    if "proprietaire" in text or "owner" in text:
        return "owner_occupied"
    if has_rented_occupancy_signal(text):
        return "rented"
    if re.search(
        r"\b(?:unknown|inconnu(?:e|s|es)?|a\s+(?:verifier|confirmer|determiner)|"
        r"non\s+(?:renseigne|precise)(?:e|s|es)?|indetermine(?:e|s|es)?)\b",
        text,
    ):
        return "unknown"
    if any(token in text for token in ("libre", "vacant", "inoccup", "free", "vide", "disponible")):
        return "vacant"
    if no_lease_status := no_lease_occupancy_status(text):
        return no_lease_status
    if "occup" in text:
        return "occupied"
    return None


def has_rented_occupancy_signal(text: str) -> bool:
    text = strip_accents(text).lower()
    # « tenant compte des critères » is French, not the English label « tenant » (02/11/2026: a bid-scoring
    # table of a State sale read as « rented », which hid the « cédé libre » of the same document).
    # « tenant son audience » / « tenant compte » are French participles; only a bare English label is a tenant.
    if re.search(r"\b(?:locataire|rented|leased)\b|\bloyer\b(?!\s+modere)|^tenants?$|\btenant[- ]occupied\b", text):
        return True
    if re.search(r"\bloue(?:e|s|es)?\b", text):
        return True
    return bool(re.search(r"\bbail\b", text) and not has_no_lease_signal(text))


def no_lease_occupancy_status(text: str) -> str | None:
    text = strip_accents(text).lower()
    if not has_no_lease_signal(text):
        return None
    if re.search(r"\b(?:occup|exploit|habit|utilis)\w*\b", text):
        return "occupied"
    return "unknown"


def has_no_lease_signal(text: str) -> bool:
    text = strip_accents(text).lower()
    return bool(
        re.search(
            r"\b(?:sans|absence\s+de|aucun(?:e)?|pas\s+de|non\s+soumis\s+a\s+un)\s+"
            r"(?:bail|contrat\s+de\s+location)\b",
            text,
        )
    )


def normalize_status(
    value: object | None,
    sale_date: datetime | None = None,
    *,
    date_only: bool = False,
    now: datetime | None = None,
) -> str:
    text = strip_accents(clean_text(value) or "").lower()
    if re.search(r"\b(reportee?s?|postponed|reported)\b", text):
        return "postponed"
    if re.search(r"\b(annulee?s?|cancelled|canceled)\b", text):
        return "cancelled"
    if re.search(r"\b(retiree?s?|withdrawn)\b", text):
        return "withdrawn"
    if re.search(r"\badjuge(?:e|es|s)?\b|\badjudicated\b", text):
        return "adjudicated"
    if "passee" in text or "passe" in text:
        return "past"
    if "venir" in text or "upcoming" in text:
        return "upcoming"
    if text in VALID_STATUSES and text != "unknown":
        return text
    if sale_date:
        # Compared on the Paris civil day: a date-only hearing stays upcoming until the next day.
        return "past" if sale_date_has_passed(sale_date, date_only=date_only, now=now) else "upcoming"
    return "unknown"


def extract_postal_code(*values: object | None) -> str | None:
    for value in values:
        text = clean_text(value)
        if not text:
            continue
        match = re.search(r"\b(\d{5})\b", text)
        if match:
            return match.group(1)
    return None


def extract_department(postal_code: str | None) -> str | None:
    if not postal_code or len(postal_code) < 2:
        return None
    if postal_code.startswith("20") and re.fullmatch(r"\d{5}", postal_code):
        # Corsica shares the 20xxx range: 20000-20199 is Corse-du-Sud, the rest Haute-Corse.
        return "2A" if int(postal_code) < 20200 else "2B"
    if re.match(r"^9[78]\d{3}$", postal_code):
        return postal_code[:3]
    return postal_code[:2]


def extract_city(address: str | None, postal_code: str | None) -> str | None:
    if not address or not postal_code:
        return None
    match = re.search(rf"\b{re.escape(postal_code)}\s+([^,\n]+)", address)
    if not match:
        return None
    return clean_text(match.group(1).replace("France", "").strip(" ,"))


def normalize_sale(raw_sale: dict[str, object]) -> AuctionSale:
    source_url = clean_text(raw_sale.get("source_url"))
    if not source_url:
        raise ValueError("raw sale is missing source_url")

    source_text = _normalization_text(raw_sale)
    if re.search(
        r'vente.{0,40}\ben\s+[2-9][0-9]*\s+lots|'
        r'premier\s+lot\s+de\s+vente.*second\s+lot\s+de\s+vente|'
        r'\blot\s*(?:n[°o.]?\s*)?1\b.{0,240}\blot\s*(?:n[°o.]?\s*)?2\b',
        source_text,
        re.I | re.S,
    ):
        raw_sale = dict(raw_sale)
        raw_sale['quality_flags'] = [*(raw_sale.get('quality_flags') or []), 'multi_lot_sale']
    elif (
        clean_text(raw_sale.get('source_name')) == 'licitor'
        and 'multi_lot_sale' not in (raw_sale.get('quality_flags') or [])
        # Lots lus sur la fiche elle-même (« 1er lot de vente », « 2ème lot de vente »), pas le texte
        # libre : le texte de Licitor écrit « en deux lots », que l'expression ci-dessus ne reconnaît pas.
        and licitor_lot_count({'source_property_features': raw_sale.get('source_property_features')}) > 1
    ):
        raw_sale = dict(raw_sale)
        raw_sale['quality_flags'] = [*(raw_sale.get('quality_flags') or []), 'multi_lot_sale']
    # Annonce Licitor à plusieurs lots : les faits se lisent dans le seul texte du lot de l'URL (src.lot_scope).
    if is_lot_scoped(raw_sale):
        source_text = _normalization_text(_fact_view(raw_sale))
    title =clean_text(raw_sale.get("title"))
    detail_title = clean_text(_source_block_lookup(raw_sale, "titre_detail", "detail_titre", "asset_title"))
    if is_generic_listing_title(title) and detail_title:
        title = detail_title
    if is_generic_listing_title(title):
        title = _extract_asset_title_from_text(source_text) or title
    if title is None:
        title = clean_text(_source_block_lookup(raw_sale, "titre", "title"))
    property_type = normalize_sale_property_type(_fact_view(raw_sale))
    if detail_title and property_type in {"apartment", "house"} and normalize_property_type(title) == "land":
        title = detail_title
    description = clean_text(_field_or_source_block(raw_sale, "description", "description", "detail_description"))
    if description and re.fullmatch(r"\$[a-z0-9][a-z0-9_]*", description, re.I):
        description = None
    raw_sale, address = read_listing_address(raw_sale)
    explicit_postal_code = extract_postal_code(
        _field_or_source_block(raw_sale, "postal_code", "code_postal", "codePostal", "postal_code")
    )
    address_postal_code = extract_postal_code(address)
    source_name = strip_accents(clean_text(raw_sale.get("source_name")) or "").lower()
    postal_code = explicit_postal_code or address_postal_code
    if source_name == "petites_affiches" and address_postal_code:
        postal_code = address_postal_code
        if explicit_postal_code and explicit_postal_code != address_postal_code:
            raw_sale = dict(raw_sale)
            raw_sale["invalid_postal_evidence"] = {
                "value": explicit_postal_code,
                "reason": "address_postal_code_conflict",
                "address_value": address_postal_code,
            }
            flags = list(raw_sale.get("quality_flags") or [])
            add_quality_flag(flags, "postal_address_conflict")
            raw_sale["quality_flags"] = flags
    if postal_code is None and not _skip_contextless_postal_code_fallback(raw_sale, address):
        postal_code = extract_postal_code(_fact_view(raw_sale).get("raw_text"), source_text)
    if _postal_code_is_starting_price_without_location(raw_sale, address, postal_code):
        raw_sale = dict(raw_sale)
        raw_sale["invalid_postal_evidence"] = {
            "value": postal_code,
            "reason": "starting_price_token_without_location_context",
        }
        flags = list(raw_sale.get("quality_flags") or [])
        add_quality_flag(flags, "postal_code_unverified")
        raw_sale["quality_flags"] = flags
        postal_code = None
    city = clean_city_label(
        clean_text(_field_or_source_block(raw_sale, "city", "ville", "commune", "city"))
        or extract_city(address, postal_code)
    )
    raw_sale_date = _field_or_source_block(
        raw_sale,
        "sale_date",
        "sale_date",
        "date_vente",
        "vente_le",
        "detail_vente_le",
        "audience",
        "date_de_l_audience",
        "seance_date",
    )
    timezone = source_sale_timezone(raw_sale)
    if timezone != PARIS_TIMEZONE:
        # The PDF passes read their dates in the same timezone, without the place that gave it.
        raw_sale["sale_timezone"] = timezone
    sale_date = parse_french_datetime(raw_sale_date, local_timezone=timezone)
    sale_date_only = False
    if sale_date is not None:
        precision = clean_text(raw_sale.get("date_precision")) or clean_text(raw_sale.get("sale_date_precision"))
        sale_date_only = is_date_only(clean_text(raw_sale_date), precision)
        if sale_date_only and not precision:
            # Lets admission and the front end read the stored midnight as « day only ».
            raw_sale["date_precision"] = "day"
    # Une date écartée comme invraisemblable reste « à venir » face à un résultat annoncé.
    announced_sale_date = sale_date
    sale_date = reject_implausible_sale_date(raw_sale, sale_date)
    starting_price, price_conflict = resolve_starting_price(_fact_view(raw_sale))
    if price_conflict:
        raw_sale["price_conflict"] = True
        raw_sale["quality_flags"] = [*dict.fromkeys([*(raw_sale.get("quality_flags") or []), "price_conflict"])]
    raw_department = _field_or_source_block(raw_sale, "department", "departement", "department")
    explicit_department = normalize_department(raw_department)
    postal_department = extract_department(postal_code)
    if explicit_department and postal_department and explicit_department != postal_department:
        flags = list(raw_sale.get("quality_flags") or [])
        add_quality_flag(flags, "postal_department_conflict")
        raw_sale["quality_flags"] = flags
    department = postal_department or explicit_department or department_from_geocode_evidence(raw_sale)
    adjudication_price = extract_adjudication_price(_fact_view(raw_sale))
    status = normalize_status(
        _field_or_source_block(raw_sale, "status", "status", "statut"), sale_date, date_only=sale_date_only
    )
    if adjudication_price is not None:
        if announced_sale_date is not None and announced_sale_date > datetime.now(UTC):
            raw_sale = {**raw_sale, "unverified_adjudication_candidate": str(adjudication_price),
                        "quality_flags": list(raw_sale.get("quality_flags") or []) + ["sale_procedure_conflict"]}
            adjudication_price = None
            status = "quarantined"
        else:
            status = "adjudicated"
    rooms_count = parse_rooms_count(
        _field_or_source_block(
            raw_sale,
            "rooms_count",
            "nb_pieces",
            "nombre_pieces",
            "nombre_de_pieces",
            "critere_nombre_de_pieces",
        )
    )
    suppress_info_encheres_text_inference = _suppress_info_encheres_mixed_text_inference(
        raw_sale, property_type
    )
    if rooms_count is None and not (
        _suppress_avoventes_room_inference(raw_sale, property_type)
        or suppress_info_encheres_text_inference
    ):
        rooms_count = extract_rooms_count_from_text(
            title,
            description,
            _fact_view(raw_sale).get("raw_text"),
            source_text,
        )
    elif rooms_count is None and property_type == "mixed" and "multi_lot_sale" not in (raw_sale.get("quality_flags") or []):
        rooms_count = source_rooms_counter(_fact_view(raw_sale).get("raw_text"), source_text)  # compteur de la fiche seul
    bedrooms_count = parse_bedrooms_count(
        _field_or_source_block(
            raw_sale,
            "bedrooms_count",
            "nb_chambres",
            "nombre_chambres",
            "nombre_de_chambres",
            "critere_nombre_de_chambres",
        )
    ) or extract_bedrooms_count_from_text(
        title,
        description,
        _fact_view(raw_sale).get("raw_text"),
        source_text,
    )
    collected_surface = _field_or_source_block(raw_sale, "surface_m2", "surface_m2", "surface", "detail_surface")
    structured_surface_m2 = surface_confirmed_by_title(
        raw_sale.get("source_name"), title, source_text, parse_surface(collected_surface)
    )
    text_surface_m2 = _extract_built_surface_from_text(source_text) or extra_built_surface_from_text(
        source_text, raw_sale.get("source_name")
    )
    surface_m2 = (
        text_surface_m2
        if property_type == "mixed"
        and _has_explicit_total_surface_evidence(source_text)
        and text_surface_m2 is not None
        else structured_surface_m2 or text_surface_m2
    )
    habitable_surface_m2 = parse_surface(
        _field_or_source_block(
            raw_sale,
            "habitable_surface_m2",
            "surface_habitable",
            "habitable_surface_m2",
            "critere_surface_habitable",
        )
    )
    if habitable_surface_m2 is None and not suppress_info_encheres_text_inference:
        habitable_surface_m2 = _extract_habitable_surface_from_text(source_text)
    carrez_surface_m2 = parse_surface(
        _field_or_source_block(raw_sale, "carrez_surface_m2", "surface_carrez", "carrez_surface_m2")
    ) or _extract_carrez_surface_from_text(source_text)
    if carrez_basis := carrez_rejection_basis(carrez_surface_m2, habitable_surface_m2):
        # Une Carrez sous 20 % de la surface habitable est une partie du bien (cave, surface hors Carrez) ; une
        # Carrez au-dessus de l'habitable est impossible : la surface habitable fait foi, la valeur écartée
        # reste tracée.
        raw_sale["carrez_surface_reconciliation"] = {
            "status": "removed",
            "rejected_carrez_surface_m2": str(carrez_surface_m2),
            "resolved_carrez_surface_m2": None,
            "habitable_surface_m2": str(habitable_surface_m2),
            "basis": carrez_basis,
        }
        raw_sale["quality_flags"] = [
            *dict.fromkeys([*(raw_sale.get("quality_flags") or []), "surface_conflict_resolved"])
        ]
        if surface_m2 == carrez_surface_m2:
            surface_m2 = None
        carrez_surface_m2 = None
    land_surface_m2 = parse_surface(
        _field_or_source_block(
            raw_sale,
            "land_surface_m2",
            "surface_terrain",
            "land_surface_m2",
            "surface_parcelle",
            "contenance",
        )
    ) or _extract_land_surface_from_text(source_text)
    if _has_conflicting_land_unit_evidence(source_text, land_surface_m2):
        _record_land_unit_conflict(raw_sale, land_surface_m2, source_text)
        land_surface_m2 = None
    if _is_coproperty_scoped_land_surface(raw_sale, source_text):
        # A parcel area attached to a copropriété may be the syndicate's
        # cadastral land, not the footprint owned with the advertised lot.
        # Keep it in source_blocks for evidence/claims, but never expose it as
        # the sale's canonical terrain surface.
        if land_surface_m2 is not None:
            source_blocks = raw_sale.setdefault("source_blocks", {})
            if isinstance(source_blocks, dict):
                source_key = "surface_parcelle" if re.search(
                    r"\bsurface\s+parcelle\b", source_text, re.I
                ) else "surface_terrain"
                source_blocks.setdefault(source_key, str(land_surface_m2))
                source_blocks.setdefault("operator_land_surface_scope", "copropriété")
        raw_sale.pop("land_surface_m2", None)
        land_surface_m2 = None
        quality_flags = list(raw_sale.get("quality_flags") or []) if isinstance(raw_sale.get("quality_flags"), list) else []
        add_quality_flag(quality_flags, "parcel_surface_scope_unverified")
        raw_sale["quality_flags"] = quality_flags
    surface_scope = clean_text(raw_sale.get("surface_scope"))

    # A mixed listing can expose one measurement per lot. Keeping the first
    # generic number as the listing's surface silently assigns a lot to the
    # whole sale. Retain the distinct Carrez, habitable, and land fields, but
    # leave the generic/application surface unresolved until an explicit total
    # is present.
    ambiguous_mixed_lot_surface = _is_ambiguous_mixed_lot_surface(property_type, source_text)
    if ambiguous_mixed_lot_surface:
        surface_m2 = None
        quality_flags = list(raw_sale.get("quality_flags") or []) if isinstance(raw_sale.get("quality_flags"), list) else []
        add_quality_flag(quality_flags, "ambiguous_surface")
        raw_sale["quality_flags"] = quality_flags
        surface_scope = "unknown"
    bathrooms_count = parse_rooms_count(
        _field_or_source_block(
            raw_sale,
            "bathrooms_count",
            "nb_salles_de_bain",
            "nombre_salles_de_bain",
            "critere_nombre_de_salles_de_bain",
        )
    ) or _extract_bathrooms_count_from_text(source_text)
    parking_count = parse_parking_count(
        _field_or_source_block(
            raw_sale,
            "parking_count",
            "nb_stationnements",
            "nombre_de_parkings",
            "critere_nombre_de_parkings",
        )
    )
    if parking_count is None:
        parking_count = _extract_parking_count_from_text(source_text)
    declared_occupancy = _field_or_source_block(
        raw_sale, "occupancy_status", "occupation", "critere_occupation_du_bien", "situation_locative", "situationLocative"
    )
    occupancy_status = normalize_occupancy_status(declared_occupancy)
    occupancy_text = None if _suppress_avoventes_occupancy_inference(raw_sale) else occupancy_from_text(page_text(source_text))
    if occupancy_text is not None:  # a page that contradicts its own label is not a certain status (03/11/2026)
        occupancy_status = reconcile_occupancy(occupancy_status, occupancy_text)
    if vacancy_lacks_evidence(raw_sale, occupancy_status, occupancy_text):
        occupancy_status = None
    source_energy_diagnostics = _source_energy_diagnostics(raw_sale)
    if source_energy_diagnostics:
        raw_sale["source_energy_diagnostics"] = source_energy_diagnostics
    risk_notes = _merge_risk_notes(
        clean_text(raw_sale.get("risk_notes")),
        _energy_diagnostic_risk_note(source_energy_diagnostics),
    )
    surface_source = None if ambiguous_mixed_lot_surface else clean_text(raw_sale.get("surface_source"))
    surface_evidence_value = (
        None
        if ambiguous_mixed_lot_surface
        else _preferred_surface_evidence_value(
            property_type,
            surface_m2=surface_m2,
            habitable_surface_m2=habitable_surface_m2,
            carrez_surface_m2=carrez_surface_m2,
            land_surface_m2=land_surface_m2,
        )
    )
    surface_evidence = None if ambiguous_mixed_lot_surface else clean_text(raw_sale.get("surface_evidence"))
    if surface_evidence is not None and surface_evidence_value is not None:
        if not _surface_evidence_matches_value(surface_evidence, surface_evidence_value):
            surface_evidence = None
    if surface_evidence is None:
        surface_evidence = _surface_evidence_for_value(source_text, surface_evidence_value)
    if surface_source is None and surface_evidence is not None:
        surface_source = "source_text"
    app_surface_m2 = parse_surface(raw_sale.get("app_surface_m2"))
    app_surface_kind = clean_text(raw_sale.get("app_surface_kind"))
    if ambiguous_mixed_lot_surface:
        app_surface_m2 = None
        app_surface_kind = None
    elif (
        property_type == "mixed"
        and _has_explicit_total_surface_evidence(source_text)
        and text_surface_m2 is not None
    ):
        app_surface_m2 = text_surface_m2
        app_surface_kind = "built"
        surface_scope = "total"
    if app_surface_kind == "land" and property_type in {"apartment", "house"}:
        # A corrected dwelling classification invalidates an earlier parcel-based
        # application surface. Preserve land_surface_m2 as a separate source fact.
        app_surface_m2 = None
        app_surface_kind = None
        if surface_scope == "land":
            surface_scope = None
    if app_surface_m2 is None:
        app_surface_m2, app_surface_kind, surface_scope = _derive_initial_app_surface(
            property_type=property_type,
            surface_m2=surface_m2,
            habitable_surface_m2=habitable_surface_m2,
            carrez_surface_m2=carrez_surface_m2,
            land_surface_m2=land_surface_m2,
            surface_scope=surface_scope,
        )
    documents = normalize_documents(raw_sale.get("documents"), source_url=source_url)
    raw_sale["documents"] = documents
    # Note: an impossible rooms < bedrooms pair is resolved downstream by
    # normalize_asset_features() (clears rooms_count to NULL and flags a
    # room_count_conflict), so we deliberately do not coerce it here.

    return AuctionSale(
        source_name=clean_text(raw_sale.get("source_name")) or "avoventes",
        source_url=source_url,
        primary_source=clean_text(raw_sale.get("source_name")) or "avoventes",
        source_urls=normalize_source_urls(raw_sale.get("source_urls"), source_url),
        dedupe_confidence=clean_text(raw_sale.get("dedupe_confidence")),
        external_id=clean_text(raw_sale.get("external_id")),
        tribunal=_published_tribunal(raw_sale),
        tribunal_code=clean_text(raw_sale.get("tribunal_code")),
        department=department,
        city=city,
        address=address,
        postal_code=postal_code,
        property_type=property_type,
        title=title,
        description=description,
        surface_m2=surface_m2,
        habitable_surface_m2=habitable_surface_m2,
        land_surface_m2=land_surface_m2,
        carrez_surface_m2=carrez_surface_m2,
        app_surface_m2=app_surface_m2,
        app_surface_kind=app_surface_kind,
        surface_scope=surface_scope,
        surface_source=surface_source,
        surface_confidence=(
            None if ambiguous_mixed_lot_surface else parse_confidence(raw_sale.get("surface_confidence"))
        ),
        surface_evidence=surface_evidence,
        rooms_count=rooms_count,
        bedrooms_count=bedrooms_count,
        bathrooms_count=bathrooms_count,
        parking_count=parking_count,
        has_garden=_property_feature_bool(raw_sale.get("has_garden"), source_text, "garden"),
        has_terrace=_property_feature_bool(raw_sale.get("has_terrace"), source_text, "terrace"),
        has_garage=_feature_bool(raw_sale.get("has_garage"), source_text, r"\bgarage\b"),
        has_pool=_property_feature_bool(raw_sale.get("has_pool"), source_text, "pool"),
        has_air_conditioning=_feature_bool(
            raw_sale.get("has_air_conditioning"), source_text, r"\bclimatisation\b", r"\bair\s+condition"
        ),
        has_double_glazing=_feature_bool(
            raw_sale.get("has_double_glazing"), source_text, r"\bdouble\s+vitrage\b"
        ),
        starting_price_eur=starting_price,
        sale_date=sale_date,
        visit_dates=_normalize_visit_dates(
            _field_or_source_block(
                raw_sale,
                "visit_dates",
                "visites",
                "date_de_visite",
                "detail_date_de_visite",
                "visite",
                "visite_libre",
            )
        ),
        lawyer_name=normalize_lawyer_name(
            _field_or_source_block(raw_sale, "lawyer_name", "avocat", "notary_name", "notaire", "contact_nom")
        ),
        lawyer_contact=normalize_lawyer_contact(
            _field_or_source_block(
                raw_sale,
                "lawyer_contact",
                "contact_avocat",
                "lawyer_contact",
                "contact",
                "telephone",
                "tel",
                "email",
                "mail",
            )
        ),
        status=status,
        adjudication_price_eur=adjudication_price,
        documents=documents,
        latitude=parse_decimal(raw_sale.get("latitude")),
        longitude=parse_decimal(raw_sale.get("longitude")),
        occupancy_status=occupancy_status,
        risk_notes=risk_notes,
        investment_score=parse_decimal(raw_sale.get("investment_score")),
        investment_summary=clean_text(raw_sale.get("investment_summary")),
        score_version=clean_text(raw_sale.get("score_version")),
        score_confidence=parse_confidence(raw_sale.get("score_confidence")),
        score_factors=raw_sale.get("score_factors") if isinstance(raw_sale.get("score_factors"), list) else [],
        quality_flags=raw_sale.get("quality_flags") if isinstance(raw_sale.get("quality_flags"), list) else [],
        raw_text=clean_text(raw_sale.get("raw_text")),
        # Les adresses décodées à usage interne ne font jamais partie du contenu publié : hors de raw_payload.
        raw_payload=(
            {key: value for key, value in raw_sale.items() if key != INTERNAL_CONTACTS_KEY}
            if INTERNAL_CONTACTS_KEY in raw_sale
            else raw_sale
        ),
        observations=raw_sale.get("observations") if isinstance(raw_sale.get("observations"), list) else [],
        internal_contacts=normalize_internal_contacts(raw_sale.get(INTERNAL_CONTACTS_KEY), source_url),
        internal_contact_readings=internal_contact_readings(raw_sale, source_url),
    )



def normalize_internal_contacts(value: object | None, source_url: str) -> list[dict[str, str]]:
    """Adresses internes d'une vente brute : e-mail en minuscules, nom, rôle et page du relevé, sans doublon."""
    contacts: list[dict[str, str]] = []
    if not isinstance(value, list):
        return contacts
    for item in value:
        if not isinstance(item, dict):
            continue
        email = clean_text(item.get("email"))
        if not email or "@" not in email or any(email.lower() == known["email"] for known in contacts):
            continue
        contacts.append(
            {
                "email": email.lower(),
                "name": clean_text(item.get("name")) or "",
                "role": clean_text(item.get("role")) or "lawyer",
                "source_name": clean_text(item.get("source_name")) or "",
                "source_url": clean_text(item.get("source_url")) or source_url,
            }
        )
    return contacts


def normalize_documents(value: object | None, *, source_url: str | None = None) -> list[dict[str, str]]:
    if not isinstance(value, list):
        return []

    normalized: dict[str, dict[str, str]] = {}
    for item in value:
        if not isinstance(item, dict):
            continue
        url = clean_text(item.get("url"))
        if not url or _is_non_document_url(url, source_url=source_url):
            continue
        document = {
            key: cleaned
            for key, field_value in item.items()
            if isinstance(key, str) and (cleaned := clean_text(field_value)) is not None
        }
        document["url"] = url
        normalized[url] = document
    return list(normalized.values())


def _is_non_document_url(url: str, *, source_url: str | None) -> bool:
    parsed = urlparse(url)
    host = parsed.netloc.lower()
    path = parsed.path.rstrip("/")
    if parsed.scheme not in {"http", "https"} or not host:
        return True
    if host in {"itunes.apple.com", "apps.apple.com", "play.google.com"}:
        return True
    if host == "app-pro.la-loupe.immo" and path.startswith("/ext-partenaire/licitor/"):
        return True

    return not path and not parsed.query and not parsed.fragment


def normalize_source_urls(value: object | None, source_url: str) -> list[str]:
    urls: list[str] = []
    if isinstance(value, list):
        urls.extend(cleaned for item in value if (cleaned := clean_text(item)))
    elif isinstance(value, dict):
        urls.extend(cleaned for item in value.values() if (cleaned := clean_text(item)))
    elif value:
        cleaned = clean_text(value)
        if cleaned:
            urls.append(cleaned)
    if source_url:
        urls = [source_url, *[url for url in urls if url != source_url]]
    seen: set[str] = set()
    unique: list[str] = []
    for url in urls:
        if url in seen:
            continue
        seen.add(url)
        unique.append(url)
    return unique


def _derive_initial_app_surface(
    *,
    property_type: str,
    surface_m2: Decimal | None,
    habitable_surface_m2: Decimal | None,
    carrez_surface_m2: Decimal | None,
    land_surface_m2: Decimal | None,
    surface_scope: str | None,
) -> tuple[Decimal | None, str | None, str | None]:
    if surface_scope in {"partial", "room_or_annex", "unknown"}:
        return None, None, surface_scope
    if property_type == "apartment":
        value = carrez_surface_m2 or habitable_surface_m2 or surface_m2
        if value is not None and value < MIN_DWELLING_SURFACE_M2:
            # Moins de 9 m² : une cave, un parking ou une annexe, pas la surface du logement.
            return None, None, surface_scope
        kind = "carrez" if carrez_surface_m2 is not None else "habitable" if habitable_surface_m2 is not None else "built" if value is not None else None
        return value, kind, "total" if value is not None else surface_scope
    if property_type == "house":
        value = habitable_surface_m2 or surface_m2
        if value is not None and value < MIN_DWELLING_SURFACE_M2:
            return None, None, surface_scope
        kind = "habitable" if habitable_surface_m2 is not None else "built" if value is not None else None
        return value, kind, "total" if value is not None else surface_scope
    if property_type == "building":
        value = surface_m2 or habitable_surface_m2 or carrez_surface_m2
        return value, "built" if value is not None else None, "total" if value is not None else surface_scope
    if property_type == "land":
        value = land_surface_m2
        return value, "land" if value is not None else None, "land" if value is not None else surface_scope
    if property_type in {"commercial", "mixed"}:
        value = surface_m2 or habitable_surface_m2 or carrez_surface_m2 or land_surface_m2
        if value is None:
            return None, None, surface_scope
        only_land = (
            surface_m2 is None
            and habitable_surface_m2 is None
            and carrez_surface_m2 is None
            and land_surface_m2 is not None
        )
        return value, "land" if only_land else "built", "land" if only_land else "total"
    return None, None, surface_scope


def _suppress_avoventes_room_inference(raw_sale: dict[str, object], property_type: str) -> bool:
    """Keep ambiguous Avoventes lot counts null instead of guessing from prose.

    Avoventes detail pages often describe several lots, a commercial local, or
    a mixed property while the page chrome still contains a generic ``pièces``
    counter. Only suppress text fallback for that source and those explicit
    ambiguous classifications; a source-provided numeric field remains valid.
    """

    source_name = clean_text(raw_sale.get("source_name"))
    source_url = clean_text(raw_sale.get("source_url")) or ""
    is_avoventes = source_name == "avoventes" or urlparse(source_url).netloc.lower() in {
        "avoventes.fr",
        "www.avoventes.fr",
    }
    if not is_avoventes:
        return False
    if property_type in {"commercial", "mixed", "land"}:
        return True
    quality_flags = raw_sale.get("quality_flags")
    return isinstance(quality_flags, list) and "multi_lot_sale" in quality_flags


def _suppress_avoventes_occupancy_inference(raw_sale: dict[str, object]) -> bool:
    """Do not collapse component-level occupancy into a sale-level status."""

    source_name = clean_text(raw_sale.get("source_name"))
    source_url = clean_text(raw_sale.get("source_url")) or ""
    is_avoventes = source_name == "avoventes" or urlparse(source_url).netloc.lower() in {
        "avoventes.fr",
        "www.avoventes.fr",
    }
    if not is_avoventes:
        return False
    quality_flags = raw_sale.get("quality_flags")
    return isinstance(quality_flags, list) and "ambiguous_occupancy" in quality_flags


def _suppress_info_encheres_mixed_text_inference(
    raw_sale: dict[str, object], property_type: str
) -> bool:
    """Do not assign a lot's area or room count to a compound Info Enchères sale."""

    source_name = clean_text(raw_sale.get("source_name"))
    source_url = clean_text(raw_sale.get("source_url")) or ""
    is_info_encheres = source_name == "info_encheres" or urlparse(source_url).netloc.lower() in {
        "info-encheres.com",
        "www.info-encheres.com",
    }
    if not is_info_encheres:
        return False
    quality_flags = raw_sale.get("quality_flags")
    return property_type == "mixed" or (
        isinstance(quality_flags, list) and "multi_lot_sale" in quality_flags
    )


def read_listing_address(raw_sale: dict[str, object]) -> tuple[dict[str, object], str | None]:
    """L'adresse de la vente telle que la fiche la donne, et la fiche avec la trace d'une adresse écartée."""
    address = normalize_listing_address(
        _field_or_source_block(raw_sale, "address", "adresse", "detail_adresse", "address", "localisation")
    )
    raw_sale, address = reject_monetary_address(raw_sale, address)
    return raw_sale, recover_listing_address(raw_sale, address)


def _field_or_source_block(raw_sale: dict[str, object], field: str, *source_block_keys: str) -> object | None:
    value = raw_sale.get(field)
    if _has_value(value):
        return value
    return _source_block_lookup(raw_sale, *source_block_keys)


def _source_block_lookup(raw_sale: dict[str, object], *keys: str) -> object | None:
    targets = {_normalize_source_key(key) for key in keys if key}
    if not targets:
        return None
    blocks = raw_sale.get("source_blocks")
    if not isinstance(blocks, dict):
        return None
    for key, value in _walk_source_blocks(blocks):
        if _normalize_source_key(key) in targets and _has_value(value):
            return value
    return None


def _source_blocks_text(raw_sale: dict[str, object]) -> str | None:
    blocks = raw_sale.get("source_blocks")
    if not isinstance(blocks, dict):
        return None
    values = [
        text
        for _, value in _walk_source_blocks(blocks)
        if not isinstance(value, (dict, list)) and (text := clean_text(value))
    ]
    return "\n".join(values) or None


def _is_coproperty_scoped_land_surface(raw_sale: dict[str, object], text: str) -> bool:
    marker = clean_text(raw_sale.get("operator_land_surface_scope")) or clean_text(
        _source_block_lookup(raw_sale, "operator_land_surface_scope")
    )
    if marker and re.search(r"copropri[ée]t[ée]", marker, re.I):
        return True
    normalized = strip_accents(text).lower()
    if not re.search(r"\bcopropriet[ée]\b", normalized):
        return False
    return bool(
        re.search(
            r"\bsurface\s+(?:du\s+)?(?:terrain|parcelle)\b|\bparcelle\b.{0,80}\bm(?:2|²)\b",
            normalized,
            re.I | re.S,
        )
    )


def _has_conflicting_land_unit_evidence(text: str, value: Decimal | None) -> bool:
    """Detect a structured m² value that disagrees with cadastral units."""
    if value is None or not text:
        return False
    candidates = _land_unit_candidates(text)
    parcels = read_parcel_land_surface(text)
    return bool(candidates and value not in candidates and (parcels is None or parcels.value != value))


def _land_unit_candidates(text: str) -> set[Decimal]:
    candidates: set[Decimal] = set()
    for match in re.finditer(
        r"\b(?:(?P<ha>\d+)\s*ha\s*)?(?P<a>\d+)\s*a\s*(?P<ca>\d+)\s*ca\b",
        text,
        re.I,
    ):
        candidates.add(
            Decimal(match.group("ha") or 0) * Decimal("10000")
            + Decimal(match.group("a")) * Decimal("100")
            + Decimal(match.group("ca"))
        )
    for match in re.finditer(
        r"\b(?P<a>\d+)\s*ares?\s*(?:et\s*)?(?P<ca>\d+)\s*centiares?\b",
        text,
        re.I,
    ):
        candidates.add(Decimal(match.group("a")) * Decimal("100") + Decimal(match.group("ca")))
    for match in re.finditer(r"\b(?P<ares>\d+(?:[,.]\d+)?)\s*ares?\b(?!\s*(?:et\s*)?\d+\s*centiares?)", text, re.I):
        candidates.add(Decimal(match.group("ares").replace(",", ".")) * Decimal("100"))
    return candidates


def _record_land_unit_conflict(raw_sale: dict[str, object], value: Decimal | None, text: str) -> None:
    candidates = _land_unit_candidates(text)
    raw_sale["land_surface_conflict"] = {
        "structured_surface_m2": str(value) if value is not None else None,
        "cadastral_surfaces_m2": [str(candidate) for candidate in sorted(candidates)],
        "reason": "mixed_land_units",
    }
    source_blocks = raw_sale.setdefault("source_blocks", {})
    if isinstance(source_blocks, dict):
        source_blocks.setdefault("land_surface_conflict", raw_sale["land_surface_conflict"])
    quality_flags = raw_sale.get("quality_flags")
    flags = list(quality_flags) if isinstance(quality_flags, list) else []
    add_quality_flag(flags, "land_surface_unit_conflict")
    raw_sale["quality_flags"] = flags


def _source_energy_diagnostics(raw_sale: dict[str, object]) -> dict[str, object] | None:
    existing = raw_sale.get("source_energy_diagnostics")
    if isinstance(existing, dict) and any(
        clean_text(existing.get(key)) for key in ("dpe_class", "ges_class", "diagnostic_date")
    ):
        return existing
    dpe_class = _normalize_energy_class(
        _field_or_source_block(
            raw_sale,
            "dpe_class",
            "dpe",
            "dpe_classe",
            "diagnostic_dpe",
            "critere_consommation_energetique",
            "consommation_energetique",
        )
    )
    ges_class = _normalize_energy_class(
        _field_or_source_block(
            raw_sale,
            "ges_class",
            "ges",
            "ges_classe",
            "diagnostic_ges",
            "critere_emissions_de_gaz",
            "emissions_de_gaz",
        )
    )
    diagnostic_date = clean_text(
        _field_or_source_block(
            raw_sale,
            "diagnostic_date",
            "diagnostic_date",
            "dpe_date",
            "date_diagnostic",
            "critere_diagnostic_date",
        )
    )
    if not any((dpe_class, ges_class, diagnostic_date)):
        return None
    evidence = ", ".join(
        part
        for part in (
            f"DPE {dpe_class}" if dpe_class else None,
            f"GES {ges_class}" if ges_class else None,
            f"diagnostic du {diagnostic_date}" if diagnostic_date else None,
        )
        if part
    )
    return {
        "source": "source_blocks",
        "dpe_class": dpe_class,
        "ges_class": ges_class,
        "diagnostic_date": diagnostic_date,
        "evidence": evidence,
    }


def _normalize_energy_class(value: object) -> str | None:
    text = clean_text(value)
    if not text:
        return None
    match = re.search(r"\b(?:classe\s*)?([A-G])\b", strip_accents(text).upper())
    return match.group(1) if match else None


def _energy_diagnostic_risk_note(diagnostics: dict[str, object] | None) -> str | None:
    if not diagnostics:
        return None
    dpe_class = clean_text(diagnostics.get("dpe_class"))
    if dpe_class in {"F", "G"}:
        return f"DPE {dpe_class}"
    return None


def _merge_risk_notes(*values: str | None) -> str | None:
    seen: set[str] = set()
    notes: list[str] = []
    for value in values:
        for item in (clean_text(part) for part in re.split(r"\s*[|,]\s*", str(value or ""))):
            if item and item not in seen:
                seen.add(item)
                notes.append(item)
    return " | ".join(notes) if notes else None


def _normalization_text(raw_sale: dict[str, object]) -> str:
    return "\n".join(
        part
        for part in (
            clean_text(raw_sale.get("title")),
            clean_text(raw_sale.get("description")),
            clean_text(raw_sale.get("raw_text")),
            _source_blocks_text(raw_sale),
        )
        if part
    )


def _walk_source_blocks(value: object, prefix: str = "") -> list[tuple[str, object]]:
    rows: list[tuple[str, object]] = []
    if isinstance(value, dict):
        for key, nested in value.items():
            key_text = str(key)
            if key_text in {"listing_completeness", "caracteristiques_bien"}:  # projections, pas du texte source
                continue
            nested_key = f"{prefix}_{key_text}" if prefix else key_text
            rows.append((nested_key, nested))
            rows.extend(_walk_source_blocks(nested, nested_key))
    elif isinstance(value, list):
        for index, nested in enumerate(value):
            nested_key = f"{prefix}_{index}" if prefix else str(index)
            rows.extend(_walk_source_blocks(nested, nested_key))
    return rows


def _normalize_source_key(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "_", strip_accents(value).lower()).strip("_")


def _has_value(value: object | None) -> bool:
    if value is None:
        return False
    if isinstance(value, str):
        return bool(clean_text(value))
    if isinstance(value, (list, dict, tuple, set)):
        return bool(value)
    return True


def is_generic_listing_title(value: str | None) -> bool:
    text = strip_accents(clean_text(value) or "").lower()
    return text in {"", "autre", "autres", "bien", "vente aux encheres"}


def _skip_contextless_postal_code_fallback(raw_sale: dict[str, object], address: str | None) -> bool:
    source_name = strip_accents(clean_text(raw_sale.get("source_name")) or "").lower()
    several_communes = source_name == "encheres_immobilieres" and not _field_or_source_block(raw_sale, "city", "ville")
    always = several_communes or source_name in {"cessions_etat", "encheres_publiques", "petites_affiches"}
    return always or bool(address and source_name in {"licitor", "avoventes"})  # avoventes : « dossier-PVD 19683 DPE.pdf »


def _postal_code_is_starting_price_without_location(
    raw_sale: dict[str, object], address: str | None, postal_code: str | None
) -> bool:
    """Reject a Petites Affiches price token misread as a property postal code.

    The card extractor historically scanned the whole card, whose first
    numeric token is often ``Mise à Prix : 50 000 €``.  A code equal to that
    price is only rejected when the address itself carries no postal code;
    explicit address evidence remains authoritative even when the amounts
    happen to be equal.
    """
    source_name = strip_accents(clean_text(raw_sale.get("source_name")) or "").lower()
    if source_name != "petites_affiches" or not postal_code or extract_postal_code(address):
        return False
    starting_price = extract_starting_price(raw_sale)
    if starting_price is None:
        return False
    try:
        return starting_price == Decimal(postal_code)
    except (InvalidOperation, ValueError):
        return False


def _extract_asset_title_from_text(text: str) -> str | None:
    for pattern in (
        r"\bVente\s+aux\s+ench[èe]res\s+(?:Autres?|Other)\s+(.+?)(?:\b\d{5}\b|Mise\s+[àa]\s+prix|Date\s+de\s+la\s+vente)",
        r"\bAvoventes\.fr\s+(.+?)\s+-\s+[0-9][0-9\s.,]*\s*(?:€|euros?)",
    ):
        for match in re.finditer(pattern, text, re.I | re.S):
            title = clean_text(match.group(1).strip(" -"))
            if _looks_like_asset_title(title):
                return title
    return None


def _looks_like_asset_title(value: str | None) -> bool:
    title = clean_text(value)
    if not title or is_generic_listing_title(title):
        return False
    lowered = strip_accents(title).lower()
    if re.match(r"^(?:mise\s+a\s+prix|date\s+de\s+la\s+vente|frais|adjudication|surenchere)\b", lowered):
        return False
    if re.search(r"\b(?:mise\s+a\s+prix|frais\s+prealables?|adjudication|surenchere)\b", lowered):
        return False
    if re.search(
        r"\b(?:appartement|maison|immeuble|terrain|parcelles?|b[âa]timent|local|commerce|garage|agricole)\b",
        title,
        re.I,
    ):
        return True
    return False


def _normalize_visit_dates(value: object | None) -> list[str]:
    if isinstance(value, list):
        return [text for item in value if (text := normalize_visit_text(item))]
    text = normalize_visit_text(value)
    return [text] if text else []


def _extract_habitable_surface_from_text(*values: object) -> Decimal | None:
    text = _joined_text(*values)
    patterns = (
        rf"\b(?:surface|superficie)\s+habitable\s*:?\s*(?:de\s+)?{SURFACE_VALUE_PATTERN}\s*m(?:2|²)\b",
        rf"\b{SURFACE_VALUE_PATTERN}\s*m(?:2|²)\s+habitables?\b",
    )
    return _extract_contextual_surface(text, patterns, exclude_secondary=False)


_OUTSIDE_CARREZ_RE = re.compile(r"\bhors\s+(?:de\s+|la\s+)?(?:loi\s+)?carrez\b", re.I)
# Une « Carrez » sous ce rapport de la surface habitable est une partie du bien (cave, véranda,
# surface hors Carrez) prise pour sa surface légale, jamais la surface du bien.
CARREZ_TO_HABITABLE_MIN_RATIO = Decimal("0.2")
MIN_DWELLING_SURFACE_M2 = Decimal("9")


def is_outside_carrez_context(text: str, start: int, end: int) -> bool:
    """Vrai quand la valeur lue est annoncée « hors Carrez » : elle n'entre pas dans la mesure légale."""
    return bool(_OUTSIDE_CARREZ_RE.search(text[max(0, start - 14) : end]))


CARREZ_TO_HABITABLE_MAX_RATIO = Decimal("1.02")
CARREZ_BELOW_BASIS = "carrez_below_20_percent_of_habitable_surface"
CARREZ_ABOVE_BASIS = "carrez_above_habitable_surface"


def carrez_rejection_basis(carrez_surface_m2: Decimal | None, habitable_surface_m2: Decimal | None) -> str | None:
    """Pourquoi une Carrez est écartée face à la surface habitable, ou ``None`` si elle est vraisemblable.

    Une Carrez sous 20 % de l'habitable est une partie du bien ; une Carrez au-dessus de l'habitable (plus 2 %
    de tolérance de mesure) est impossible : la Carrez exclut des surfaces que l'habitable compte.
    """
    if carrez_surface_m2 is None or habitable_surface_m2 is None or habitable_surface_m2 <= 0:
        return None
    if carrez_surface_m2 < habitable_surface_m2 * CARREZ_TO_HABITABLE_MIN_RATIO:
        return CARREZ_BELOW_BASIS
    if carrez_surface_m2 > habitable_surface_m2 * CARREZ_TO_HABITABLE_MAX_RATIO:
        return CARREZ_ABOVE_BASIS
    return None


def _extract_carrez_surface_from_text(*values: object) -> Decimal | None:
    text = _joined_text(*values)
    patterns = (
        rf"\b{SURFACE_VALUE_PATTERN}\s*m(?:2|²)\s+(?:loi\s+)?carrez\b",
        rf"\b(?:surface\s+)?(?:loi\s+)?carrez\s*(?:totale\s*)?:?\s*(?:de\s+)?{SURFACE_VALUE_PATTERN}\s*m(?:2|²)\b",
        rf"\b(?:superficie|surface)\s+(?:privative|totale|habitable)?\s*"
        rf"\([^)]*loi\s+carrez[^)]*\)\s*:?\s*{SURFACE_VALUE_PATTERN}\s*m(?:2|²)\b",
    )
    return _extract_contextual_surface(
        text, patterns, exclude_secondary=False, skip_match=is_outside_carrez_context
    )


def _extract_land_surface_from_text(*values: object) -> Decimal | None:
    text = _joined_text(*values)
    # Total écrit, liste complète additionnée, sinon rien (jamais la première parcelle) : src/land_parcels.py.
    if (parcels := read_parcel_land_surface(text)) is not None:
        return parcels.value
    patterns = (
        rf"\b(?:terrain|parcelle|jardin)\s+(?:de\s+|d['’]une\s+surface\s+de\s+)?{SURFACE_VALUE_PATTERN}\s*m(?:2|²)\b",
        rf"\bcadastr[ée]e?.{{0,120}}?\bpour\s+un\s+total\s+de\s+{SURFACE_VALUE_PATTERN}\s*m(?:2|²)\b",
    )
    return _extract_contextual_surface(text, patterns, exclude_secondary=False)


def _extract_built_surface_from_text(*values: object) -> Decimal | None:
    text = _joined_text(*values)
    total_surface = _extract_contextual_surface(
        text,
        (
            rf"\bsurface\s+totale(?:\s+(?:b[âa]tie|au\s+sol))?\s*:?\s*(?:de\s+)?"
            rf"{SURFACE_VALUE_PATTERN}\s*m(?:2|²)\b",
        ),
    )
    if total_surface is not None:
        return total_surface
    patterns = (
        rf"\b(?:surface|superficie)\s+(?:des\s+)?lots?\b[^:\n]{{0,80}}:\s*{SURFACE_VALUE_PATTERN}\s*m(?:2|²)\b",
        rf"\b{SURFACE_VALUE_PATTERN}\s*m(?:2|²)\s+superficie\b",
        (
            r"\b(?:un|une|l['’]|le|la)?\s*"
            r"(?:appartement|maison|immeuble|bâtiment|batiment|local|commerce|villa|studio|bien\s+immobilier|ensemble\s+immobilier)\b"
            r".{0,140}?\b(?:de|d['’]une\s+surface\s+de|d['’]une\s+superficie(?:\s+au\s+sol)?\s+de)\s+"
            rf"{SURFACE_VALUE_PATTERN}\s*m(?:2|²)\b"
        ),
        rf"\b{SURFACE_VALUE_PATTERN}\s*m(?:2|²)\s+(?:de\s+)?(?:surface\s+)?(?:bâtie|batie)\b",
    )
    built = _extract_contextual_surface(text, patterns, skip_match=built_value_names_other_object)
    if built is not None:
        return built
    habitable = _extract_habitable_surface_from_text(text)
    if habitable is not None:
        return habitable
    return _extract_carrez_surface_from_text(text)


def _extract_contextual_surface(
    text: str,
    patterns: tuple[str, ...],
    *,
    exclude_secondary: bool = True,
    skip_match: Callable[[str, int, int], bool] | None = None,
) -> Decimal | None:
    if not text:
        return None
    for pattern in patterns:
        for match in re.finditer(pattern, text, re.I | re.S):
            if skip_match is not None and skip_match(text, match.start(), match.end()):
                continue
            if exclude_secondary and _is_secondary_surface_context(text, match.start(), match.end()):
                continue
            return parse_surface(match.group(1))
    return None


def _is_secondary_surface_context(text: str, start: int, end: int) -> bool:
    matched_text = text[start:end]
    context = text[max(0, start - 80) : min(len(text), end + 40)]
    if re.search(r"\b(?:surface|superficie)\s+(?:des\s+)?lots?\b", context, re.I):
        return False
    if re.search(r"\bsurface\s+totale\b", context, re.I) and re.search(
        r"\b(?:b[âa]timent|stabulation|hangar|salle\s+de\s+traite|stockage)\b",
        context,
        re.I,
    ):
        return False
    if re.search(
        r"\b(?:cadastr\w*|section\s+[A-Z]{1,4}\b|contenance)\b",
        matched_text,
        re.I,
    ) and not re.search(
        rf"\b(?:appartement|maison|villa|immeuble|b[âa]timent|local|hangar)\s+de\s+{SURFACE_VALUE_PATTERN}\s*m(?:2|²)",
        matched_text,
        re.I | re.S,
    ):
        return True
    if re.search(
        rf"\b(?:appartement|maison|villa|immeuble|b[âa]timent|local|hangar)\b.{{0,60}}?"
        rf"\b(?:de|d['’]une\s+surface\s+de|d['’]une\s+superficie\s+de)\s+{SURFACE_VALUE_PATTERN}\s*m(?:2|²)",
        context,
        re.I | re.S,
    ):
        return False
    if re.search(r"\b(?:terrain|parcelle|cadastr\w*|jardin|terrasse|balcon)\b", context, re.I):
        return True
    if re.search(r"\b(?:sous-sol|cave|cellier|garage|d[ée]pendance|annexe|r[ée]serve)\b", context, re.I):
        return not re.search(r"\b(?:surface|superficie)\s+habitable\b", context, re.I)
    return False


def _extract_bathrooms_count_from_text(*values: object) -> int | None:
    text = _joined_text(*values)
    patterns = (
        r"\b([1-9][0-9]?|une?|deux|trois|quatre|cinq)\s+salles?\s+d(?:e\s+bains?|['’]eau)\b",
        r"\bsalles?\s+d(?:e\s+bains?|['’]eau)\s*:?\s*([1-9][0-9]?|une?|deux|trois|quatre|cinq)\b",
    )
    for pattern in patterns:
        match = re.search(pattern, text, re.I)
        if match:
            return _parse_count_token(match.group(1))
    if re.search(r"\bsalle\s+d(?:e\s+bains?|['’]eau)\b|\bsdb\b", text, re.I):
        return 1
    return None


def _extract_parking_count_from_text(*values: object) -> int | None:
    text = _joined_text(*values)
    patterns = (
        r"\b([1-9][0-9]?|deux|trois|quatre|cinq)\s+(?:places?\s+de\s+)?(?:parking|stationnement)\b",
        r"\b(une?|deux|trois|quatre|cinq)\s+places?\s+de\s+(?:parking|stationnement)\b",
        r"\b(?:parking|stationnement)\s*:?\s*([1-9][0-9]?|une?|deux|trois|quatre|cinq)\b",
    )
    for pattern in patterns:
        match = re.search(pattern, text, re.I)
        if match:
            return _parse_count_token(match.group(1))
    return None


def _extract_occupancy_status_from_text(*values: object) -> str | None:
    return occupancy_status_from_text(page_text(_joined_text(*values)))


def _surface_evidence_for_value(text: str, value: Decimal | None) -> str | None:
    if not text or value is None:
        return None
    normalized = format(value, "f").rstrip("0").rstrip(".")
    if not normalized:
        return None
    whole, dot, fraction = normalized.partition(".")
    whole_pattern = _integer_with_optional_thousand_separators_pattern(whole)
    if dot:
        number_pattern = rf"{whole_pattern}[,.]{re.escape(fraction)}0*"
    else:
        number_pattern = rf"{whole_pattern}(?:[,.]0+)?"
    match = re.search(rf"([^\n.;]{{0,180}}{number_pattern}\s*m(?:2|²)\b[^\n.;]{{0,180}})", text, re.I)
    return clean_text(match.group(1)) if match else None


def _surface_evidence_matches_value(evidence: str, value: Decimal) -> bool:
    """Return whether an evidence excerpt cites the retained surface value."""

    for match in re.finditer(rf"({SURFACE_VALUE_PATTERN})\s*m(?:2|²)\b", evidence, re.I):
        if parse_surface(match.group(1)) == value:
            return True
    return False


def _preferred_surface_evidence_value(
    property_type: str,
    *,
    surface_m2: Decimal | None,
    habitable_surface_m2: Decimal | None,
    carrez_surface_m2: Decimal | None,
    land_surface_m2: Decimal | None,
) -> Decimal | None:
    """Select the value shown as the application's primary surface.

    Evidence must follow the same field precedence as the fiche. In
    particular, an apartment's legal Carrez measurement outranks a generic
    marketing area, while a land area remains a separate category.
    """

    if property_type == "apartment":
        return carrez_surface_m2 or habitable_surface_m2 or surface_m2
    if property_type == "house":
        return habitable_surface_m2 or surface_m2
    if property_type == "land":
        return land_surface_m2
    if property_type in {"commercial", "mixed"}:
        return surface_m2 or habitable_surface_m2 or carrez_surface_m2 or land_surface_m2
    if property_type == "building":
        return surface_m2 or habitable_surface_m2 or carrez_surface_m2
    return habitable_surface_m2 or carrez_surface_m2 or surface_m2 or land_surface_m2


def _has_explicit_total_surface_evidence(text: str) -> bool:
    if not text:
        return False
    return bool(
        re.search(
            rf"\b(?:surface|superficie)\s+totale(?:\s+(?:b[âa]tie|au\s+sol))?\b[^.;\n]{{0,100}}"
            rf"{SURFACE_VALUE_PATTERN}\s*m(?:2|²)\b",
            text,
            re.I,
        )
        or re.search(
            rf"\btotal(?:e)?\s+(?:b[âa]ti(?:e)?|au\s+sol)\b[^.;\n]{{0,100}}"
            rf"{SURFACE_VALUE_PATTERN}\s*m(?:2|²)\b",
            text,
            re.I,
        )
    )


def _is_ambiguous_mixed_lot_surface(property_type: str, text: str) -> bool:
    """Detect several lot areas when the page gives no sale-level total."""

    if property_type != "mixed" or not text or _has_explicit_total_surface_evidence(text):
        return False
    # Des valeurs DISTINCTES : l'en-tête (« 20,46m² ») et le texte (« De 20,46 m² ») qui répètent la même
    # surface ne sont pas deux lots (faux conflit « ambiguous_surface », fiche Vench 166573).
    surface_values = {
        parse_surface(match.group(1))
        for match in re.finditer(rf"{SURFACE_VALUE_PATTERN}\s*m(?:2|²)\b", text, re.I)
    }
    if len(surface_values - {None}) < 2:
        return False
    return bool(
        re.search(
            r"\b(?:lot|lots)\b|\bvente\s+en\s+\d+\s+lots?\b|"
            r"\b(?:premier|deuxi[eè]me|second|troisi[eè]me)\s+lot\b",
            text,
            re.I,
        )
    )


def _integer_with_optional_thousand_separators_pattern(value: str) -> str:
    if len(value) <= 3:
        return re.escape(value)
    first_group_length = len(value) % 3 or 3
    groups = [value[:first_group_length]]
    groups.extend(value[index : index + 3] for index in range(first_group_length, len(value), 3))
    return r"[\s.]?".join(re.escape(group) for group in groups)


def _feature_bool(value: object | None, text: str, *patterns: str) -> bool | None:
    explicit = _parse_bool(value)
    if explicit is not None:
        return explicit
    return True if any(re.search(pattern, text, re.I) for pattern in patterns) else None


def _property_feature_bool(value: object | None, text: str, feature: str) -> bool | None:
    """Infer an amenity only from evidence scoped to the advertised lot."""
    explicit = _parse_bool(value)
    if explicit is not None:
        return explicit
    if feature in {"garden", "pool"}:
        # ``rez-de-jardin`` names a level ; « jardin de la copropriété », « piscine commune », « rue du Jardin »
        # name the building's amenity or a place, not the lot's (src.text_fact_scope).
        return True if private_amenity_mentioned(text, feature) else None
    if feature == "terrace":
        for match in re.finditer(r"\bterrasse\b", text, re.I):
            if _is_building_scoped_terrace(text, match.start(), match.end()):
                continue
            return True
        return None
    return None


def _is_building_scoped_terrace(text: str, start: int, end: int) -> bool:
    context = text[max(0, start - 240) : min(len(text), end + 80)]
    return bool(
        re.search(
            r"\b(?:au|du|le)\s+[\wÀ-ÿ-]+\s+étage\b[^.;]{0,100}\bdivers\s+locaux\b[^.;]{0,30}\bterrasse\b",
            context,
            re.I | re.S,
        )
    )


def _joined_text(*values: object) -> str:
    return " ".join(text for value in values if (text := clean_text(value)))


def _parse_bool(value: object | None) -> bool | None:
    if value is None:
        return None
    if isinstance(value, bool):
        return value
    text = clean_text(value)
    if not text:
        return None
    lowered = text.lower()
    if lowered in {"1", "true", "yes", "oui", "vrai"}:
        return True
    if lowered in {"0", "false", "no", "non", "faux"}:
        return False
    return None

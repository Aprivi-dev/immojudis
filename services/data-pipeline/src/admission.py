"""Minimum collection admission shared by publication entry points."""
import re
from datetime import UTC, datetime, timedelta
from decimal import Decimal, InvalidOperation

from src.french_dates import PARIS
from src.lot_scope import lot_selected
from src.models import AuctionSale
from src.timestamps import KEPT_UNTIL, OPENING, SALE_DATE_ROLE, assumed_utc_timestamp, aware_timestamp, sale_window

DATE_ONLY_PRECISIONS = {"day", "date", "day_only", "date_only", "unknown_time", "time_unknown"}


def is_date_only(raw_date: object, precision: object = None) -> bool:
    """Whether a source gave a day without an hour (the stored midnight is a convention)."""
    raw = str(raw_date or "")
    if str(precision or "").strip().lower() in DATE_ONLY_PRECISIONS:
        return True
    return bool(raw and not re.search(r"[0-9]{1,2}\s*([hH]|:[0-9]{2})", raw))


def sale_date_has_passed(sale_date: datetime, *, date_only: bool, now: datetime | None = None) -> bool:
    """A timed sale is over once its instant has passed; a date-only one only the next Paris day."""
    now = now or datetime.now(UTC)
    if sale_date.tzinfo is None:
        sale_date = sale_date.replace(tzinfo=UTC)
    if date_only:
        return now.astimezone(PARIS).date() > sale_date.astimezone(PARIS).date()
    return sale_date <= now


def has_price_or_surface(sale: AuctionSale) -> bool:
    for name in ("starting_price_eur", "surface_m2", "habitable_surface_m2",
                 "carrez_surface_m2", "land_surface_m2", "app_surface_m2"):
        value = getattr(sale, name, None)
        if value is None:
            continue
        try:
            number = Decimal(str(value))
            if number.is_finite() and number > 0:
                return True
        except (InvalidOperation, ValueError):
            continue
    return False


# Fin inconnue : la date de la vente, ou l'une de celles que ses sources lui opposent, est ou peut être l'OUVERTURE d'une
# vente en ligne. La vente reste ouverte ce temps après la plus tardive. Même valeur en base :
# ``app_private.unknown_end_margin``.
UNKNOWN_END_MARGIN = timedelta(days=30)
# Date écrite par la fusion des sources (« 2026-09-10 12:00:00+00:00 »). Même motif en base :
# ``app_private.latest_disputed_date``.
_DISPUTED_DATE = re.compile(
    r"[12][0-9]{3}-[0-9]{2}-[0-9]{2}([ T]([01][0-9]|2[0-3]):[0-5][0-9]:[0-5][0-9]([.][0-9]{1,6})?"
    r"(Z|[+-](0[0-9]|1[0-4]):[0-5][0-9])?)?"
)


def _disputed_dates(sale: AuctionSale) -> list[datetime] | None:
    """La date de la vente et celles que ses sources lui opposent ; vide sans désaccord, ``None`` si l'une est inconnue."""
    conflicts = sale.raw_payload.get('source_conflicts')
    if conflicts is not None and not isinstance(conflicts, list):
        return None
    disputes = [item for item in conflicts or [] if isinstance(item, dict) and item.get('field') == 'sale_date']
    if not disputes:
        return []
    written = [item.get(side) for item in disputes for side in ('selected', 'alternative')]
    readable = [isinstance(value, str) and _DISPUTED_DATE.fullmatch(value) for value in written]
    dates = [assumed_utc_timestamp(value) for value in (sale.sale_date, *written)]
    return dates if all(readable) and None not in dates else None


def retention_deadline(sale: AuctionSale):
    """Mirror the database retention deadline; uncertain schedules are retained.

    A date-only source does not prove a sale time. Its retention window starts
    after the Paris civil day has ended, then runs for 24 elapsed hours. A
    midnight in ``sale_date`` alone is never treated as date-only evidence.

    Sources that disagree on the date of a coming sale keep it open for
    ``UNKNOWN_END_MARGIN`` after the latest known date. So does a date that is
    only the opening of an online sale. ``KEPT_UNTIL``, computed from the last
    reading of every source, can only push the deadline back.
    """
    deadline = _own_retention_deadline(sale)
    floor = None if sale.status in _CLOSED else aware_timestamp(sale.raw_payload.get(KEPT_UNTIL))
    return max(deadline, floor + timedelta(hours=24)) if deadline and floor else deadline


# Le sort de la vente est connu : rien n'est plus à attendre d'une autre date. Même liste en base
# (``app_private.sale_kept_until``).
_CLOSED = frozenset({'adjudicated', 'cancelled', 'withdrawn'})


def _own_retention_deadline(sale: AuctionSale):
    """L'échéance d'après la seule ligne de la vente."""
    if re.search(r'\b(postponed|reported|report[eé]e?)\b', str(sale.status or '') + ' ' + str(sale.raw_payload.get('status') or ''), re.I):
        return None
    disputed = [] if sale.status in {'past', 'quarantined'} else _disputed_dates(sale)
    if disputed is None:
        return None
    grace = timedelta(hours=24) + (UNKNOWN_END_MARGIN if disputed else timedelta())
    procedure = sale.sale_procedure or {}
    for schedule in (procedure.get('sale_window'), procedure.get('sale_session'), sale.raw_payload.get('source_sale_schedule')):
        if schedule is None:
            continue
        # Le premier créneau présent décide, sans repli sur le suivant ni sur ``sale_date`` (contrairement au
        # catalogue) : inexploitable, il ne prouve aucune fin et la vente est gardée.
        window = sale_window(schedule)
        return max([window[1].astimezone(UTC), *disputed]) + grace if window else None
    if sale.sale_date is None:
        return None
    if sale.status not in {'past', 'quarantined'} and sale.raw_payload.get(SALE_DATE_ROLE) == OPENING:
        grace = timedelta(hours=24) + UNKNOWN_END_MARGIN
    sale_datetime = sale.sale_date.replace(tzinfo=UTC) if sale.sale_date.tzinfo is None else sale.sale_date
    raw_date = str(sale.raw_payload.get('sale_date') or '')
    precision = (
        str(sale.raw_payload.get('date_precision') or '').strip()
        or str(sale.raw_payload.get('sale_date_precision') or '').strip()
    ).lower()
    if is_date_only(raw_date, precision):
        next_paris_midnight = datetime.combine(
            sale_datetime.astimezone(PARIS).date() + timedelta(days=1),
            datetime.min.time(),
            PARIS,
        )
        return max([next_paris_midnight.astimezone(UTC), *disputed]) + grace
    return max([sale_datetime.astimezone(UTC), *disputed]) + grace


def catalogue_expiry_deadline(sale: AuctionSale, *, policy: str | None = None):
    """Return the instant after which a sale leaves the public catalogue.

    Catalogue visibility has a stricter rule than retention.  A dated sale is
    hidden as soon as its known timestamp has passed.  A date-only source is
    kept visible through that civil day in Europe/Paris, because midnight in
    the normalized value is an ingestion convention rather than evidence that
    the hearing started at 00:00.  The policy is explicit and can be changed
    with ``IMMOJUDIS_DATE_ONLY_CATALOGUE_POLICY`` (``end_of_local_day`` is the
    safe default; ``start_of_day`` is available for a deliberate product
    decision).

    A missing date remains eligible for retention and review, but is not an
    upcoming catalogue item.  The SQL catalogue uses the same rule.
    """
    import os
    from datetime import UTC, datetime, timedelta

    if sale.sale_date is None:
        return None

    sale_datetime = sale.sale_date.replace(tzinfo=UTC) if sale.sale_date.tzinfo is None else sale.sale_date
    raw_payload = sale.raw_payload if isinstance(sale.raw_payload, dict) else {}

    # An online sale can open at ``sale_date`` and remain actionable until
    # the observed closing instant.  Keep this ingestion-side cutoff aligned
    # with the SQL catalogue helper; otherwise an upsert could drop a listing
    # while the public catalogue still considers its window live.
    procedure = sale.sale_procedure if isinstance(sale.sale_procedure, dict) else {}
    for schedule in (
        procedure.get("sale_window"),
        procedure.get("sale_session"),
        raw_payload.get("source_sale_schedule"),
    ):
        # Un créneau inexploitable laisse la main au suivant, puis à ``sale_date``.
        window = sale_window(schedule)
        if window is not None:
            return window[1].astimezone(UTC)

    raw_date = str(raw_payload.get("sale_date") or "")
    precision = (
        str(raw_payload.get("date_precision") or "").strip()
        or str(raw_payload.get("sale_date_precision") or "").strip()
    ).lower()
    date_only = is_date_only(raw_date, precision)

    selected_policy = (
        policy
        or os.getenv("IMMOJUDIS_DATE_ONLY_CATALOGUE_POLICY")
        or "end_of_local_day"
    ).strip().lower()
    if selected_policy not in {"end_of_local_day", "start_of_day"}:
        selected_policy = "end_of_local_day"
    if not date_only:
        return sale_datetime.astimezone(UTC)

    local_date = sale_datetime.astimezone(PARIS).date()
    if selected_policy == "start_of_day":
        return datetime.combine(
            local_date,
            datetime.min.time(),
            PARIS,
        ).astimezone(UTC)

    next_paris_midnight = datetime.combine(
        local_date + timedelta(days=1),
        datetime.min.time(),
        PARIS,
    )
    return next_paris_midnight.astimezone(UTC)


def is_catalogue_expired(sale: AuctionSale, now=None, *, policy: str | None = None) -> bool:
    """Whether the sale must be excluded before writing catalogue rows."""
    from datetime import UTC, datetime

    deadline = catalogue_expiry_deadline(sale, policy=policy)
    return deadline is not None and deadline <= (now or datetime.now(UTC))


def is_expired(sale: AuctionSale, now=None) -> bool:
    from datetime import UTC, datetime
    deadline = retention_deadline(sale)
    return deadline is not None and deadline <= (now or datetime.now(UTC))


LICITOR_MULTI_LOT_QUARANTINE = "licitor_multi_lot_first_lot_values"


def licitor_lot_count(payload: object) -> int:
    """Nombre de lots que porte une annonce Licitor, d'après les preuves structurées de la source.

    Plus grand de : lots de la liste publique (``source_lots``), lots lus sur la fiche
    (``source_property_features``: ``lot_count`` / ``lots``) et nombre de lots annoncé par la procédure.
    """
    if not isinstance(payload, dict):
        return 0
    counts: list[int] = []
    lots = payload.get("source_lots")
    if isinstance(lots, list):
        counts.append(len(lots))
    features = payload.get("source_property_features")
    if isinstance(features, dict):
        if isinstance(features.get("lot_count"), int):
            counts.append(features["lot_count"])
        if isinstance(features.get("lots"), list):
            counts.append(len(features["lots"]))
        procedure = features.get("procedure")
        if isinstance(procedure, dict) and isinstance(procedure.get("announced_lots"), int):
            counts.append(procedure["announced_lots"])
    return max(counts, default=0)


# Avoventes et Enchères Immobilières : l'annonce en plusieurs lots se lit dans le titre, la description ou l'URL.
# Enchères Immobilières écrit aussi « LOTS MULTIPLES » à la place de la mise à prix (``priced_by_lot``).
MULTI_LOT_QUARANTINE = "multi_lot_first_lot_values"
MULTI_LOT_TEXT_SOURCES = frozenset({"avoventes", "encheres_immobilieres"})
_LOT_COUNT = r"(?:deux|trois|quatre|cinq|six|sept|huit|neuf|dix|[2-9]|1[0-9])"
_SEVERAL_LOTS_PATTERN = re.compile(
    rf"\ben\s+{_LOT_COUNT}\s+lots\b|"
    r"\blot\s*(?:n[°o.]?\s*)?1\b[\s:;,.\-–]{0,6}mise\s+[àa]\s+prix|"
    r"\bmise\s+[àa]\s+prix\s+(?:du\s+|de\s+la\s+)?lot\s*(?:n[°o.]?\s*)?[12]\b",
    re.I,
)
# « en un seul lot » : plusieurs biens, mais une seule mise à prix, celle de l'ensemble.
_SINGLE_LOT_PATTERN = re.compile(r"\b(?:en\s+un\s+(?:seul\s+)?lot|un\s+seul\s+lot|lot\s+unique)\b", re.I)


def announces_several_lots(*texts: object) -> bool:
    """Vrai si le titre, la description ou l'URL annonce plusieurs lots (« en deux lots », « lot 1 mise à prix »).

    Une annonce qui dit expressément vendre l'ensemble « en un seul lot » n'est jamais multi-lots.
    """
    from urllib.parse import unquote

    text = " ".join(
        re.sub(r"[-_/]+", " ", unquote(str(value))) if str(value).startswith("http") else str(value)
        for value in texts
        if value
    )
    if _SINGLE_LOT_PATTERN.search(text):
        return False
    return bool(_SEVERAL_LOTS_PATTERN.search(text))


def is_multi_lot_with_first_lot_values(sale: AuctionSale) -> bool:
    """Annonce en plusieurs lots dont la fiche n'expose que les valeurs du premier lot.

    Licitor : ``parse_licitor_detail_html`` produit une seule ligne (adresse, mise à prix, surface, point du
    premier lot), repérée par ``multi_lot_sale`` et les lots structurés de la source. Avoventes et Enchères
    Immobilières : l'annonce en plusieurs lots se lit dans le titre, la description ou l'URL, ou la source
    dit que chaque lot a sa mise à prix (``priced_by_lot``). Tant que le
    catalogue ne sait pas représenter un lot à part, publier cette ligne afficherait comme valeurs du bien
    celles d'un seul lot.
    """
    if sale.source_name == "licitor":
        # Le lot de l'URL désigné avec certitude (src.sources.licitor_lots) : la ligne porte ses valeurs, pas
        # celles du premier lot. Un lot incertain garde la quarantaine (ses champs propres sont vides).
        if lot_selected(sale.raw_payload):
            return False
        return "multi_lot_sale" in sale.quality_flags and licitor_lot_count(sale.raw_payload) > 1
    if sale.source_name in MULTI_LOT_TEXT_SOURCES:
        by_lot = sale.raw_payload.get("priced_by_lot") is True
        return by_lot or announces_several_lots(sale.title, sale.description, sale.source_url)
    return False


MISSING_PRICE_AND_SURFACE_QUARANTINE = "missing_price_and_surface"


# Sur une vente que plusieurs sources annoncent : le motif jugé sur la seule source principale, ou ``None``. Le titre et la
# description retenus peuvent venir d'une autre source, qui ne parle que d'un lot.
MAIN_SOURCE_LOTS_KEY = "main_source_multi_lot"


def multi_lot_quarantine(sale: AuctionSale) -> str | None:
    if not is_multi_lot_with_first_lot_values(sale):
        return None
    return LICITOR_MULTI_LOT_QUARANTINE if sale.source_name == "licitor" else MULTI_LOT_QUARANTINE


FIXED_PRICE_CONFLICT = "fixed_price_sale_conflicts_with_auction_scope"
_NO_AUCTION = re.compile(r"\bpas\s+d['’]ench[eè]res\s+sur\s+ce\s+bien", re.IGNORECASE)


def _announces_no_auction(sale: AuctionSale) -> bool:
    return bool(_NO_AUCTION.search(str(sale.raw_payload.get("description") or sale.raw_payload.get("raw_text") or "")))


def _contradiction(sale: AuctionSale) -> str | None:
    if sale.sale_verification_status == "conflict" or "sale_procedure_conflict" in sale.quality_flags:
        return "conflicting_sale_procedure"
    for flag in ("property_identity_conflict", "lot_identity_conflict", "source_identity_mismatch"):
        if flag in sale.quality_flags:
            return flag
    return None


def page_conflict(page: AuctionSale) -> str | None:
    """Ce qui, dans une page lue seule, masque la vente. Une contradiction passe avant une vente à prix fixe."""
    return _contradiction(page) or (FIXED_PRICE_CONFLICT if _announces_no_auction(page) else None)


def quarantine_reason(sale: AuctionSale) -> str | None:
    """Only positive evidence of inconsistency blocks publication, never a missing secondary fact.

    Exception : une ligne déjà stockée (``sale.id``) relue sans mise à prix ni surface est masquée. Sans cela,
    l'écriture la refusait (``publication_rejection``) et la ligne publiée gardait ses anciennes valeurs, fausses
    (lots Licitor incertains de 110280 et 110285, restés visibles avec la mise à prix du premier lot, 03/11/2026).
    """
    if _announces_no_auction(sale):
        return FIXED_PRICE_CONFLICT
    if contradiction := _contradiction(sale):
        return contradiction
    known = MAIN_SOURCE_LOTS_KEY in sale.raw_payload
    lots = sale.raw_payload[MAIN_SOURCE_LOTS_KEY] if known else multi_lot_quarantine(sale)
    if lots:
        return lots
    if sale.id and not has_price_or_surface(sale):
        return MISSING_PRICE_AND_SURFACE_QUARANTINE
    return None


def catalogue_write_rejection(sale: AuctionSale, now=None) -> str | None:
    """Motif pour lequel une vente n'est pas écrite au catalogue, ou ``None``.

    Celui de ``publication_rejection``, sauf qu'une vente en quarantaine est écrite même sans mise à prix ni
    surface : elle reste masquée, et sa ligne stockée ne garde pas d'anciennes valeurs encore visibles (lot
    devenu incertain, lecture qui a perdu sa mise à prix). Une vente expirée n'est jamais écrite.
    """
    reason = publication_rejection(sale, now)
    if reason == "missing_price_and_surface" and quarantine_reason(sale):
        return None
    return reason


# Same keys as the database rule app_private.catalogue_quarantine_from_payload (tests/test_catalogue_quarantine_keys.py).
_QUARANTINE_PAYLOAD_KEYS = ("publication_quarantine", "publication_identity_conflict", "source_identity_mismatch")


def publication_rejection(sale: AuctionSale, now=None) -> str | None:
    """Motif pour lequel une vente n'est pas publiée, ou ``None`` si elle l'est.

    Codes : ``expired`` et ``missing_price_and_surface``. ``expired`` couvre l'échéance de rétention (date de vente
    + 24 h) ET la sortie du catalogue (date de vente passée) : ``upsert_sales_to_supabase`` utilise ce même jugement
    et écarte en silence ce qu'il rejette. Une vente passée depuis moins de 24 h restait ``admitted`` pour toujours
    et bloquait la « publication complète » de sa source. Le minimum d'une annonce (voie ou lieu-dit, email de
    contact, pièce, autre source) n'est PAS jugé ici : il l'est à l'écriture, quand on sait si la vente se
    rattache à une ligne existante (``src/listing_minimum.py``). Ce sont des codes, jamais des données de la vente.
    """
    if is_expired(sale, now) or is_catalogue_expired(sale, now):
        return "expired"
    if not has_price_or_surface(sale):
        return "missing_price_and_surface"
    return None


def closes_expired_offer_deadline(sale: AuctionSale) -> bool:
    """Une relecture des pièces qui clôt un appel d'offres déjà publié : sa date limite, lue sans ambiguïté, est passée.

    ``publication_rejection`` écarte une vente expirée ; la ligne publiée resterait alors « à venir » sans date
    (13 appels d'offres Cessions de l'État le 03/11/2026). Cette écriture-là porte la date limite et le statut
    ``past`` sur la ligne existante (``updated_at`` vient de la base) pour que la rétention la ferme.
    """
    payload = sale.raw_payload if isinstance(sale.raw_payload, dict) else {}
    extraction = payload.get("pdf_sale_date_extraction")
    return (
        isinstance(extraction, dict)
        and extraction.get("offer_deadline_expired") is True
        and sale.sale_date is not None
        and sale.status == "past"
        and sale.updated_at is not None
        and has_price_or_surface(sale)
    )


CATALOGUE_EXPIRED_REASON = "catalogue_date_passed_not_evidence_of_sale"


def admit_sales(sales: list[AuctionSale], record) -> list[AuctionSale]:
    """Sépare les ventes publiables des autres et journalise chaque rejet par motif.

    ``record(sales, decision=..., reason=...)`` écrit la décision (aucune donnée personnelle).
    """
    admitted: list[AuctionSale] = []
    rejected: dict[str, list[AuctionSale]] = {}
    for sale in sales:
        reason = catalogue_write_rejection(sale)
        if reason is None:
            admitted.append(sale)
            continue
        if reason == "expired" and not is_expired(sale):
            reason = "catalogue_expired"
        rejected.setdefault(reason, []).append(sale)
    for reason, group in rejected.items():
        if reason == "expired":
            record(group, decision="expired", reason="retention_deadline_reached_not_evidence_of_sale")
        elif reason == "catalogue_expired":
            record(group, decision="expired", reason=CATALOGUE_EXPIRED_REASON)
        else:
            record(group, decision="excluded", reason=reason)
    return admitted

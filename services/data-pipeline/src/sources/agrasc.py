from __future__ import annotations

import logging
import re
import ssl
from pathlib import Path
from typing import Any
from urllib.parse import urljoin

import certifi
import httpx
from bs4 import Tag

from src.catalogue_proof import CatalogueEvidence, canonical
from src.config import FRENCH_POSTAL_CODE_PATTERN, TARGET_DEPARTMENTS, load_settings
from src.normalize import clean_text, extract_department
from src.raw_models import validate_raw_sales
from src.source_checkpoint import CheckpointSales
from src.sources.agrasc_operators import (
    AGORA_SELLER_CHANNEL,
    discover_agora_seller_products,
    enrich_agrasc_operator,
)
from src.sources.agrasc_urls import (
    AGORA_IMMO_SELLER_URL,
    classify_agrasc_operator_url,
    is_allowed_agrasc_source_url,
)
from src.sources.common import (
    ListPageFailures,
    PoliteHttpClient,
    RobotsAccessRefusedError,
    ScrapeResult,
    extract_surface,
    in_collected_zone,
    normalize_surface_number,
    parse_html,
    unique_dicts,
)
from src.sources.image_candidates import html_image_candidates
from src.sources.linked_pages import LinkedPages
from src.text_folding import strip_accents
from src.timestamps import SALE_DATE_ROLE

BASE_URL = "https://agrasc.gouv.fr"
# AGRASC publishes ``?page=0`` as the first page.  The bare path currently
# serves a different view, so keep the published first-page href as the
# traversal anchor.
LIST_URL = f"{BASE_URL}/ventes-aux-encheres?page=0"
LOGGER = logging.getLogger(__name__)
SURFACE_VALUE_PATTERN = r"([0-9]+(?:[ .][0-9]{3})*(?:[,.][0-9]+)?|[0-9]+(?:[,.][0-9]+)?)"
URL_CITY_PREFIXES = {
    "appartement",
    "bien",
    "en",
    "immobilier",
    "immeuble",
    "local",
    "maison",
    "terrain",
    "vente",
    "villa",
}


def agrasc_tls_context() -> ssl.SSLContext:
    # Supply the omitted intermediate, while still requiring a trusted root.
    context = ssl.create_default_context(cafile=certifi.where())
    context.verify_flags &= ~ssl.VERIFY_X509_PARTIAL_CHAIN
    context.load_verify_locations(str(Path(__file__).with_name("certificates") / "sectigo-qualified-r39.pem"))
    return context


def scrape_agrasc_aquitaine_result(max_pages: int | None = None) -> ScrapeResult:
    settings = load_settings()
    client = PoliteHttpClient(
        base_url=BASE_URL,
        tls_context=agrasc_tls_context(),
        user_agent=str(settings["user_agent"]),
        delay_seconds=float(settings["request_delay_seconds"]),
        timeout_seconds=float(settings["request_timeout_seconds"]),
    )
    errors: list[str] = []
    raw_sales: list[dict[str, Any]] = CheckpointSales()
    catalogue = CatalogueEvidence("agrasc")
    exclusions: dict[str, str] = {}
    operator_clients: dict[str, PoliteHttpClient] = {}
    pages = LinkedPages(LIST_URL, "page", 0, max_pages or 100)
    seen_sales: set[str] = set()
    page_failures = ListPageFailures()
    for page_url in pages:
        try:
            html = client.get(page_url)
        except Exception as exc:
            LOGGER.error("AGRASC list fetch failed: %s", exc)
            errors.append(f"{page_url}: {exc}")
            if pages.fetched == 0 and _catalogue_unavailable(exc):
                # Page 0 en panne (5xx ou réseau, réessais épuisés) : agrasc.gouv.fr ne prouve rien. Les ventes
                # restent découvrables par la page vendeur d'Agorastore, sans jamais certifier l'inventaire.
                return _agorastore_seller_fallback(settings, client, errors, operator_clients)
            if page_failures.must_stop(exc):
                break
            continue
        page_failures.page_read()
        # The archive page contains separate paginated views for general
        # auctions and real estate.  They share the ``page`` query parameter,
        # so following every link in the full document would make the
        # real-estate traversal fetch unrelated pages and invalidate the
        # catalogue proof.  Keep pagination scoped to the view parsed below.
        pages.observe(_real_estate_view_html(html), page_url)
        page_sales = parse_agrasc_html(html, page_url=page_url)
        # Keep the public-card proof independent from the department filter.
        # Cards without a public URL remain counted by CatalogueEvidence; only
        # explicitly sold/unlinked cards can receive an addressable-only result.
        catalogue_proof = catalogue.observe(html, page_url, page_sales)
        # Some AGRASC archive cards expose the Agorastore seller catalogue via
        # ``data-url`` without the title/link structure consumed by
        # ``parse_agrasc_html``.  The independent public-card proof still sees
        # that URL, so classify it there and close the inventory proof with an
        # explicit exclusion.  Never turn a seller catalogue into a property
        # row merely to make the parser and certificate agree.
        for public_url in catalogue_proof.get("public_urls", []):
            if classify_agrasc_operator_url(public_url) == "agorastore_seller":
                exclusions.setdefault(
                    canonical(str(public_url)),
                    "operator_seller_catalogue_without_listing_identity",
                )
        for sale in page_sales:
            url = canonical(str(sale.get("source_url") or ""))
            if url in seen_sales:
                continue
            seen_sales.add(url)
            if classify_agrasc_operator_url(url) == "agorastore_seller":
                # Keep this public catalogue card in CatalogueEvidence, but
                # never publish it as a property without a listing identity.
                exclusions[url] = "operator_seller_catalogue_without_listing_identity"
                continue
            if url and not is_allowed_agrasc_source_url(url):
                # Carte qui renvoie vers un hôte que l'AGRASC n'emploie pas d'habitude (03/11/2026 : une annonce
                # immobilier.notaires.fr). La validation la refusait comme erreur et toute la source passait en échec
                # (inventaire non certifié depuis le 30/10). Elle est écartée, tracée, sans valeur publiée.
                exclusions[url] = "unsupported_operator_url"
                continue
            in_zone = in_collected_zone(sale.get("department"), TARGET_DEPARTMENTS)
            if in_zone:
                from src.source_checkpoint import restore_detail
                if not restore_detail(sale):
                    enrich_agrasc_operator(sale, operator_clients, settings, errors)
                raw_sales.append(sale)
            elif url and in_zone is False:
                exclusions[url] = "department_filter"

    pagination_metrics = pages.metrics()
    validated_sales = validate_raw_sales("agrasc", unique_dicts(raw_sales, "source_url"), errors)
    catalogue_metrics = catalogue.metrics(
        validated_sales,
        errors,
        coverage=pagination_metrics,
        exclusions=exclusions,
        scope={"public": "national", "configured": "target_departments"},
    )

    return ScrapeResult(
        validated_sales,
        errors,
        {**getattr(client, "coverage_metrics", lambda: {})(),
         **pagination_metrics,
         **catalogue_metrics,
         "operator_details": {status: sum(s.get("operator_detail_status") == status for s in raw_sales)
                              for status in ("complete", "partial", "failed", "unsupported")}},
    )


def _catalogue_unavailable(exc: Exception) -> bool:
    """Panne du catalogue AGRASC (5xx ou erreur réseau) ; ni refus d'accès, ni 4xx, ni chaîne TLS invalide."""
    if isinstance(exc, RobotsAccessRefusedError) or "CERTIFICATE_VERIFY_FAILED" in str(exc):
        return False
    if isinstance(exc, httpx.HTTPStatusError):
        return exc.response.status_code >= 500
    return isinstance(exc, httpx.TransportError)


def _agorastore_seller_fallback(
    settings: dict, client: PoliteHttpClient, errors: list[str], operator_clients: dict[str, PoliteHttpClient],
) -> ScrapeResult:
    """Repli de découverte par la page vendeur Agorastore quand le catalogue AGRASC est en panne.

    L'erreur d'origine reste dans ``errors`` (le run reste en échec) et la couverture est explicitement non
    certifiée : ce canal ne prouve jamais l'inventaire AGRASC, donc ni ``last_publication_complete_at`` ni
    retrait par absence. Les ventes trouvées passent par l'enrichissement habituel de la fiche ``.aspx``.
    """
    from src.source_checkpoint import restore_detail

    raw_sales: list[dict[str, Any]] = CheckpointSales()
    excluded: list[dict[str, str]] = []
    fallback: dict[str, Any] = {
        "discovery_channel": AGORA_SELLER_CHANNEL,
        "discovery_url": AGORA_IMMO_SELLER_URL,
        "trigger_error": errors[0][:500],
        "discovery_complete": False,
    }
    try:
        discovery = discover_agora_seller_products(operator_clients, settings)
    except Exception as exc:
        LOGGER.error("AGRASC fallback discovery failed: %s", exc)
        errors.append(f"agorastore seller discovery {AGORA_IMMO_SELLER_URL}: {exc}")
        discovery = None
    if discovery is not None:
        fallback.update({
            "discovery_complete": discovery.complete,
            "advertised_total": discovery.advertised_total,
            "products_read": discovery.products_read,
            "incomplete_reasons": discovery.reasons,
            "ignored_products": discovery.ignored,
        })
        if not discovery.complete:
            errors.append(
                f"agorastore seller discovery incomplete ({', '.join(discovery.reasons)}): "
                f"countTotal={discovery.advertised_total}, {discovery.products_read} product(s) read"
            )
        for sale in discovery.products:
            # Même filtre que le catalogue AGRASC : seuls les départements configurés sont enrichis et émis.
            if in_collected_zone(sale.get("department"), TARGET_DEPARTMENTS):
                if not restore_detail(sale):
                    enrich_agrasc_operator(sale, operator_clients, settings, errors)
                raw_sales.append(sale)
            else:
                excluded.append({"url": str(sale["source_url"]), "reason": "department_filter"})
    fallback["excluded_urls"] = excluded
    validated_sales = validate_raw_sales("agrasc", unique_dicts(raw_sales, "source_url"), errors)
    return ScrapeResult(
        validated_sales,
        errors,
        {**client.coverage_metrics(),
         # Jamais certifié : ni inventaire adressable, ni inventaire public (voir autonomous_runner.finish_source).
         "coverage_complete": False,
         "scoped_inventory_complete": False,
         "inventory_scope": "agorastore_seller_fallback",
         "discovery_channel": AGORA_SELLER_CHANNEL,
         "fallback": fallback,
         "certificate": {
             "public_discovery_certified": False,
             "addressable_public_inventory_certified": False,
             "all_discovered_announcements_emitted": False,
             "database_completeness_certified": False,
             "scope": "Agorastore seller page fallback; AGRASC catalogue unavailable, inventory not certified.",
             "partitions": [],
         },
         "operator_details": {status: sum(s.get("operator_detail_status") == status for s in raw_sales)
                              for status in ("complete", "partial", "failed", "unsupported")}},
    )


def _real_estate_view_html(html: str) -> str:
    """Return only AGRASC's real-estate view for pagination traversal."""

    view = parse_html(html, "html.parser").select_one(".view-liste-ventes-immobilieres")
    return str(view) if view is not None else html


def parse_agrasc_html(html: str, page_url: str = LIST_URL) -> list[dict[str, Any]]:
    soup = parse_html(html, "html.parser")
    sales: list[dict[str, Any]] = []
    inventory = soup.select_one(".view-liste-ventes-immobilieres") or soup
    for card in inventory.select(".card-vente-immo"):
        sale = _parse_card(card, page_url)
        if sale:
            sales.append(sale)
    return sales


def _parse_card(card: Tag, page_url: str) -> dict[str, Any] | None:
    link = card.select_one(".fr-card__title a[href]")
    if link is None:
        return None
    raw_text = "\n".join(
        line for line in (clean_text(part) for part in card.get_text("\n", strip=True).splitlines()) if line
    )
    source_url = urljoin(page_url, str(link.get("href")))
    city, department = _location(_first_detail(card))
    url_city, postal_code = _location_from_url(source_url)
    if url_city and (not city or _slugify(city) != _slugify(url_city)):
        city = url_city
    title = clean_text(link.get_text(" ", strip=True))
    description = _node_text(card.select_one(".fr-card__desc"))
    surface = _extract_badge_surface(card) or extract_surface(raw_text, number=SURFACE_VALUE_PATTERN)
    land_surface = _extract_land_surface(description)
    starting_price = _extract_after(raw_text, r"MAP\s*:?\s*([0-9][0-9\s.,]+)\s*€")
    sale_date = _extract_sale_window(card)
    source_images = _extract_images(card, page_url)
    return {
        "source_name": "agrasc",
        "source_url": source_url,
        "external_id": _external_id(str(link.get("href"))),
        "department": department,
        "city": city,
        "postal_code": postal_code,
        "property_type": title,
        "title": title,
        "description": description,
        "surface_m2": surface,
        "land_surface_m2": land_surface,
        "starting_price_eur": starting_price,
        "sale_date": sale_date,
        SALE_DATE_ROLE: None,  # une clôture, jamais une ouverture
        "status": "upcoming" if re.search(r"\bEn cours\b", raw_text, re.I) else "unknown",
        "documents": [],
        "raw_text": raw_text,
        "raw_image_url": source_images[0] if source_images else None,
        "source_images": source_images,
        "source_blocks": {
            key: value
            for key, value in {
                "titre": title,
                "description": description,
                "ville": city,
                "departement": department,
                "code_postal": postal_code,
                "surface": surface,
                "surface_terrain": land_surface,
                "mise_a_prix": starting_price,
                "date_vente": sale_date,
                "page_text": raw_text,
            }.items()
            if value
        },
    }


def _first_detail(card: Tag) -> str | None:
    for node in card.select(".fr-card__detail"):
        text = clean_text(node.get_text(" ", strip=True))
        if text and re.search(r"\((?:\d{2,3}|\d{5}|2[AB]|O\d)\)", text):
            return text
    return None


def _location(text: str | None) -> tuple[str | None, str | None]:
    if not text:
        return None, None
    match = re.search(r"(.+?)\s*\((\d{2,3}|\d{5}|2[AB]|O\d)\)", text)
    if not match:
        return None, None
    code = match.group(2).replace("O", "0")
    department = extract_department(code) if len(code) == 5 else code
    return clean_text(match.group(1)), department


def _extract_sale_window(card: Tag) -> str | None:
    for node in card.select(".fr-card__detail"):
        text = clean_text(node.get_text(" ", strip=True))
        if text and re.search(r"\b\d{1,2}\b.*\b20\d{2}\b", text):
            return _normalize_sale_window(text)
    return None


def _extract_badge_surface(card: Tag) -> str | None:
    for node in card.select(".fr-badge"):
        text = clean_text(node.get_text(" ", strip=True))
        if not text:
            continue
        match = re.fullmatch(rf"{SURFACE_VALUE_PATTERN}\s*m(?:²|2)", text, flags=re.I)
        if match:
            return normalize_surface_number(match.group(1))
    return None


def _extract_land_surface(text: str | None) -> str | None:
    if not text:
        return None
    for pattern in (
        rf"\b(?:terrain|parcelle)\s+de\s+{SURFACE_VALUE_PATTERN}\s*m(?:²|2)\b",
        rf"\b(?:terrain|parcelle)\b.{{0,80}}?\b{SURFACE_VALUE_PATTERN}\s*m(?:²|2)\b",
    ):
        match = re.search(pattern, text, flags=re.I)
        if match:
            return normalize_surface_number(match.group(1))
    return None


def _extract_images(card: Tag, page_url: str) -> list[str]:
    urls: list[str] = []
    for image in card.find_all("img"):
        for candidate in html_image_candidates(image):
            src = clean_text(candidate)
            if not src:
                continue
            absolute = urljoin(page_url, src)
            if _looks_like_property_image(absolute) and absolute not in urls:
                urls.append(absolute)
    return urls


def _looks_like_property_image(url: str) -> bool:
    text = strip_accents(clean_text(url) or "").lower()
    if not re.search(r"\.(?:jpe?g|png|webp)(?:\?|$)", text):
        return False
    return not re.search(r"\b(?:logo|favicon|sprite|icon|picto|placeholder|avatar|loader)\b", text)


def _normalize_sale_window(text: str) -> str:
    for pattern in (
        r"\b\d{1,2}\s+au\s+(\d{1,2}\s+[A-Za-zÀ-ÖØ-öø-ÿ]+\s+20\d{2})\b",
        r"\b\d{1,2}\s+[A-Za-zÀ-ÖØ-öø-ÿ]+\s+au\s+(\d{1,2}\s+[A-Za-zÀ-ÖØ-öø-ÿ]+\s+20\d{2})\b",
    ):
        match = re.search(pattern, text, flags=re.I)
        if match:
            return clean_text(match.group(1)) or text
    return text


def _location_from_url(source_url: str) -> tuple[str | None, str | None]:
    match = re.search(rf"/([^/?#]+)-({FRENCH_POSTAL_CODE_PATTERN})(?=[-./_]|$)", source_url, flags=re.I)
    if not match:
        return None, None
    slug = match.group(1).rsplit("/", 1)[-1]
    city = _city_from_slug(slug)
    return city, match.group(2)


def _city_from_slug(slug: str) -> str | None:
    tokens = [token for token in slug.split("-") if token]
    while tokens and (tokens[0].lower() in URL_CITY_PREFIXES or re.fullmatch(r"\d+(?:m2|p|pieces?|euros?)", tokens[0])):
        tokens.pop(0)
    if not tokens:
        return None
    return " ".join(part.capitalize() for part in tokens)


def _slugify(value: str | None) -> str:
    text = strip_accents(clean_text(value) or "").lower()
    return re.sub(r"[^a-z0-9]+", "-", text).strip("-")


def _extract_after(text: str, pattern: str) -> str | None:
    match = re.search(pattern, text, flags=re.I)
    return clean_text(match.group(1)) if match else None


def _external_id(url: str) -> str:
    return url.rstrip("/").split("/")[-1] or url


def _node_text(node: Tag | None) -> str | None:
    return clean_text(node.get_text(" ", strip=True)) if node else None

from __future__ import annotations

import json
import logging
import re
from datetime import date, datetime, timedelta
from typing import Any
from urllib.parse import parse_qs, urljoin, urlparse

from bs4 import BeautifulSoup

from src.catalogue_proof import public_page_proof
from src.config import TARGET_DEPARTMENTS, load_settings
from src.french_dates import MONTH_NUMBERS, PARIS
from src.listing_location import extract_adresse_du_bien
from src.models import add_quality_flag
from src.normalize import clean_text, normalize_property_type
from src.occupancy_statements import occupancy_status_from_text
from src.raw_models import validate_raw_sales
from src.source_checkpoint import CheckpointSales
from src.sources.common import (
    ListPageFailures,
    PaginationCoverage,
    PoliteHttpClient,
    ScrapeResult,
    fetch_detail_html,
    in_collected_zone,
    inventory_errors,
    parse_html,
    should_fetch_detail,
    unique_dicts,
)
from src.sources.encheres_immobilieres_gap import STOP_REASON, ListPage, only_one_listing_never_shown
from src.sources.encheres_immobilieres_payload import extract_vente_payload, publishes_a_place, vente_fields
from src.sources.encheres_immobilieres_surface import extract_land_surface, extract_property_surface
from src.sources.image_candidates import html_image_candidates
from src.sources.listing_characteristics import known_detail_lacks_characteristics
from src.sources.source_features import merge_documents

BASE_URL = "https://encheresimmobilieres.fr"
LIST_URL = f"{BASE_URL}/biens-en-vente"
LOGGER = logging.getLogger(__name__)
SALE_ID_MARKER = r"\"id\":"
_SALE_NUMBER_RE = re.compile(r'\\?"id\\?":\s*(?:\\?")?(\d+)')
# Deux de ces champs font une annonce ; un avocat ou un filtre du site n'en porte pas deux.
_SALE_KEY_RE = re.compile(r'\\?"(titre|prix|dateVente|typeVente|codePostal|departement)\\?":')
_FLIGHT_BREAK_RE = re.compile(r'"\]\)\s*;?\s*</script>\s*<script[^>]*>\s*self\.__next_f\.push\(\[1,"')
_UNCLOSED_OBJECT_LENGTH = 4000
_SALE_LINK_RE = re.compile(r"/ventes/\d+")
_DEPARTMENT_CODE = r"(?:\d{2,3}|2[AB])"
_PLACE_RE = re.compile(rf"\b([A-ZÀ-Ÿ][A-ZÀ-Ÿ' -]+)\s+\(({_DEPARTMENT_CODE})\)")
# Des biens dans plusieurs communes : à la place de « VILLE (31) », la carte n'écrit que « Dépt. 31 ».
_SEVERAL_PLACES_RE = re.compile(rf"\b(?i:dépt)\.?\s*({_DEPARTMENT_CODE})(?=\s+(?i:mise\s+[àa]\s+prix)\b)")
_PRICED_BY_LOT_RE = re.compile(r"\bmise\s+[àa]\s+prix\s*:?\s*lots\s+multiples\b", re.I)
DETAIL_OVERRIDE_FIELDS = {
    "title",
    "description",
    "address",
    "postal_code",
    "surface_m2",
    "land_surface_m2",
    "starting_price_eur",
    "sale_date",
    "visit_dates",
    "lawyer_name",
    "lawyer_contact",
    "tribunal",
    "occupancy_status",
    "documents",
    "raw_image_url",
    "source_images",
    "raw_text",
    "source_blocks",
    "latitude",
    "longitude",
    "adjudication_price_eur",
    "status",
    "source_property_features",
    "priced_by_lot",
}
# Champs de la fiche qui remplacent ceux de la carte quand la fiche les publie.
DETAIL_AUTHORITATIVE_FIELDS = {
    "description", "visit_dates", "lawyer_contact", "tribunal", "occupancy_status",
    "lawyer_name", "sale_date", "adjudication_price_eur", "status", "priced_by_lot",
}
SHORT_MONTHS = {
    "JANV": "janvier",
    "FÉVR": "février",
    "FEVR": "février",
    "MARS": "mars",
    "AVR": "avril",
    "MAI": "mai",
    "JUIN": "juin",
    "JUIL": "juillet",
    "AOÛT": "août",
    "AOUT": "août",
    "SEPT": "septembre",
    "OCT": "octobre",
    "NOV": "novembre",
    "DÉC": "décembre",
    "DEC": "décembre",
}


def scrape_encheres_immobilieres_aquitaine_result(
    max_pages: int | None = None,
    known: dict[str, str] | None = None,
    known_details: dict[str, dict[str, Any]] | None = None,
) -> ScrapeResult:
    settings = load_settings()
    client = PoliteHttpClient(
        base_url=BASE_URL,
        user_agent=str(settings["user_agent"]),
        delay_seconds=float(settings["request_delay_seconds"]),
        timeout_seconds=float(settings["request_timeout_seconds"]),
        # This source has produced repeated connection timeouts in the audit.
        # Keep one retry for a transient edge failure, but do not spend the
        # full four-attempt budget before the collector can report an outage.
        max_attempts=2,
    )
    max_pages = max_pages or int(settings["encheres_immobilieres_max_pages"])

    errors: list[str] = []
    list_fetch_failures: list[dict[str, str]] = []
    detail_failures: list[dict[str, Any]] = []
    raw_sales: list[dict[str, Any]] = CheckpointSales()
    unlocated_urls: set[str] = set()
    pagination = PaginationCoverage()
    list_pages: list[ListPage] = []
    page_failures = ListPageFailures()
    for page_url in _list_urls(max_pages):
        try:
            html = client.get(page_url)
        except Exception as exc:
            LOGGER.error("EncheresImmobilieres list fetch failed for %s: %s", page_url, exc)
            errors.append(f"{page_url}: {exc}")
            list_fetch_failures.append({"url": page_url, "error": str(exc), "error_type": type(exc).__name__})
            if page_failures.must_stop(exc):
                break
            continue
        page_failures.page_read()
        page_sales, skipped_listings = _read_list_page(html)
        page_proof = public_page_proof("encheres_immobilieres", html, page_url)
        advertised_totals = page_proof.get("advertised_totals") or []
        expected_total = advertised_totals[0] if len(advertised_totals) == 1 else None
        page_urls = {
            str(sale.get("source_url"))
            for sale in page_sales
            if sale.get("source_url")
        }
        list_pages.append(
            ListPage(
                index=page_proof["page_index"],
                listings=frozenset(map(_external_id_from_url, page_urls)),
                skipped=skipped_listings,
                advertised_total=expected_total,
                advertised_last_pages=tuple(page_proof.get("advertised_last_pages") or ()),
            )
        )
        terminal = bool(
            page_sales
            and (
                page_proof.get("page_index") in set(page_proof.get("advertised_last_pages") or [])
                or (
                    expected_total is not None
                    and len(pagination.seen | page_urls) == expected_total
                )
            )
        )
        if not pagination.accept(page_sales, terminal=terminal, expected_total=expected_total):
            break
        for sale in page_sales:
            in_zone = in_collected_zone(sale.get("department"), TARGET_DEPARTMENTS)
            if in_zone:
                # A stored detail read before the structured extraction is read
                # again once, otherwise it would never carry its characteristics.
                if should_fetch_detail(sale, known) or known_detail_lacks_characteristics(sale, known_details):
                    sale.pop("_known_unchanged", None)
                    _enrich_sale_from_detail(client, sale, errors, detail_failures)
                raw_sales.append(sale)
            elif in_zone is None:
                unlocated_urls.add(str(sale.get("source_url")))
        if pagination.exhausted:
            break

    coverage = pagination.metrics()
    # Une annonce listée au département illisible n'est pas émise : l'inventaire n'est pas complet.
    coverage["coverage_complete"] = coverage["coverage_complete"] and not unlocated_urls
    coverage["unhandled_public_urls"] = sorted(unlocated_urls)
    coverage["list_fetch_failures"] = list_fetch_failures
    coverage["detail_failures"] = detail_failures
    coverage["detail_identity_mismatches"] = sum(
        failure.get("kind") == "identity_mismatch" for failure in detail_failures
    )
    coverage["list_pages"] = [page.summary() for page in list_pages]
    sales = validate_raw_sales("encheres_immobilieres", unique_dicts(raw_sales, "source_url"), errors)
    if not unlocated_urls and not inventory_errors(errors) and only_one_listing_never_shown(list_pages):
        coverage["scoped_inventory_complete"] = True
        coverage["stop_reason"] = STOP_REASON
    return ScrapeResult(
        sales,
        errors,
        {**getattr(client, "coverage_metrics", lambda: {})(), **coverage},
    )


def parse_encheres_immobilieres_html(html: str) -> list[dict[str, Any]]:
    return _read_list_page(html)[0]


def _read_list_page(html: str) -> tuple[list[dict[str, Any]], dict[str, str]]:
    """Les annonces lues, et celles que la page porte sans que nous sachions les lire (numéro et raison)."""
    items, skipped = _sale_objects(html)
    sales = [sale for item in items if (sale := _raw_sale(item))]
    rendered, unreadable_links = _rendered_listing_sales(html)
    sales = unique_dicts([*sales, *rendered], "source_url")
    read = {_external_id_from_url(sale["source_url"]) for sale in sales}
    skipped = {**unreadable_links, **skipped}
    return sales, {number: reason for number, reason in skipped.items() if number not in read}


def parse_encheres_immobilieres_detail_html(html: str, source_url: str) -> dict[str, Any]:
    soup = parse_html(html, "html.parser")
    # Le bloc « Consultez d'autres ventes » liste des ventes voisines (surface, prix, ville, tribunal) :
    # rien de ce qui le suit n'appartient à la fiche, il est coupé avant toute extraction.
    lines = _without_other_sales_block(_text_lines(soup))
    page_text = "\n".join(lines)
    compact_text = clean_text(page_text) or ""
    title = _detail_title(soup, lines)
    description = _without_template_placeholder(_detail_description(lines))
    address = _detail_asset_address(lines, compact_text)
    city, department = _city_department_from_text(" ".join(filter(None, (title, address))))
    if not department:
        city, department = _city_department_from_text(compact_text)
    postal_code = _extract_postal(address)
    visit_dates = _detail_visit_dates(lines, compact_text)
    lawyer_name, lawyer_contact = _detail_lawyer(lines, compact_text)
    tribunal = _extract_tribunal(compact_text)
    surface = extract_property_surface(title, description, compact_text)
    land_surface = extract_land_surface(description) or extract_land_surface(title, compact_text)
    price = _extract_price(compact_text)
    sale_date = _extract_sale_date(compact_text)
    external_id = _extract_after(compact_text, r"(?:Annonce\s*n°|Réf\.\s*annonce\s*:)\s*(\d+)")
    vente = extract_vente_payload(html, external_id or _external_id_from_url(source_url))
    structured = vente_fields(vente) if vente else None
    several_communes = bool(vente) and not publishes_a_place(vente)
    if several_communes:
        city = None  # biens dans plusieurs communes : le titre en nomme plusieurs, aucune n'est celle de la vente
    read = structured["fields"] if structured else {}
    documents = merge_documents(_detail_documents(soup, source_url), read.get("documents"))
    # La galerie de l'objet ``vente`` fait foi : le HTML mêle les vignettes des ventes
    # voisines, le visuel du département et le logo du journal de parution.
    source_images = read.get("source_images") or _detail_images(soup, source_url, external_id)
    visit_dates = read.get("visit_dates") or visit_dates
    lawyer_name = read.get("lawyer_name") or lawyer_name
    lawyer_contact = read.get("lawyer_contact") or lawyer_contact
    tribunal = read.get("tribunal") or tribunal
    sale_date = read.get("sale_date") or sale_date
    address = address or read.get("address")
    postal_code = postal_code or read.get("postal_code")
    raw_text = "\n".join(
        part
        for part in (
            title,
            f"Adresse: {address}" if address else None,
            f"Mise a prix: {price}" if price else None,
            f"Date de vente: {sale_date}" if sale_date else None,
            f"Tribunal: {tribunal}" if tribunal else None,
            description,
            f"Visites: {' | '.join(visit_dates)}" if visit_dates else None,
            f"Avocat: {lawyer_name}" if lawyer_name else None,
            f"Contact: {lawyer_contact}" if lawyer_contact else None,
            f"Documents: {'; '.join(document['label'] for document in documents)}" if documents else None,
        )
        if part
    )
    return {
        "source_name": "encheres_immobilieres",
        "source_url": source_url,
        "external_id": external_id or read.get("external_id") or _external_id_from_url(source_url),
        "department": department or read.get("department"),
        "city": city,
        "address": address,
        "postal_code": postal_code,
        # Le titre, la nature publiée par la source, puis la description du bien ; jamais le texte de la page
        # (en-tête de l'avocat, « Maison de l'Avocat », ventes voisines) : sans eux, le type reste absent.
        "property_type": _property_type_from_text(title, *(read.get("property_types") or ()), description),
        "title": title,
        "description": description,
        "surface_m2": surface,
        "land_surface_m2": land_surface,
        "starting_price_eur": price,
        # Un prix d'ensemble publié l'emporte ; sans l'un ni l'autre, la carte garde ce qu'elle dit.
        "priced_by_lot": False
        if several_communes and read.get("starting_price_eur")
        else _priced_by_lot(compact_text, several_communes),
        "sale_date": sale_date,
        "visit_dates": visit_dates,
        "lawyer_name": lawyer_name,
        "lawyer_contact": lawyer_contact,
        "tribunal": tribunal,
        "occupancy_status": _occupancy_status(description, compact_text),
        "documents": documents,
        "raw_image_url": source_images[0] if source_images else None,
        "source_images": source_images,
        "raw_text": raw_text or page_text,
        "latitude": read.get("latitude"),
        "longitude": read.get("longitude"),
        "adjudication_price_eur": read.get("adjudication_price_eur"),
        **({"status": "adjudicated"} if read.get("adjudication_price_eur") else {}),
        "source_property_features": structured["source_property_features"] if structured else {},
        "source_blocks": {
            **(structured["source_blocks"] if structured else {}),
            **{
            key: value
            for key, value in {
                "titre": title,
                "description": description,
                "adresse": address,
                "code_postal": postal_code,
                "ville": city,
                "departement": department,
                "surface": surface,
                "surface_terrain": land_surface,
                "mise_a_prix": price,
                "date_vente": sale_date,
                "visites": " | ".join(visit_dates) if visit_dates else None,
                "avocat": lawyer_name,
                "contact_avocat": lawyer_contact,
                "tribunal": tribunal,
                "occupation": _occupancy_status(description, compact_text),
                "documents": "; ".join(document["label"] for document in documents if document.get("label"))
                or None,
                "page_text": page_text,
            }.items()
            if value not in (None, "", [], {})
            },
        },
    }


def _enrich_sale_from_detail(
    client: PoliteHttpClient,
    sale: dict[str, Any],
    errors: list[str],
    detail_failures: list[dict[str, Any]] | None = None,
) -> None:
    source_url = str(sale.get("source_url") or "")
    if not source_url.startswith(BASE_URL):
        return
    html = fetch_detail_html(client, sale, errors, label="EncheresImmobilieres")
    if html is None:
        return
    detail = parse_encheres_immobilieres_detail_html(html, source_url)
    listing_external_id = _identity_value(sale.get("external_id"))
    detail_external_id = _identity_value(detail.get("external_id"))
    if listing_external_id and detail_external_id and listing_external_id != detail_external_id:
        mismatch = {
            "kind": "identity_mismatch",
            "source_url": source_url,
            "listing_external_id": listing_external_id,
            "detail_external_id": detail_external_id,
        }
        if detail_failures is not None:
            detail_failures.append(mismatch)
        sale["_detail_fetch_failed"] = True
        sale["source_detail_status"] = "failed"
        sale["source_detail_failure_reason"] = "identity_mismatch"
        sale["source_identity_mismatch"] = mismatch
        quality_flags = list(sale["quality_flags"]) if isinstance(sale.get("quality_flags"), list) else []
        add_quality_flag(quality_flags, "source_identity_mismatch")
        sale["quality_flags"] = quality_flags
        LOGGER.warning(
            "EncheresImmobilieres detail identity mismatch for %s: listing=%s detail=%s",
            source_url,
            listing_external_id,
            detail_external_id,
        )
        return
    if (detail.get('title') or detail.get('description')) and any(
        detail.get(key) for key in ('address', 'city', 'starting_price_eur', 'surface_m2', 'documents')
    ):
        sale['source_detail_status'] = 'complete'
    for key in DETAIL_OVERRIDE_FIELDS:
        value = detail.get(key)
        if value in (None, "", []):
            continue
        if key == "source_blocks":
            existing_blocks = sale.get("source_blocks") if isinstance(sale.get("source_blocks"), dict) else {}
            sale["source_blocks"] = {**existing_blocks, **value}
            continue
        if key == "documents":
            sale[key] = merge_documents(sale.get(key), value)
            continue
        if key == "source_images":
            sale[key] = _merge_text_values(sale.get(key), value)
            if not sale.get("raw_image_url") and sale[key]:
                sale["raw_image_url"] = sale[key][0]
            continue
        if key == "raw_image_url":
            if not sale.get(key):
                sale[key] = value
            continue
        if key == "source_property_features" and isinstance(value, dict):
            existing = sale.get(key) if isinstance(sale.get(key), dict) else {}
            sale[key] = {**existing, **value}
            continue
        if key == "raw_text" and sale.get("raw_text"):
            sale[key] = f"{sale['raw_text']}\n{value}"
        elif not sale.get(key) or key in DETAIL_AUTHORITATIVE_FIELDS:
            sale[key] = value


def _identity_value(value: object) -> str | None:
    text = clean_text(value)
    return text.casefold() if text else None


def _rendered_listing_sales(html: str) -> tuple[list[dict[str, Any]], dict[str, str]]:
    soup = parse_html(html, "html.parser")
    sales: list[dict[str, Any]] = []
    unreadable: dict[str, str] = {}
    for link in soup.find_all("a", href=True):
        href = str(link.get("href") or "")
        if not _SALE_LINK_RE.search(href):
            continue
        source_url = urljoin(BASE_URL, href)
        text = _listing_link_text(link)
        sale = _raw_sale_from_listing_text(text, source_url)
        if sale:
            sales.append(sale)
        else:
            unreadable[_external_id_from_url(source_url)] = "unreadable_link"
    return sales, unreadable


def _priced_by_lot(text: str, several_communes: bool) -> bool | None:
    """« LOTS MULTIPLES » à la place du montant : chaque lot a sa mise à prix. ``None`` : le texte n'en dit rien."""
    # Les ventes situées dans une seule commune attendent une décision : leur affichage ne change pas.
    return True if several_communes and _PRICED_BY_LOT_RE.search(text) else None


def _listing_link_text(link: Any) -> str | None:
    text = clean_text(link.get_text(" ", strip=True))
    if text and "mise" in text.lower():
        return text
    container = link.find_parent(["article", "li", "div"])
    if container is None:
        return text
    container_text = clean_text(container.get_text(" ", strip=True))
    return container_text if container_text and "mise" in container_text.lower() else text


def _raw_sale_from_listing_text(text: str | None, source_url: str) -> dict[str, Any] | None:
    raw_text = clean_text(re.sub(r"\bVoir\s+le\s+bien\b", "", text or "", flags=re.I))
    if not raw_text:
        return None
    several_places = _SEVERAL_PLACES_RE.search(raw_text)
    city, department = (None, several_places.group(1)) if several_places else _city_department_from_text(raw_text)
    if not department:
        return None
    title = _listing_title(raw_text)
    price = _extract_price(raw_text)
    sale_date = _list_sale_date(raw_text)
    tribunal = _extract_tribunal(raw_text)
    surface = extract_property_surface(title, raw_text)
    land_surface = extract_land_surface(title, raw_text)
    return {
        "source_name": "encheres_immobilieres",
        "source_url": source_url,
        "external_id": _external_id_from_url(source_url),
        "department": department,
        "city": city,
        "property_type": _property_type_from_text(title, raw_text),
        "title": title,
        "description": raw_text,
        "surface_m2": surface,
        "land_surface_m2": land_surface,
        "starting_price_eur": price,
        **({"priced_by_lot": True} if _priced_by_lot(raw_text, bool(several_places)) else {}),
        "sale_date": sale_date,
        "tribunal": tribunal,
        "documents": [],
        "raw_text": raw_text,
        "source_blocks": {
            key: value
            for key, value in {
                "titre": title,
                "description": raw_text,
                "ville": city,
                "departement": department,
                "surface": surface,
                "surface_terrain": land_surface,
                "mise_a_prix": price,
                "date_vente": sale_date,
                "tribunal": tribunal,
                "page_text": raw_text,
            }.items()
            if value not in (None, "", [], {})
        },
    }


def _text_lines(soup: BeautifulSoup) -> list[str]:
    return [line for line in (clean_text(part) for part in soup.get_text("\n", strip=True).splitlines()) if line]


_OTHER_SALES_MARKER = re.compile(r"^consultez\s+d['’\u02bc]autres\s+ventes\b", re.I)


def _without_other_sales_block(lines: list[str]) -> list[str]:
    """Coupe les lignes à la première ligne « Consultez d'autres ventes … » (ventes voisines)."""
    for index, line in enumerate(lines):
        if _OTHER_SALES_MARKER.match(line):
            return lines[:index]
    return lines


def _detail_documents(soup: BeautifulSoup, source_url: str) -> list[dict[str, str]]:
    # Propre au site : quels liens de la fiche sont des pièces, et leur libellé. La fusion des pièces est
    # commune aux sources (source_features.merge_documents).
    documents: list[dict[str, str]] = []
    for link in soup.find_all("a", href=True):
        href = str(link.get("href") or "")
        text = clean_text(link.get_text(" ", strip=True))
        # Le libellé de repli (« document ») ne doit pas faire passer le lien d'accueil
        # ou une icône sans texte pour une pièce jointe.
        if not _looks_like_document_link(href, text):
            continue
        label = text or href.rstrip("/").rsplit("/", 1)[-1] or "document"
        documents.append(
            {
                "label": label,
                "url": urljoin(source_url, href),
                "type": "pdf" if ".pdf" in href.lower() else "document",
            }
        )
    return merge_documents([], documents)


def _detail_images(soup: BeautifulSoup, source_url: str, external_id: str | None = None) -> list[str]:
    images: list[str] = []
    for selector in ("meta[property='og:image']", "meta[name='twitter:image']"):
        for node in soup.select(selector):
            _append_image(images, node.get("content"), source_url)
    for image in soup.find_all("img"):
        for candidate in html_image_candidates(image):
            _append_image(images, candidate, source_url)
    sale_id = external_id or _external_id_from_url(source_url)
    return [url for url in _merge_text_values([], images) if _photo_of_sale(url, sale_id)]


def _photo_of_sale(url: str, sale_id: str | None) -> bool:
    """Écarte les vignettes des autres ventes affichées sur la fiche (« /photos/AAAA/MM/<id>-n »)."""
    match = re.search(r"/images/photos/\d{4}/\d{2}/(\d+)-\d+", url)
    return not match or not sale_id or match.group(1) == str(sale_id)


def clean_encheres_immobilieres_images(urls: object, sale_id: str | None) -> list[str]:
    """Images stockées sans visuel de département, logo de journal ni photo d'une autre vente."""
    kept: list[str] = []
    for value in urls if isinstance(urls, list) else []:
        candidate: list[str] = []
        _append_image(candidate, value)
        if candidate and _photo_of_sale(candidate[0], sale_id):
            kept.append(candidate[0])
    return _merge_text_values([], kept)


def refresh_encheres_immobilieres_raw_sale(raw_sale: dict[str, Any]) -> bool:
    """Relecture sans réseau : retire les images génériques gardées par l'ancienne lecture.

    Le texte stocké d'une fiche ne contient pas l'objet ``vente`` (pièces jointes,
    galerie) : ces données arrivent à la prochaine collecte de la fiche.
    """
    if str(raw_sale.get("source_name") or "") != "encheres_immobilieres":
        return False
    sale_id = clean_text(raw_sale.get("external_id")) or _external_id_from_url(str(raw_sale.get("source_url") or ""))
    images = clean_encheres_immobilieres_images(raw_sale.get("source_images"), sale_id)
    current = clean_text(raw_sale.get("raw_image_url"))
    kept_current = clean_encheres_immobilieres_images([current], sale_id) if current else []
    changed = images != raw_sale.get("source_images") or (current and kept_current != [current])
    raw_sale["source_images"] = images
    raw_sale["raw_image_url"] = (kept_current or images or [None])[0]
    return bool(changed)


def _looks_like_document_link(href: str, label: str | None) -> bool:
    text = _normalize_text(f"{href} {label or ''}")
    return bool(
        ".pdf" in text
        or re.search(
            r"\b(?:documents?|dossiers?|cahiers?|conditions?|diagnostics?|annexes?|"
            r"pv|pvd|proces\s+verbal|proces-verbal|descriptif|telecharg\w*|download\w*)\b",
            text,
        )
    )


def _merge_text_values(existing: object, incoming: object) -> list[str]:
    values: list[object] = []
    values.extend(existing if isinstance(existing, list) else [existing])
    values.extend(incoming if isinstance(incoming, list) else [incoming])
    merged: list[str] = []
    seen: set[str] = set()
    for value in values:
        text = clean_text(value)
        if not text:
            continue
        key = text.casefold()
        if key in seen:
            continue
        seen.add(key)
        merged.append(text)
    return merged


def _append_image(images: list[str], value: object | None, base_url: str = BASE_URL) -> None:
    image_url = clean_text(value)
    if not image_url or image_url.startswith(("data:", "#")):
        return
    absolute = urljoin(base_url, image_url)
    parsed = urlparse(absolute)
    if parsed.path == "/_next/image":
        # Variante redimensionnée par Next.js : l'image d'origine est dans ``url``.
        original = parse_qs(parsed.query).get("url", [None])[0]
        if not original:
            return
        absolute = urljoin(base_url, original)
    lowered = absolute.lower()
    if re.search(r"\.(?:pdf|svg|ico)(?:$|[?#&])", lowered):
        return
    if not re.search(r"\.(?:avif|jpe?g|png|webp)(?:$|[?#&])", lowered):
        return
    # Visuel générique du département, logos des journaux de parution, icônes du site.
    if any(marker in lowered for marker in (
        "logo", "favicon", "icon-", "/_next/static/", "/assets/", "/images/departements/", "journaux_vae", "/img/",
    )):
        return
    images.append(absolute)


def _detail_title(soup: BeautifulSoup, lines: list[str]) -> str | None:
    heading = soup.find(["h1", "h2"])
    title = clean_text(heading.get_text(" ", strip=True)) if heading else None
    if title:
        return title
    for line in lines:
        if re.search(rf"\({_DEPARTMENT_CODE}\)", line) and not line.lower().startswith(("vente", "adresse")):
            return line
    return None


def _detail_description(lines: list[str]) -> str | None:
    start = _line_index(lines, "Descriptif du bien")
    if start is None:
        start = _line_index(lines, "Réf. annonce")
    if start is None:
        return None
    parts: list[str] = []
    for line in lines[start + 1 :]:
        normalized = _normalize_text(line)
        if normalized.startswith(
            (
                "avocat poursuivant",
                "informations sommaires",
                "imprimer",
                "partager",
                "descriptionlocalisation",
                "telechargez",
                "agenda des ventes",
            )
        ):
            break
        if normalized in {"mise a prix", "adresse du bien", "date de mise en vente", "adresse de la vente"}:
            continue
        parts.append(line)
    return clean_text(" ".join(parts))


def _detail_asset_address(lines: list[str], compact_text: str) -> str | None:
    if _line_index(lines, "Adresse du bien") is not None:
        # Les libellés de la page précèdent leurs valeurs (prix, puis voie, « , », code postal, commune) :
        # la ligne qui suit « Adresse du bien » est le prix, pas l'adresse. Le texte libre ci-dessous
        # contient l'adresse de l'avocat ou du tribunal : on ne s'y replie pas quand le bloc existe.
        return extract_adresse_du_bien(lines)
    for line in lines:
        match = re.search(rf"^(?:À|A)\s+[A-ZÀ-Ÿ' -]+\s+\({_DEPARTMENT_CODE}\),\s*(.+)$", line)
        if match:
            return clean_text(match.group(1))
    match = re.search(rf"\b(?:À|A)\s+[A-ZÀ-Ÿ' -]+\s+\({_DEPARTMENT_CODE}\),\s*([^.\n]+)", compact_text)
    if match:
        return clean_text(match.group(1))
    match = re.search(r"\b([^.\n,]+,\s*\d{5}\s+[A-ZÀ-Ÿ' -]+)\b", compact_text)
    return clean_text(match.group(1)) if match else None


def _detail_visit_dates(lines: list[str], compact_text: str) -> list[str]:
    visits: list[str] = []
    visit = _line_after_label(lines, "Visite(s) du bien") or _line_after_label(lines, "Dates des visites")
    if visit:
        visits.append(visit)
    for match in re.finditer(
        r"\b(?:le\s+)?((?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\s+\d{1,2}\s+[A-Za-zÀ-ÿ]+\s+\d{4}\s+de\s+\d{1,2}\s*H?\s*(?:\d{2})?\s*[àa]\s+\d{1,2}\s*H?\s*(?:\d{2})?)",
        compact_text,
        re.I,
    ):
        candidate = clean_text(match.group(1))
        if candidate and candidate not in visits:
            visits.append(candidate)
    return visits


def _detail_lawyer(lines: list[str], compact_text: str) -> tuple[str | None, str | None]:
    contact = _extract_phone(compact_text) or _extract_email(compact_text)
    index = _line_index(lines, "Avocat poursuivant")
    if index is not None:
        for line in lines[index + 1 : index + 5]:
            if line and not re.search(r"^(?:\d|T[ée]l|Email|Fax|Informations sommaires)", line, re.I):
                return clean_text(line), contact
    match = re.search(r"\b((?:SCP|SELARL|SELAS|Ma[îi]tre|Me)\b[^.\n]{3,120})", compact_text, re.I)
    return (clean_text(match.group(1)) if match else None), contact


def _line_after_label(lines: list[str], label: str) -> str | None:
    index = _line_index(lines, label)
    if index is None:
        return None
    for line in lines[index + 1 : index + 4]:
        if clean_text(line) and _normalize_text(line) != _normalize_text(label):
            return clean_text(line)
    return None


def _line_index(lines: list[str], label: str) -> int | None:
    normalized_label = _normalize_text(label)
    for index, line in enumerate(lines):
        if _normalize_text(line).startswith(normalized_label):
            return index
    return None


def _listing_title(text: str) -> str | None:
    body = re.sub(r"^\d{1,2}\s+[A-ZÉÈÊÀÂÎÏÔÛÙÇ]{3,}\s+", "", text, flags=re.I)
    body = re.split(r"\bMise\s+[àa]\s+prix\b", body, maxsplit=1, flags=re.I)[0]
    body = re.sub(
        r"^(?:maison|appartement|propri[ée]t[ée]|terrain|parcelles?\s+de\s+terre|parcelles?|magasin|villa|immeuble|parking)\s+",
        "",
        body,
        flags=re.I,
    )
    if place := _SEVERAL_PLACES_RE.search(text):
        body = body.partition(place.group(0))[0]
    elif city_matches := list(_PLACE_RE.finditer(body)):
        body = body[: city_matches[-1].start()]
    return clean_text(body)


def _city_department_from_text(text: str) -> tuple[str | None, str | None]:
    matches = list(_PLACE_RE.finditer(text))
    if not matches:
        return None, None
    city = clean_text(matches[-1].group(1))
    city = clean_text(re.split(r"\b[àa]\s+", city or "")[-1])
    return (city.title() if city and city.isupper() else city), matches[-1].group(2)


def _extract_postal(text: str | None) -> str | None:
    match = re.search(r"\b(\d{5})\b", text or "")
    return match.group(1) if match else None


def _extract_price(text: str | None) -> str | None:
    match = re.search(r"\bMise\s+[àa]\s+prix\s*:?\s*([0-9][0-9\s.,]+)\s*€", text or "", re.I)
    return clean_text(match.group(1)) if match else None


def _extract_sale_date(text: str | None) -> str | None:
    patterns = (
        r"\bDate\s+de\s+la\s+vente\s*:?\s*((?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)?\s*\d{1,2}\s+[A-Za-zÀ-ÿ]+\s+\d{4}\s+[àa]\s+\d{1,2}h\d{0,2})",
        r"\bDate\s+de\s+mise\s+en\s+vente\s*:?\s*((?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)?\s*\d{1,2}\s+[A-Za-zÀ-ÿ]+\s+\d{4}\s+[àa]\s+\d{1,2}h\d{0,2})",
        r"\bAdjudication\s+le\s+(\d{1,2}\s+[A-Za-zÀ-ÿ]+\s+\d{4}\s+[àa]\s+\d{1,2}h\d{0,2})",
    )
    for pattern in patterns:
        match = re.search(pattern, text or "", re.I)
        if match:
            return clean_text(match.group(1))
    return None


PAST_SALE_TOLERANCE = timedelta(days=30)


def _paris_today() -> date:
    return datetime.now(PARIS).date()


def _list_sale_date(text: str | None) -> str | None:
    match = re.search(r"^\s*(\d{1,2})\s+([A-ZÉÈÊÀÂÎÏÔÛÙÇ]{3,})\b", text or "", re.I)
    if not match:
        return None
    month = SHORT_MONTHS.get(_normalize_text(match.group(2)).upper())
    if not month:
        return None
    day = int(match.group(1))
    month_number = MONTH_NUMBERS[month]
    # The card gives no year. Keep the nearest year that is not more than
    # PAST_SALE_TOLERANCE in the past, so a hearing held a few weeks ago is not
    # pushed to next year (and so reported upcoming).
    oldest = _paris_today() - PAST_SALE_TOLERANCE
    year = None
    for candidate_year in range(oldest.year, oldest.year + 3):
        try:
            candidate = date(candidate_year, month_number, day)
        except ValueError:
            continue
        if candidate >= oldest:
            year = candidate_year
            break
    if year is None:
        return None
    return f"{day} {month} {year}"


def _extract_tribunal(text: str | None) -> str | None:
    match = re.search(
        r"\bTribunal\s+Judiciaire\s+de\s+([A-Za-zÀ-ÿ' -]+?)(?:\s+-|\s+Voir\s+le\s+bien|\s+Date\b|\s+Adresse\b|$)",
        text or "",
        re.I,
    )
    if not match:
        return None
    city = clean_text(match.group(1))
    return f"Tribunal Judiciaire de {city}" if city else None


def _extract_after(text: str | None, pattern: str) -> str | None:
    match = re.search(pattern, text or "", re.I)
    return clean_text(match.group(1)) if match else None


def _extract_phone(text: str | None) -> str | None:
    match = re.search(r"\b(?:0|\+33\s?)[1-9](?:[\s.()-]?\d{2}){4}\b", text or "")
    return clean_text(match.group(0)) if match else None


def _extract_email(text: str | None) -> str | None:
    match = re.search(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", text or "", re.I)
    return clean_text(match.group(0)) if match else None


def _property_type_from_text(*values: object) -> str | None:
    """Type (``apartment``, ``house``…) nommé par le premier texte qui en nomme un, le titre avant le reste.

    La table des types est celle de la normalisation (``normalize_property_type``), seule à les lire.
    """
    for value in values:
        property_type = normalize_property_type(value)
        if property_type not in {"other", "unknown"}:
            return property_type
    return None


def _external_id_from_url(source_url: str) -> str:
    match = re.search(r"/ventes/(\d+)", source_url)
    return match.group(1) if match else source_url.rstrip("/").rsplit("/", 1)[-1]


def _normalize_text(value: object | None) -> str:
    text = clean_text(value) or ""
    return (
        text.lower()
        .replace("é", "e")
        .replace("è", "e")
        .replace("ê", "e")
        .replace("à", "a")
        .replace("â", "a")
        .replace("î", "i")
        .replace("ï", "i")
        .replace("ô", "o")
        .replace("û", "u")
        .replace("ù", "u")
        .replace("ç", "c")
    )


def _sale_objects(html: str) -> tuple[list[dict[str, Any]], dict[str, str]]:
    """Les annonces transmises au navigateur, et pourquoi chaque autre a été écartée (par numéro d'annonce)."""
    objects: list[dict[str, Any]] = []
    skipped: dict[str, str] = {}
    for candidate in _sale_json_candidates(html):
        looks_like_a_sale = len(set(_SALE_KEY_RE.findall(candidate))) >= 2
        item = _decoded_object(candidate)
        # Sans titre, seule une adresse au numéro de l'annonce (« 5-maison ») prouve que l'objet est une vente.
        numbered = item is not None and re.match(rf"{re.escape(str(item.get('id')))}(?:-|$)", str(item.get("url") or ""))
        if item is not None and item.get("url") and (clean_text(item.get("titre")) or (looks_like_a_sale and numbered)):
            objects.append(item)
        elif looks_like_a_sale:
            number = _SALE_NUMBER_RE.search(candidate)
            key = number.group(1) if number else f"unnumbered-{len(skipped)}"
            skipped[key] = (
                "invalid_json" if item is None else "untitled_without_numbered_url" if item.get("url") else "missing_url"
            )
    return objects, skipped


def _decoded_object(candidate: str) -> dict[str, Any] | None:
    for decode in (lambda text: json.loads(json.loads(f'"{text}"')), json.loads):
        try:
            item = decode(candidate)
        except json.JSONDecodeError:
            continue
        return item if isinstance(item, dict) else None
    return None


def _sale_json_candidates(html: str) -> list[str]:
    # Next.js coupe son flux n'importe où : une annonce peut commencer dans un bloc et finir dans le suivant.
    html = _FLIGHT_BREAK_RE.sub("", html)
    candidates: list[str] = []
    index = 0
    while (marker_index := html.find(SALE_ID_MARKER, index)) != -1:
        index = marker_index + len(SALE_ID_MARKER)
        start = html.rfind("{", 0, marker_index)
        end = _json_object_end(html, start) if start != -1 else None
        while end is not None and end <= marker_index:
            # Un objet déjà refermé (« avocat ») précède le numéro : l'annonce commence plus haut.
            start = html.rfind("{", 0, start)
            end = _json_object_end(html, start) if start != -1 else None
        if start == -1:
            continue
        candidates.append(html[start : end or start + _UNCLOSED_OBJECT_LENGTH])
        index = max(index, end or 0)
    return candidates


def _json_object_end(text: str, start: int) -> int | None:
    depth = 0
    in_string = False
    escaped = False
    for index in range(start, len(text)):
        char = text[index]
        if escaped:
            escaped = False
            continue
        if char == "\\":
            escaped = True
            continue
        if char == '"':
            in_string = not in_string
            continue
        if in_string:
            continue
        if char == "{":
            depth += 1
        elif char == "}":
            depth -= 1
            if depth == 0:
                return index + 1
    return None


def _raw_sale(item: dict[str, Any]) -> dict[str, Any] | None:
    slug = str(item.get("url") or "")
    if not slug:
        return None
    description = _without_template_placeholder(_html_text(item.get("complement"))) or _without_template_placeholder(
        clean_text(item.get("description"))
    )
    lawyer = item.get("avocat") if isinstance(item.get("avocat"), dict) else {}
    title = clean_text(item.get("titre"))  # absent, il vient de la fiche ; l'adresse web ferait inventer des surfaces
    address = _join_address(item.get("adresse"), item.get("codePostal"), item.get("ville"))
    visit_dates = [clean_text(item.get("complementVisite"))] if clean_text(item.get("complementVisite")) else []
    lawyer_name = clean_text(lawyer.get("nom") or item.get("entete"))
    lawyer_contact = clean_text(lawyer.get("tel") or lawyer.get("email"))
    surface = extract_property_surface(title, description)
    land_surface = extract_land_surface(title, description, clean_text(item.get("complement")), clean_text(item.get("ccv")))
    rooms_count = _extract_rooms(title)
    occupancy_status = _occupancy_status(description, clean_text(item.get("description")), clean_text(item.get("complement")))
    source_images = _payload_images(item)
    adjudication_price = item.get("prixAdjudication")
    raw_text = "\n".join(
        filter(
            None,
            (
                title,
                address,
                description,
                _extract_tribunal(clean_text(item.get("tribunal")) or ""),
                clean_text(item.get("entete")),
                clean_text(item.get("ccv")),
                clean_text(item.get("complementVisite")),
            ),
        )
    )
    return {
        "source_name": "encheres_immobilieres",
        "source_url": urljoin(BASE_URL, f"/ventes/{slug}"),
        "external_id": str(item.get("id") or slug),
        "department": clean_text(item.get("departement")),
        "city": clean_text(item.get("ville")),
        "address": address,
        "postal_code": clean_text(item.get("codePostal")),
        "property_type": _property_type(item),
        "title": title,
        "description": description,
        "surface_m2": surface,
        "land_surface_m2": land_surface,
        "rooms_count": rooms_count,
        "starting_price_eur": item.get("prix"),
        "adjudication_price_eur": adjudication_price,
        "sale_date": _date_value(item.get("dateVente")),
        "visit_dates": visit_dates,
        "lawyer_name": lawyer_name,
        "lawyer_contact": lawyer_contact,
        "tribunal": _extract_tribunal(" ".join(str(item.get(key) or "") for key in ("tribunal", "lieuVente", "adresseVente", "ccv"))),
        "latitude": item.get("latitude"),
        "longitude": item.get("longitude"),
        "occupancy_status": occupancy_status,
        "status": _sale_status(adjudication_price, item.get("termine") or item.get("terminee")),
        "documents": [],
        "raw_image_url": source_images[0] if source_images else None,
        "source_images": source_images,
        "raw_text": raw_text,
        "source_blocks": {
            key: value
            for key, value in {
                "titre": title,
                "description": description,
                "adresse": address,
                "code_postal": clean_text(item.get("codePostal")),
                "ville": clean_text(item.get("ville")),
                "departement": clean_text(item.get("departement")),
                "type_vente": clean_text(item.get("typeVente")),
                "surface": surface,
                "surface_terrain": land_surface,
                "nb_pieces": rooms_count,
                "mise_a_prix": item.get("prix"),
                "prix_adjudication": adjudication_price,
                "date_vente": _date_value(item.get("dateVente")),
                "visites": " | ".join(visit_dates) if visit_dates else None,
                "avocat": lawyer_name,
                "contact_avocat": lawyer_contact,
                "tribunal": _extract_tribunal(" ".join(str(item.get(key) or "") for key in ("tribunal", "lieuVente", "adresseVente", "ccv"))),
                "occupation": occupancy_status,
                "ccv": clean_text(item.get("ccv")),
                "page_text": raw_text,
            }.items()
            if value not in (None, "", [], {})
        },
    }


def _payload_images(item: dict[str, Any]) -> list[str]:
    images: list[str] = []
    media_keys = {
        "image",
        "imageurl",
        "image_url",
        "photo",
        "photourl",
        "photo_url",
        "photos",
        "images",
        "medias",
        "media",
        "multimedias",
        "thumbnail",
        "thumb",
        "visuel",
        "lots",
        "url",
        "src",
        "path",
    }

    def collect(value: object, *, media_context: bool = False) -> None:
        if isinstance(value, str):
            if media_context:
                _append_image(images, value)
            return
        if isinstance(value, list):
            for nested in value:
                collect(nested, media_context=media_context)
            return
        if not isinstance(value, dict):
            return
        for key, nested in value.items():
            normalized_key = str(key).replace("-", "_").lower()
            nested_media_context = media_context or normalized_key in media_keys or any(
                marker in normalized_key for marker in ("image", "photo", "media", "visuel")
            )
            collect(nested, media_context=nested_media_context)

    for key in media_keys:
        if key in item:
            collect(item[key], media_context=True)
    for key, value in item.items():
        normalized_key = str(key).replace("-", "_").lower()
        if any(marker in normalized_key for marker in ("image", "photo", "media", "visuel")):
            collect(value, media_context=True)
    return _merge_text_values([], images)


def _list_urls(max_pages: int) -> list[str]:
    urls = [LIST_URL]
    for page in range(2, max_pages + 1):
        urls.append(f"{LIST_URL}?page={page}")
    return urls


def _html_text(value: Any) -> str | None:
    text = clean_text(value)
    if not text:
        return None
    return clean_text(parse_html(text, "html.parser").get_text(" ", strip=True))


def _without_template_placeholder(value: str | None) -> str | None:
    text = clean_text(value)
    if text and re.fullmatch(r"\$[a-z0-9][a-z0-9_]*", text, re.I):
        return None
    return text


def _property_type(item: dict[str, Any]) -> str | None:
    title = clean_text(item.get("titre")) or ""
    match = re.search(r"\b(appartement|maison|villa|terrain|parking|stationnement|immeuble|parcelle)", title, re.I)
    return match.group(1) if match else clean_text(item.get("typeVente"))


def _extract_rooms(title: Any) -> int | None:
    # Nombre de pièces déduit du titre : "2P", "T3", "F4"…
    text = clean_text(title) or ""
    match = re.search(r"\b(\d{1,2})\s*[Pp]\b", text) or re.search(r"\b[TF]\s?(\d{1,2})\b", text)
    if not match:
        return None
    value = int(match.group(1))
    return value if 1 <= value <= 20 else None


def _date_value(value: Any) -> str | None:
    text = clean_text(value)
    return text[2:] if text and text.startswith("$D") else text


def _sale_status(adjudication_price: object | None, ended: object | None) -> str:
    if adjudication_price not in (None, ""):
        return "adjudicated"
    return "past" if ended else "upcoming"


def _occupancy_status(*values: str | None) -> str | None:
    # « occupés par la partie saisie » (propriétaire), « Le locataire a quitté les lieux » (libre) : 03/11/2026.
    return occupancy_status_from_text(*values)


def _join_address(address: Any, postal_code: Any, city: Any) -> str | None:
    parts = [clean_text(address), clean_text(postal_code), clean_text(city)]
    return ", ".join(part for part in parts if part) or None

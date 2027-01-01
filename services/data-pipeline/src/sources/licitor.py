from __future__ import annotations

import itertools
import logging
import re
from collections import Counter, deque
from typing import Any
from urllib.parse import urljoin, urlparse

from bs4 import BeautifulSoup

from src.base_reads import PAGE_DESCRIBED_KEY
from src.catalogue_proof import CatalogueEvidence
from src.config import FRENCH_POSTAL_CODE_PATTERN, TARGET_DEPARTMENTS, load_settings
from src.french_dates import MONTH_PATTERN
from src.internal_contact_readings import partially_read
from src.models import INTERNAL_CONTACTS_KEY
from src.normalize import (
    clean_text,
    extract_department,
)
from src.raw_models import validate_raw_sales
from src.source_checkpoint import CheckpointSales
from src.sources.common import (
    DetailReadError,
    PoliteHttpClient,
    ScrapeResult,
    extract_cloudflare_emails,
    extract_surface,
    is_allowed_origin_url,
    parse_html,
    source_budget_deadline,
    source_budget_expired,
)
from src.sources.image_candidates import html_image_candidates
from src.sources.licitor_extraction import (
    HEARING_RE,
    LAWYER_TITLE_RE,
    apply_licitor_fields,
    dedupe_licitor_images,
    extract_licitor_fields,
    french_date,
    licitor_department,
    professional_role,
    title_quality,
)
from src.sources.licitor_lots import apply_licitor_lot
from src.sources.licitor_lots import postal_code_from_arrondissement as _postal_code_from_arrondissement
from src.sources.licitor_lots import text_facts as licitor_text_facts
from src.sources.professional_contact import fold
from src.sources.protected_emails import decoding_enabled, keeps_professional_email, registry_role
from src.sources.source_features import normalize_document_text as _normalize_document_text
from src.timestamps import NEW_HEARING, SALE_DATE_ROLE

BASE_URL = "https://www.licitor.com"
ALLOWED_ORIGINS = (BASE_URL, "https://licitor.com")
LICITOR_ZONE_URLS = (
    f"{BASE_URL}/ventes-aux-encheres-immobilieres/paris-et-ile-de-france/prochaines-ventes.html",
    f"{BASE_URL}/ventes-aux-encheres-immobilieres/regions-du-nord-est/prochaines-ventes.html",
    f"{BASE_URL}/ventes-aux-encheres-immobilieres/bretagne-grand-ouest/prochaines-ventes.html",
    f"{BASE_URL}/ventes-aux-encheres-immobilieres/centre-loire-limousin/prochaines-ventes.html",
    f"{BASE_URL}/ventes-aux-encheres-immobilieres/sud-ouest-pyrenees/prochaines-ventes.html",
    f"{BASE_URL}/ventes-aux-encheres-immobilieres/sud-est-mediterrannee/prochaines-ventes.html",
)
AQUITAINE_URL = LICITOR_ZONE_URLS[4]
LOGGER = logging.getLogger(__name__)
# Budget de la collecte (secondes), posé par le lanceur planifié sous son propre plafond : la source s'arrête
# d'elle-même, avec le temps de publier, au lieu d'être tuée (« Execution budget exceeded »).
SOURCE_BUDGET_ENV = "LICITOR_SOURCE_BUDGET_SECONDS"
# La ligne qui suit la commune est le bloc de l'avocat ou du tribunal quand la page n'a pas de bloc « rue » :
# ce n'est pas l'adresse du bien (cabinet, commissaires de justice, tribunal, prix).
_NOT_A_PROPERTY_ADDRESS = (
    r"Afficher|exactitude|Visite|Maître|SELARL|SELAS|\bSCP\b|Avocat|Commissaires?\s+de\s+justice|Huissier|Notaire|"
    r"\bCabinet\b|[ÉE]tude|Tribunal|Mise\s+à\s+prix"
)

# Lien d'une annonce dans une liste publique : une carte par lien (lecture des listes et bloc d'une carte).
_ANNOUNCEMENT_HREF_RE = re.compile(r"/annonce/.+/\d+\.html$")

_LICITOR_DYNAMIC_COUNTER_RE = re.compile(
    r"^\s*🔎(?:\ufe0e|\ufe0f)?\s*\d[\d.,\s]*\s*❤(?:\ufe0e|\ufe0f)?\s*\d[\d.,\s]*\s*$"
)


_LICITOR_EDITION_DATE_RE = re.compile(r"^(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\s+\d{1,2}\s+\w+\s+\d{4}$", re.I)
_LICITOR_PRICE_PANEL_LINE_RE = re.compile(r"^(?:Prix\s+(?:min|moyen|max)\.?|\d[\d\s.]*\s*€\s*/\s*m²)$", re.I)


def _stable_text_lines(lines: list[str]) -> list[str]:
    """Drop what changes on every Licitor page without the sale changing.

    The view/like counter, the « Édition du <today> » header and the nearby
    price panel would otherwise change the source fingerprint daily and
    discard the analysis of an unchanged listing.
    """
    stable: list[str] = []
    skip_edition_date = in_price_panel = False
    for line in lines:
        if skip_edition_date and _LICITOR_EDITION_DATE_RE.match(line):
            skip_edition_date = False
            continue
        skip_edition_date = line == "Édition du"
        if line.startswith("Prix constatés des biens immobiliers vendus aux alentours"):
            in_price_panel = True
            continue
        if in_price_panel and _LICITOR_PRICE_PANEL_LINE_RE.match(line):
            continue
        in_price_panel = False
        if not skip_edition_date and not _LICITOR_DYNAMIC_COUNTER_RE.fullmatch(line):
            stable.append(line)
    return stable


def _stable_raw_text(raw_text: str) -> str:
    lines = [line for line in (clean_text(part) for part in raw_text.splitlines()) if line]
    return "\n".join(_stable_text_lines(lines))


def _stable_lots_text(lots: list[dict[str, Any]]) -> str:
    return "\n\n".join(
        _stable_raw_text(str(lot.get("raw_text") or ""))
        for lot in lots
        if lot.get("raw_text")
    )


class LicitorClient(PoliteHttpClient):
    def __init__(self, user_agent: str, delay_seconds: float, timeout_seconds: float):
        super().__init__(base_url=BASE_URL, user_agent=user_agent,
                         delay_seconds=delay_seconds, timeout_seconds=timeout_seconds,
                         allowed_redirect_origins=ALLOWED_ORIGINS)


def _nearest_sales_first(detail_urls: list[str], listing_by_url: dict[str, dict[str, Any]]) -> list[str]:
    """Fiches à lire dans l'ordre où elles comptent le plus : audiences les plus proches d'abord.

    La lecture des fiches est séquentielle et espacée (délai de politesse, Crawl-delay) : un inventaire de
    plusieurs centaines de fiches dépasse le budget d'un passage. Les fiches lues d'abord sont celles dont la
    vente est la plus proche ; une date inconnue passe en dernier, l'ordre de la liste départage les égalités.
    Les fiches lues deviennent « fraîches » et sont reprises du catalogue au passage suivant, qui avance donc
    dans la suite (voir ``should_fetch_detail``).
    """
    from src.normalize import parse_french_datetime, source_sale_timezone

    def sale_day(url: str) -> tuple[int, float]:
        sale = listing_by_url[url]
        try:
            parsed = parse_french_datetime(sale.get("sale_date"), local_timezone=source_sale_timezone(sale))
        except Exception:  # noqa: BLE001 - une date illisible ne doit pas empêcher la collecte
            parsed = None
        return (0, parsed.timestamp()) if parsed is not None else (1, 0.0)

    return sorted(detail_urls, key=sale_day)


def scrape_licitor_aquitaine_result(max_pages: int | None = None, fetch_details: bool = True, known: dict[str, str] | None = None) -> ScrapeResult:
    """Collect Licitor listings as an optional benchmark source."""
    settings = load_settings()
    deadline = source_budget_deadline(SOURCE_BUDGET_ENV)
    client = LicitorClient(
        user_agent=str(settings["user_agent"]),
        delay_seconds=float(settings["request_delay_seconds"]),
        timeout_seconds=float(settings["request_timeout_seconds"]),
    )
    max_pages = max_pages or int(settings["licitor_max_pages"])

    errors: list[str] = []
    raw_sales: list[dict[str, Any]] = CheckpointSales()
    if not fetch_details:
        raw_sales = _collect_list_sales(client, max_pages=max_pages, errors=errors)
        return ScrapeResult(
            validate_raw_sales("licitor", raw_sales, errors),
            errors,
            {**getattr(client, "coverage_metrics", lambda: {})(),
             **(client.catalogue_evidence.metrics(raw_sales, errors) if hasattr(client, "catalogue_evidence") else {})},
        )

    listing_by_url = {sale["source_url"]: sale for sale in _collect_list_sales(client, max_pages=max_pages, errors=errors)}
    detail_urls = list(listing_by_url)
    seen: set[str] = set()
    from src.sources.common import should_fetch_detail

    # Tranches reprenables : les fiches inchangées sont reprises tout de suite ; les autres sont lues par
    # audience la plus proche, jusqu'au budget de la source. Les fiches restantes sont émises en l'état de la
    # liste, marquées « à relire » : l'inventaire (la liste) reste complet, et le passage suivant poursuit la
    # lecture là où celui-ci s'est arrêté (une fiche lue est fraîche, donc reprise du catalogue).
    to_fetch: list[str] = []
    for detail_url in detail_urls:
        if detail_url in seen:
            continue
        seen.add(detail_url)
        summary = listing_by_url[detail_url]
        if not should_fetch_detail(summary, known):
            raw_sales.append(summary)
            continue
        to_fetch.append(detail_url)
    deferred = 0
    contact_counts: Counter[str] = Counter()
    for detail_url in _nearest_sales_first(to_fetch, listing_by_url):
        summary = listing_by_url[detail_url]
        if source_budget_expired(deadline):
            deferred += 1
            summary["_detail_fetch_failed"] = True
            summary["source_detail_status"] = "deferred"
            raw_sales.append(summary)
            continue
        try:
            detail_html = client.get(detail_url)
        except Exception as exc:
            LOGGER.error("Licitor detail fetch failed for %s: %s", detail_url, exc)
            errors.append(DetailReadError(f"{detail_url}: {exc}"))
            summary["_detail_fetch_failed"] = True
            summary["source_detail_status"] = "failed"
            raw_sales.append(summary)
            continue
        # Les cartes de la liste pour cette URL désignent son lot quand la page en a plusieurs.
        sale = parse_licitor_detail_html(detail_html, detail_url, summary.get("source_lots", []), contact_counts)
        # The detail page is authoritative for its own fields, but some
        # catalogue facts (in particular the department) are not repeated on
        # the detail page. Preserve those facts field by field instead of
        # replacing the complete list record with a sparse detail record.
        _merge_listing_fallback_fields(sale, summary)
        if (sale.get('title') or sale.get('description')) and any(
            sale.get(key) for key in ('address', 'city', 'starting_price_eur', 'surface_m2', 'documents')
        ):
            sale['source_detail_status'] = 'complete'
        if summary.get("_checkpoint_signature"):
            sale["_checkpoint_signature"] = summary["_checkpoint_signature"]
            sale["_discovered_at"] = summary.get("_discovered_at")
        sale["source_lots"] = listing_by_url[detail_url].get("source_lots", [])
        sale.setdefault("source_blocks", {})["lots_publics"] = _stable_lots_text(sale["source_lots"])
        postal_code = sale.get("postal_code")
        department = str(sale.get("department") or extract_department(str(postal_code) if postal_code else None) or "")
        if department and department not in TARGET_DEPARTMENTS:
            continue
        raw_sales.append(sale)
    _log_contact_counts(contact_counts)
    budget_metrics: dict[str, Any] = {"details_to_fetch": len(to_fetch), "details_deferred": deferred}
    if deferred:
        LOGGER.warning(
            "Licitor: source budget reached, %s of %s detail pages left for the next run", deferred, len(to_fetch)
        )
        # Arrêt borné : les fiches non lues restent à lire, mais la liste complète est émise (inventaire certifié).
        budget_metrics.update({"budget_exhausted": True, "stop_reason": "source_budget_exhausted"})
    return ScrapeResult(
        validate_raw_sales("licitor", raw_sales, errors),
        errors,
        {**getattr(client, "coverage_metrics", lambda: {})(),
         **(client.catalogue_evidence.metrics(raw_sales, errors) if hasattr(client, "catalogue_evidence") else {}),
         **budget_metrics},
    )


def parse_licitor_list_html(html: str, page_url: str = AQUITAINE_URL) -> tuple[list[str], list[str]]:
    soup = parse_html(html, "html.parser")
    detail_urls: list[str] = []
    next_urls: list[str] = []
    for link in soup.find_all("a", href=True):
        href = str(link.get("href"))
        absolute = urljoin(page_url, href)
        if not is_allowed_origin_url(absolute, ALLOWED_ORIGINS):
            continue
        if _ANNOUNCEMENT_HREF_RE.search(href):
            detail_urls.append(absolute)
        elif re.search(r"/ventes-aux-encheres-immobilieres/.+/prochaines-ventes\.html\?p=", href):
            next_urls.append(absolute)
    return _unique(detail_urls), _unique(next_urls)


def parse_licitor_list_sales(html: str, page_url: str = AQUITAINE_URL) -> list[dict[str, Any]]:
    soup = parse_html(html, "html.parser")
    sales: list[dict[str, Any]] = []
    by_url: dict[str, dict[str, Any]] = {}
    for link in soup.find_all("a", href=True):
        href = str(link.get("href"))
        if not _ANNOUNCEMENT_HREF_RE.search(href):
            continue
        source_url = urljoin(page_url, href)
        if not is_allowed_origin_url(source_url, ALLOWED_ORIGINS):
            continue
        container = _list_item_container(link)
        raw_text = "\n".join(
            line
            for line in (
                clean_text(part)
                for part in (container or link).get_text("\n", strip=True).splitlines()
            )
            if line
        )
        sale = _parse_list_sale(source_url, raw_text)
        if sale:
            sale["source_lots"] = [{"raw_text": raw_text, "title": sale.get("title"),
                                    "starting_price_eur": sale.get("starting_price_eur")}]
            sale.setdefault("source_blocks", {})["lots_publics"] = _stable_lots_text(sale["source_lots"])
            if source_url in by_url:
                _merge_listing_lots(by_url[source_url], sale)
            else:
                by_url[source_url] = sale
                sales.append(sale)
    return sales


def _masked_email_nodes(root: Any) -> list[Any]:
    return root.select('[data-cfemail], a[href*="/cdn-cgi/l/email-protection#"]')


def _log_cloudflare_scope(soup: BeautifulSoup, trusts: list[Any], source_url: str) -> None:
    """Diagnostic seul (aucune erreur) : adresses masquées hors des blocs ``.Trust`` et page sans bloc."""
    outside = {id(node) for node in _masked_email_nodes(soup) if node.find_parent("div", class_="Trust") is None}
    if outside:
        LOGGER.info(
            "Licitor %s : %d élément(s) d'adresse masquée hors des blocs .Trust, non décodé(s)",
            source_url,
            len(outside),
        )
    if not trusts:
        LOGGER.debug("Licitor %s : aucun bloc .Trust (aucun professionnel présenté), rien à décoder", source_url)


DECODE_ENV = "LICITOR_DECODE_PROTECTED_EMAILS"


def decode_protected_emails_enabled() -> bool:
    """Coupé, les éléments masqués sont tout de même retirés de la page, mais aucune adresse n'est décodée."""
    return decoding_enabled(DECODE_ENV)


# Une ligne d'adresse postale ne dit aucune profession (« 2, rue des Notaires »).
_POSTAL_LINE_RE = re.compile(r"^\d|\b\d{5}\b")
# « www.exemple-avocats.fr » n'est ni un nom ni une profession.
_WEBSITE_RE = re.compile(r"^(?:https?://|www\.|[\w.-]+\.[a-z]{2,6}/?$)", re.I)
# « Maître X, Avocat au barreau de Y » : la profession et ce qui la suit, sur l'intitulé replié. Sans la virgule, le mot peut
# faire partie du nom (« Cabinet d'avocats X »).
_PROFESSION_AFTER_NAME_RE = re.compile(r"\s*,\s*(?:avocate?s?|notaires?|(?:commissaire|huissier)s? de justice)\b.*$")
# Nom seul d'un professionnel, pour reconnaître le conseil d'une autre partie : sans titre, ni ce qui suit une virgule, ni la
# profession écrite sans virgule après « Maître X ».
_PERSON_TITLE_RE = re.compile(r"^(?:maitres?|mes?)\b\.?\s+(\S.*?)(?:\s+(?:avocate?s?|conseils?)\b.*)?$")
# Lien de pied de page du site, jamais un nom.
_CONTACTS_LINK_RE = re.compile(r"^Contacts?\s+avocats?$", re.I)


def _text_lines(node: Any) -> list[str]:
    return [line for line in map(clean_text, node.get_text("\n", strip=True).splitlines()) if line]


def _block_lines(trust: Any) -> list[str]:
    """Lignes d'un bloc, son intitulé (``h3``) recollé en une seule quand des balises le coupent."""
    lines = _text_lines(trust)
    title = _text_lines(heading) if (heading := trust.find("h3")) is not None else []
    return [" ".join(title), *lines[len(title) :]] if title and lines[: len(title)] == title else lines


def _names_a_profession(line: str) -> bool:
    return not _POSTAL_LINE_RE.search(line) and not _WEBSITE_RE.match(line)


def _block_quality(block: list[str]) -> str | None:
    """Qualité du professionnel d'un bloc : son intitulé, sinon une ligne suivante ; l'autre partie l'emporte toujours."""
    if any(title_quality(line) == "party_counsel" for line in block):
        return "party_counsel"
    titles = [line for index, line in enumerate(block) if index == 0 or _names_a_profession(line)]
    return next(filter(None, map(title_quality, titles)), None)


def _has_rival(blocks: list[list[str]], contacts: list[list[dict[str, Any]]], published: int) -> bool:
    """Un autre bloc peut-il être celui d'un autre interlocuteur de la vente ? Alors rien ne dit à qui écrire.

    Un bloc sans profession peut être n'importe lequel ; l'avocat d'un client inconnu reste un avocat. Le même nom, ou
    exactement la même adresse, est le même interlocuteur, sauf si l'autre intitulé lui donne un client inconnu.
    """
    title = fold(blocks[published][0])
    emails = {contact["email"] for contact in contacts[published]}

    def profession(block: list[str]) -> str | None:
        quality = _block_quality(block)
        lawyer = any(professional_role(line) == "avocat" for line in block if _names_a_profession(line))
        return "avocat" if quality == "unestablished" and lawyer else quality

    def same_interlocutor(block: list[str], block_contacts: list[dict[str, Any]]) -> bool:
        if fold(block[0]) == title:
            return True
        if _block_quality(block) == "unestablished":
            return False
        return _name_alone(fold(block[0])) == _name_alone(title) or (
            bool(emails) and {contact["email"] for contact in block_contacts} == emails
        )

    expected = profession(blocks[published]) or "avocat"
    return any(
        block and profession(block) in (None, expected) and not same_interlocutor(block, block_contacts)
        for block, block_contacts in zip(blocks, contacts, strict=True)
    )


def _serves_another_party(blocks: list[list[str]], contacts: list[list[dict[str, Any]]], published: int) -> bool:
    """Le conseil d'une autre partie porte-t-il, dans un autre bloc, le nom ou une adresse du professionnel publié ?"""
    name = _bare_name(blocks[published][0])
    emails = {contact["email"] for contact in contacts[published]}
    return any(
        _block_quality(block) == "party_counsel"
        and (
            any(_bare_name(line) == name for line in block)
            or any(contact["email"] in emails for contact in block_contacts)
        )
        for block, block_contacts in zip(blocks, contacts, strict=True)
    )


def _bare_name(title: str) -> str:
    return _PERSON_TITLE_RE.sub(r"\1", fold(title).split(",")[0].strip())


def _name_alone(folded_title: str) -> str:
    return _PROFESSION_AFTER_NAME_RE.sub("", folded_title)


def _internal_lawyer_contacts(soup: BeautifulSoup, trusts: list[Any]) -> list[list[dict[str, Any]]]:
    """Adresses masquées des blocs avocats, décodées pour un usage INTERNE seulement, bloc par bloc.

    Décision du propriétaire (14/10/2026) : l'adresse décodée n'est jamais publiée. Les éléments
    masqués sont retirés de la page, donc elle n'entre ni dans le texte, ni dans les blocs, ni dans
    ``lawyer_contact``, ni dans les caractéristiques : elle ne part que dans ``internal_contacts``,
    clé que ``normalize_sale`` extrait de la vente avant ``raw_payload`` et qui n'est écrite que
    dans le registre des contacts de l'agent d'information (service_role).
    Tous les blocs sont décodés (pour retirer leurs éléments masqués) ; une liste par bloc, dans
    l'ordre de ``trusts``, dont seul sert celui de l'avocat publié (``_published_block_index``), et seulement
    si aucun autre bloc ne peut être celui d'un autre interlocuteur (``_has_rival``) ni ne le dit conseil d'une autre
    partie (``_serves_another_party``). Le rôle est ``None`` pour un tel conseil : son adresse ne sert qu'à cette comparaison.
    """
    decode = decode_protected_emails_enabled()
    per_trust: list[list[dict[str, Any]]] = []
    for trust in trusts:
        heading = trust.find("h3")
        name = clean_text(heading.get_text(" ", strip=True)) if heading is not None else None
        quality = _block_quality(_block_lines(trust))
        role = registry_role(quality)
        emails = extract_cloudflare_emails(soup, within=[trust], decode=decode)
        contacts = [
            {"email": email, "name": name or "", "role": role, "source_name": "licitor"}
            for email in emails
            if email and keeps_professional_email(email)
        ]
        per_trust.append(partially_read(contacts) if None in emails else contacts)
    return per_trust


def _published_block_index(trusts: list[Any], lawyer_name: str | None) -> int | None:
    """Rang du bloc ``.Trust`` qui porte le nom publié, ``None`` si aucun ne le porte.

    Une fiche peut porter plusieurs blocs (avocat poursuivant, confrère, colicitant). L'adresse d'un autre bloc ne sert
    jamais de contact de l'avocat publié ; si son bloc n'a pas d'adresse lisible, aucune adresse n'est retenue.
    """
    wanted = clean_text(lawyer_name or "")
    if not wanted:
        return None
    blocks = [(_block_lines(trust), _text_lines(trust)) for trust in trusts]
    # L'intitulé d'abord : un autre bloc peut citer l'avocat publié.
    titled = (index for index, (lines, _) in enumerate(blocks) if lines and lines[0] == wanted)
    cited = (index for index, (lines, raw) in enumerate(blocks) if wanted in lines or wanted in raw)
    return next(itertools.chain(titled, cited), None)


def _contact_outcome(
    trusts: list[Any],
    masked: list[bool],
    decoded: bool,
    published: int | None,
    rival: bool,
    contacts: list[dict[str, Any]],
) -> str:
    """Ce que devient l'adresse d'une fiche : une seule issue par fiche, pour les compteurs du journal."""
    if not trusts:
        return "without_block"
    if not any(masked):
        return "without_address"
    if published is None:
        return "name_not_found"
    if not masked[published]:
        return "without_address"
    if rival:
        return "several_names"
    if not decoded:
        return "not_decoded"
    return "kept" if contacts else "refused"


def _log_contact_counts(counts: Counter[str]) -> None:
    """Une ligne par passage, des nombres seulement : ni nom, ni adresse, ni URL."""
    LOGGER.info(
        "Licitor contacts : %d fiche(s) lue(s), %d sans bloc professionnel, %d bloc sans adresse, %d adresse refusée "
        "par le filtre, %d nom introuvable dans les blocs, %d plusieurs professionnels possibles, %d adresse gardée, "
        "%d non décodée (décodage coupé ou en échec) ; dont %d avec un site de cabinet sans adresse email",
        *(
            counts[key]
            for key in (
                "read", "without_block", "without_address", "refused", "name_not_found", "several_names", "kept",
                "not_decoded", "website_only",
            )
        ),
    )


def parse_licitor_detail_html(
    html: str,
    source_url: str,
    listing_lots: list[dict[str, Any]] | None = None,
    contact_counts: Counter[str] | None = None,
) -> dict[str, Any]:
    """Vente lue sur une fiche ; ``listing_lots`` : cartes de la liste publique pour cette URL.

    ``contact_counts`` reçoit l'issue de la recherche d'adresse : la vente, enregistrée, ne doit pas la porter.

    Une page à plusieurs lots est joignable par une URL par lot : la vente décrit le lot de ``source_url``
    (voir ``src.sources.licitor_lots``), les cartes de la liste départageant les lots quand l'URL ne suffit pas.
    """
    soup = parse_html(html, "html.parser")
    # Cloudflare masque les adresses e-mail des avocats. Décision du propriétaire du 11/11/2026 (accord de
    # Licitor déclaré par le propriétaire, pièce à verser au dossier) : interrupteur actif, on les décode
    # dans le HTML déjà récupéré et dans les seuls blocs
    # des professionnels (``.Trust``) ; chaque élément masqué est retiré de la page (plus de
    # « [email protected] ») et l'adresse est mise à part, pour l'usage interne de l'agent. Une adresse
    # refusée (juridiction, RPVA, Ordre, CARPA, illisible) est retirée ; ailleurs dans la page, rien
    # n'est décodé. Vench ne décode pas (autre parseur).
    trusts = soup.select("div.Trust")
    _log_cloudflare_scope(soup, trusts, source_url)
    # Relevé avant le décodage, qui retire ces éléments de la page.
    masked = [bool(_masked_email_nodes(trust)) for trust in trusts]
    try:
        contacts_per_trust = _internal_lawyer_contacts(soup, trusts)
    except Exception as exc:  # noqa: BLE001 - le décodage ne doit jamais faire échouer la lecture de la fiche
        LOGGER.warning("Licitor %s : décodage des adresses masquées ignoré (%s)", source_url, type(exc).__name__)
        contacts_per_trust = []
    raw_text = _stable_raw_text(soup.get_text("\n", strip=True))
    lines = raw_text.splitlines()

    title = _extract_title(soup, lines, raw_text)
    city = _extract_city(soup, lines, raw_text)
    postal_code = _extract_postal_code(soup, raw_text, city)
    department = _extract_department(
        raw_text,
        source_url=source_url,
        postal_code=postal_code,
        headline_department=_extract_headline_department(soup),
    )
    address = _extract_address(soup, lines, city, postal_code)
    blocks = [_block_lines(trust) for trust in trusts]
    lawyer_name, lawyer_contact = _extract_lawyer(lines, blocks)
    latitude, longitude = _extract_coordinates(soup)
    description = _extract_description(soup, title)
    images = _extract_images(soup, source_url)
    tribunal = _extract_after(raw_text, r"(Tribunal\s+Judiciaire[^\n]+)")
    surface = _extract_surface_m2(raw_text)
    # Restrict enriched fields to the listing title/lot block. The page-wide
    # text contains navigation and generic labels that can look like facts.
    detail_text = description or title or ""
    facts = licitor_text_facts(detail_text, title)
    carrez_surface = facts["carrez_surface_m2"]
    habitable_surface = facts["habitable_surface_m2"]
    land_surface = facts["land_surface_m2"]
    rooms_count = facts["rooms_count"]
    parking_count = facts["parking_count"]
    property_type = facts["property_type"]
    starting_price = _extract_after(raw_text, r"Mise à prix\s*:?\s*([^\n]+)")
    sale_date = _extract_sale_date(lines)
    visit_dates = _extract_visit_dates(lines)
    # Une phrase lue à la fois : « Les biens sont, semble-t-il, occupés » n'est pas un statut certain (03/11/2026).
    occupancy_status = facts["occupancy_status"]
    documents, virtual_tours = _extract_attachments(soup, source_url)
    # La dernière mention de la page l'emporte : une annulation écrite après un report, ou l'inverse.
    status = next(filter(None, map(_interruption, reversed(lines))), "unknown")

    sale = {
        "source_name": "licitor",
        "source_url": source_url,
        "external_id": _extract_external_id(source_url, raw_text),
        "tribunal": tribunal,
        "department": department or extract_department(postal_code),
        "city": city,
        "address": address,
        "postal_code": postal_code,
        "property_type": property_type,
        "title": title,
        "description": description or title,
        "surface_m2": surface,
        "habitable_surface_m2": habitable_surface,
        "carrez_surface_m2": carrez_surface,
        "land_surface_m2": land_surface,
        "rooms_count": rooms_count,
        "parking_count": parking_count,
        "starting_price_eur": starting_price,
        "sale_date": sale_date,
        SALE_DATE_ROLE: _sale_date_role(lines),
        "visit_dates": visit_dates,
        "lawyer_name": lawyer_name,
        "lawyer_contact": lawyer_contact,
        "status": status,
        "occupancy_status": occupancy_status,
        "latitude": latitude,
        "longitude": longitude,
        "documents": documents,
        "source_images": images,
        "raw_image_url": images[0] if images else None,
        "source_virtual_tours": virtual_tours,
        "raw_text": raw_text,
        "source_blocks": {
            key: value
            for key, value in {
                "titre": title,
                "description": description,
                "tribunal": tribunal,
                "adresse": address,
                "ville": city,
                "code_postal": postal_code,
                "surface": surface,
                "surface_habitable": habitable_surface,
                "surface_carrez": carrez_surface,
                "surface_terrain": land_surface,
                "pieces": rooms_count,
                "stationnement": parking_count,
                "mise_a_prix": starting_price,
                "date_vente": sale_date,
                "visites": " | ".join(visit_dates) if visit_dates else None,
                "avocat": lawyer_name,
                "contact_avocat": lawyer_contact,
                "occupation": occupancy_status,
                "documents": "; ".join(document["label"] for document in documents if document.get("label"))
                or None,
                "page_text": raw_text,
            }.items()
            if value
        },
    }
    if listing_lots is not None:
        sale["source_lots"] = listing_lots
    # Lecture structurée du texte de la fiche (lots, procédure, conditions, avocats,
    # visites, régie) : même code que le recalcul sur les pages déjà stockées.
    extracted = extract_licitor_fields(raw_text, sale)
    if extracted is not None:
        apply_licitor_fields(sale, extracted)
        # Page à plusieurs lots : les valeurs ci-dessus sont celles du premier lot (premier bloc
        # .AddressBlock, première « Mise à prix ») ; la vente de cette URL prend celles de son lot.
        apply_licitor_lot(sale, extracted["page"], lot_coordinates=_lot_coordinates(soup))
    # La désignation du lot, même réduite à son titre ; le titre de la page seul ne prouve rien. Un lot non reconnu laisse
    # la vente sans description : sa page ne prouve rien non plus.
    sale[PAGE_DESCRIBED_KEY] = bool(sale["description"]) and any(
        node.get_text(strip=True) for node in soup.select(".AddressBlock .Lot .SousLot :is(h2, p)")
    )
    # Après la lecture structurée, qui fixe le nom publié. ``contacts_per_trust`` est vide si le décodage a échoué.
    published = _published_block_index(trusts, sale["lawyer_name"])
    block_contacts = contacts_per_trust or [[] for _ in trusts]
    rival = published is not None and (
        _has_rival(blocks, block_contacts, published) or _serves_another_party(blocks, block_contacts, published)
    )
    unusable = published is not None and registry_role(_block_quality(blocks[published])) is None
    internal_contacts = [] if published is None or rival or unusable else block_contacts[published]
    decoded = bool(contacts_per_trust) and decode_protected_emails_enabled()
    if contact_counts is not None:
        website = published is not None and any(map(_WEBSITE_RE.match, _text_lines(trusts[published])))
        contact_counts["read"] += 1
        contact_counts[_contact_outcome(trusts, masked, decoded, published, rival, internal_contacts)] += 1
        contact_counts["website_only"] += bool(website and not masked[published])
    # Hors de tout champ publié : extrait par ``normalize_sale``, écrit dans le registre interne. Une liste vide dit que la
    # page, lue et décodée, ne donne pas d'adresse qui serve (``internal_contact_readings``) : aucune, ou celle d'un
    # professionnel sans rôle au registre (conseil d'une autre partie). Une adresse masquée illisible ou refusée ne le prouve pas.
    if internal_contacts or (decoded and (published is None or rival or unusable or not masked[published])):
        sale[INTERNAL_CONTACTS_KEY] = internal_contacts
    return sale


def _collect_list_sales(client: LicitorClient, max_pages: int, errors: list[str]) -> list[dict[str, Any]]:
    raw_sales: list[dict[str, Any]] = []
    client.catalogue_evidence = CatalogueEvidence("licitor")
    by_url: dict[str, dict[str, Any]] = {}
    for start_url in _start_urls_for_target_departments():
        pending = deque([start_url])
        visited: set[str] = set()
        while pending and len(visited) < max_pages:
            page_url = pending.popleft()
            if page_url in visited:
                continue
            visited.add(page_url)
            try:
                html = client.get(page_url)
            except Exception as exc:
                LOGGER.error("Licitor list fetch failed for %s: %s", page_url, exc)
                errors.append(f"{page_url}: {exc}")
                continue
            parsed = parse_licitor_list_sales(html, page_url)
            client.catalogue_evidence.observe(html, page_url, parsed)
            for sale in parsed:
                source_url = str(sale.get("source_url") or "")
                if source_url in by_url:
                    _merge_listing_lots(by_url[source_url], sale)
                    continue
                by_url[source_url] = sale
                department = str(sale.get("department") or "")
                if department and department not in TARGET_DEPARTMENTS:
                    continue
                raw_sales.append(sale)
            _, next_urls = parse_licitor_list_html(html, page_url)
            pending.extend(url for url in next_urls if url not in visited and url not in pending)
        if pending:
            errors.append(f"Pagination incomplete at {start_url}: page limit {max_pages}")
    return raw_sales


def _merge_listing_lots(target: dict[str, Any], incoming: dict[str, Any]) -> None:
    lots = target.setdefault("source_lots", [])
    for lot in incoming.get("source_lots", []):
        if lot not in lots:
            lots.append(lot)
    target["raw_text"] = _stable_lots_text(lots)
    target.setdefault("source_blocks", {})["lots_publics"] = target["raw_text"]


def _merge_listing_fallback_fields(target: dict[str, Any], listing: dict[str, Any]) -> None:
    """Keep catalogue fields missing from a richer Licitor detail record."""
    for key in ("department", "city", "address", "postal_code", "title", "starting_price_eur"):
        if not target.get(key) and listing.get(key):
            target[key] = listing[key]


def _start_urls_for_target_departments() -> tuple[str, ...]:
    aquitaine = {"24", "33", "40", "47", "64"}
    if set(TARGET_DEPARTMENTS).issubset(aquitaine):
        return (AQUITAINE_URL,)
    return LICITOR_ZONE_URLS


def _list_item_container(link: Any) -> Any:
    """Bloc qui porte le texte de la carte de ``link`` : le lien, ou un parent qui n'a que cette carte.

    Une carte peut ne pas afficher de mise à prix (bloc prix vide d'un lot, 10/11/2026). La remontée s'arrête
    donc au premier parent qui porte un autre lien d'annonce : son texte serait celui de plusieurs cartes, et
    la carte prendrait la commune et la mise à prix d'une voisine. La carte reste alors le lien lui-même, celui
    que lit la preuve de catalogue (``.AdResults a.Ad`` dans ``src.catalogue_proof``).
    """
    if "Mise à prix" in link.get_text(" ", strip=True) or "Mise a prix" in link.get_text(" ", strip=True):
        return link
    node = link
    for _ in range(5):
        parent = getattr(node, "parent", None)
        if parent is None:
            break
        if any(other is not link for other in parent.find_all("a", href=_ANNOUNCEMENT_HREF_RE)):
            break
        text = parent.get_text(" ", strip=True)
        if "Mise à prix" in text or "Mise a prix" in text:
            return parent
        node = parent
    return link


def _parse_list_sale(source_url: str, raw_text: str) -> dict[str, Any] | None:
    raw_text = _stable_raw_text(raw_text)
    lines = raw_text.splitlines()
    if not lines:
        return None
    department = next((line for line in lines if re.fullmatch(r"\d{2,3}|2A|2B", line)), None)
    department_index = lines.index(department) if department in lines else -1
    city = lines[department_index + 1] if department_index >= 0 and department_index + 1 < len(lines) else None
    title = lines[department_index + 2] if department_index >= 0 and department_index + 2 < len(lines) else None
    price = _list_value_after(lines, r"Mise à prix")
    sale_date = _extract_list_sale_date(lines)
    description_lines = []
    if department_index >= 0:
        for line in lines[department_index + 3 :]:
            if re.match(r"Mise à prix", line, re.I):
                break
            description_lines.append(line)
    description = clean_text(" ".join(description_lines)) or title
    surface = _extract_surface_m2(raw_text)
    return {
        "source_name": "licitor",
        "source_url": source_url,
        "external_id": _extract_external_id(source_url, raw_text),
        "department": department,
        "city": city,
        "property_type": title,
        "title": title,
        "description": description,
        "surface_m2": surface,
        "starting_price_eur": price,
        "sale_date": sale_date,
        "status": "unknown",
        "documents": [],
        "raw_text": raw_text,
        "source_blocks": {
            key: value
            for key, value in {
                "departement": department,
                "ville": city,
                "titre": title,
                "description": description,
                "surface": surface,
                "mise_a_prix": price,
                "date_vente": sale_date,
                "page_text": raw_text,
            }.items()
            if value
        },
    }


def _list_value_after(lines: list[str], label_pattern: str) -> str | None:
    for index, line in enumerate(lines):
        if not re.match(label_pattern, line, re.I):
            continue
        inline_value = re.sub(rf"^{label_pattern}\s*:?\s*", "", line, flags=re.I).strip(" :")
        if inline_value:
            return clean_text(inline_value)
        if index + 1 < len(lines):
            return clean_text(lines[index + 1])
    return None


def _extract_list_sale_date(lines: list[str]) -> str | None:
    """Extract a date only when the card labels it as a sale date.

    Licitor cards end with a publishing date in some layouts and with the
    price in others. A positional ``lines[-1]`` fallback therefore turns a
    price into ``sale_date``. The catalogue has no reliable sale date unless
    it explicitly labels one, so an unlabeled date is deliberately ignored.
    """
    for index, line in enumerate(lines):
        if not re.match(r"^(?:date\s+de\s+la\s+vente|vente)\b", line, re.I):
            continue
        candidate = re.sub(r"^(?:date\s+de\s+la\s+vente|vente)\s*:?[\s-]*", "", line, flags=re.I)
        if not candidate and index + 1 < len(lines):
            candidate = lines[index + 1]
        if candidate and re.search(
            rf"\b(?:\d{{1,2}}|1er)\s+(?:{MONTH_PATTERN})\s+20\d{{2}}\b",
            candidate,
            re.I,
        ):
            return clean_text(candidate)
    return None


def _extract_external_id(source_url: str, raw_text: str) -> str | None:
    match = re.search(r"/(\d+)\.html$", source_url) or re.search(r"Annonce n[°º]\s*(\d+)", raw_text)
    return match.group(1) if match else None


def _extract_title(soup: BeautifulSoup, lines: list[str], raw_text: str) -> str | None:
    structured = soup.select_one(".AddressBlock .SousLot h2")
    if structured:
        title = clean_text(structured.get_text(" ", strip=True))
        if title:
            return title
    h1 = soup.select_one("#legalad-search h1")
    if h1:
        match = re.search(r"Annonce n[°º]\d+\s*:\s*(.+?)\s+à\s+[^,]+", h1.get_text(" ", strip=True), re.I)
        if match:
            return clean_text(match.group(1))
    for index, line in enumerate(lines):
        if re.match(r"Mise à prix", line, re.I) and index > 0:
            return lines[index - 1]
    match = re.search(r"Annonce n[°º]\d+\s*:\s*(.+?),\s+mise à prix", raw_text, re.I)
    return clean_text(match.group(1)) if match else None


def _extract_city(soup: BeautifulSoup, lines: list[str], raw_text: str) -> str | None:
    structured = soup.select_one(".AddressBlock .Location .City")
    if structured:
        city = _clean_city(structured.get_text(" ", strip=True))
        if city:
            return city
    h1 = soup.select_one("#legalad-search h1")
    if h1:
        match = re.search(r"\sà\s+([^,()]+)\s+\([^)]+\)", h1.get_text(" ", strip=True), re.I)
        if match:
            return _clean_city(match.group(1))
    for index, line in enumerate(lines):
        if re.match(r"Mise à prix", line, re.I) and index + 1 < len(lines):
            candidate = lines[index + 1]
            if not re.search(r"Afficher|exactitude|Visite", candidate, re.I):
                return _clean_city(candidate)
    match = re.search(r"\sà\s+([^()\n]+)\s+\(([^)\n]+)\)", raw_text, re.I)
    return _clean_city(match.group(1)) if match else None


def _clean_city(value: object | None) -> str | None:
    city = clean_text(value)
    if not city:
        return None
    return clean_text(re.sub(r"\s*\([^)]*\)\s*$", "", city))


def _extract_department(
    raw_text: str,
    source_url: str | None = None,
    postal_code: str | None = None,
    headline_department: str | None = None,
) -> str | None:
    return licitor_department(
        raw_text, source_url=source_url, postal_code=postal_code, headline_department=headline_department
    )


def _extract_headline_department(soup: BeautifulSoup) -> str | None:
    h1 = soup.select_one("#legalad-search h1") or soup.find("h1")
    if h1 is None:
        return None
    match = re.search(r"\sà\s+[^,()]+\s+\(([^)]+)\)", h1.get_text(" ", strip=True), re.I)
    return clean_text(match.group(1)) if match else None


def _extract_postal_code(soup: BeautifulSoup, raw_text: str, city: str | None = None) -> str | None:
    location = soup.select_one(".AddressBlock .Location")
    if location:
        location_text = location.get_text(" ", strip=True)
        match = re.search(rf"\b({FRENCH_POSTAL_CODE_PATTERN})\b", location_text)
        if match:
            return match.group(1)
    arrondissement_postal_code = _postal_code_from_arrondissement(city)
    if arrondissement_postal_code:
        return arrondissement_postal_code
    h1 = soup.select_one("#legalad-search h1")
    if h1:
        arrondissement_postal_code = _postal_code_from_arrondissement(h1.get_text(" ", strip=True))
        if arrondissement_postal_code:
            return arrondissement_postal_code
    # A structured property location is authoritative even when it has no
    # postcode. Searching the whole page after that point would pick up the
    # lawyer's Cedex address (for example 86002 Poitiers).
    if location:
        return None
    property_text = _property_text_before_contact(raw_text)
    match = _postal_code_near_city(property_text, city)
    if match:
        return match
    if city:
        return None
    match = re.search(rf"\b({FRENCH_POSTAL_CODE_PATTERN})\b", property_text)
    return match.group(1) if match else None


def _property_text_before_contact(raw_text: str) -> str:
    """Limit unstructured fallback parsing to the property section."""
    match = re.search(r"\n\s*(?:Ma[îi]tre|Avocat|Cabinet|Notaire)\b", raw_text, re.I)
    return raw_text[: match.start()] if match else raw_text


def _postal_code_near_city(raw_text: str, city: str | None) -> str | None:
    city_text = clean_text(city)
    if not city_text:
        return None
    city_pattern = re.escape(re.sub(r"\s+\d+(?:er|[eè]me|eme)$", "", city_text, flags=re.I))
    patterns = (
        rf"\b({FRENCH_POSTAL_CODE_PATTERN})\s+{city_pattern}\b",
        rf"\b{city_pattern}\s+\(?({FRENCH_POSTAL_CODE_PATTERN})\)?\b",
    )
    for pattern in patterns:
        match = re.search(pattern, raw_text, re.I)
        if match:
            return match.group(1)
    return None


def _extract_address(soup: BeautifulSoup, lines: list[str], city: str | None, postal_code: str | None) -> str | None:
    street = soup.select_one(".AddressBlock .Location .Street")
    if street:
        candidate = clean_text(street.get_text(" ", strip=True))
        if candidate and city:
            return f"{candidate}, {postal_code} {city}" if postal_code else f"{candidate}, {city}"
        if candidate:
            return candidate
    for index, line in enumerate(lines):
        if city and line == city and index + 1 < len(lines):
            candidate = lines[index + 1]
            if not re.search(_NOT_A_PROPERTY_ADDRESS, candidate, re.I):
                if postal_code and postal_code not in candidate:
                    return f"{candidate}, {postal_code} {city}"
                if postal_code is None:
                    return f"{candidate}, {city}"
                return candidate
    return None


def _extract_description(soup: BeautifulSoup, title: str | None) -> str | None:
    lot = soup.select_one(".AddressBlock .Lot")
    if not lot:
        return None
    parts = []
    # Le titre du premier sous-lot est le titre de l'annonce ; ceux des sous-lots
    # suivants (« Une cave », « Un parking extérieur ») font partie de la désignation.
    first_sub_lot = lot.select_one(".SousLot")
    for node in lot.select(".SousLot h2, .SousLot p, .AdditionalText"):
        if node.name == "h2" and node.parent is first_sub_lot:
            continue
        text = clean_text(node.get_text(" ", strip=True))
        if text:
            parts.append(text)
    if title and parts:
        return clean_text(f"{title}. {' '.join(parts)}")
    return clean_text(" ".join(parts))


def _lot_coordinates(soup: BeautifulSoup) -> list[tuple[str | None, str | None]]:
    """Point du plan de chaque lot, dans l'ordre de la page (celui du bloc ``.AddressBlock`` du lot)."""
    coordinates: list[tuple[str | None, str | None]] = []
    for block in soup.select(".AddressBlock"):
        point = _extract_coordinates(block.select_one(".Location") or BeautifulSoup("", "html.parser"))
        coordinates.extend([point] * len(block.select(".Lot")))
    return coordinates


def _extract_coordinates(soup: Any) -> tuple[str | None, str | None]:
    for link in soup.find_all("a", href=True):
        href = str(link.get("href", ""))
        match = re.search(r"[?&](?:q|ll|center)=(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)", href)
        if match:
            return match.group(1), match.group(2)
        match = re.search(r"@(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)", href)
        if match:
            return match.group(1), match.group(2)
    return None, None


def _interruption(line: str) -> str | None:
    if re.fullmatch(r"Vente\s+non\s+requise\.?", line, re.I):
        return "withdrawn"
    if re.fullmatch(r"Vente\s+annul[ée]e\.?", line, re.I):
        return "cancelled"
    return "postponed" if _REPORT_LINE.match(line) else None


_REPORT_LINE = re.compile(r"Vente\s+report[ée]e\b", re.I)
# Dans une ligne de report, les dates qui suivent ces mots ne sont plus celles de l'audience.
_OTHER_DATE = re.compile(r"\b(?:visites?\b|surench|d[ée]p[ôo]|cahier|annonces?\b)", re.I)


def _extract_sale_date(lines: list[str]) -> str | None:
    """L'audience la plus tardive entre l'en-tête et tous les reports : l'un ou l'autre peut dater d'avant."""
    header = next(
        (line for line in lines if HEARING_RE.search(line) and not _is_visit(line) and not _REPORT_LINE.match(line)), None
    )
    announced = [header] if header else []
    for line in lines:
        if _REPORT_LINE.match(line):
            announced += _reported_hearings(line)
    # Un même jour se garde avec son heure.
    return max(announced, key=lambda text: (french_date(text), bool(HEARING_RE.search(text))), default=None)


def _reported_hearings(line: str) -> list[str]:
    """« au 11 février puis au 11 mars 2027 à 14h » : chaque date, avec l'heure qui la suit."""
    hearings = _OTHER_DATE.split(line, maxsplit=1)[0]
    return [part for part in re.split(r"(?=\b(?:au|du)\s)", hearings) if part[:3].lower() == "au " and french_date(part)]


def _sale_date_role(lines: list[str]) -> str | None:
    """« Nouvelle audience » si le dernier report de la page en donne la date : elle n'est plus à attendre."""
    reports = [line for line in lines if _REPORT_LINE.match(line)]
    return NEW_HEARING if reports and _reported_hearings(reports[-1]) else None


def _is_visit(line: str) -> bool:
    return line.lower().startswith("visite")


def _extract_visit_dates(lines: list[str]) -> list[str]:
    visits = [line for line in lines if _is_visit(line)]
    return visits


def _extract_lawyer(lines: list[str], blocks: list[list[str]]) -> tuple[str | None, str | None]:
    """Nom et coordonnées de l'avocat, quand la lecture structurée n'en trouve pas.

    Les blocs des professionnels font foi : le texte de la page (``lines``) ne sert que si elle n'en a aucun, une phrase
    de l'annonce pouvant citer « l'avocat poursuivant ». Un avocat déclaré et un nom sans profession se valent : le premier de la page.
    """
    for block in blocks:
        if _block_quality(block) not in ("avocat", None):
            continue
        for index, line in enumerate(block):
            # Dans un bloc qui ne dit aucune profession, un titre ou une forme d'exercice est celui de l'avocat.
            if LAWYER_TITLE_RE.match(line) or (professional_role(line) == "avocat" and _names_a_profession(line)):
                return line, _contact_after(block, index)
    for block in blocks or [lines]:
        for index, line in enumerate(block):
            if _CONTACTS_LINK_RE.match(line) or _WEBSITE_RE.match(line):
                continue
            if re.search(r"\bMa[îi]tre\b|Avocat", line, re.I):
                return line, _contact_after(block, index)
    return None, None


def _contact_after(lines: list[str], index: int) -> str | None:
    parts = itertools.takewhile(lambda line: not _is_lawyer_contact_boundary(line), lines[index + 1 : index + 6])
    return clean_text(" | ".join(part for part in parts if not part.startswith("🔎")))


def _is_lawyer_contact_boundary(line: str) -> bool:
    text = clean_text(line) or ""
    return bool(
        re.search(
            r"^(?:surface|superficie|mise\s+[àa]\s+prix|visite|tribunal|vente|annonce|date|descriptif|description|lot\b|occupation)\b",
            text,
            re.I,
        )
    )


_VIDEO_RE = re.compile(r"\.(?:mp4|m4v|mov|webm)(?:$|[?#])", re.I)


def _extract_attachments(soup: BeautifulSoup, source_url: str) -> tuple[list[dict[str, str]], list[str]]:
    """Pièces jointes et visites virtuelles de la fiche.

    Le bloc ``.Related`` (pied d'annonce) liste les pièces publiées par l'avocat :
    cahier des conditions de vente, PV descriptif, diagnostics, attestation de
    superficie… et parfois une vidéo (« Visite virtuelle »), rangée à part.
    """
    related = soup.select(".LegalAd .Related a[href]")
    if not related:
        documents = _extract_documents(soup, source_url)
        tours = [document["url"] for document in documents if _VIDEO_RE.search(document["url"])]
        return [document for document in documents if document["url"] not in tours], tours
    documents: list[dict[str, str]] = []
    tours = []
    for link in related:
        href = str(link.get("href"))
        if href.startswith(("javascript:", "#")):
            continue
        url = urljoin(source_url, href)
        label = clean_text(link.get_text(" ", strip=True))
        if _VIDEO_RE.search(url) or re.search(r"visite\s+virtuelle|vid[ée]o", label or "", re.I):
            tours.append(url)
            continue
        if any(document["url"] == url for document in documents):
            continue
        documents.append({"label": label or href.rstrip("/").rsplit("/", 1)[-1] or "document", "url": url, "type": "pdf"})
    return documents, _unique(tours)


def _extract_documents(soup: BeautifulSoup, source_url: str) -> list[dict[str, str]]:
    documents: list[dict[str, str]] = []
    for link in soup.find_all("a", href=True):
        href = str(link.get("href"))
        label = clean_text(link.get_text(" ", strip=True))
        if href.startswith(("javascript:", "#")):
            continue
        if not _looks_like_document_link(href, label):
            continue
        url = urljoin(source_url, href)
        documents.append({"label": label or href.rstrip("/").rsplit("/", 1)[-1] or "document", "url": url, "type": "pdf"})
    return documents


def _looks_like_document_link(href: str, label: str | None) -> bool:
    href_text = _normalize_document_text(href)
    label_text = _normalize_document_text(label)
    if re.search(r"\.pdf(?:$|[?#])", href_text):
        return True
    if re.search(r"(?:^|/)(?:download|telechargement|document)(?:/|\?|$)", href_text):
        return True
    if not label_text or label_text in {"document", "documents", "dossier", "pieces jointes"}:
        return False
    if re.search(r"\b(?:voir|consulter)\s+le\s+dossier\s+complet\b", label_text):
        return False
    return bool(
        re.search(
            r"\b(?:cahier(?:\s+des\s+conditions)?|conditions\s+de\s+vente|diagnostics?|annexes?|"
            r"pv|pvd|proces\s+verbal|proces-verbal|descriptif|telecharg\w*)\b",
            label_text,
        )
    )


def _extract_images(soup: BeautifulSoup, source_url: str) -> list[str]:
    images: list[str] = []
    # Galerie : le lien porte la photo en grand, la balise <img> sa vignette (.small.jpg).
    for link in soup.select(".LegalAd .Pictures a[href]"):
        _append_image(images, link.get("href"), source_url)
    for selector in ("meta[property='og:image']", "meta[name='twitter:image']", ".LegalAd img"):
        for node in soup.select(selector):
            if node.name == "meta":
                _append_image(images, node.get("content"), source_url)
            else:
                for candidate in html_image_candidates(node):
                    _append_image(images, candidate, source_url)
    return dedupe_licitor_images(_unique(images))


def _append_image(images: list[str], value: object | None, source_url: str) -> None:
    image_url = clean_text(value)
    if not image_url or image_url.startswith("data:"):
        return
    absolute = urljoin(source_url, image_url)
    lowered = absolute.lower()
    path = urlparse(absolute).path.lower()
    if any(asset in lowered for asset in ("licitor.png", "app-store", "google-play", "la-loupe-immo", "favicon")):
        return
    if path.startswith("/static/"):
        return
    if not re.search(r"\.(?:avif|jpe?g|png|webp)(?:[?#].*)?$", lowered):
        return
    images.append(absolute)


def _extract_surface_m2(text: str) -> str | None:
    # Première surface bâtie plausible mentionnée dans la page (en m²).
    return extract_surface(text, unit=r"(?:m\s*(?:²|2)|²)")


def _extract_after(text: str, pattern: str) -> str | None:
    match = re.search(pattern, text, re.I)
    return clean_text(match.group(1)) if match else None


def _unique(values: list[str]) -> list[str]:
    return list(dict.fromkeys(values))

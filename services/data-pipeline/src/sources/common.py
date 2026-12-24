from __future__ import annotations

import logging
import math
import re
import signal
import ssl
import threading
import time
from collections.abc import Callable, Collection, Iterable
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from email.utils import parsedate_to_datetime
from typing import Any
from urllib.parse import urljoin, urlparse

import httpx
from bs4 import BeautifulSoup, Tag

from src.config import FRANCE_DEPARTMENTS, source_budget_seconds
from src.host_turn import BUSY_RETRY_DELAY_SECONDS, HostTurnWaitExceeded, host_turn
from src.source_task_deadline import (
    HostTurnBusy,
    SourceTaskDeadlineExceeded,
    ensure_source_task_deadline,
    source_task_bounded_timeout,
    source_task_deadline_remaining,
)
from src.sources import robots_policy_copies, robots_policy_store
from src.sources.cloud_transport import configured_transport
from src.timestamps import aware_timestamp

LOGGER = logging.getLogger(__name__)
REDIRECT_STATUS_CODES = {301, 302, 303, 307, 308}
MAX_SAFE_REDIRECTS = 5
# robots.txt bloque tout l'inventaire quand il ne se lit pas : il a plus d'essais qu'une page, et des attentes
# plus longues entre eux (5, 10 puis 20 s), quel que soit le budget d'essais de la source. Enchères Immobilières
# (2 essais pour ses pages) s'arrêtait un passage sur deux en 50 s, sur deux délais dépassés (novembre 2026).
ROBOTS_MIN_ATTEMPTS = 4
ROBOTS_RETRY_BASE_SECONDS = 5.0
# Sonde d'un robots.txt en panne passagère (``robots_policy_copies.PROBE_INTERVAL``) : une seule requête, sans reprise,
# et une connexion abandonnée vite. Enchères Immobilières (15-17/11/2026) ne répondait plus en TCP : chaque passage
# perdait environ 2,5 min sur quatre essais.
ROBOTS_PROBE_CONNECT_TIMEOUT_SECONDS = 10.0
# Read failures worth another attempt. A server that closes a kept-alive connection answers the next
# request with "Server disconnected without sending a response" (RemoteProtocolError, not a
# NetworkError): Licitor did so on 30/10/2026 and one list page left the inventory incomplete.
TRANSIENT_TRANSPORT_ERRORS = (httpx.TimeoutException, httpx.NetworkError, httpx.RemoteProtocolError)
MAX_SOURCE_HTML_CHARS = 4_000_000
SOURCE_PARSE_TIMEOUT_SECONDS = 10.0


class SourceParseTimeout(RuntimeError):
    """Raised when a source page parser exceeds its CPU time budget."""


class SourceParseLimitExceeded(RuntimeError):
    """Raised when a source returns a page too large to parse safely."""


class RobotsUnavailableError(httpx.NetworkError, RuntimeError):
    """Raised when a source's robots policy cannot be verified.

    This is deliberately a transport-style error rather than a robots refusal:
    callers can keep the source retryable while still failing closed for the
    catalogue request. ``response`` is retained when an HTTP status caused
    the failure so queue workers can preserve its diagnostic status code.
    ``transient`` marks a passing outage (timeout, network error, HTTP 5xx):
    only then may the last verified policy be reused (``robots_policy_copies``).
    ``probe_not_before`` is set when no request was sent because the last read failed less than
    ``robots_policy_copies.PROBE_INTERVAL`` ago: a queued task then waits without spending an attempt.
    """

    def __init__(
        self,
        message: str,
        *,
        response: httpx.Response | None = None,
        origin: tuple[str, str, int] | None = None,
        transient: bool = False,
        probe_not_before: datetime | None = None,
    ) -> None:
        super().__init__(message, request=getattr(response, "request", None))
        self.response = response
        self.origin = origin
        self.transient = transient
        self.probe_not_before = probe_not_before


class RobotsAccessRefusedError(RuntimeError):
    """Raised when robots.txt is an access challenge rather than a policy."""

    def __init__(
        self,
        message: str,
        *,
        response: httpx.Response | None = None,
        origin: tuple[str, str, int] | None = None,
    ) -> None:
        super().__init__(message)
        self.response = response
        self.origin = origin


@contextmanager
def _source_parse_deadline(timeout_seconds: float):
    """Bound BeautifulSoup CPU time when parsing on the process main thread.

    ``SIGALRM`` cannot be installed by worker threads.  Those callers still
    get the input-size bound below; the regular pipeline parses source pages
    in its main thread, where the hard wall-clock guard applies.
    """
    if (
        timeout_seconds <= 0
        or threading.current_thread() is not threading.main_thread()
        or not hasattr(signal, "SIGALRM")
    ):
        yield
        return

    previous_handler = signal.getsignal(signal.SIGALRM)
    previous_timer = signal.setitimer(signal.ITIMER_REAL, 0)
    started = time.monotonic()

    def _raise_timeout(_signum: int, _frame: object) -> None:
        raise SourceParseTimeout(
            f"source HTML parsing exceeded {timeout_seconds:g}s CPU/wall-clock budget"
        )

    signal.signal(signal.SIGALRM, _raise_timeout)
    signal.setitimer(signal.ITIMER_REAL, timeout_seconds)
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous_handler)
        if previous_timer[0] > 0:
            elapsed = time.monotonic() - started
            remaining = max(0.001, previous_timer[0] - elapsed)
            signal.setitimer(signal.ITIMER_REAL, remaining, previous_timer[1])


def parse_html(
    html: str | bytes,
    parser: str = "html.parser",
    *,
    timeout_seconds: float = SOURCE_PARSE_TIMEOUT_SECONDS,
) -> BeautifulSoup:
    """Parse bounded source HTML without allowing malformed pages to hang.

    Source adapters should call this wrapper instead of constructing
    ``BeautifulSoup`` directly.  Rejecting an oversized body is intentional:
    truncating a legal notice could silently produce incomplete facts.
    """
    ensure_source_task_deadline("admitting source HTML parsing")
    size = len(html)
    if size > MAX_SOURCE_HTML_CHARS:
        raise SourceParseLimitExceeded(
            f"source HTML body has {size} units; limit is {MAX_SOURCE_HTML_CHARS}"
        )
    with _source_parse_deadline(float(timeout_seconds)):
        parsed = BeautifulSoup(html, parser)
    ensure_source_task_deadline("finishing source HTML parsing")
    return parsed


_CLOUDFLARE_EMAIL_LINK_RE = re.compile(r"/cdn-cgi/l/email-protection#(?P<hex>[^?&\s]*)", re.I)
_PLAUSIBLE_EMAIL_RE = re.compile(
    r"[a-z0-9_%+'-]+(?:\.[a-z0-9_%+'-]+)*@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}",
    re.I | re.ASCII,
)


def is_plausible_email(value: object) -> bool:
    """Adresse e-mail plausible (forme seulement : ni DNS, ni boîte vérifiée)."""
    return isinstance(value, str) and len(value) <= 254 and _PLAUSIBLE_EMAIL_RE.fullmatch(value) is not None


def decode_cloudflare_email(encoded: object) -> str | None:
    """Décode une adresse masquée par la protection anti-spam de Cloudflare.

    Le premier octet (hexadécimal) est la clé ; chaque octet suivant, combiné par OU exclusif
    avec la clé, donne un octet de l'adresse (UTF-8). Renvoie l'adresse en minuscules, ou ``None``
    si la donnée n'est pas de l'hexadécimal valide ou ne donne pas une adresse plausible.
    """
    if not isinstance(encoded, str):
        return None
    text = encoded.strip()
    if len(text) < 4 or len(text) % 2 or re.fullmatch(r"[0-9a-fA-F]+", text) is None:
        return None
    data = bytes.fromhex(text)
    key = data[0]
    try:
        decoded = bytes(byte ^ key for byte in data[1:]).decode("utf-8")
    except UnicodeDecodeError:
        return None
    decoded = decoded.strip().lower()
    return decoded if is_plausible_email(decoded) else None


def extract_cloudflare_emails(
    soup: BeautifulSoup,
    *,
    accept: Callable[[str], bool] | None = None,
    within: Iterable[Tag] | None = None,
    decode: bool = True,
) -> list[str]:
    """Retire de ``soup`` les adresses masquées par Cloudflare et renvoie celles qui se décodent.

    Sont lus les éléments ``data-cfemail`` et les liens ``/cdn-cgi/l/email-protection#<hex>``.
    Chaque élément est retiré de la page (le texte « [email protected] » ne subsiste pas) et
    l'adresse décodée n'est JAMAIS remise dans la page : l'appelant la garde à part (stockage
    interne), elle ne doit apparaître dans aucun champ publié. Une donnée invalide ou une adresse
    refusée (``accept`` faux) est retirée sans erreur et n'est pas renvoyée. ``within`` limite la
    lecture à ces éléments (le reste de la page n'est pas touché). Avec ``decode=False`` les éléments
    sont retirés de la même façon mais aucune adresse n'est décodée (interrupteur de suspension). Renvoie les adresses gardées,
    dans l'ordre de la page, sans doublon.

    Aucune requête réseau : seul le HTML déjà récupéré est lu. À n'appeler que pour une source dont
    le décodage est autorisé (Licitor) ; Vench et Petites Affiches ne décodent pas.
    """
    scope = list(within) if within is not None else [soup]
    found: list[str] = []
    candidates: list[tuple[Tag, object]] = []
    seen: set[int] = set()
    for root in scope:
        for node in root.find_all(attrs={"data-cfemail": True}):
            if id(node) not in seen:
                seen.add(id(node))
                candidates.append((node, node.get("data-cfemail")))
        for link in root.find_all("a", href=True):
            match = _CLOUDFLARE_EMAIL_LINK_RE.search(str(link.get("href")))
            if match and id(link) not in seen:
                seen.add(id(link))
                candidates.append((link, match.group("hex")))
    # Document order, parents first, so a link wrapping a ``data-cfemail`` span is read once.
    order = {id(node): index for index, node in enumerate(soup.find_all(True))}
    candidates.sort(key=lambda item: order.get(id(item[0]), 0))
    for node, encoded in candidates:
        if node.parent is None:  # déjà retiré avec son parent
            continue
        email = decode_cloudflare_email(encoded) if decode else None
        node.decompose()
        if email and (accept is None or accept(email)) and email not in found:
            found.append(email)
    return found


def _source_task_sleep(seconds: float, operation: str) -> None:
    """Sleep without crossing an active source-detail deadline."""
    duration = max(0.0, float(seconds))
    remaining = ensure_source_task_deadline(operation)
    if remaining is None:
        time.sleep(duration)
        return
    time.sleep(min(duration, max(0.0, remaining)))
    ensure_source_task_deadline(operation)


def source_budget_deadline(env_name: str) -> float | None:
    """Échéance, sur l'horloge monotone, du budget de temps qu'un lanceur donne à une source dans ``env_name``
    (lu par ``config.source_budget_seconds``) ; ``None`` sans budget."""
    seconds = source_budget_seconds(env_name)
    return time.monotonic() + seconds if seconds is not None else None


def source_budget_expired(deadline: float | None) -> bool:
    return deadline is not None and time.monotonic() >= deadline


def retry_after_seconds(value: str | None, *, now: datetime | None = None) -> float:
    """HTTP delta-seconds and HTTP-date share the same minimum retry deadline."""
    if not value:
        return 0
    try:
        seconds = float(value)
    except ValueError:
        try:
            deadline = parsedate_to_datetime(value)
            if deadline.tzinfo is None:
                return 0
            seconds = (deadline - (now or datetime.now(UTC))).total_seconds()
        except (TypeError, ValueError, OverflowError):
            return 0
    return max(0, seconds) if math.isfinite(seconds) else 0


def is_allowed_origin_url(url: str, allowed_origins: tuple[str, ...]) -> bool:
    """Return whether an absolute HTTP(S) URL belongs to an exact trusted origin."""
    parsed = urlparse(url)
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return False
    if parsed.username is not None or parsed.password is not None:
        return False
    target_origin = _origin(parsed)
    return any(target_origin == _origin(urlparse(origin)) for origin in allowed_origins)


def _origin(parsed: Any) -> tuple[str, str, int] | None:
    if parsed.scheme not in {"http", "https"} or not parsed.hostname:
        return None
    default_port = 443 if parsed.scheme == "https" else 80
    try:
        port = parsed.port or default_port
    except ValueError:
        return None
    return parsed.scheme.lower(), parsed.hostname.rstrip(".").lower(), port


def robots_origin_key(url: str) -> str | None:
    """Key of the robots.txt policy that applies to ``url`` (``robots_policy_copies.origin_key``)."""
    origin = _origin(urlparse(url))
    return robots_policy_copies.origin_key(origin) if origin is not None else None


@dataclass
class PaginationCoverage:
    pages_fetched: int = 0
    exhausted: bool = False
    repeated: bool = False
    seen: set[str] = field(default_factory=set)
    expected_total: int | None = None
    total_changed: bool = False
    empty_unverified: bool = False

    def accept(self, sales: list[dict[str, Any]], *, terminal: bool = False,
               expected_total: int | None = None) -> bool:
        self.pages_fetched += 1
        if type(expected_total) is int and expected_total >= 0:
            if self.expected_total is not None and expected_total != self.expected_total:
                self.total_changed = True
            self.expected_total = expected_total
        urls = {str(sale.get("source_url")) for sale in sales if sale.get("source_url")}
        if not urls:
            # Une page vide finale sans total annoncé et sans aucune annonce déjà vue ne prouve rien
            # (page de connexion, blocage silencieux, filtre vide) : l'inventaire n'est pas complet.
            blank_without_total = self.expected_total is None and not self.seen
            self.empty_unverified = not terminal or blank_without_total
            self.exhausted = bool(terminal and not self.total_changed and not blank_without_total and
                                  (self.expected_total is None or len(self.seen) == self.expected_total))
            return False
        if urls <= self.seen:
            self.repeated = True
            return False
        self.seen.update(urls)
        self.exhausted = bool(terminal and not self.total_changed and
                              (self.expected_total is None or len(self.seen) == self.expected_total))
        return True

    def metrics(self) -> dict[str, Any]:
        return {"pages_fetched": self.pages_fetched, "coverage_complete": self.exhausted,
                "unique_listings_seen": len(self.seen), "advertised_total": self.expected_total,
                "total_changed_during_scan": self.total_changed,
                "stop_reason": "exhausted" if self.exhausted else "repeated_page" if self.repeated
                else "empty_page_unverified" if self.empty_unverified else "page_limit_or_count_mismatch"}


_ABROAD = "99"


def is_known_department(department: object) -> bool:
    """Le département se lit : un code français, ou celui de l'étranger."""
    return department in FRANCE_DEPARTMENTS or department == _ABROAD


def in_collected_zone(department: object, zone: Collection[str]) -> bool | None:
    """L'annonce est dans la zone collectée ; ``None`` si son département, illisible, ne permet pas de le dire.

    Quand la zone est toute la France, une annonce sans département lisible en fait partie : la collecte la garde et le
    trouve plus tard (fiche, commune, géocodage). Sinon elle ne s'écarte pas comme une annonce hors zone : sans motif
    d'exclusion, elle rend l'inventaire incomplet au lieu de passer pour retirée du site.
    """
    if is_known_department(department):
        return department in zone
    return True if set(FRANCE_DEPARTMENTS) <= set(zone) else None


class ListPageFailures:
    """Pages de liste en erreur : une seule n'arrête pas la lecture, deux de suite l'arrêtent.

    Un refus d'accès, une erreur 4xx ou un certificat invalide arrête dès la première : insister ne sert à rien.
    """

    MAX_CONSECUTIVE = 2

    def __init__(self) -> None:
        self._consecutive = 0

    def page_read(self) -> None:
        self._consecutive = 0

    def must_stop(self, exc: Exception) -> bool:
        self._consecutive += 1
        return self._consecutive >= self.MAX_CONSECUTIVE or not _may_be_transient(exc)


def _may_be_transient(exc: Exception) -> bool:
    if isinstance(exc, (RobotsAccessRefusedError, RobotsUnavailableError)):
        return False
    if isinstance(exc, httpx.HTTPStatusError):
        return exc.response.status_code >= 500
    if any(marker in str(exc).casefold() for marker in ("certificate_verify_failed", "ssl", "tls")):
        return False
    return isinstance(exc, (TimeoutError, ConnectionError, httpx.TransportError))


class DetailReadError(str):
    """Échec de lecture d'une seule fiche. La vente reste listée et émise : l'inventaire n'y perd rien."""


def inventory_errors(errors: Iterable[str]) -> list[str]:
    """Les erreurs qui peuvent cacher une annonce : tout sauf la lecture d'une fiche."""
    return [error for error in errors if not isinstance(error, DetailReadError)]


@dataclass
class ScrapeResult:
    sales: list[dict[str, Any]]
    errors: list[str]
    coverage: dict[str, Any] = field(default_factory=dict)

    def __post_init__(self) -> None:
        self.coverage.setdefault("listings_emitted", len(self.sales))
        self.coverage.setdefault("errors", len(self.errors))
        # Le compte traverse le processus de collecte ; le type des erreurs, non.
        self.coverage.setdefault("detail_errors", len(self.errors) - len(inventory_errors(self.errors)))
        self.coverage.setdefault("coverage_complete", None)
        self.coverage.setdefault("stop_reason", "source_finished")
        if len(self.errors) > self.coverage["detail_errors"]:
            self.coverage["coverage_complete"] = False
            self.coverage["stop_reason"] = "source_errors"


def _robots_agent_token(value: str) -> str | None:
    """Jeton produit, en minuscules : ``*``, ou les lettres, « - » et « _ » de tête (RFC 9309 §2.2.1)."""
    text = value.strip().lower()
    if text.startswith("*"):
        return "*"
    match = re.match(r"[a-z_-]+", text)
    return match.group(0) if match else None


@dataclass
class RobotsRules:
    rules: tuple[tuple[str, str], ...] = ()
    # Seconds requested by "Crawl-delay" for our user agent; None when absent.
    crawl_delay: float | None = None

    @classmethod
    def parse(cls, text: str, user_agent: str) -> RobotsRules:
        """Règles du groupe qui vise notre robot, selon la RFC 9309 (§2.2.1).

        Un groupe est une suite de lignes ``User-agent`` suivie de ses règles ; il se termine à la ligne
        ``User-agent`` qui suit une règle, pas à une ligne vide. Le groupe retenu est celui dont l'agent égale,
        sans distinction de casse, le jeton produit de notre User-Agent (``ImmojudisBot`` dans
        ``ImmojudisBot/1.0 (+https://…)``) : ``User-agent: bot`` ne vise pas ``immojudisbot``. Les groupes d'un
        même agent sont fusionnés ; à défaut, ceux de ``*``, fusionnés aussi. Crawl-delay, hors RFC, suit les
        mêmes groupes ; entre plusieurs valeurs, la plus longue.
        """
        groups: list[tuple[set[str], list[tuple[str, str]], list[float]]] = []
        for raw_line in text.splitlines():
            line = raw_line.split("#", 1)[0].strip()
            if ":" not in line:
                continue
            key, value = [part.strip() for part in line.split(":", 1)]
            key = key.lower()
            if key == "user-agent":
                if not groups or groups[-1][1] or groups[-1][2]:
                    groups.append((set(), [], []))
                if agent := _robots_agent_token(value):
                    groups[-1][0].add(agent)
            elif key in {"allow", "disallow"} and groups:
                groups[-1][1].append((key, value))
            elif key == "crawl-delay" and groups:
                try:
                    parsed_delay = float(value)
                except ValueError:
                    continue
                if math.isfinite(parsed_delay) and parsed_delay >= 0:
                    groups[-1][2].append(parsed_delay)

        product = _robots_agent_token(user_agent)
        selected = [group for group in groups if product and product in group[0]] or [
            group for group in groups if "*" in group[0]
        ]
        rules = tuple(rule for _, group_rules, _ in selected for rule in group_rules)
        delays = [delay for _, _, group_delays in selected for delay in group_delays]
        return cls(rules, max(delays) if delays else None)

    def can_fetch(self, url: str) -> bool:
        parsed = urlparse(url)
        target = parsed.path or "/"
        if parsed.query:
            target = f"{target}?{parsed.query}"

        matched_allow = ""
        matched_disallow = ""
        for key, pattern in self.rules:
            if not pattern:
                continue
            if not _robots_match(pattern, target):
                continue
            if key == "allow" and len(pattern) > len(matched_allow):
                matched_allow = pattern
            elif key == "disallow" and len(pattern) > len(matched_disallow):
                matched_disallow = pattern
        return len(matched_allow) >= len(matched_disallow)


def _looks_like_html_challenge(response: httpx.Response) -> bool:
    """Reject an HTML/WAF response instead of treating it as empty policy."""
    content_type = response.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if response.headers.get("cf-mitigated", "").strip().casefold() == "challenge":
        return True
    try:
        body = response.text[:8192].lstrip().casefold()
    except SourceTaskDeadlineExceeded:
        raise
    except Exception:  # an unreadable body is refused like a challenge, never read as an empty policy
        return True
    if re.search(r"<(?:(?:!doctype)\s+)?html\b", body):
        return True
    if content_type == "text/html" or content_type.endswith("+html"):
        # Some providers mislabel a plain-text robots file as HTML. Preserve
        # actual directives while rejecting an otherwise unparseable page.
        return not bool(
            re.search(r"(?im)^\s*(?:user-agent|allow|disallow|sitemap|crawl-delay)\s*:", body)
        )
    return False


def robots_failure_class(error: BaseException) -> str:
    """Classe de l'échec de lecture de robots.txt (``robots_policy_copies.failure_class``)."""
    recorded = getattr(error, "recorded_failure_class", None)
    if isinstance(recorded, str):
        # No request was sent: the class is that of the recorded failure (robots_policy_copies.before_fetch).
        return recorded
    status_code = getattr(getattr(error, "response", None), "status_code", None)
    if isinstance(error, RobotsAccessRefusedError):
        return robots_policy_copies.ACCESS_REFUSED
    if isinstance(status_code, int):
        return robots_policy_copies.failure_class(status_code=status_code)
    if getattr(error, "transient", False):
        # The wrapper is itself an httpx.NetworkError: classify what it wraps.
        return robots_policy_copies.failure_class(error=error.__cause__ or error)
    return robots_policy_copies.HTTP_ERROR


def _robots_failure_status(error: BaseException) -> dict[str, Any]:
    """Why robots.txt could not be verified, for the run summary: no page content, a bounded message.

    ``observed_by`` and ``observed_at``: who saw the failure and when (``source_suspension`` counts only the pages
    client): this client now when it sent the request, otherwise the recorder of the shared failure it inherited.
    """
    status_code = getattr(getattr(error, "response", None), "status_code", None)
    probe_not_before = getattr(error, "probe_not_before", None)
    inherited = isinstance(getattr(error, "recorded_failure_class", None), str)
    observed_at = getattr(error, "recorded_failure_at", None) if inherited else datetime.now(UTC)
    return {
        "observed_by": getattr(error, "recorded_failure_by", None) if inherited else robots_policy_copies.PAGES,
        "observed_at": observed_at.isoformat() if isinstance(observed_at, datetime) else None,
        "state": "refused" if isinstance(error, RobotsAccessRefusedError) else "unavailable",
        "error_type": type(error.__cause__ or error).__name__,
        "transient": bool(getattr(error, "transient", False)),
        "status_code": status_code if isinstance(status_code, int) else None,
        # Pas de réponse TCP, délai, 5xx, refus 401/403/défi, autre erreur HTTP (robots_policy_copies).
        "failure_class": robots_failure_class(error),
        "probe_not_before": probe_not_before.isoformat() if isinstance(probe_not_before, datetime) else None,
        "error": str(error)[:200],
    }


def _parse_robots_response(response: httpx.Response, user_agent: str) -> RobotsRules:
    """Parse published rules, treating an absent file as an empty policy."""
    if response.status_code in {404, 410}:
        return RobotsRules()
    return RobotsRules.parse(response.text, user_agent)


@dataclass
class PoliteHttpClient:
    base_url: str
    user_agent: str
    delay_seconds: float
    timeout_seconds: float
    allowed_redirect_origins: tuple[str, ...] = ()
    accept: str = "text/html,application/xhtml+xml"
    extra_headers: dict[str, str] | None = None
    tls_context: ssl.SSLContext | None = None
    max_attempts: int = 4

    def __post_init__(self) -> None:
        self.max_attempts = max(1, int(self.max_attempts))
        self._last_request_at = 0.0
        self._requests_attempted = 0
        self._requests_succeeded = 0
        self._requests_failed = 0
        self._visited_urls: list[str] = []
        self._retry_not_before: str | None = None
        self._access_denials = 0
        self._robots_by_origin: dict[tuple[str, str, int], RobotsRules] = {}
        self._robots_unavailable: set[tuple[str, str, int]] = set()
        self._robots_unavailable_errors: dict[
            tuple[str, str, int], RobotsUnavailableError | RobotsAccessRefusedError
        ] = {}
        self._last_robots_origin: tuple[str, str, int] | None = None
        # Politique retenue par origine (lue ou copie réutilisée), publiée dans la couverture pour être gardée.
        self._robots_copies: dict[str, robots_policy_copies.RobotsPolicyCopy] = {}
        # Copie commune lue pour chaque origine (``robots_policy_store``), gardée pour le repli d'une panne passagère.
        self._shared_robots: dict[str, robots_policy_copies.RobotsPolicyCopy] = {}
        self._robots_status: dict[str, Any] = {"state": "not_checked"}
        headers = {
            "User-Agent": self.user_agent,
            "Accept": self.accept,
            "Accept-Language": "fr-FR,fr;q=0.9,en;q=0.8",
        }
        if self.extra_headers:
            headers.update(self.extra_headers)
        transport = configured_transport(self.base_url)
        self._fetch_transport = "supabase" if transport is not None else "direct"
        transport_options = {"transport": transport} if transport is not None else {}
        self._client = httpx.Client(
            headers=headers,
            timeout=self.timeout_seconds,
            follow_redirects=False,
            verify=self.tls_context if self.tls_context is not None else True,
            **transport_options,
        )
        self._robots = RobotsRules()
        try:
            ensure_source_task_deadline("admitting initial robots policy request")
            self._robots, reused = self._load_robots(urljoin(self.base_url, "/robots.txt"))
            ensure_source_task_deadline("finishing initial robots policy parsing")
            base_origin = _origin(urlparse(self.base_url))
            if base_origin is not None:
                self._robots_by_origin[base_origin] = self._robots
                self._record_verified_robots(base_origin, self._robots, reused=reused)
            if self._last_robots_origin is not None and self._last_robots_origin != base_origin:
                self._robots_by_origin[self._last_robots_origin] = self._robots
                self._record_verified_robots(self._last_robots_origin, self._robots, reused=reused)
        except SourceTaskDeadlineExceeded:
            raise
        except Exception as exc:  # pragma: no cover - depends on network state
            base_origin = _origin(urlparse(self.base_url))
            reused = self._reuse_robots_copy(base_origin, exc)
            if reused is not None and base_origin is not None:
                self._robots = reused
                self._robots_by_origin[base_origin] = reused
            else:
                error = self._remember_robots_unavailable(base_origin, exc)
                self._robots_status = _robots_failure_status(error)
                LOGGER.warning("Could not verify robots.txt for %s: %s", self.base_url, exc)

    def _record_verified_robots(
        self, origin: tuple[str, str, int], rules: RobotsRules, *, reused: robots_policy_copies.RobotsPolicyCopy | None = None
    ) -> None:
        """Keep a freshly read policy so that a later passing outage can reuse it (``robots_policy_copies``).

        A read policy also becomes the shared copy (``robots_policy_store``); a policy taken from the shared copy
        (``reused``) keeps its reading time, so that it never looks fresher than it is.
        """
        key = robots_policy_copies.origin_key(origin)
        if reused is not None:
            self._robots_copies[key] = reused
        elif len(rules.rules) <= robots_policy_copies.MAX_RULES:
            copy = robots_policy_copies.RobotsPolicyCopy(
                rules=rules.rules,
                crawl_delay=rules.crawl_delay,
                verified_at=datetime.now(UTC),
                user_agent_digest=robots_policy_copies.user_agent_digest(self.user_agent),
            )
            self._robots_copies[key] = copy
            robots_policy_store.save_verified(key, copy)
        if origin == _origin(urlparse(self.base_url)):
            self._robots_status = {"state": "verified"}
            if reused is not None:
                self._robots_status["shared_copy_age_hours"] = round(
                    reused.age(datetime.now(UTC)).total_seconds() / 3600, 2
                )

    def _load_robots(self, url: str) -> tuple[RobotsRules, robots_policy_copies.RobotsPolicyCopy | None]:
        """robots.txt of the origin of ``url``: read, or taken from the shared copy (``robots_policy_copies``).

        Returns the rules and, when no request was sent, the shared copy they come from. After a recent failure no
        request is sent at all (``RobotsUnavailableError`` with ``probe_not_before``, or the recorded refusal);
        after a passing outage the next read is a probe: one request, no retry.
        """
        origin = _origin(urlparse(url))
        key = robots_policy_copies.origin_key(origin) if origin is not None else None
        shared = robots_policy_store.load(key) if key is not None else None
        if key is not None and shared is not None and shared.copy is not None:
            self._shared_robots[key] = shared.copy
        decision = robots_policy_copies.before_fetch(shared, self.user_agent)
        if decision.action == "reuse" and decision.copy is not None:
            self._last_robots_origin = origin
            return RobotsRules(decision.copy.rules, decision.copy.crawl_delay), decision.copy
        if decision.failure is not None and decision.action in {"not_due", "refused"}:
            failure = decision.failure
            message = (
                f"robots.txt could not be verified for {key}: last read failed at {failure.failed_at.isoformat()} "
                f"({failure.failure_class}); next read after {failure.probe_not_before().isoformat()}"
            )
            if decision.action == "refused":
                raise RobotsAccessRefusedError(message, origin=origin)
            error = RobotsUnavailableError(
                message, origin=origin, transient=True, probe_not_before=failure.probe_not_before()
            )
            error.recorded_failure_class = failure.failure_class
            error.recorded_failure_by = failure.recorded_by
            error.recorded_failure_at = failure.failed_at
            raise error
        try:
            response = self._fetch_robots(url, probe=decision.probe)
            ensure_source_task_deadline("parsing robots policy response")
            rules = _parse_robots_response(response, self.user_agent)
        except (RobotsUnavailableError, RobotsAccessRefusedError) as exc:
            if key is not None and not isinstance(exc.__cause__, HostTurnWaitExceeded):
                robots_policy_store.save_failure(key, robots_policy_copies.RobotsFailure(
                    robots_failure_class(exc), datetime.now(UTC), recorded_by=robots_policy_copies.PAGES
                ))
            raise
        return rules, None

    def _reuse_robots_copy(self, origin: tuple[str, str, int] | None, exc: BaseException) -> RobotsRules | None:
        """The last verified policy of ``origin`` when robots.txt is only passingly unreachable (RFC 9309 §2.4).

        Only a ``RobotsUnavailableError`` marked transient qualifies: an access refusal, an HTML challenge,
        a redirect outside the source or a 4xx keep failing closed, as does a copy older than 24 hours.
        """
        if origin is None or not isinstance(exc, RobotsUnavailableError) or not exc.transient:
            return None
        now = datetime.now(UTC)
        key = robots_policy_copies.origin_key(origin)
        copy = robots_policy_copies.recall(key, self.user_agent, now, shared=self._shared_robots.get(key))
        if copy is None:
            return None
        age_hours = round(copy.age(now).total_seconds() / 3600, 2)
        LOGGER.warning(
            "robots.txt unreachable for %s (%s); reusing the policy verified %.1f h ago at %s "
            "(RFC 9309 section 2.4, 24 h at most)",
            key, type(exc.__cause__ or exc).__name__, age_hours, copy.verified_at.isoformat(),
        )
        self._robots_copies[key] = copy
        if origin == _origin(urlparse(self.base_url)):
            self._robots_status = {
                **_robots_failure_status(exc),
                "state": "reused_copy",
                "copy_verified_at": copy.verified_at.isoformat(),
                "copy_age_hours": age_hours,
            }
        return RobotsRules(copy.rules, copy.crawl_delay)

    @contextmanager
    def _host_turn(self, url: str, delay_seconds: float):
        """Hold the cross-process turn of the host of ``url`` around one request and its retries (``src.host_turn``).

        A turn that does not come in time becomes the source-task cutoff (the queued task is released without
        spending an attempt); outside a source task it stays a failed request.
        """
        try:
            with host_turn(url, delay_seconds=delay_seconds, deadline_remaining=source_task_deadline_remaining):
                yield
        except HostTurnWaitExceeded as exc:
            if source_task_deadline_remaining() is not None:
                if exc.deadline_reached:
                    raise SourceTaskDeadlineExceeded(f"waiting for the host turn of {exc.host}") from exc
                # Only busy: the task comes back later, not at once behind the same busy host.
                retry = datetime.now(UTC) + timedelta(seconds=BUSY_RETRY_DELAY_SECONDS)
                raise HostTurnBusy(exc.host, exc.waited, retry) from exc
            raise

    def _get_robots_with_retries(self, url: str, origin: str | None, *, probe: bool = False) -> httpx.Response:
        # A read that times out or is cut is tried again like a page (Enchères Immobilières, 31/10-02/11/2026:
        # four collections in nine stopped on one robots.txt timeout), at least ROBOTS_MIN_ATTEMPTS times.
        # A refusal or an HTTP error is not. A probe after a passing outage is one request with a short connection
        # timeout (robots_policy_copies.PROBE_INTERVAL).
        try:
            with self._host_turn(url, self.delay_seconds):
                return self._get_robots_attempts(url, origin, probe=probe)
        except HostTurnWaitExceeded as exc:
            raise RobotsUnavailableError(
                f"robots.txt could not be verified for {url}: {exc}", origin=origin, transient=True
            ) from exc

    def _get_robots_attempts(self, url: str, origin: str | None, *, probe: bool) -> httpx.Response:
        attempts = 1 if probe else max(ROBOTS_MIN_ATTEMPTS, int(getattr(self, "max_attempts", 4)))
        for attempt in range(attempts):
            try:
                timeout: float | httpx.Timeout = self.timeout_seconds
                if source_task_deadline_remaining() is not None:
                    timeout = source_task_bounded_timeout(self.timeout_seconds, "requesting robots policy")
                if probe:
                    timeout = httpx.Timeout(float(timeout), connect=min(float(timeout), ROBOTS_PROBE_CONNECT_TIMEOUT_SECONDS))
                elif source_task_deadline_remaining() is None:
                    return self._client.get(url)
                return self._client.get(url, timeout=timeout)
            except TRANSIENT_TRANSPORT_ERRORS as exc:
                ensure_source_task_deadline("handling failed robots policy request")
                if attempt == attempts - 1:
                    raise RobotsUnavailableError(
                        f"robots.txt could not be verified for {url}: {exc}",
                        origin=origin,
                        transient=True,
                    ) from exc
                _source_task_sleep(
                    max(self.delay_seconds, ROBOTS_RETRY_BASE_SECONDS * 2 ** attempt),
                    "waiting for robots policy retry",
                )
        raise RuntimeError("Robots retry budget exhausted")

    def _fetch_robots(self, url: str, *, probe: bool = False) -> httpx.Response:
        current_url = url
        self._last_robots_origin = None
        allowed_origins = (self.base_url, *self.allowed_redirect_origins)
        for redirect_count in range(MAX_SAFE_REDIRECTS + 1):
            ensure_source_task_deadline("admitting robots policy request")
            if not is_allowed_origin_url(current_url, allowed_origins):
                raise RobotsUnavailableError(
                    f"robots.txt redirect could not be verified outside configured source origin: {current_url}",
                    origin=_origin(urlparse(current_url)),
                )
            current_origin = _origin(urlparse(current_url))
            response = self._get_robots_with_retries(current_url, current_origin, probe=probe)
            ensure_source_task_deadline("receiving robots policy response")
            if response.status_code not in REDIRECT_STATUS_CODES:
                ensure_source_task_deadline("parsing robots policy response")
                if response.status_code in {404, 410}:
                    # RFC 9309 §2.3.1.3: an absent robots.txt means that no
                    # restrictions were published for this origin.
                    self._last_robots_origin = current_origin
                    return response
                if response.status_code >= 400:
                    if response.status_code in {401, 403}:
                        raise RobotsAccessRefusedError(
                            f"robots access refused for {current_url}: HTTP {response.status_code}",
                            response=response,
                            origin=current_origin,
                        )
                    raise RobotsUnavailableError(
                        f"robots.txt could not be verified for {current_url}: HTTP {response.status_code}",
                        response=response,
                        origin=current_origin,
                        # A server error is a passing outage (RFC 9309 §2.3.1.4); another 4xx is not.
                        transient=response.status_code >= 500,
                    )
                looks_like_challenge = _looks_like_html_challenge(response)
                ensure_source_task_deadline("finishing robots policy response parsing")
                if looks_like_challenge:
                    raise RobotsAccessRefusedError(
                        f"robots access refused for {current_url}: HTML challenge response",
                        response=response,
                        origin=current_origin,
                    )
                self._last_robots_origin = current_origin
                return response
            if redirect_count >= MAX_SAFE_REDIRECTS:
                raise RobotsUnavailableError(
                    f"robots.txt could not be verified for {url}: too many redirects",
                    origin=current_origin,
                )
            location = response.headers.get("location")
            if not location:
                raise RobotsUnavailableError(
                    f"robots.txt could not be verified for {current_url}: redirect has no location",
                    response=response,
                    origin=current_origin,
                )
            current_url = urljoin(current_url, location)
        raise RuntimeError(f"too many redirects while fetching {url}")

    def _remember_robots_unavailable(
        self,
        requested_origin: tuple[str, str, int] | None,
        exc: BaseException,
    ) -> RobotsUnavailableError | RobotsAccessRefusedError:
        if isinstance(exc, (RobotsUnavailableError, RobotsAccessRefusedError)):
            error = exc
        else:
            error = RobotsUnavailableError(
                f"robots.txt could not be verified for {self.base_url}: {exc}",
                origin=requested_origin,
            )
        origins = {origin for origin in (requested_origin, error.origin) if origin is not None}
        for origin in origins:
            self._robots_unavailable.add(origin)
            self._robots_unavailable_errors[origin] = error
        return error

    def _robots_for_url(self, url: str) -> RobotsRules:
        """Return robots policy for the exact origin that will be requested.

        Redirect targets are separate trust boundaries.  Load their robots.txt
        lazily before the first request and fail closed if that policy cannot be
        verified.  A network or server failure is surfaced as an unavailable
        source so the caller can retry it, never as an explicit robots refusal.
        """
        ensure_source_task_deadline("admitting robots policy lookup")
        origin = _origin(urlparse(url))
        if origin is None:
            raise RuntimeError(f"cannot determine source origin for {url}")
        base_origin = _origin(urlparse(self.base_url))
        if origin == base_origin:
            if origin in self._robots_unavailable:
                error = self._robots_unavailable_errors.get(origin)
                if error is not None:
                    raise error
                raise RobotsUnavailableError(
                    f"robots.txt could not be verified for {url}",
                    origin=origin,
                )
            return self._robots
        rules = self._robots_by_origin.get(origin)
        if rules is not None:
            return rules
        if origin in self._robots_unavailable:
            error = self._robots_unavailable_errors.get(origin)
            if error is not None:
                raise error
            raise RobotsUnavailableError(
                f"robots.txt could not be verified for redirect origin: {url}",
                origin=origin,
            )

        parsed = urlparse(url)
        robots_url = f"{parsed.scheme}://{parsed.netloc}/robots.txt"
        try:
            ensure_source_task_deadline("admitting redirect-origin robots policy request")
            rules, reused = self._load_robots(robots_url)
            ensure_source_task_deadline("finishing redirect-origin robots policy parsing")
        except SourceTaskDeadlineExceeded:
            raise
        except RobotsUnavailableError as exc:
            fallback = self._reuse_robots_copy(origin, exc)
            if fallback is not None:
                self._robots_by_origin[origin] = fallback
                return fallback
            self._remember_robots_unavailable(origin, exc)
            raise
        except Exception as exc:
            error = self._remember_robots_unavailable(origin, exc)
            raise error from exc
        self._robots_by_origin[origin] = rules
        self._record_verified_robots(origin, rules, reused=reused)
        if self._last_robots_origin is not None and self._last_robots_origin != origin:
            self._robots_by_origin[self._last_robots_origin] = rules
            self._record_verified_robots(self._last_robots_origin, rules, reused=reused)
        return rules

    def _request_delay(self, url: str) -> float:
        """Our configured cadence, raised to the origin's published Crawl-delay."""
        try:
            crawl_delay = self._robots_for_url(url).crawl_delay
        except SourceTaskDeadlineExceeded:
            raise
        except Exception:
            # An unverifiable policy is reported by _guard before any request.
            return self.delay_seconds
        return max(self.delay_seconds, crawl_delay or 0.0)

    def get(self, url: str) -> str:
        self._guard(url)
        response = self._request("GET", url)
        ensure_source_task_deadline("reading source response")
        text = response.text
        ensure_source_task_deadline("finishing source response parsing")
        return text

    def post_form(self, url: str, data: dict[str, Any]) -> str:
        self._guard(url)
        response = self._request("POST", url, data=data)
        ensure_source_task_deadline("reading source response")
        text = response.text
        ensure_source_task_deadline("finishing source response parsing")
        return text

    def _guard(self, url: str) -> None:
        ensure_source_task_deadline("admitting source request")
        allowed_origins = (self.base_url, *self.allowed_redirect_origins)
        if not is_allowed_origin_url(url, allowed_origins):
            raise RuntimeError(f"refusing URL outside configured source origin: {url}")
        if not self._robots_for_url(url).can_fetch(url):
            raise RuntimeError(f"robots.txt does not allow fetching {url}")

    def _ensure_retry_after_elapsed(self) -> None:
        """Refuse a request before the source's ``Retry-After`` deadline; an elapsed deadline is forgotten."""
        deadline = aware_timestamp(self._retry_not_before)
        if deadline is not None and deadline > datetime.now(UTC):
            raise RuntimeError(f"Source deferred until {self._retry_not_before}")
        self._retry_not_before = None

    def _request(self, method: str, url: str, **kwargs: Any) -> httpx.Response:
        ensure_source_task_deadline("admitting source request")
        self._ensure_retry_after_elapsed()
        if self._access_denials >= 2:
            raise RuntimeError("Source suspended after repeated access refusals")
        delay_seconds = self._request_delay(url)
        elapsed = time.monotonic() - self._last_request_at
        if elapsed < delay_seconds:
            _source_task_sleep(
                delay_seconds - elapsed,
                "waiting for source request cadence",
            )
        ensure_source_task_deadline("starting source request")
        LOGGER.info("Fetching %s", url)
        current_url = url
        current_method = method
        self._requests_attempted += 1
        try:
            for redirect_count in range(MAX_SAFE_REDIRECTS + 1):
                self._guard(current_url)
                # Le tour de l'hôte est rendu une fois notre délai (ou son Crawl-delay) écoulé (src.host_turn).
                with self._host_turn(current_url, self._request_delay(current_url)):
                    response = self._request_with_retries(current_method, current_url, **kwargs)
                ensure_source_task_deadline("parsing source response status")
                if response.status_code not in REDIRECT_STATUS_CODES:
                    response.raise_for_status()
                    ensure_source_task_deadline("finishing source response")
                    self._requests_succeeded += 1
                    self._visited_urls.append(current_url)
                    return response
                if redirect_count >= MAX_SAFE_REDIRECTS:
                    raise RuntimeError(f"too many redirects while fetching {url}")
                location = response.headers.get("location")
                if not location:
                    response.raise_for_status()
                    return response
                current_url = urljoin(current_url, location)
                if response.status_code == 303 or (
                    response.status_code in {301, 302} and current_method.upper() == "POST"
                ):
                    current_method = "GET"
                    kwargs.pop("data", None)
            raise RuntimeError(f"too many redirects while fetching {url}")
        except Exception:
            self._requests_failed += 1
            raise
        finally:
            self._last_request_at = time.monotonic()

    def _request_with_retries(self, method: str, url: str, **kwargs: Any) -> httpx.Response:
        # Retry only transient reads. Access refusals and invalid TLS chains
        # need an operator/source fix, not repeated traffic.
        attempts = max(1, int(getattr(self, "max_attempts", 4)))
        for attempt in range(attempts):
            self._http_attempts = getattr(self, '_http_attempts', 0) + 1
            ensure_source_task_deadline(f"admitting source HTTP attempt {attempt + 1}")
            request_kwargs = dict(kwargs)
            if source_task_deadline_remaining() is not None:
                request_kwargs["timeout"] = source_task_bounded_timeout(
                    self.timeout_seconds,
                    f"starting source HTTP attempt {attempt + 1}",
                )
            try:
                response = self._client.request(method, url, **request_kwargs)
                ensure_source_task_deadline(f"receiving source HTTP attempt {attempt + 1}")
            except SourceTaskDeadlineExceeded:
                raise
            except TRANSIENT_TRANSPORT_ERRORS as exc:
                ensure_source_task_deadline(f"handling failed source HTTP attempt {attempt + 1}")
                if attempt == attempts - 1 or "CERTIFICATE_VERIFY_FAILED" in str(exc):
                    raise
            else:
                ensure_source_task_deadline(f"parsing source HTTP attempt {attempt + 1}")
                if response.status_code in {401, 403}:
                    self._access_denials = getattr(self, "_access_denials", 0) + 1
                if response.status_code not in {408, 429, 500, 502, 503, 504}:
                    return response
                requested_delay = retry_after_seconds(response.headers.get("retry-after"))
                ensure_source_task_deadline("recording source retry delay")
                if requested_delay > 60 or (attempt == attempts - 1 and requested_delay):
                    try:
                        self._retry_not_before = (datetime.now(UTC) + timedelta(seconds=requested_delay)).isoformat()
                    except OverflowError:
                        self._retry_not_before = datetime.max.replace(tzinfo=UTC).isoformat()
                    return response
                if attempt == attempts - 1:
                    return response
                response.close()
                _source_task_sleep(
                    max(self.delay_seconds, 2 ** attempt, requested_delay),
                    "waiting for source HTTP retry",
                )
                continue
            _source_task_sleep(
                max(self.delay_seconds, 2 ** attempt),
                "waiting for source HTTP retry",
            )
        raise RuntimeError("Source retry budget exhausted")

    def coverage_metrics(self) -> dict[str, Any]:
        return {
            "fetch_transport": self._fetch_transport,
            "http_attempts_including_retries": getattr(self, '_http_attempts', 0),
            "requests_attempted": self._requests_attempted,
            "requests_succeeded": self._requests_succeeded,
            "requests_failed": self._requests_failed,
            "unique_urls_visited": len(set(self._visited_urls)),
            "retry_not_before": self._retry_not_before,
            "access_denials": self._access_denials,
            # State of the source's own robots.txt: verified, reused_copy (with its age), unavailable or refused.
            "robots_policy": dict(getattr(self, "_robots_status", {"state": "not_checked"})),
            robots_policy_copies.COVERAGE_KEY: {
                key: copy.to_json() for key, copy in getattr(self, "_robots_copies", {}).items()
            },
        }


def listing_signature(sale: dict[str, Any]) -> str | None:
    """Change-signature of a scraped list item (date + price + interrupted status).

    Both values must be present on the current list card before a known detail
    page can be skipped.  A partial signature can match a database row whose
    other value is also absent, even though the list page did not provide
    enough evidence to establish that the listing is unchanged.
    """
    from src.normalize import extract_starting_price, make_sale_signature, parse_french_datetime, source_sale_timezone

    sale_date = parse_french_datetime(sale.get("sale_date"), local_timezone=source_sale_timezone(sale))
    price = extract_starting_price(sale)
    if sale_date is None or price is None:
        return None
    date_part = sale_date.date().isoformat() if sale_date else None
    return make_sale_signature(date_part, price, _card_interrupted_status(sale))


_CARD_STATUS_KEYS = ("status", "statut", "badge", "status_label")
_CARD_BADGE_TEXT = re.compile(r"\b(annul[ée]e?s?|report[ée]e?s?|retir[ée]e?s?)\b", re.I)
_CARD_SENTENCE = re.compile(r"\bvente\s+(?:est\s+)?(annul[ée]e?|report[ée]e?|retir[ée]e?)\b", re.I)


def _card_interrupted_status(sale: dict[str, Any]) -> str | None:
    """The cancelled/postponed/withdrawn state a list card shows, if any."""
    from src.normalize import INTERRUPTED_SALE_STATUSES, normalize_status

    for key in _CARD_STATUS_KEYS:
        value = sale.get(key)
        # A badge such as « Vente annulée » is short; a long text is not one.
        if not isinstance(value, str) or len(value) > 60:
            continue
        match = _CARD_BADGE_TEXT.search(value)
        status = normalize_status(match.group(1) if match else value)
        if status in INTERRUPTED_SALE_STATUSES:
            return status
    sentence = _CARD_SENTENCE.search(str(sale.get("raw_text") or ""))
    if sentence:
        status = normalize_status(sentence.group(1))
        return status if status in INTERRUPTED_SALE_STATUSES else None
    return None


def should_fetch_detail(sale: dict[str, Any], known: dict[str, str] | None) -> bool:
    """Incremental scraping: skip the detail page of a listing already enriched
    in DB whose list-page price/date are unchanged. Marks the sale so the
    pipeline can drop it before normalization/enrichment. Sources that only
    expose price/date on the detail page (no list signature) always fetch."""
    from src.rejected_listings import skip_detail
    from src.source_checkpoint import restore_detail

    if restore_detail(sale):
        return False
    source_url = str(sale.get("source_url") or "")
    if not known or not source_url or source_url not in known:
        # Absente de la base : relue, sauf si elle a été refusée il y a moins de 7 jours (src/rejected_listings.py).
        return not skip_detail(sale)
    signature = listing_signature(sale)
    if signature is not None and signature == known[source_url]:
        sale["_known_unchanged"] = True
        return False
    return True


def unique_dicts(items: list[dict[str, Any]], key: str) -> list[dict[str, Any]]:
    seen: set[str] = set()
    unique: list[dict[str, Any]] = []
    for item in items:
        marker = str(item.get(key) or "")
        if not marker or marker in seen:
            continue
        seen.add(marker)
        unique.append(item)
    return unique


SURFACE_UNIT = r"m(?:2|²)"


def normalize_surface_number(value: object) -> str | None:
    """Canonical decimal string for a French surface: « 1 234,5 » and « 1.234,5 » give « 1234.5 »."""
    from src.normalize import clean_text

    text = clean_text(value)
    if not text:
        return None
    text = text.replace(" ", "")
    if "," in text:
        text = text.replace(".", "").replace(",", ".")
    elif re.fullmatch(r"\d{1,3}(?:\.\d{3})+", text):
        text = text.replace(".", "")
    try:
        float(text)
    except ValueError:
        return None
    return text


def extract_surface(
    *values: object,
    number: str | None = None,
    unit: str = SURFACE_UNIT,
    labelled: tuple[str, ...] = (),
    exclude: Callable[[str, int, int], bool] | None = None,
) -> str | None:
    """First surface in square metres found in the texts, as a canonical decimal string.

    ``labelled`` patterns (number in group 1) are tried first, over every text.
    ``exclude(text, start, end)`` marks matches to ignore (e.g. cadastral parcels)
    unless nothing else was found. A value the text clearly gives to the land or an annex of a named property
    (« appartement avec terrasse de 20 m² ») is never returned; past it, only a value announced as the property's own is.
    A value too large for its annex (« maison avec cour de 200 m² ») gives way to a property surface stated later.
    """
    from src.enrichment.surface_text_rules import (
        value_exceeds_its_annex,
        value_is_announced_as_property,
        value_is_labelled_as_property,
        value_measures_annex_of_property,
    )
    from src.normalize import SURFACE_VALUE_PATTERN, parse_surface

    texts = [str(value) for value in values if value]
    for pattern in labelled:
        for text in texts:
            if match := re.search(pattern, text, re.I):
                return normalize_surface_number(match.group(1))
    found: list[tuple[re.Match[str], bool]] = []
    annex_seen = False
    for text in texts:
        for match in re.finditer(rf"\b{number or SURFACE_VALUE_PATTERN}\s*{unit}\b", text, re.I):
            if value_measures_annex_of_property(text, match.start(), match.end(), parse_surface(match.group(1))):
                annex_seen = True
                continue
            if annex_seen and not value_is_announced_as_property(text, match.start(), match.end()):
                continue
            found.append((match, bool(exclude and exclude(text, match.start(), match.end()))))
    kept = [match for match, excluded in found if not excluded]
    chosen = kept or [match for match, _ in found]
    if chosen and value_exceeds_its_annex(chosen[0].string, *chosen[0].span(), parse_surface(chosen[0].group(1))):
        chosen = [m for m in chosen[1:] if value_is_labelled_as_property(m.string, *m.span())] or chosen
    return normalize_surface_number(chosen[0].group(1)) if chosen else None


def fetch_detail_html(
    client: Any,
    sale: dict[str, Any],
    errors: list[str],
    *,
    label: str,
    url: str | None = None,
) -> str | None:
    """Fetch a detail page; on failure record it on the sale and return None."""
    source_url = url or str(sale.get("source_url") or "")
    try:
        return client.get(source_url)
    except Exception as exc:
        LOGGER.warning("%s detail fetch failed for %s: %s", label, source_url, exc)
        errors.append(DetailReadError(f"detail {source_url}: {exc}"))
        sale["_detail_fetch_failed"] = True
        sale["source_detail_status"] = "failed"
        return None


def _robots_match(pattern: str, target: str) -> bool:
    end_anchor = pattern.endswith("$")
    raw = pattern[:-1] if end_anchor else pattern
    expression = re.escape(raw).replace(r"\*", ".*")
    if end_anchor:
        expression = f"^{expression}$"
    else:
        expression = f"^{expression}"
    return re.match(expression, target) is not None

"""Identifiable, respectful collection: user agent, Crawl-delay, document robots (P2-13)."""

from __future__ import annotations

import re
from contextlib import contextmanager
from pathlib import Path

import httpx
import pytest

from src import document_politeness, pdf_enrichment, source_task_deadline
from src.config import DEFAULT_USER_AGENT, load_settings
from src.document_politeness import (
    DocumentPoliteness,
    DocumentRobotsDisallowed,
    DocumentRobotsUnavailable,
)
from src.pdf_permanent_failure import PermanentDocumentFailure
from src.sources import common
from src.sources.common import RobotsRules

BOT = "ImmojudisBot/1.0 (+https://immojudis.com/contact)"


# --- user agent ---------------------------------------------------------------


def test_default_user_agent_identifies_the_bot(monkeypatch) -> None:
    monkeypatch.delenv("AUCTION_USER_AGENT", raising=False)

    assert DEFAULT_USER_AGENT == BOT
    assert load_settings()["user_agent"] == BOT


def test_blank_variable_falls_back_to_the_bot_identity(monkeypatch) -> None:
    # An unset GitHub variable reaches the process as an empty string.
    monkeypatch.setenv("AUCTION_USER_AGENT", "   ")

    assert load_settings()["user_agent"] == BOT


def test_user_agent_can_be_overridden(monkeypatch) -> None:
    monkeypatch.setenv("AUCTION_USER_AGENT", "ImmojudisBot/2.0 (+https://immojudis.com/contact)")

    assert load_settings()["user_agent"].startswith("ImmojudisBot/2.0")


def test_no_browser_user_agent_setting_remains() -> None:
    assert "browser_user_agent" not in load_settings()


def test_no_browser_user_agent_string_in_services() -> None:
    services = Path(__file__).resolve().parents[2]
    offenders = []
    for path in services.rglob("*"):
        if not path.is_file() or path.suffix not in {".py", ".md", ".example", ".txt", ".yml", ".json"}:
            continue
        if any(part in {"__pycache__", "node_modules", ".venv", "data"} for part in path.parts):
            continue
        if path == Path(__file__):
            continue
        text = path.read_text(encoding="utf-8", errors="ignore")
        if re.search(r"Mozilla/\d|Chrome/\d|Safari/\d|AUCTION_BROWSER_USER_AGENT", text):
            offenders.append(str(path.relative_to(services)))
    assert offenders == []


def test_workflows_define_the_user_agent_variable() -> None:
    workflows = Path(__file__).resolve().parents[3] / ".github" / "workflows"
    for name in ("data-pipeline.yml", "recompute-existing-sales.yml", "source-coverage-audit.yml"):
        text = (workflows / name).read_text(encoding="utf-8")
        assert (
            "AUCTION_USER_AGENT: ${{ vars.AUCTION_USER_AGENT || 'ImmojudisBot/1.0 (+https://immojudis.com/contact)' }}"
            in text
        ), name


# --- Crawl-delay --------------------------------------------------------------


def test_crawl_delay_is_read_from_the_matching_group() -> None:
    robots = (
        "User-agent: *\nCrawl-delay: 2\nDisallow: /admin\n\n"
        "User-agent: ImmojudisBot\nCrawl-delay: 7.5\nDisallow: /private\n"
    )

    assert RobotsRules.parse(robots, BOT).crawl_delay == 7.5
    assert RobotsRules.parse(robots, "OtherBot/1.0").crawl_delay == 2.0


def test_crawl_delay_is_absent_or_ignored_when_invalid() -> None:
    assert RobotsRules.parse("User-agent: *\nDisallow: /x\n", BOT).crawl_delay is None
    for bad in ("soon", "-3", "nan", "inf", ""):
        assert RobotsRules.parse(f"User-agent: *\nCrawl-delay: {bad}\n", BOT).crawl_delay is None


def test_crawl_delay_does_not_change_allow_and_disallow_rules() -> None:
    rules = RobotsRules.parse("User-agent: *\nCrawl-delay: 4\nDisallow: /admin\nAllow: /admin/public\n", BOT)

    assert rules.crawl_delay == 4.0
    assert rules.can_fetch("https://example.test/page")
    assert not rules.can_fetch("https://example.test/admin/x")
    assert rules.can_fetch("https://example.test/admin/public/x")


def test_crawl_delay_only_group_is_still_selected() -> None:
    robots = "User-agent: ImmojudisBot\nCrawl-delay: 9\n\nUser-agent: *\nDisallow: /a\n"

    parsed = RobotsRules.parse(robots, BOT)
    assert parsed.crawl_delay == 9.0
    assert parsed.can_fetch("https://example.test/a")


# --- groupes robots.txt (RFC 9309 §2.2.1) --------------------------------------


def test_a_group_for_another_bot_whose_name_is_inside_ours_does_not_apply() -> None:
    robots = "User-agent: bot\nDisallow: /\n\nUser-agent: *\nDisallow: /private\n"

    rules = RobotsRules.parse(robots, BOT)

    assert rules.can_fetch("https://example.test/page")
    assert not rules.can_fetch("https://example.test/private/x")


def test_our_group_is_found_by_product_token_in_any_case_and_with_a_version() -> None:
    for agent in ("immojudisbot", "IMMOJUDISBOT", "ImmojudisBot/1.0"):
        robots = f"User-agent: *\nDisallow: /a\n\nUser-agent: {agent}\nDisallow: /b\n"
        rules = RobotsRules.parse(robots, BOT)
        assert rules.can_fetch("https://example.test/a"), agent
        assert not rules.can_fetch("https://example.test/b"), agent
    # « immojudis » n'est pas le jeton « immojudisbot » : le groupe * s'applique.
    rules = RobotsRules.parse("User-agent: immojudis\nDisallow: /\n\nUser-agent: *\nDisallow: /a\n", BOT)
    assert rules.can_fetch("https://example.test/page")


def test_groups_of_the_same_agent_are_merged() -> None:
    robots = (
        "User-agent: ImmojudisBot\nDisallow: /a\nCrawl-delay: 3\n\n"
        "User-agent: *\nDisallow: /star\n\n"
        "User-agent: immojudisbot\nDisallow: /b\nCrawl-delay: 5\n"
    )

    rules = RobotsRules.parse(robots, BOT)

    assert not rules.can_fetch("https://example.test/a")
    assert not rules.can_fetch("https://example.test/b")
    assert rules.can_fetch("https://example.test/star")
    assert rules.crawl_delay == 5.0


def test_star_groups_are_merged_when_no_group_names_us() -> None:
    robots = "User-agent: *\nDisallow: /a\n\nUser-agent: OtherBot\nDisallow: /\n\nUser-agent: *\nDisallow: /b\n"

    rules = RobotsRules.parse(robots, BOT)

    assert not rules.can_fetch("https://example.test/a")
    assert not rules.can_fetch("https://example.test/b")
    assert rules.can_fetch("https://example.test/c")


def test_agents_listed_together_share_their_rules_and_blank_lines_do_not_end_a_group() -> None:
    robots = "User-agent: OtherBot\n\nUser-agent: ImmojudisBot\n\nDisallow: /shared\n"

    rules = RobotsRules.parse(robots, BOT)

    assert not rules.can_fetch("https://example.test/shared/x")


class _Response:
    def __init__(self, status_code: int, text: str = "") -> None:
        self.status_code = status_code
        self.text = text
        self.content = text.encode()
        self.charset_encoding = None
        self.headers: dict[str, str] = {}

    def raise_for_status(self) -> None:
        if self.status_code >= 400:
            raise RuntimeError(f"HTTP {self.status_code}")

    def close(self) -> None:
        return None


def _frozen_client(monkeypatch, robots_text: str, *, delay_seconds: float):
    clock = {"now": 100.0}
    slept: list[float] = []
    monkeypatch.setattr(source_task_deadline.time, "monotonic", lambda: clock["now"])

    def sleep(seconds: float) -> None:
        slept.append(seconds)
        clock["now"] += seconds

    monkeypatch.setattr(common.time, "sleep", sleep)

    class Client:
        def __init__(self, **kwargs: object) -> None:
            del kwargs

        def get(self, url: str, **kwargs: object) -> _Response:
            del kwargs
            return _Response(200, robots_text if url.endswith("/robots.txt") else "page")

        def request(self, method: str, url: str, **kwargs: object) -> _Response:
            del method
            return self.get(url, **kwargs)

    monkeypatch.setattr(common.httpx, "Client", Client)
    client = common.PoliteHttpClient(
        base_url="https://source.example.test",
        user_agent=BOT,
        delay_seconds=delay_seconds,
        timeout_seconds=1,
    )
    return client, slept


def test_polite_client_waits_for_the_published_crawl_delay(monkeypatch) -> None:
    client, slept = _frozen_client(monkeypatch, "User-agent: *\nCrawl-delay: 6\n", delay_seconds=1.5)

    client.get("https://source.example.test/a")
    client.get("https://source.example.test/b")

    assert slept == [6.0]


def test_polite_client_keeps_its_own_delay_when_it_is_longer(monkeypatch) -> None:
    client, slept = _frozen_client(monkeypatch, "User-agent: *\nCrawl-delay: 1\n", delay_seconds=3.0)

    client.get("https://source.example.test/a")
    client.get("https://source.example.test/b")

    assert slept == [3.0]


def test_polite_client_without_crawl_delay_uses_the_configured_delay(monkeypatch) -> None:
    client, slept = _frozen_client(monkeypatch, "User-agent: *\nDisallow: /x\n", delay_seconds=1.5)

    client.get("https://source.example.test/a")
    client.get("https://source.example.test/b")

    assert slept == [1.5]


# --- document downloads -------------------------------------------------------


@pytest.fixture
def politeness_on(monkeypatch):
    monkeypatch.setattr(document_politeness, "POLITENESS_ENABLED", True)


class FakeClock:
    def __init__(self) -> None:
        self.now = 1000.0
        self.slept: list[float] = []

    def __call__(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.slept.append(round(seconds, 6))
        self.now += seconds


def _politeness(robots: dict[str, httpx.Response | Exception], clock: FakeClock, fetched: list[str]):
    def fetch(robots_url: str) -> httpx.Response:
        fetched.append(robots_url)
        result = robots[robots_url]
        if isinstance(result, Exception):
            raise result
        return result

    return DocumentPoliteness(user_agent=lambda: BOT, fetch_robots=fetch, sleep=clock.sleep, clock=clock)


def _text(status: int, body: str = "") -> httpx.Response:
    return httpx.Response(status, text=body, headers={"content-type": "text/plain"})


def test_robots_disallow_blocks_the_document(politeness_on) -> None:
    clock, fetched = FakeClock(), []
    politeness = _politeness(
        {"https://docs.example.test/robots.txt": _text(200, "User-agent: *\nDisallow: /private/")}, clock, fetched
    )

    politeness.wait_turn("https://docs.example.test/public/a.pdf")
    with pytest.raises(DocumentRobotsDisallowed):
        politeness.wait_turn("https://docs.example.test/private/b.pdf")

    assert fetched == ["https://docs.example.test/robots.txt"]


def test_same_host_requests_are_spaced_by_at_least_two_seconds(politeness_on, monkeypatch) -> None:
    monkeypatch.delenv("PDF_HOST_MIN_DELAY_SECONDS", raising=False)
    clock, fetched = FakeClock(), []
    politeness = _politeness({"https://docs.example.test/robots.txt": _text(404)}, clock, fetched)

    for name in ("a", "b", "c"):
        politeness.wait_turn(f"https://docs.example.test/{name}.pdf")

    # The robots request itself counts, so even the first document waits.
    assert clock.slept == [2.0, 2.0, 2.0]


def test_other_hosts_do_not_wait_for_each_other(politeness_on, monkeypatch) -> None:
    monkeypatch.delenv("PDF_HOST_MIN_DELAY_SECONDS", raising=False)
    clock, fetched = FakeClock(), []
    politeness = _politeness(
        {
            "https://one.example.test/robots.txt": _text(404),
            "https://two.example.test/robots.txt": _text(404),
        },
        clock,
        fetched,
    )

    politeness.wait_turn("https://one.example.test/a.pdf")
    clock.slept.clear()
    politeness.wait_turn("https://two.example.test/a.pdf")

    assert clock.slept == [2.0]  # only the host's own robots fetch delays its first document


@pytest.mark.parametrize(
    ("raw", "expected"),
    [("", 2.0), ("3.5", 3.5), ("0.2", 1.0), ("nan", 2.0), ("abc", 2.0)],
)
def test_host_delay_is_configurable_with_a_one_second_floor(politeness_on, monkeypatch, raw, expected) -> None:
    from src.document_politeness import configured_host_delay_seconds

    monkeypatch.setenv("PDF_HOST_MIN_DELAY_SECONDS", raw)
    assert configured_host_delay_seconds() == expected
    clock, fetched = FakeClock(), []
    politeness = _politeness({"https://docs.example.test/robots.txt": _text(404)}, clock, fetched)
    politeness.wait_turn("https://docs.example.test/a.pdf")
    assert clock.slept == [expected]


def test_crawl_delay_raises_the_document_delay(politeness_on) -> None:
    clock, fetched = FakeClock(), []
    politeness = _politeness(
        {"https://docs.example.test/robots.txt": _text(200, "User-agent: *\nCrawl-delay: 8\n")}, clock, fetched
    )

    politeness.wait_turn("https://docs.example.test/a.pdf")
    politeness.wait_turn("https://docs.example.test/b.pdf")

    assert clock.slept == [8.0, 8.0]


def test_elapsed_time_counts_toward_the_delay(politeness_on, monkeypatch) -> None:
    monkeypatch.delenv("PDF_HOST_MIN_DELAY_SECONDS", raising=False)
    clock, fetched = FakeClock(), []
    politeness = _politeness({"https://docs.example.test/robots.txt": _text(404)}, clock, fetched)
    politeness.wait_turn("https://docs.example.test/a.pdf")
    clock.slept.clear()

    clock.now += 1.0  # a slow download already took 1 s
    politeness.wait_turn("https://docs.example.test/b.pdf")

    assert clock.slept == [1.0]


@pytest.mark.parametrize(
    "response",
    [
        httpx.ConnectTimeout("robots timeout"),
        _text(503, "down"),
        _text(403, "denied"),
        _text(200, "<!doctype html><html><body>Just a moment...</body></html>"),
    ],
)
def test_unverifiable_robots_blocks_the_download_and_is_remembered(politeness_on, response) -> None:
    clock, fetched = FakeClock(), []
    politeness = _politeness({"https://docs.example.test/robots.txt": response}, clock, fetched)

    for _ in range(2):
        with pytest.raises(DocumentRobotsUnavailable):
            politeness.wait_turn("https://docs.example.test/a.pdf")

    assert fetched == ["https://docs.example.test/robots.txt"]


def test_disabled_politeness_never_fetches_or_waits(monkeypatch) -> None:
    monkeypatch.setattr(document_politeness, "POLITENESS_ENABLED", False)
    clock, fetched = FakeClock(), []
    politeness = _politeness({}, clock, fetched)

    politeness.wait_turn("https://docs.example.test/a.pdf")

    assert fetched == [] and clock.slept == []


def test_document_downloads_check_robots_before_every_hop(politeness_on, monkeypatch) -> None:
    sent: list[str] = []
    turns: list[str] = []

    class Redirect:
        status_code = 302
        headers = {"location": "https://cdn.example.test/file.pdf"}

    class Ok:
        status_code = 200
        headers: dict[str, str] = {}

    def send(url: str, **kwargs):
        sent.append(url)
        return Redirect() if url.startswith("https://docs.") else Ok()

    class Recorder:
        @contextmanager
        def turn(self, url: str):
            turns.append(url)
            yield

    monkeypatch.setattr(pdf_enrichment, "_send_pinned_document_request", send)
    monkeypatch.setattr(pdf_enrichment, "_DOCUMENT_POLITENESS", Recorder())

    pdf_enrichment._download_document_response(
        "https://docs.example.test/file.pdf", headers={}, timeout_seconds=5
    )

    assert turns == sent == ["https://docs.example.test/file.pdf", "https://cdn.example.test/file.pdf"]


def test_robots_disallowed_document_is_a_permanent_failure_without_a_request(politeness_on, monkeypatch) -> None:
    sent: list[str] = []
    monkeypatch.setattr(pdf_enrichment, "_send_pinned_document_request", lambda url, **kw: sent.append(url))

    class Refuse:
        @contextmanager
        def turn(self, url: str):
            raise DocumentRobotsDisallowed(f"robots.txt does not allow fetching {url}")
            yield

    monkeypatch.setattr(pdf_enrichment, "_DOCUMENT_POLITENESS", Refuse())

    with pytest.raises(PermanentDocumentFailure) as error:
        pdf_enrichment._download_document_response(
            "https://docs.example.test/private/a.pdf", headers={}, timeout_seconds=5
        )

    assert error.value.reason == "robots_disallowed"
    assert sent == []


def test_robots_fetch_uses_the_same_pinned_transport_and_identity(monkeypatch) -> None:
    seen: dict[str, object] = {}

    def send(url: str, *, headers: dict[str, str], timeout_seconds: float):
        seen.update(url=url, headers=headers, timeout=timeout_seconds)
        return _text(404)

    monkeypatch.setattr(pdf_enrichment, "_send_pinned_document_request", send)
    monkeypatch.setattr(pdf_enrichment, "load_settings", lambda: {"user_agent": BOT, "request_timeout_seconds": 7})

    pdf_enrichment._fetch_document_robots("https://docs.example.test/robots.txt")

    assert seen["url"] == "https://docs.example.test/robots.txt"
    assert seen["headers"]["User-Agent"] == BOT
    assert seen["timeout"] == 7.0


LICITOR_ROBOTS = "User-agent: *\nDisallow: /data/pub/\nAllow: /data/pub/media/annonce/\nAllow: /data/pub/pic/\n"


def test_live_robots_verdict_follows_the_published_allow_lines(politeness_on) -> None:
    clock, fetched = FakeClock(), []
    politeness = _politeness({"https://www.licitor.com/robots.txt": _text(200, LICITOR_ROBOTS)}, clock, fetched)

    assert politeness.is_disallowed("https://www.licitor.com/data/pub/media/annonce/10/97/38/1.pdf") is False
    assert politeness.is_disallowed("https://www.licitor.com/data/pub/doc/1.pdf") is True
    assert fetched == ["https://www.licitor.com/robots.txt"]  # cached per origin
    assert clock.slept == []  # a verdict never waits


def test_live_robots_verdict_is_unknown_when_unverifiable_or_disabled(politeness_on, monkeypatch) -> None:
    clock, fetched = FakeClock(), []
    politeness = _politeness({"https://docs.example.test/robots.txt": _text(503, "down")}, clock, fetched)
    assert politeness.is_disallowed("https://docs.example.test/a.pdf") is None

    monkeypatch.setattr(document_politeness, "POLITENESS_ENABLED", False)
    assert politeness.is_disallowed("https://docs.example.test/a.pdf") is None


def test_licitor_pre_check_prefers_the_live_robots_file(politeness_on, monkeypatch) -> None:
    clock, fetched = FakeClock(), []
    live = _politeness(
        {"https://www.licitor.com/robots.txt": _text(200, "User-agent: *\nDisallow: /data/pub/media/annonce/\n")},
        clock,
        fetched,
    )
    monkeypatch.setattr(pdf_enrichment, "_DOCUMENT_POLITENESS", live)

    # The live file wins over the offline mirror, in both directions.
    assert pdf_enrichment._is_robots_disallowed_licitor_document("https://www.licitor.com/data/pub/media/annonce/1.pdf")
    assert not pdf_enrichment._is_robots_disallowed_licitor_document("https://www.licitor.com/data/pub/doc/1.pdf")


def test_document_pause_never_outlives_the_pdf_deadline(monkeypatch) -> None:
    from types import SimpleNamespace

    from src import pdf_deadline
    from src.document_politeness import pause_within_deadline

    clock = FakeClock()
    fake_time = SimpleNamespace(monotonic=clock, sleep=clock.sleep)
    monkeypatch.setattr(document_politeness, "time", fake_time)
    monkeypatch.setattr(pdf_deadline, "time", fake_time)

    pause_within_deadline(2.0)  # sans échéance : la pause entière
    assert clock.slept == [2.0]

    clock.slept.clear()
    with pdf_deadline.pdf_deadline_scope(clock.now + 1.5):
        with pytest.raises(pdf_deadline.PdfDeadlineExceeded, match="waiting between document requests"):
            pause_within_deadline(5.0)
    assert clock.slept == [1.5]

"""L'audit manuel des sources ne publie que des nombres et des noms fixes : journal, résumé et artefact sont publics.

Chaque type d'audit est lancé avec la commande de son étape dans le workflow, sur une base et des pages factices dont
tous les textes portent un repère ; tout ce qu'il écrit hors du détail local est ensuite relu.
"""

from __future__ import annotations

import importlib
import json
import logging
import re
import shlex
import warnings
from collections.abc import Callable, Sequence
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from src import quality_sample_audit, source_coverage_audit, source_reconciliation_audit
from src.sources.common import ScrapeResult
from tests.test_trials_publish_no_content import MARK, SALE_ID, SALE_URL, WORKFLOWS
from tests.test_workflow_security import Step, parse_jobs

PIPELINE = Path(__file__).resolve().parents[1]
WORKFLOW = (WORKFLOWS / "source-coverage-audit.yml").read_text(encoding="utf-8")
LICITOR_URL = "https://www.licitor.com"
# Valeurs lues, reconnaissables entre toutes.
STORED_PRICE, READ_PRICE = 613741, 725386
PAGE = f"<title>{MARK}</title><p>{MARK} habite {SALE_URL}</p><a rel='next' href='/{MARK}?p=2'>2</a>"

Prepare = Callable[[pytest.MonkeyPatch, Exception | None], None]


def _speak() -> None:
    """Un module appelé cite ce qu'il lit dans un message et dans un avertissement."""
    logging.getLogger("src.sources.common").warning("Page illisible : %s", SALE_URL)
    warnings.warn(f"{MARK} {SALE_URL}", stacklevel=1)


def _inventory(monkeypatch: pytest.MonkeyPatch, failure: Exception | None) -> None:
    def answer(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/perdue"):
            raise httpx.ConnectError(f"{MARK} {SALE_URL}")
        return httpx.Response(403 if request.url.path.endswith("/refus") else 200, text=PAGE)

    def collect(fetch_details: bool) -> ScrapeResult:
        _speak()
        if failure is not None:
            raise failure
        with httpx.Client(transport=httpx.MockTransport(answer)) as client:
            client.get(f"{LICITOR_URL}/{MARK}/liste")
            module.parse_licitor_list_sales()
            client.get(f"{LICITOR_URL}/{MARK}/refus")
            with pytest.raises(httpx.ConnectError):
                client.get(f"{LICITOR_URL}/{MARK}/perdue")
        sale = {"source_url": SALE_URL, "external_id": MARK, "department": MARK, "status": MARK}
        return ScrapeResult([sale], [f"{MARK} {SALE_URL}"], {"stop_reason": MARK, "list_pages": [MARK]})

    module = SimpleNamespace(
        scrape_licitor_aquitaine_result=collect,
        parse_licitor_list_sales=lambda: [{"source_url": SALE_URL, "source_lots": [{"raw_text": MARK}]}],
    )
    monkeypatch.setattr(source_coverage_audit, "importlib", SimpleNamespace(import_module=lambda _name: module))


class FakeDatabase:
    """La base factice : toutes les ventes demandées sauf la dernière, qui n'est plus au catalogue."""

    def __enter__(self) -> FakeDatabase:
        return self

    def __exit__(self, *_exc: object) -> None:
        return None

    def cursor(self, **_kwargs: Any) -> FakeDatabase:
        return self

    def execute(self, _sql: str, params: Sequence[list[str]] = ()) -> None:
        self.ids = params[0] if params else []

    def fetchall(self) -> list[dict[str, Any]]:
        evidence = {"source_conflicts": [MARK], "document_analysis": {"quote": MARK}}
        return [
            {"id": sale_id, "status": MARK, "address": f"{MARK} 1", "city": MARK, "starting_price_eur": STORED_PRICE,
             "raw_payload": evidence, "documents": [{"url": SALE_URL}],
             "sale_procedure": {"verification": {"issues": [MARK]}}}
            for sale_id in self.ids[:-1]
        ]  # fmt: skip


def _quality(monkeypatch: pytest.MonkeyPatch, failure: Exception | None) -> None:
    pages = iter([True])

    def connect(_url: str) -> FakeDatabase:
        _speak()
        if failure is not None:
            raise failure
        return FakeDatabase()

    def fetch(_source: str, url: str, *_args: Any) -> tuple[str, str, dict[str, Any]]:
        if not next(pages, False):
            raise ValueError(f"{MARK} {url}")
        raw = {"title": MARK, "address": f"12 rue {MARK}", "city": MARK, "starting_price_eur": READ_PRICE,
               "raw_text": MARK, "source_lots": [{"raw_text": MARK}], "documents": [{"url": SALE_URL}]}  # fmt: skip
        return url, PAGE, raw

    monkeypatch.setattr(quality_sample_audit, "connect", connect)
    monkeypatch.setattr(quality_sample_audit, "fetch_public_detail", fetch)


def _reconciliation(monkeypatch: pytest.MonkeyPatch, failure: Exception | None) -> None:
    class Client:
        def __init__(self, **_kwargs: Any) -> None:
            _speak()
            if failure is not None:
                raise failure
            self.pages = iter([PAGE])

        def get(self, url: str) -> str:
            page = next(self.pages, None)
            if page is None:
                request = httpx.Request("GET", url)
                raise httpx.HTTPStatusError(f"{MARK} {url}", request=request, response=httpx.Response(403))
            return page

    monkeypatch.setattr(source_reconciliation_audit, "PoliteHttpClient", Client)


# Type d'audit : source, préparation, ce que le bilan doit compter.
AUDITS: dict[str, tuple[str, Prepare, dict[str, Any]]] = {
    "inventory": ("licitor", _inventory, {
        "listings_emitted": 1, "requests": 3, "http_statuses": {"200": 1, "403": 1},
        "request_errors": {"ConnectError": 1},
    }),
    "quality_sample": ("licitor", _quality, {
        "rows": 10, "statuses": {"review_required": 1, "unverified": 9},
        "reasons": {"ValueError": 8, "not_in_current_catalogue": 1},
    }),
    "absent_details": ("licitor", _quality, {
        "rows": 103, "statuses": {"review_required": 1, "unverified": 102},
        "reasons": {"ValueError": 101, "not_in_current_catalogue": 1},
    }),
    "reconciliation": ("info_encheres", _reconciliation, {
        "rows": 14, "statuses": {"review_required": 1, "unverified": 13},
        "reasons": {"HTTPStatusError 403": 2, "source_access_denied_circuit_open": 11},
    }),
}  # fmt: skip


def _audit_step(kind: str) -> Step:
    (step,) = [
        step for job in parse_jobs(WORKFLOW) for step in job.steps if f"if: inputs.audit_kind == '{kind}'" in step.text
    ]
    return step


def _forbidden(source: str) -> set[str]:
    """Les repères des textes factices, puis l'identifiant et l'adresse des vraies ventes auditées."""
    listed = [row for path in (PIPELINE / "config").glob("*-20260912.json") for row in json.loads(path.read_text())]
    rows = [row for row in listed if row["source_name"] == source]
    return {
        MARK, MARK.lower(), "://", SALE_ID, str(STORED_PRICE), str(READ_PRICE),
        *(row["source_url"] for row in rows), *(row["id"] for row in rows if "id" in row),
    }  # fmt: skip


@pytest.fixture
def launch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capfd: pytest.CaptureFixture[str]
) -> Callable[..., tuple[int, str]]:
    """Lance la commande de l'étape ; rend son code de sortie et tout ce qu'elle a rendu public."""
    public = tmp_path / "public"
    public.mkdir()
    # Restaurés par monkeypatch : l'inventaire vide ou fixe ces variables pour son processus.
    for key in ("SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_DB_URL", "REPLICATE_API_TOKEN",
                "LLM_ENABLED", "TARGET_DEPARTMENTS"):  # fmt: skip
        monkeypatch.setenv(key, "")
    monkeypatch.setenv("REQUEST_TIMEOUT_SECONDS", "30")
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(public / "summary.md"))
    monkeypatch.delenv("GITHUB_ACTIONS", raising=False)
    monkeypatch.chdir(PIPELINE)

    def run(kind: str, *extra: str, failure: Exception | None = None) -> tuple[int, str]:
        source, prepare, _ = AUDITS[kind]
        command = _audit_step(kind).run.replace("$AUDIT_SOURCE", source).replace("$RUNNER_TEMP", str(public))
        _python, _m, module, *argv = shlex.split(command)
        main = importlib.import_module(module).main
        prepare(monkeypatch, failure)
        capfd.readouterr()
        with warnings.catch_warnings():
            warnings.simplefilter("always")
            code = main([*argv, *extra])
        streams = capfd.readouterr()
        files = "".join(path.read_text(encoding="utf-8") for path in sorted(public.iterdir()))
        return code, streams.out + streams.err + files

    return run


@pytest.mark.parametrize("kind", AUDITS)
def test_an_audit_publishes_counts_and_keeps_what_it_read_in_the_local_details(
    kind: str, launch: Callable[..., tuple[int, str]], tmp_path: Path
) -> None:
    source, _, expected = AUDITS[kind]
    details = tmp_path / "details.json"
    code, text = launch(kind, "--details", str(details))

    assert code == 0
    counts = json.loads((tmp_path / "public" / "source-audit-counts.json").read_text(encoding="utf-8"))
    assert {key: counts[key] for key in expected} == expected
    assert re.search(r"^WARNING src\.sources\.common:\d+$", text, re.M)
    assert re.search(r"^WARNING py\.warnings:\d+$", text, re.M)
    assert [part for part in _forbidden(source) if part in text] == []
    assert MARK in details.read_text(encoding="utf-8")


@pytest.mark.parametrize("kind", AUDITS)
def test_an_audit_that_fails_publishes_the_type_of_the_error_only(
    kind: str, launch: Callable[..., tuple[int, str]]
) -> None:
    _, text = launch(kind, failure=RuntimeError(f"{MARK} {SALE_URL}"))

    assert "RuntimeError" in text and "Traceback" not in text
    assert [part for part in _forbidden(AUDITS[kind][0]) if part in text] == []


@pytest.mark.parametrize("kind", AUDITS)
def test_the_details_are_refused_in_github_actions(
    kind: str, launch: Callable[..., tuple[int, str]], monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("GITHUB_ACTIONS", "true")
    details = tmp_path / "details.json"
    with pytest.raises(SystemExit):
        launch(kind, "--details", str(details))
    assert not details.exists()

    assert launch(kind)[0] == 0


def test_the_quality_audit_counts_each_field_by_state(launch: Callable[..., tuple[int, str]], tmp_path: Path) -> None:
    launch("quality_sample")

    counts = json.loads((tmp_path / "public" / "source-audit-counts.json").read_text(encoding="utf-8"))
    assert set(counts["fields"]) == set(quality_sample_audit.FIELDS)
    assert counts["fields"]["starting_price_eur"] == {"difference": 1}


def test_the_workflow_uploads_the_counts_only_and_offers_no_details() -> None:
    kinds = re.search(r"options: \[(inventory.*)\]", WORKFLOW)
    assert kinds is not None and set(kinds[1].split(", ")) == set(AUDITS)
    assert re.findall(r"^          path: (.+)$", WORKFLOW, re.M) == ["${{ runner.temp }}/source-audit-counts.json"]
    commands = [step.run for job in parse_jobs(WORKFLOW) for step in job.steps if "python -m src." in step.run]
    assert len(commands) == len(AUDITS)
    assert all(command.endswith('--output "$RUNNER_TEMP/source-audit-counts.json"') for command in commands)
    assert not any("--details" in command for command in commands)

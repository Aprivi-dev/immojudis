"""Une vente exclue de la lecture automatique n'est envoyée à aucun modèle, sur chaque chemin de la collecte.

Fausse liste d'exclusions, faux modèle : ni base, ni réseau.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Iterator
from contextlib import contextmanager, nullcontext
from functools import partial
from pathlib import Path
from types import SimpleNamespace
from typing import Any
from urllib.parse import unquote

import httpx
import pytest

from scripts import document_reading_trial, fact_chunk_trial
from src import document_reading, document_reading_exclusions, main, queued_runner
from src import document_vision_pass as vision
from src.enrichment import extract_structured as extraction
from src.pipeline_usage import QueueJobDeferred
from src.storage import supabase_client
from tests import test_document_reading_trial as reading_trial_case
from tests import test_document_vision_pass as vision_case
from tests import test_fact_chunk_trial as fact_trial_case
from tests.test_document_reading import MANIFEST
from tests.test_document_reading_trial import _manifest, _points
from tests.test_fact_chunk_trial import FakeTrialClient, _settings, _stored_rows
from tests.test_fact_fingerprint_chunk_size import _long_document_sale

DB_URL = "postgresql://example.test/db"
FACT_KEYS = ("llm_fact_extraction", "llm_extraction", "llm_fact_input_key", "llm_fact_coverage")


class ExclusionList:
    """La liste des exclusions, telle que la base la rend pour une URL."""

    def __init__(self) -> None:
        self.urls: set[str] = set()
        self.down = False

    def execute(self, sql: str, parameters: tuple[Any, ...]) -> Any:
        if self.down:
            raise ConnectionError("database unreachable")
        assert "document_reading_exclusions" in sql
        return SimpleNamespace(fetchone=lambda: (parameters[0] in self.urls,))


@pytest.fixture
def exclusions(monkeypatch: pytest.MonkeyPatch) -> ExclusionList:
    listed = ExclusionList()

    @contextmanager
    def connection(db_url: str) -> Iterator[ExclusionList]:
        assert db_url == DB_URL
        yield listed

    monkeypatch.setattr(supabase_client, "shared_postgres_connection", connection)
    monkeypatch.setattr(document_reading_exclusions, "load_settings", lambda: {"supabase_db_url": DB_URL})
    return listed


class Model:
    """Répond un objet vide ; ``after_call`` joue ce qui arrive pendant la lecture."""

    model = "test-model"

    def __init__(self, after_call: Callable[[], object] = lambda: None) -> None:
        self.calls = 0
        self.after_call = after_call

    def is_available(self) -> bool:
        return True

    def generate_json(self, _system: str, _user: str) -> dict[str, object]:
        self.calls += 1
        self.after_call()
        return {}


@pytest.fixture
def sale(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Any:
    monkeypatch.setenv("LLM_FACT_CHUNK_CHARS", "10000")
    for caller in (main, queued_runner):
        monkeypatch.setattr(
            caller, "enrich_sale_with_llm", partial(extraction.enrich_sale_with_llm, output_dir=tmp_path / "worker")
        )
    return _long_document_sale(tmp_path, monkeypatch)


# --- Extraction des faits -------------------------------------------------------------------------------------------


@pytest.mark.parametrize("provider", ["anthropic", "replicate"])
@pytest.mark.parametrize("listed", ["https://example.test/sale", "https://example.test/absorbed"])
def test_the_facts_of_an_excluded_sale_are_not_extracted_by_any_provider(
    sale: Any, exclusions: ExclusionList, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, provider: str, listed: str
) -> None:
    monkeypatch.setenv("LLM_PROVIDER", provider)
    model = Model()
    monkeypatch.setattr(extraction, "create_llm_client", lambda: model)
    sale.source_urls = ["https://example.test/absorbed"]
    exclusions.urls = {listed}

    stats = extraction.enrich_sale_with_llm(sale, output_dir=tmp_path / "out")

    assert model.calls == 0
    assert stats.excluded and not stats.errors and not stats.error_messages


def test_an_exclusion_stops_a_reading_under_way_and_the_passes_that_resume_it(
    sale: Any, exclusions: ExclusionList, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    under_way = Model(after_call=lambda: exclusions.urls.add(sale.source_url))
    stats = extraction.enrich_sale_with_llm(sale, client=under_way, output_dir=tmp_path / "out")
    assert under_way.calls == 1 and stats.excluded
    assert "llm_fact_extraction" not in sale.raw_payload  # une lecture interrompue n'est pas appliquée

    monkeypatch.setenv("LLM_FACT_MAX_CHUNKS", "1")
    resumed = Model()
    assert extraction.enrich_sale_with_llm(sale, client=resumed, output_dir=tmp_path / "out").excluded
    assert resumed.calls == 0


@pytest.mark.parametrize("fails", [False, True], ids=["answered", "failed"])
def test_an_exclusion_during_the_only_chunk_leaves_nothing_of_the_answer(
    sale: Any, exclusions: ExclusionList, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, fails: bool
) -> None:
    sale.documents = []
    saved: list[object] = []
    monkeypatch.setattr(extraction, "save_cached_result", lambda *args, **_kw: saved.append(args))

    def excluded_meanwhile() -> None:
        exclusions.urls.add(sale.source_url)
        if fails:
            raise RuntimeError("provider timeout")

    model = Model(after_call=excluded_meanwhile)
    stats = extraction.enrich_sale_with_llm(sale, client=model, output_dir=tmp_path / "out")

    assert model.calls == 1 and stats.excluded and not stats.errors
    assert not any(key in sale.raw_payload for key in FACT_KEYS)
    assert saved == [] and list((tmp_path / "out").rglob("*.json")) == []


def test_the_answer_waits_when_the_exclusions_become_unreadable_during_the_call(
    sale: Any, exclusions: ExclusionList, tmp_path: Path
) -> None:
    sale.documents = []
    before = document_reading_exclusions.unreadable_exclusions()
    model = Model(after_call=lambda: setattr(exclusions, "down", True))
    with pytest.raises(QueueJobDeferred):
        extraction.enrich_sale_with_llm(sale, client=model, output_dir=tmp_path / "out")
    assert not any(key in sale.raw_payload for key in FACT_KEYS)
    assert document_reading_exclusions.unreadable_exclusions() == before + 1


def test_a_pass_keeps_the_facts_already_extracted_from_an_excluded_sale(
    sale: Any, exclusions: ExclusionList, tmp_path: Path
) -> None:
    extraction.enrich_sale_with_llm(sale, client=Model(), output_dir=tmp_path / "out")
    before = {key: sale.raw_payload[key] for key in FACT_KEYS}
    exclusions.urls.add(sale.source_url)

    assert extraction.enrich_sale_with_llm(sale, client=Model(), output_dir=tmp_path / "new-worker").excluded

    assert {key: sale.raw_payload[key] for key in FACT_KEYS} == before


def test_nothing_is_sent_while_the_exclusions_cannot_be_read(
    sale: Any, exclusions: ExclusionList, tmp_path: Path
) -> None:
    exclusions.down = True
    model = Model()
    with pytest.raises(QueueJobDeferred):
        extraction.enrich_sale_with_llm(sale, client=model, output_dir=tmp_path / "out")
    assert model.calls == 0


def test_a_database_configured_without_its_direct_url_sends_nothing(
    sale: Any, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    settings = {"supabase_url": "https://example.test", "supabase_service_role_key": "test-key"}
    monkeypatch.setattr(document_reading_exclusions, "load_settings", lambda: settings)
    model = Model()
    with pytest.raises(QueueJobDeferred):
        extraction.enrich_sale_with_llm(sale, client=model, output_dir=tmp_path / "out")
    assert model.calls == 0


# --- Collecte et file -----------------------------------------------------------------------------------------------


def _collect(monkeypatch: pytest.MonkeyPatch, sales: list[Any], model: Model) -> main._PipelineRun:
    monkeypatch.setattr(main, "_can_use_paid_llm", lambda _sale: True)
    monkeypatch.setattr(main, "needs_fact_extraction", lambda _sale: True)
    run = main._PipelineRun(
        options=main.PipelineOptions(use_llm=True, upsert=False), settings={}, run_id=None, llm_client=model
    )
    run.enrichment_sales = sales
    main._enrich_with_llm(run)
    return run


def test_the_collection_skips_an_excluded_sale_without_error_and_reads_the_others(
    sale: Any, exclusions: ExclusionList, monkeypatch: pytest.MonkeyPatch
) -> None:
    excluded = sale.model_copy(deep=True, update={"source_url": "https://example.test/excluded"})
    excluded.documents = []
    exclusions.urls.add(excluded.source_url)

    run = _collect(monkeypatch, [excluded, sale], Model())

    assert not any(run.errors.values())
    assert "llm_fact_extraction" in sale.raw_payload and "llm_fact_extraction" not in excluded.raw_payload


def test_the_collection_goes_on_when_the_exclusions_cannot_be_read(
    sale: Any, exclusions: ExclusionList, monkeypatch: pytest.MonkeyPatch
) -> None:
    exclusions.down = True
    model = Model()
    run = _collect(monkeypatch, [sale], model)
    assert model.calls == 0 and len(run.errors["test"]) == 1
    assert run.enrichment_sales == [sale]


@pytest.fixture
def queue(sale: Any, monkeypatch: pytest.MonkeyPatch) -> SimpleNamespace:
    """Une tâche ``fact_extraction`` réclamée par la file : ce qu'elle devient, et ce qui est écrit sur la fiche."""
    state = SimpleNamespace(model=Model(), finished=[], deferred=[], written=[])
    job = {"id": "job", "source_url": sale.source_url, "job_type": "fact_extraction"}
    monkeypatch.setattr(queued_runner, "claim_auction_enrichment_jobs_from_supabase", lambda **_: [job])
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _: sale)
    monkeypatch.setattr(queued_runner, "restore_persisted_pdf_progress_for_sale", lambda _: [])
    monkeypatch.setattr(queued_runner, "documents_are_current", lambda _: True)
    monkeypatch.setattr(queued_runner, "has_current_fact_analysis", lambda _: False)
    monkeypatch.setattr(queued_runner, "sale_needs_position", lambda _: False)
    monkeypatch.setattr(queued_runner, "create_llm_client", lambda: state.model)
    monkeypatch.setattr(
        queued_runner, "upsert_sales_to_supabase", lambda sales, **_: state.written.extend(sales) or len(sales)
    )
    monkeypatch.setattr(
        queued_runner, "finish_auction_enrichment_job_in_supabase", lambda job_id, **how: state.finished.append(how)
    )
    monkeypatch.setattr(queued_runner, "defer_budget_jobs", lambda jobs, error: state.deferred.append(error))
    return state


def test_the_queue_closes_the_task_of_an_excluded_sale_and_keeps_its_facts(
    sale: Any, exclusions: ExclusionList, queue: SimpleNamespace, tmp_path: Path
) -> None:
    extraction.enrich_sale_with_llm(sale, client=Model(), output_dir=tmp_path / "earlier")
    before = {key: sale.raw_payload[key] for key in FACT_KEYS}
    sale.raw_payload["source_content_changed"] = True
    exclusions.urls.add(sale.source_url)

    queued_runner.run_enrichment_queue_batch(limit=1)

    assert queue.model.calls == 0
    assert queue.finished == [{"succeeded": True}] and queue.deferred == []
    (written,) = queue.written
    assert {key: written.raw_payload[key] for key in FACT_KEYS} == before
    assert "source_content_changed" not in written.raw_payload  # aucune lecture n'est plus en attente


def test_the_queue_puts_the_task_back_when_the_exclusions_cannot_be_read(
    exclusions: ExclusionList, queue: SimpleNamespace
) -> None:
    exclusions.down = True
    queued_runner.run_enrichment_queue_batch(limit=1)
    assert queue.model.calls == 0
    assert len(queue.deferred) == 1 and queue.finished == [] and queue.written == []


# --- Journaux publics ------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("path", ["queue", "collection", "pages"])
@pytest.mark.parametrize("when", ["before", "during"])
def test_the_public_logs_never_point_at_an_excluded_sale(
    sale: Any, exclusions: ExclusionList, queue: SimpleNamespace, monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture, capsys: pytest.CaptureFixture[str], path: str, when: str,
) -> None:
    caplog.set_level("INFO")

    def requested_from_the_database(found: Any) -> Any:
        """La fiche est relue par une vraie requête httpx, qui journalise son adresse."""
        with httpx.Client(transport=httpx.MockTransport(lambda _: httpx.Response(200))) as client:
            client.get("https://base.test/rest/v1/auction_sales", params={"source_url": f"eq.{found.source_url}"})
        return found

    def exclude() -> None:
        exclusions.urls.add(sale.source_url)

    if when == "before":
        exclude()
    if path == "pages":
        _pages_of_an_excluded_sale(monkeypatch, requested_from_the_database, when)
        identifiers = [vision_case.SALE_ID, vision_case.SOURCE_URL]
    else:
        identifiers = [sale.source_url]
        queue.model = Model(after_call=exclude)
        if path == "queue":
            monkeypatch.setattr(
                queued_runner, "fetch_sale_for_data_refresh", lambda _: requested_from_the_database(sale)
            )
            queued_runner.run_enrichment_queue_batch(limit=1)
            assert queue.finished == [{"succeeded": True}]
        else:
            _collect(monkeypatch, [sale], queue.model)
        assert queue.model.calls == (0 if when == "before" else 1)

    printed = capsys.readouterr()
    journal = unquote("\n".join((caplog.text, printed.out, printed.err)))
    assert not [name for name in identifiers if name in journal]
    assert not re.search(r"exclu|opposition", journal, re.I)


def _pages_of_an_excluded_sale(monkeypatch: pytest.MonkeyPatch, fetched: Callable[[Any], Any], when: str) -> None:
    """La passe des pages, sur une vente exclue avant le premier envoi, ou entre les lectures et l'écriture."""
    store = vision_case.Store(vision_case._sale(), [vision_case._candidate()])
    store.install(monkeypatch)
    fetch = vision._fetch_sale
    monkeypatch.setattr(vision, "_fetch_sale", lambda url: fetched(fetch(url)))
    store.excluded.add(vision_case.SOURCE_URL)
    store.is_readable = lambda: when == "during"
    readers = vision_case._readers(
        vision_case.FakeModel(vision_case.VALUES), vision_case.FakeModel(vision_case.VALUES)
    )
    settings = vision.VisionSettings("write", vision_case.OPEN_FIELDS)
    report = vision.run_pass(vision_case.DB_URL, settings, readers=readers, today=vision_case.TODAY)
    assert store.written == [] and (report.not_readable == 1) is (when == "before")


# --- Lecture détaillée des pièces -----------------------------------------------------------------------------------


def _read_dossier(
    monkeypatch: pytest.MonkeyPatch, exclusions: ExclusionList, model: Model
) -> tuple[dict[str, int], list[str]]:
    """Une passe sur une vente déjà sélectionnée ; rend ses comptes et les écritures faites."""
    written: list[str] = []
    row = ("sale-1", "https://example.test/sale", MANIFEST, None, None, 0, False, None, None, None, None, None, 0, None, False)

    class Database:
        def execute(self, sql: str, parameters: tuple[Any, ...] = ()) -> Any:
            if sql == document_reading.CANDIDATES_SQL:
                return SimpleNamespace(fetchall=lambda: [row])
            if sql.lstrip().startswith("select"):
                return exclusions.execute(sql, parameters)
            written.append(sql)
            return SimpleNamespace(rowcount=1)

    monkeypatch.setattr(document_reading, "_connect", lambda _url: nullcontext(Database()))

    def generate(system: str, user: str) -> dict[str, object]:
        return {**model.generate_json(system, user), "points": []}

    counts = document_reading.run_document_readings(
        DB_URL, max_sales=1, budget_seconds=600, generator=(generate, "test-model")
    )
    return counts, written


def test_a_dossier_excluded_after_its_selection_is_not_sent(
    exclusions: ExclusionList, monkeypatch: pytest.MonkeyPatch
) -> None:
    exclusions.urls.add("https://example.test/sale")
    model = Model()
    counts, written = _read_dossier(monkeypatch, exclusions, model)
    assert model.calls == 0 and written == [] and counts["excluded"] == 1


def test_a_dossier_excluded_during_its_reading_is_not_written(
    exclusions: ExclusionList, monkeypatch: pytest.MonkeyPatch
) -> None:
    model = Model(after_call=lambda: exclusions.urls.add("https://example.test/sale"))
    counts, written = _read_dossier(monkeypatch, exclusions, model)
    assert model.calls == 1 and written == []
    assert counts["excluded"] == 1 and counts["completed"] == 0


def test_a_dossier_that_is_not_excluded_is_read_and_written(
    exclusions: ExclusionList, monkeypatch: pytest.MonkeyPatch
) -> None:
    counts, written = _read_dossier(monkeypatch, exclusions, Model())
    assert counts["completed"] == 1 and written == [document_reading.UPSERT_SQL]


# --- Essais lancés à la main ----------------------------------------------------------------------------------------


def test_the_trial_reports_count_a_sale_excluded_since_its_selection_without_listing_it(
    exclusions: ExclusionList, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    exclusions.urls.add("https://example.test/sale-a")
    facts = fact_trial_case.FakeConnection(
        {
            sale_id: tuple(
                f"https://example.test/{sale_id}" if column == "source_url" else value
                for column, value in zip((*fact_chunk_trial.SALE_COLUMNS, "pdf_result"), row, strict=True)
            )
            for sale_id, row in _stored_rows(tmp_path, monkeypatch, ("sale-a", "sale-b")).items()
        }
    )
    fact_report = fact_chunk_trial.run_trial(
        facts, FakeTrialClient([{}] * 9), options=fact_chunk_trial.TrialOptions(sales=5), settings=_settings()
    )
    readings = reading_trial_case.FakeConnection(
        {sale_id: reading_trial_case._row(sale_id) for sale_id in ("sale-a", "sale-b")}
    )
    client = SimpleNamespace(
        model="test-model", usage=[], max_tokens=512, calls_made=0, generate_json_once=lambda *_: _points()
    )
    reading_report = document_reading_trial.run_trial(
        readings, client, options=document_reading_trial.TrialOptions(sales=5, profiles=("production",))
    )
    for report, module in ((fact_report, fact_chunk_trial), (reading_report, document_reading_trial)):
        text = module.render_report(report) + module.render_details(report)
        assert "sale-b" in text and "sale-a" not in text
        assert "plus lisibles : 1" in text and not re.search(r"exclu|opposition", text, re.I)


@pytest.mark.parametrize("down", [False, True], ids=["excluded", "unreadable"])
def test_the_fact_trial_sends_nothing(
    exclusions: ExclusionList, monkeypatch: pytest.MonkeyPatch, tmp_path: Path, down: bool
) -> None:
    (row,) = _stored_rows(tmp_path, monkeypatch, ("sale-a",)).values()
    exclusions.urls.add("https://example.test/sale")
    exclusions.down = down
    client = FakeTrialClient([])
    _, stop = fact_chunk_trial.trial_sale(
        row, client, options=fact_chunk_trial.TrialOptions(), settings=_settings(), deadline=60, clock=lambda: 0
    )
    assert client.calls_made == 0 and (stop is not None) == down


@pytest.mark.parametrize("down", [False, True], ids=["excluded", "unreadable"])
def test_the_reading_trial_sends_nothing(exclusions: ExclusionList, down: bool) -> None:
    exclusions.urls.add("https://example.test/sale")
    exclusions.down = down
    model = Model()
    client = SimpleNamespace(
        model="test-model", usage=[], max_tokens=512, generate_json_once=lambda s, u: model.generate_json(s, u) or _points()
    )
    _, stop = document_reading_trial.trial_profile(
        "production", document_reading.PRODUCTION_PROFILE, document_reading.documents_from_manifest(_manifest()), client,
        sale_id="sale-a", source_url="https://example.test/sale", sold_lot=None,
        deadline=60, clock=lambda: 0, sleep=lambda _: None,
    )
    assert model.calls == 0 and (stop is not None) == down

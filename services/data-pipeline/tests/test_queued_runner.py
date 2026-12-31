import json
import sys
import time
import types
from contextlib import nullcontext
from datetime import UTC, datetime, timedelta
from types import SimpleNamespace

import httpx
import pytest

from src import enrichment_claim_schedule, pdf_deadline
from src.admission import is_expired
from src.document_facts_version import DOCUMENT_FACTS_VERSION
from src.enrichment.extract_structured import LLMEnrichmentStats
from src.enrichment.llm_client import LLMProviderOutputRefused
from src.enrichment_queue_limits import (
    ENRICHMENT_BUDGET_SECONDS,
    ENRICHMENT_BUDGET_SECONDS_ENV,
    ENRICHMENT_MAX_JOBS,
    ENRICHMENT_MAX_JOBS_ENV,
)
from src.freshness import document_fingerprint
from src.llm_task_deadline import LLMTaskDeadlineExceeded, llm_task_deadline_remaining
from src.models import AuctionSale
from src.normalize import normalize_sale
from src.source_task_deadline import source_task_deadline_remaining

try:
    from src import queued_runner
except ModuleNotFoundError as exc:
    if exc.name != "pandas":
        raise
    sys.modules.pop("src.main", None)
    export_stub = types.ModuleType("src.export")
    export_stub.export_sales = lambda sales: ("out.json", "out.csv")
    sys.modules["src.export"] = export_stub
    from src import queued_runner
    del sys.modules["src.export"]

READ_DUE_ENRICHMENT_FAMILY_COUNTS = queued_runner._read_due_enrichment_family_counts


@pytest.fixture(autouse=True)
def no_active_running_run(monkeypatch) -> None:
    monkeypatch.setattr(queued_runner, "has_active_running_run_in_supabase", lambda: False)
    monkeypatch.setattr(queued_runner, "_read_due_enrichment_family_counts", lambda: {})


def test_queued_runner_skips_when_another_run_is_active(monkeypatch, capsys) -> None:
    monkeypatch.setattr(queued_runner, "fail_stale_running_runs_in_supabase", lambda: 1)
    monkeypatch.setattr(queued_runner, "has_active_running_run_in_supabase", lambda: True)

    assert queued_runner.main() == 0
    output = capsys.readouterr().out
    assert "already active" in output
    assert "Marked stale runs failed: 1" in output


def test_queued_runner_cleans_past_sales_without_queued_run(monkeypatch, capsys) -> None:
    monkeypatch.setattr(queued_runner, "fail_stale_running_runs_in_supabase", lambda: 2)
    monkeypatch.setattr(queued_runner, "fetch_next_queued_run_from_supabase", lambda: None)
    monkeypatch.setattr(queued_runner, "fetch_next_data_refresh_request_from_supabase", lambda: None)
    monkeypatch.setattr(
        queued_runner,
        "load_settings",
        lambda: {},
    )
    monkeypatch.setattr(queued_runner, "mark_past_sales_in_supabase", lambda: 3)

    assert queued_runner.main() == 0
    output = capsys.readouterr().out
    assert "Marked past sales: 3" in output
    assert "Marked stale runs failed: 2" in output


def test_queued_runner_refuses_a_leftover_llm_description_backfill_run(monkeypatch, capsys) -> None:
    finished: list[tuple[object, ...]] = []

    monkeypatch.setattr(queued_runner, "fail_stale_running_runs_in_supabase", lambda: 0)
    monkeypatch.setattr(
        queued_runner,
        "fetch_next_queued_run_from_supabase",
        lambda: {"id": "run-backfill", "source": "llm-description-backfill", "summary": {"limit": 11}},
    )
    monkeypatch.setattr(queued_runner, "fetch_next_data_refresh_request_from_supabase", lambda: None)
    monkeypatch.setattr(queued_runner, "close_open_run_in_supabase", lambda *args: finished.append(args))
    monkeypatch.setattr(
        queued_runner,
        "run_pipeline",
        lambda *args, **kwargs: pytest.fail("the removed AI description backfill must not start a run"),
    )

    assert queued_runner.main() == 1
    assert finished == [
        (
            "run-backfill",
            "failed",
            {"runner": "github_actions_queue"},
            {"runner": ["Invalid queued source: llm-description-backfill"]},
        )
    ]


def test_queued_runner_merges_a_crashed_pipeline_into_the_report_of_its_run(monkeypatch) -> None:
    """run_pipeline tient le bilan de son run : le niveau au-dessus fusionne l'exception, sans écraser ni rouvrir."""
    closed: list[tuple[object, ...]] = []

    monkeypatch.setattr(queued_runner, "fail_stale_running_runs_in_supabase", lambda: 0)
    monkeypatch.setattr(queued_runner, "fetch_next_queued_run_from_supabase", lambda: {"id": "run-1", "source": "all"})
    monkeypatch.setattr(queued_runner, "close_open_run_in_supabase", lambda *args: closed.append(args))

    def crashing_pipeline(_options):
        raise RuntimeError("stage crashed")

    monkeypatch.setattr(queued_runner, "run_pipeline", crashing_pipeline)

    assert queued_runner.main() == 1
    assert closed == [("run-1", "failed", {"runner": "github_actions_queue"}, {"runner": ["stage crashed"]})]


def test_queued_runner_defaults_missing_llm_flag_to_automatic(monkeypatch, capsys) -> None:
    captured = {}

    monkeypatch.setattr(queued_runner, "fail_stale_running_runs_in_supabase", lambda: 0)
    monkeypatch.setattr(queued_runner, "fetch_next_queued_run_from_supabase", lambda: {"id": "run-1", "source": "all"})
    monkeypatch.setattr(queued_runner, "fetch_next_data_refresh_request_from_supabase", lambda: None)
    monkeypatch.setattr(queued_runner, "mark_past_sales_in_supabase", lambda: 0)

    def fake_run_pipeline(options):
        captured["use_llm"] = options.use_llm
        captured["heavy_enrichment"] = options.heavy_enrichment
        return 0

    monkeypatch.setattr(queued_runner, "run_pipeline", fake_run_pipeline)

    assert queued_runner.main() == 0
    assert captured == {"use_llm": True, "heavy_enrichment": True}
    assert "llm=True" in capsys.readouterr().out


def test_queued_runner_respects_disabled_llm_on_queued_scroll(monkeypatch, capsys) -> None:
    captured = {}

    monkeypatch.setattr(queued_runner, "fail_stale_running_runs_in_supabase", lambda: 0)
    monkeypatch.setattr(
        queued_runner,
        "fetch_next_queued_run_from_supabase",
        lambda: {"id": "run-legacy", "source": "all", "use_llm": False},
    )
    monkeypatch.setattr(queued_runner, "fetch_next_data_refresh_request_from_supabase", lambda: None)
    monkeypatch.setattr(queued_runner, "mark_past_sales_in_supabase", lambda: 0)

    def fake_run_pipeline(options):
        captured["use_llm"] = options.use_llm
        captured["heavy_enrichment"] = options.heavy_enrichment
        return 0

    monkeypatch.setattr(queued_runner, "run_pipeline", fake_run_pipeline)

    assert queued_runner.main() == 0
    assert captured == {"use_llm": False, "heavy_enrichment": False}
    assert "llm=False" in capsys.readouterr().out


def test_queued_runner_processes_data_refresh_when_no_full_run(monkeypatch, capsys) -> None:
    finished = []
    calls = []
    sale = AuctionSale(
        source_name="avoventes",
        source_url="https://example.test/sale",
        city="Bordeaux",
        latitude=44.84,
        longitude=-0.57,
    )

    monkeypatch.setattr(queued_runner, "fail_stale_running_runs_in_supabase", lambda: 0)
    monkeypatch.setattr(queued_runner, "fetch_next_queued_run_from_supabase", lambda: None)
    monkeypatch.setattr(
        queued_runner,
        "fetch_next_data_refresh_request_from_supabase",
        lambda: {
            "id": "refresh-1",
            "source_url": "https://example.test/sale",
            "request_kind": "full",
        },
    )
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda source_url: sale)
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"cadastre_api_url": "https://cadastre.test"})
    monkeypatch.setattr(
        queued_runner,
        "enrich_cadastre_sales",
        lambda sales, settings: calls.append(("cadastre", sales[0].source_url)) or [{"source_url": sales[0].source_url}],
    )
    monkeypatch.setattr(
        queued_runner,
        "search_dpe",
        lambda settings, source_url: calls.append(("dpe", source_url)) or {"matched": 1},
    )
    monkeypatch.setattr(queued_runner, "upsert_cadastre_parcels_to_supabase", lambda rows: len(rows))
    monkeypatch.setattr(
        queued_runner,
        "finish_data_refresh_request_in_supabase",
        lambda request_id, status, summary=None, error_message=None: finished.append(
            (request_id, status, summary, error_message)
        ),
    )

    assert queued_runner.main() == 0
    assert calls == [
        ("cadastre", "https://example.test/sale"),
        ("dpe", "https://example.test/sale"),
    ]
    assert finished == [
        (
            "refresh-1",
            "completed",
            {
                "runner": "data_refresh_queue",
                "request_kind": "full",
                "source_url": "https://example.test/sale",
                "cadastre_rows": 1,
                "cadastre_upserted": 1,
                "dpe": {"matched": 1},
            },
            None,
        )
    ]
    assert "Completed Immojudis data refresh: refresh-1" in capsys.readouterr().out


@pytest.mark.parametrize("search", [{"skipped": "DPE_ENRICH_ENABLED is off"}, {"calls": 1, "stopped": "unavailable"}])
def test_a_dpe_request_without_a_search_is_not_completed(monkeypatch, search) -> None:
    finished: list[tuple] = []
    sale = normalize_sale({"source_name": "avoventes", "source_url": "https://example.test/sale"})
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _: sale)
    monkeypatch.setattr(queued_runner, "load_settings", dict)
    monkeypatch.setattr(queued_runner, "enrich_cadastre_sales", lambda sales, settings: [])
    monkeypatch.setattr(queued_runner, "upsert_cadastre_parcels_to_supabase", len)
    monkeypatch.setattr(queued_runner, "search_dpe", lambda settings, source_url: search)
    monkeypatch.setattr(queued_runner, "finish_data_refresh_request_in_supabase", lambda *args: finished.append(args))
    for kind in ("dpe", "full"):
        request = {"id": kind, "source_url": sale.source_url, "request_kind": kind}
        assert queued_runner.run_data_refresh_request(request) == 0

    reason = search.get("skipped") or search["stopped"]
    assert [(args[1], args[3:]) for args in finished] == [
        ("failed", (f"DPE search not done: {reason}",)),
        ("completed", ()),
    ]
    assert finished[1][2]["dpe"] == search


def test_enrichment_queue_runs_pdf_before_fact_extraction_and_completes_jobs(monkeypatch) -> None:
    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://example.test/enrichment-success",
            "documents": [{"label": "PV descriptif", "url": "https://example.test/pv.pdf"}],
        }
    )
    calls: list[str] = []
    finished: list[tuple[str, bool, str | None]] = []

    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_from_supabase",
        lambda limit: [
            {"id": "job-pdf", "source_url": sale.source_url, "job_type": "pdf"},
            {"id": "job-facts", "source_url": sale.source_url, "job_type": "fact_extraction"},
        ],
    )
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda source_url: sale)
    # This ordering test mocks the extractor itself; the progression and
    # strict-manifest contract is covered by the bounded-pass tests.
    monkeypatch.setattr(queued_runner, "manifest_is_complete", lambda *_args: True)
    monkeypatch.setattr(queued_runner, "create_llm_client", lambda: object())
    monkeypatch.setattr(queued_runner, "enrich_sale_from_pdfs", lambda current: calls.append("pdf") or SimpleNamespace(errors=0))
    monkeypatch.setattr(
        queued_runner,
        "enrich_sale_with_llm",
        lambda current, client, **kwargs: calls.append("facts")
            or current.raw_payload.update({"llm_prompt_version": queued_runner.load_settings()["llm_prompt_version"], "llm_fact_coverage": {"complete": True}})
        or LLMEnrichmentStats(valid_json=1),
    )
    monkeypatch.setattr(queued_runner, "geocode_sale", lambda current: calls.append("geocode"))
    monkeypatch.setattr(
        queued_runner,
        "derive_sale_facts",
        lambda current: calls.append("derive_sale_facts"),
    )
    monkeypatch.setattr(
        queued_runner,
        "upsert_sales_to_supabase",
        lambda sales, refresh_last_seen: calls.append("upsert") or len(sales),
    )
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, succeeded, error_message=None: finished.append((job_id, succeeded, error_message)),
    )

    assert queued_runner.run_enrichment_queue_batch(limit=10) == 2
    assert calls == ["pdf", "facts", "geocode", "derive_sale_facts", "upsert"]
    assert finished == [("job-pdf", True, None), ("job-facts", True, None)]


def test_enrichment_queue_rederives_source_facts_after_a_document_pass(monkeypatch) -> None:
    """La lecture des pièces change le type du bien : surfaces et caractéristiques de la source sont relues avec lui."""
    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://example.test/enrichment-rederive",
            "description": "Maison de 120 m2 avec jardin et garage",
            "documents": [{"label": "PV descriptif", "url": "https://example.test/pv.pdf"}],
        }
    )
    written: list[AuctionSale] = []

    def document_pass(current: AuctionSale) -> SimpleNamespace:
        current.property_type = "house"
        return SimpleNamespace(errors=0)

    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_from_supabase",
        lambda limit: [{"id": "job-pdf", "source_url": sale.source_url, "job_type": "pdf"}],
    )
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda source_url: sale)
    monkeypatch.setattr(queued_runner, "manifest_is_complete", lambda *_args: True)
    monkeypatch.setattr(queued_runner, "enrich_sale_from_pdfs", document_pass)
    monkeypatch.setattr(queued_runner, "geocode_sale", lambda current: None)
    monkeypatch.setattr(queued_runner, "upsert_sales_to_supabase", lambda sales, refresh_last_seen: written.extend(sales) or 1)
    monkeypatch.setattr(queued_runner, "finish_auction_enrichment_job_in_supabase", lambda *args, **kwargs: None)

    assert queued_runner.run_enrichment_queue_batch(limit=1) == 1
    payload = written[0].raw_payload
    assert payload["source_property_features_meta"]["schema_version"]
    assert payload["surface_analysis"]["version"] == "surface_reasoning_v1"
    assert payload["sale_procedure"]["schema_version"] == "sale_procedure_v1"


@pytest.mark.parametrize(
    ("source_name", "source_url"),
    [
        ("encheres_publiques", "https://www.encheres-publiques.com/vente/unauthorized"),
        ("avoventes", "https://avoventes.fr/vente/ep-document-unauthorized"),
    ],
)
def test_enrichment_queue_defers_unauthorized_encheres_publiques_before_side_effects(
    monkeypatch,
    source_name,
    source_url,
) -> None:
    sale = normalize_sale(
        {
            "source_name": source_name,
            "source_url": source_url,
            "documents": [
                {
                    "label": "PV descriptif",
                    "url": "https://www.encheres-publiques.com/documents/pv.pdf",
                }
            ],
        }
    )
    jobs = [
        {
            "id": f"job-ep-{job_type}",
            "source_url": sale.source_url,
            "job_type": job_type,
            "attempt_count": 2,
            "locked_at": "2026-09-30T08:00:00+00:00",
        }
        for job_type in ("pdf", "fact_extraction", "fact_claims")
    ]
    deferred: list[tuple[list[dict[str, object]], BaseException]] = []
    finished: list[tuple[object, dict[str, object]]] = []

    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_family_from_supabase",
        lambda *, family, limit: jobs,
    )
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {
        "enable_encheres_publiques_benchmark": True,
        "encheres_publiques_access_authorized": False,
        "llm_prompt_version": "test",
    })
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _: sale)
    monkeypatch.setattr(
        queued_runner,
        "defer_budget_jobs",
        lambda claimed, exc: deferred.append((list(claimed), exc)),
    )
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, **kwargs: finished.append((job_id, kwargs)),
    )
    for name in (
        "restore_persisted_pdf_progress_for_sale",
        "enrich_sale_from_pdfs",
        "settle_source_change_without_documents",
        "create_llm_client",
        "enrich_sale_with_llm",
        "geocode_sale",
        "derive_sale_facts",
        "upsert_sales_to_supabase",
        "retry_fact_claims_to_supabase",
    ):
        monkeypatch.setattr(
            queued_runner,
            name,
            lambda *args, _name=name, **kwargs: pytest.fail(
                f"unauthorized EP queue must not call {_name}"
            ),
        )

    assert queued_runner.run_enrichment_queue_batch(
        limit=len(jobs), family=queued_runner.ENRICHMENT_FAMILY
    ) == len(jobs)
    assert finished == []
    assert [job["id"] for job in deferred[0][0]] == [job["id"] for job in jobs]
    assert "access authorization required" in str(deferred[0][1]).lower()
    assert [job["attempt_count"] for job in deferred[0][0]] == [2, 2, 2]


def test_enrichment_queue_defers_ep_redirect_without_consuming_pdf_retry(monkeypatch) -> None:
    from src.config import EncheresPubliquesAccessNotAuthorized

    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://avoventes.fr/vente/redirects-to-ep",
            "documents": [
                {
                    "label": "PV descriptif",
                    "url": "https://documents.example.test/pv.pdf",
                }
            ],
        }
    )
    jobs = [
        {
            "id": f"job-redirect-ep-{job_type}",
            "source_url": sale.source_url,
            "job_type": job_type,
            "attempt_count": 3,
            "locked_at": "2026-09-30T08:00:00+00:00",
        }
        for job_type in ("pdf", "fact_extraction")
    ]
    deferred: list[tuple[list[dict[str, object]], BaseException]] = []
    finished: list[tuple[object, dict[str, object]]] = []
    redirect_error = EncheresPubliquesAccessNotAuthorized(
        "Encheres Publiques target discovered after redirect"
    )

    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_family_from_supabase",
        lambda *, family, limit: jobs,
    )
    monkeypatch.setattr(
        queued_runner,
        "load_settings",
        lambda: {
            "enable_encheres_publiques_benchmark": True,
            "encheres_publiques_access_authorized": False,
            "llm_prompt_version": "test",
        },
    )
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _: sale)
    monkeypatch.setattr(queued_runner, "restore_persisted_pdf_progress_for_sale", lambda _: None)
    monkeypatch.setattr(queued_runner, "documents_are_current", lambda _: False)
    monkeypatch.setattr(
        queued_runner,
        "enrich_sale_from_pdfs",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(redirect_error),
    )
    monkeypatch.setattr(
        queued_runner,
        "defer_budget_jobs",
        lambda claimed, exc: deferred.append((list(claimed), exc)),
    )
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, **kwargs: finished.append((job_id, kwargs)),
    )
    monkeypatch.setattr(
        queued_runner,
        "persist_pdf_document_checkpoint_to_supabase",
        lambda *_args, **_kwargs: pytest.fail(
            "authorization failures must not persist a partial PDF checkpoint"
        ),
    )
    for name in (
        "settle_source_change_without_documents",
        "create_llm_client",
        "enrich_sale_with_llm",
        "upsert_sales_to_supabase",
    ):
        monkeypatch.setattr(
            queued_runner,
            name,
            lambda *args, _name=name, **kwargs: pytest.fail(
                f"unauthorized redirect must not call {_name}"
            ),
        )

    assert queued_runner.run_enrichment_queue_batch(
        limit=len(jobs), family=queued_runner.ENRICHMENT_FAMILY
    ) == len(jobs)
    assert finished == []
    assert len(deferred) == 1
    assert deferred[0][0] == jobs
    assert isinstance(deferred[0][1], queued_runner.QueueJobDeferred)
    assert "access authorization required" in str(deferred[0][1]).lower()
    assert [job["attempt_count"] for job in deferred[0][0]] == [3, 3]


def test_enrichment_queue_reuses_verified_facts_when_ephemeral_pdf_cache_is_missing(monkeypatch) -> None:
    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://example.test/verified-facts-cache-loss",
            "documents": [{"label": "PV descriptif", "url": "https://example.test/pv.pdf"}],
        }
    )
    sale.raw_payload.update({"source_content_changed": False})
    finished: list[tuple[str, bool, str | None]] = []

    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_from_supabase",
        lambda limit: [{"id": "job-facts", "source_url": sale.source_url, "job_type": "fact_extraction"}],
    )
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda source_url: sale)
    monkeypatch.setattr(queued_runner, "settle_source_change_without_documents", lambda current: None)
    monkeypatch.setattr(queued_runner, "needs_fact_extraction", lambda current: True)
    monkeypatch.setattr(queued_runner, "has_current_fact_analysis", lambda current: True)
    monkeypatch.setattr(queued_runner, "documents_are_current", lambda current: False)
    monkeypatch.setattr(queued_runner, "eligible_pdf_job_due_at", lambda source_url: None)
    monkeypatch.setattr(
        queued_runner,
        "create_llm_client",
        lambda: (_ for _ in ()).throw(AssertionError("verified facts must not invoke the LLM")),
    )
    monkeypatch.setattr(queued_runner, "derive_sale_facts", lambda current: None)
    monkeypatch.setattr(queued_runner, "geocode_sale", lambda current: None)
    monkeypatch.setattr(queued_runner, "upsert_sales_to_supabase", lambda sales, refresh_last_seen: len(sales))
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, succeeded, error_message=None: finished.append((job_id, succeeded, error_message)),
    )

    assert queued_runner.run_enrichment_queue_batch(limit=1) == 1
    assert finished == [("job-facts", True, None)]


def test_enrichment_queue_cancels_preexisting_terminal_pdf_fact_job_without_llm(monkeypatch) -> None:
    sale = normalize_sale(
        {
            "source_name": "licitor",
            "source_url": "https://www.licitor.com/annonce/terminal-facts",
            "documents": [{"label": "PV", "url": "https://www.licitor.com/data/pv.pdf"}],
        }
    )
    document_url = sale.documents[0]["url"]
    sale.raw_payload["document_analysis"] = {
        "checked_at": datetime.now(UTC).isoformat(),
        "input_fingerprint": document_fingerprint(sale.documents),
        # Candidate filtering can produce a terminal skipped-only result
        # without a positive listed count, while the sale still has URLs.
        "documents_listed": 0,
        "documents_extracted": 0,
        "failed_documents": 0,
        "blocked_documents": 0,
        "blocked_document_urls": [],
        "blocked_document_reasons": [],
        "skipped_documents": 1,
        "skipped_document_urls": [document_url],
        "skipped_document_reasons": [{"url": document_url, "reason": "candidate_rejected"}],
        "terminal_document_urls": [],
        "coverage_status": "partial",
    }
    finished: list[tuple[str, bool, str | None, bool]] = []

    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_from_supabase",
        lambda limit: [{"id": "job-facts", "source_url": sale.source_url, "job_type": "fact_extraction"}],
    )
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda source_url: sale)
    monkeypatch.setattr(queued_runner, "settle_source_change_without_documents", lambda current: None)
    monkeypatch.setattr(
        queued_runner,
        "create_llm_client",
        lambda: (_ for _ in ()).throw(AssertionError("terminal PDF facts must not invoke the LLM")),
    )
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, succeeded, error_message=None, cancelled=False: finished.append(
            (job_id, succeeded, error_message, cancelled)
        ),
    )

    assert queued_runner.run_enrichment_queue_batch(limit=1) == 1
    assert finished == [
        ("job-facts", False, "review_required: no extractable PDF evidence", True)
    ]


def test_enrichment_queue_cancels_terminal_facts_and_completes_the_pdf_job(monkeypatch) -> None:
    sale = normalize_sale(
        {
            "source_name": "licitor",
            "source_url": "https://www.licitor.com/annonce/terminal-pdf-batch",
            "documents": [{"label": "PV", "url": "https://www.licitor.com/data/pv.pdf"}],
        }
    )
    document_url = sale.documents[0]["url"]
    calls: list[str] = []
    finished: list[tuple[str, bool, str | None, bool]] = []

    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_from_supabase",
        lambda limit: [
            {"id": "job-pdf", "source_url": sale.source_url, "job_type": "pdf"},
            {"id": "job-facts", "source_url": sale.source_url, "job_type": "fact_extraction"},
        ],
    )
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda source_url: sale)

    def terminal_pdf(current_sale):
        calls.append("pdf")
        current_sale.raw_payload["document_analysis"] = {
            "checked_at": datetime.now(UTC).isoformat(),
            "input_fingerprint": document_fingerprint(current_sale.documents),
            "progress_schema_version": 1,
            "manifest_complete": True,
            "documents_listed": 1,
            "documents_extracted": 0,
            "failed_documents": 0,
            "blocked_documents": 1,
            "blocked_document_urls": [document_url],
            "blocked_document_reasons": [{"url": document_url, "reason": "robots"}],
            "skipped_documents": 0,
            "skipped_document_urls": [],
            "terminal_document_urls": [],
            "coverage_status": "partial",
        }
        return SimpleNamespace(errors=0)

    monkeypatch.setattr(queued_runner, "enrich_sale_from_pdfs", terminal_pdf)
    monkeypatch.setattr(queued_runner, "settle_source_change_without_documents", lambda current: None)
    monkeypatch.setattr(
        queued_runner,
        "create_llm_client",
        lambda: (_ for _ in ()).throw(AssertionError("PDF-only terminal batch must not invoke the LLM")),
    )
    monkeypatch.setattr(queued_runner, "geocode_sale", lambda current: None)
    monkeypatch.setattr(queued_runner, "derive_sale_facts", lambda current: None)
    monkeypatch.setattr(queued_runner, "upsert_sales_to_supabase", lambda sales, refresh_last_seen: calls.append("upsert") or len(sales))
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, succeeded, error_message=None, cancelled=False: finished.append(
            (job_id, succeeded, error_message, cancelled)
        ),
    )

    assert queued_runner.run_enrichment_queue_batch(limit=2) == 2
    assert calls == ["pdf", "upsert"]
    assert finished == [
        ("job-facts", False, "review_required: no extractable PDF evidence", True),
        ("job-pdf", True, None, False),
    ]


def test_enrichment_queue_completes_pdf_job_when_documents_are_policy_blocked(monkeypatch) -> None:
    sale = normalize_sale(
        {
            "source_name": "licitor",
            "source_url": "https://www.licitor.com/annonce/policy-blocked",
            "documents": [{
                "label": "PV descriptif",
                "url": "https://www.licitor.com/data/pub/media/annonce/pv.pdf",
            }],
        }
    )
    finished: list[tuple[str, bool, str | None]] = []

    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_from_supabase",
        lambda limit: [{"id": "job-pdf", "source_url": sale.source_url, "job_type": "pdf"}],
    )
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda source_url: sale)

    def policy_blocked_pdf(current_sale):
        current_sale.raw_payload["document_analysis"] = {
            "checked_at": datetime.now(UTC).isoformat(),
            "input_fingerprint": document_fingerprint(current_sale.documents),
            "progress_schema_version": 1,
            "manifest_complete": True,
            "failed_documents": 0,
            "failed_document_urls": [],
            "blocked_documents": 1,
            "blocked_document_urls": [current_sale.documents[0]["url"]],
            "blocked_document_reasons": [{
                "url": current_sale.documents[0]["url"],
                "reason": "robots.txt disallows fetching this Licitor document",
            }],
            "skipped_document_urls": [],
            "terminal_document_urls": [],
            "coverage_status": "partial",
        }
        return SimpleNamespace(errors=0)

    monkeypatch.setattr(queued_runner, "enrich_sale_from_pdfs", policy_blocked_pdf)
    monkeypatch.setattr(queued_runner, "geocode_sale", lambda current: None)
    monkeypatch.setattr(queued_runner, "derive_sale_facts", lambda current: None)
    monkeypatch.setattr(queued_runner, "upsert_sales_to_supabase", lambda sales, refresh_last_seen: len(sales))
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, succeeded, error_message=None: finished.append((job_id, succeeded, error_message)),
    )

    assert queued_runner.run_enrichment_queue_batch(limit=1) == 1
    assert finished == [("job-pdf", True, None)]


@pytest.mark.parametrize("job_type", ["pdf", "fact_extraction"])
@pytest.mark.parametrize(("status", "dated", "raw", "kept"), [
    ("upcoming", True, {"sale_date_role": "opening"}, True),
    ("postponed", True, {}, True),
    ("upcoming", False, {"source_sale_schedule": {
        "opens_at": "2026-01-05T08:00:00+00:00", "closes_at": "2026-01-07T08:00:00+00:00",
    }}, False),
], ids=["opening", "postponed", "undated with a closed window"])
def test_enrichment_queue_pays_nothing_for_a_sale_that_is_over(monkeypatch, job_type, status, dated, raw, kept) -> None:
    sale = AuctionSale(
        source_name="autre_site",
        source_url="https://autre-site.example/vente/gardee",
        status=status,
        sale_date=datetime.now(UTC) - timedelta(days=2) if dated else None,
        documents=[{"label": "PV", "url": "https://autre-site.example/pv.pdf"}],
        raw_payload=raw,
    )
    assert is_expired(sale) is not kept
    finished: list[tuple[str, bool]] = []
    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_from_supabase",
        lambda limit: [{"id": "job", "source_url": sale.source_url, "job_type": job_type}],
    )
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda source_url: sale)

    def refused(*args, **kwargs):
        raise AssertionError("a sale out of the catalogue must not be processed")

    for name in ("restore_persisted_pdf_progress_for_sale", "enrich_sale_from_pdfs", "create_llm_client", "upsert_sales_to_supabase"):
        monkeypatch.setattr(queued_runner, name, refused)
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, succeeded, **kwargs: finished.append((job_id, succeeded)),
    )

    queued_runner.run_enrichment_queue_batch(limit=1)

    assert finished == [("job", True)]


def test_enrichment_queue_marks_every_sale_job_failed_on_extraction_error(monkeypatch) -> None:
    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://example.test/enrichment-failure",
        }
    )
    finished: list[tuple[str, bool, str | None]] = []
    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_from_supabase",
        lambda limit: [
            {"id": "job-facts", "source_url": sale.source_url, "job_type": "fact_extraction"},
            {"id": "job-display", "source_url": sale.source_url, "job_type": "display_description"},
        ],
    )
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda source_url: sale)
    monkeypatch.setattr(queued_runner, "create_llm_client", lambda: object())
    monkeypatch.setattr(
        queued_runner,
        "enrich_sale_with_llm",
        lambda current, client, **kwargs: LLMEnrichmentStats(error_messages=["invalid structured response"]),
    )
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, succeeded, error_message=None: finished.append((job_id, succeeded, error_message)),
    )

    assert queued_runner.run_enrichment_queue_batch(limit=10) == 2
    assert finished == [
        ("job-display", True, None),
        ("job-facts", False, "invalid structured response"),
    ]


def test_enrichment_queue_cancels_provider_refusal_without_mutating_sale(monkeypatch) -> None:
    previous_display = "Synthèse validée avant la suppression de la synthèse IA. " * 3
    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://example.test/enrichment-provider-refusal",
        }
    )
    sale.raw_payload.update(
        {
            "llm_display_description": previous_display,
            "llm_display_status": "accepted",
        }
    )
    job = {
        "id": "job-facts-refused",
        "source_url": sale.source_url,
        "job_type": "fact_extraction",
        "attempt_count": 1,
        "locked_at": "2026-10-01T00:00:00+00:00",
    }
    finished: list[tuple[str, dict[str, object]]] = []

    monkeypatch.setattr(queued_runner, "claim_auction_enrichment_jobs_from_supabase", lambda limit: [job])
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda source_url: sale)
    monkeypatch.setattr(queued_runner, "create_llm_client", lambda: object())
    monkeypatch.setattr(
        queued_runner,
        "enrich_sale_with_llm",
        lambda current, client, **kwargs: (_ for _ in ()).throw(
            LLMProviderOutputRefused(request_kind="fact_extraction")
        ),
    )
    monkeypatch.setattr(
        queued_runner,
        "upsert_sales_to_supabase",
        lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError("refused output must not be published")),
    )
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, **kwargs: finished.append((job_id, kwargs)) or True,
    )

    assert queued_runner.run_enrichment_queue_batch(limit=1) == 1
    assert finished == [
        (
            "job-facts-refused",
            {
                "succeeded": False,
                "cancelled": True,
                "error_message": "review_required: provider output policy refusal",
                "attempt_count": 1,
                "locked_at": "2026-10-01T00:00:00+00:00",
            },
        )
    ]
    assert sale.raw_payload["llm_display_description"] == previous_display
    assert "inappropriate content" not in str(finished)


def test_enrichment_queue_ends_a_leftover_display_job_without_any_call(monkeypatch) -> None:
    finished: list[tuple[str, bool, str | None]] = []

    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_from_supabase",
        lambda limit: [
            {"id": "job-display", "source_url": "https://example.test/leftover-display", "job_type": "display_description"}
        ],
    )
    for name in ("fetch_sale_for_data_refresh", "create_llm_client", "enrich_sale_with_llm", "upsert_sales_to_supabase"):
        monkeypatch.setattr(
            queued_runner,
            name,
            lambda *args, _name=name, **kwargs: pytest.fail(f"a leftover display job must not call {_name}"),
        )
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, succeeded, error_message=None: finished.append((job_id, succeeded, error_message)),
    )

    assert queued_runner.run_enrichment_queue_batch(limit=10) == 1
    assert finished == [("job-display", True, None)]


def test_enrichment_queue_replays_fact_claims_without_llm_or_catalogue_write(monkeypatch) -> None:
    sale = normalize_sale(
        {
            "source_name": "info_encheres",
            "source_url": "https://example.test/fact-claims-retry",
            "source_blocks": {"occupation": "Libre de toute occupation"},
        }
    )
    replayed: list[str] = []
    finished: list[tuple[str, bool, str | None]] = []

    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_from_supabase",
        lambda limit: [
            {
                "id": "job-fact-claims",
                "source_url": sale.source_url,
                "job_type": "fact_claims",
            }
        ],
    )
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda source_url: sale)
    # A sale can pass the retention boundary after its job was leased. Its
    # source observation still needs to be persisted before the lease ends.
    monkeypatch.setattr(queued_runner, "is_catalogue_expired", lambda current: True)
    monkeypatch.setattr(
        queued_runner,
        "retry_fact_claims_to_supabase",
        lambda current: replayed.append(current.source_url) or 1,
    )
    monkeypatch.setattr(
        queued_runner,
        "create_llm_client",
        lambda: (_ for _ in ()).throw(AssertionError("fact claim replay must not invoke the LLM")),
    )
    monkeypatch.setattr(
        queued_runner,
        "upsert_sales_to_supabase",
        lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError("fact claim replay must not rewrite catalogue")),
    )
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, succeeded, error_message=None: finished.append((job_id, succeeded, error_message)),
    )

    assert queued_runner.run_enrichment_queue_batch(limit=1) == 1
    assert replayed == [sale.source_url]
    assert finished == [("job-fact-claims", True, None)]


def test_enrichment_queue_does_not_complete_mixed_claim_job_when_replay_fails(monkeypatch) -> None:
    prompt_version = "fact-claims-mixed-test"
    fact_claim_snapshot = [
        {
            "field_key": "property.occupancy_status",
            "value_jsonb": "vacant",
            "source_url": "https://example.test/fact-claims-mixed-retry",
            "evidence_locator": {"field": "occupation"},
            "evidence_kind": "source_listing",
        }
    ]
    sale = AuctionSale(
        source_name="info_encheres",
        source_url="https://example.test/fact-claims-mixed-retry",
        description="Maison libre de toute occupation.",
        latitude=44.84,
        longitude=-0.57,
        raw_payload={"llm_prompt_version": prompt_version},
    )
    finished: list[tuple[str, bool, str | None]] = []
    replay_kwargs: list[dict[str, object]] = []

    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_from_supabase",
        lambda limit: [
            {
                "id": "job-fact-claims",
                "source_url": sale.source_url,
                "job_type": "fact_claims",
                "fact_claims_snapshot": fact_claim_snapshot,
            },
            {
                "id": "job-display",
                "source_url": sale.source_url,
                "job_type": "display_description",
            },
        ],
    )
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda source_url: sale)
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"llm_prompt_version": prompt_version})
    monkeypatch.setattr(
        queued_runner,
        "retry_fact_claims_to_supabase",
        lambda current, **kwargs: replay_kwargs.append(kwargs)
        or (_ for _ in ()).throw(RuntimeError("claim replay unavailable")),
    )
    monkeypatch.setattr(
        queued_runner,
        "enrich_sale_with_llm",
        lambda *args, **kwargs: (_ for _ in ()).throw(AssertionError("no LLM call for these jobs")),
    )
    monkeypatch.setattr(queued_runner, "derive_sale_facts", lambda current: None)
    monkeypatch.setattr(queued_runner, "upsert_sales_to_supabase", lambda sales, refresh_last_seen: len(sales))
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, succeeded, error_message=None: finished.append((job_id, succeeded, error_message)),
    )

    assert queued_runner.run_enrichment_queue_batch(limit=2) == 2
    assert finished == [
        ("job-display", True, None),
        ("job-fact-claims", False, "claim replay unavailable"),
    ]
    assert replay_kwargs == [{"snapshot": fact_claim_snapshot}]


def test_enrichment_worker_uses_three_to_one_lane_cycle(monkeypatch) -> None:
    calls: list[tuple[int, str]] = []
    monkeypatch.setattr(
        queued_runner,
        "_read_due_enrichment_family_counts",
        lambda: {
            queued_runner.SOURCE_DETAIL_FAMILY: 10,
            queued_runner.ENRICHMENT_FAMILY: 1,
        },
    )

    def fake_batch(*, limit: int, family: str, provider_clients: dict | None = None) -> int:
        calls.append((limit, family))
        return 1

    monkeypatch.setattr(queued_runner, "run_enrichment_queue_batch", fake_batch)

    assert queued_runner.run_enrichment_queue_worker(max_jobs=6, budget_seconds=1200) == 6
    assert calls == [
        (2, queued_runner.SOURCE_DETAIL_FAMILY),
        (2, queued_runner.SOURCE_DETAIL_FAMILY),
        (1, queued_runner.SOURCE_DETAIL_FAMILY),
        (1, queued_runner.ENRICHMENT_FAMILY),
        (2, queued_runner.SOURCE_DETAIL_FAMILY),
        (1, queued_runner.SOURCE_DETAIL_FAMILY),
    ]


def test_enrichment_worker_uses_neutral_cycle_when_lane_counts_are_unavailable(monkeypatch) -> None:
    calls: list[tuple[int, str]] = []
    monkeypatch.setattr(queued_runner, "_read_due_enrichment_family_counts", lambda: {})

    def fake_batch(*, limit: int, family: str, provider_clients: dict | None = None) -> int:
        calls.append((limit, family))
        return 1

    monkeypatch.setattr(queued_runner, "run_enrichment_queue_batch", fake_batch)

    assert queued_runner.run_enrichment_queue_worker(max_jobs=4, budget_seconds=1200) == 4
    assert calls == [
        (1, queued_runner.SOURCE_DETAIL_FAMILY),
        (1, queued_runner.ENRICHMENT_FAMILY),
        (1, queued_runner.SOURCE_DETAIL_FAMILY),
        (1, queued_runner.ENRICHMENT_FAMILY),
    ]


def test_due_lane_count_timeout_falls_back_without_stalling_worker(monkeypatch) -> None:
    commands: list[str] = []

    def execute(sql: str):
        commands.append(sql.strip().lower())
        if sql.lstrip().lower().startswith("select"):
            raise TimeoutError("statement timeout")
        return None

    # The due-count read moved to src.enrichment_claim_schedule with the parallel lane (17/11/2026).
    monkeypatch.setattr(enrichment_claim_schedule, "load_settings", lambda: {"supabase_db_url": "postgresql://local"})
    monkeypatch.setattr(
        enrichment_claim_schedule,
        "connect",
        lambda db_url, **kwargs: nullcontext(SimpleNamespace(execute=execute)),
    )

    assert READ_DUE_ENRICHMENT_FAMILY_COUNTS() == {}
    assert commands[:3] == [
        "set transaction read only",
        "set local lock_timeout = '1000ms'",
        "set local statement_timeout = '3000ms'",
    ]
    assert commands[3].startswith("select case when job_type")
    assert queued_runner._enrichment_family_cycle({}) == enrichment_claim_schedule.GENERAL_BACKLOG_RELIEF_CYCLE


def test_worker_claim_status_snapshot_reads_unique_ids_without_retries(monkeypatch) -> None:
    calls: list[tuple[str, object]] = []

    def execute(sql: str, params=None):
        calls.append((sql.strip().lower(), params))
        if sql.lstrip().lower().startswith("select status"):
            return SimpleNamespace(
                fetchall=lambda: [("completed", 1), ("failed", 1), ("queued", 1)]
            )
        return SimpleNamespace(fetchall=lambda: [])

    connection = SimpleNamespace(execute=execute)
    connect_kwargs = {}
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"supabase_db_url": "postgresql://local"})

    def connect(db_url: str, **kwargs):
        connect_kwargs.update(kwargs)
        return nullcontext(connection)

    monkeypatch.setattr(queued_runner, "connect", connect)

    assert queued_runner._read_worker_claim_status_counts({"job-b", "job-a"}) == {
        "completed": 1,
        "failed": 1,
        "queued": 1,
    }
    assert connect_kwargs == {"connect_timeout": 3, "retry_delays": ()}
    assert [sql for sql, _ in calls[:3]] == [
        "set transaction read only",
        "set local lock_timeout = '1000ms'",
        "set local statement_timeout = '3000ms'",
    ]
    query, params = calls[3]
    assert query.startswith("select status, count(*)")
    assert "where id = any(%s::uuid[])" in query
    assert params == (["job-a", "job-b"],)


def test_worker_claim_status_snapshot_failure_is_optional(monkeypatch) -> None:
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"supabase_db_url": "postgresql://local"})
    monkeypatch.setattr(
        queued_runner,
        "connect",
        lambda db_url, **kwargs: (_ for _ in ()).throw(TimeoutError("snapshot timeout")),
    )

    assert queued_runner._read_worker_claim_status_counts({"job-a"}) is None


def test_worker_claim_status_snapshot_cannot_mask_worker_exception(monkeypatch) -> None:
    worker_error = RuntimeError("worker failed")

    def fail_worker(**kwargs):
        raise worker_error

    monkeypatch.setattr(queued_runner, "_run_enrichment_queue_worker", fail_worker)
    monkeypatch.setattr(
        queued_runner,
        "_log_worker_claim_status_snapshot",
        lambda job_ids: (_ for _ in ()).throw(RuntimeError("telemetry failed")),
    )

    with pytest.raises(RuntimeError, match="worker failed"):
        queued_runner.run_enrichment_queue_worker(max_jobs=1, budget_seconds=60)
    assert queued_runner._WORKER_CLAIMED_JOB_IDS.get() is None


def test_worker_reports_handled_jobs_and_isolates_claim_snapshot_context(monkeypatch, caplog) -> None:
    snapshots: list[set[str]] = []
    run_calls = iter([2, 0, 0])
    claim_results = iter([
        [{"id": "job-a"}, {"id": "job-b"}],
        [],
        [],
    ])

    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_family_from_supabase",
        lambda **kwargs: next(claim_results),
    )

    def fake_batch(**kwargs) -> int:
        count = next(run_calls)
        queued_runner._claim_enrichment_queue_jobs(
            limit=kwargs["limit"],
            family=kwargs["family"],
        )
        return count

    monkeypatch.setattr(queued_runner, "run_enrichment_queue_batch", fake_batch)
    monkeypatch.setattr(
        queued_runner,
        "_read_worker_claim_status_counts",
        lambda job_ids: snapshots.append(set(job_ids))
        or {"completed": 1, "failed": 1},
    )
    monkeypatch.setenv("GITHUB_RUN_ID", "run-398")

    with caplog.at_level("INFO", logger=queued_runner.LOGGER.name):
        assert queued_runner.run_enrichment_queue_worker(max_jobs=2, budget_seconds=1200) == 2
        assert queued_runner.run_enrichment_queue_worker(max_jobs=1, budget_seconds=1200) == 0

    summary = next(
        record.getMessage()
        for record in caplog.records
        if "Enrichment worker summary" in record.getMessage()
    )
    assert "github_run_id=run-398" in summary
    assert "handled=2" in summary
    assert "handled_source_detail=2" in summary
    assert "completed=2" not in summary
    snapshot = next(
        record.getMessage()
        for record in caplog.records
        if "claim status snapshot:" in record.getMessage()
        and "unavailable" not in record.getMessage()
    )
    assert "observed_status_completed=1" in snapshot
    assert "observed_status_failed=1" in snapshot
    assert snapshots == [{"job-a", "job-b"}]
    assert queued_runner._WORKER_CLAIMED_JOB_IDS.get() is None
    assert any(
        "claimed_jobs=0 snapshot=not_applicable" in record.getMessage()
        for record in caplog.records
    )


def test_enrichment_worker_groups_detail_claims_without_exceeding_job_budget(monkeypatch) -> None:
    calls: list[tuple[int, str]] = []
    monkeypatch.setattr(
        queued_runner,
        "_read_due_enrichment_family_counts",
        lambda: {
            queued_runner.SOURCE_DETAIL_FAMILY: 10,
            queued_runner.ENRICHMENT_FAMILY: 1,
        },
    )

    def fake_batch(*, limit: int, family: str, provider_clients: dict | None = None) -> int:
        calls.append((limit, family))
        return limit

    monkeypatch.setattr(queued_runner, "run_enrichment_queue_batch", fake_batch)

    assert queued_runner.run_enrichment_queue_worker(max_jobs=6, budget_seconds=1200) == 6
    assert calls == [
        (2, queued_runner.SOURCE_DETAIL_FAMILY),
        (1, queued_runner.SOURCE_DETAIL_FAMILY),
        (1, queued_runner.ENRICHMENT_FAMILY),
        (2, queued_runner.SOURCE_DETAIL_FAMILY),
    ]


def test_enrichment_worker_reliefs_larger_general_backlog_without_starving_details(monkeypatch) -> None:
    calls: list[tuple[int, str]] = []
    monkeypatch.setattr(
        queued_runner,
        "_read_due_enrichment_family_counts",
        lambda: {
            queued_runner.SOURCE_DETAIL_FAMILY: 2_586,
            queued_runner.ENRICHMENT_FAMILY: 3_386,
        },
    )

    def fake_batch(*, limit: int, family: str, provider_clients: dict | None = None) -> int:
        calls.append((limit, family))
        return limit

    monkeypatch.setattr(queued_runner, "run_enrichment_queue_batch", fake_batch)

    assert queued_runner.run_enrichment_queue_worker(max_jobs=8, budget_seconds=1200) == 8
    assert [family for _, family in calls] == [
        queued_runner.SOURCE_DETAIL_FAMILY,
        queued_runner.ENRICHMENT_FAMILY,
    ] * 4
    assert all(limit == 1 for limit, _ in calls)
    assert sum(family == queued_runner.SOURCE_DETAIL_FAMILY for _, family in calls) == 4
    assert sum(family == queued_runner.ENRICHMENT_FAMILY for _, family in calls) == 4
    assert len(calls) == 8


def test_enrichment_family_cycle_reserves_general_lane_when_details_are_larger() -> None:
    cycle = queued_runner._enrichment_family_cycle(
        {
            queued_runner.SOURCE_DETAIL_FAMILY: 3_386,
            queued_runner.ENRICHMENT_FAMILY: 2_586,
        }
    )

    assert cycle == enrichment_claim_schedule.ENRICHMENT_FAMILY_CYCLE
    assert cycle.count(queued_runner.SOURCE_DETAIL_FAMILY) == 3
    assert cycle.count(queued_runner.ENRICHMENT_FAMILY) == 1


def test_enrichment_worker_can_fallback_to_detail_when_relief_general_slot_is_empty(monkeypatch) -> None:
    calls: list[tuple[int, str]] = []
    monkeypatch.setattr(
        queued_runner,
        "_read_due_enrichment_family_counts",
        lambda: {
            queued_runner.SOURCE_DETAIL_FAMILY: 10,
            queued_runner.ENRICHMENT_FAMILY: 20,
        },
    )

    def fake_batch(*, limit: int, family: str, provider_clients: dict | None = None) -> int:
        calls.append((limit, family))
        return 0 if family == queued_runner.ENRICHMENT_FAMILY else limit

    monkeypatch.setattr(queued_runner, "run_enrichment_queue_batch", fake_batch)

    assert queued_runner.run_enrichment_queue_worker(max_jobs=2, budget_seconds=1200) == 2
    assert calls == [
        (1, queued_runner.SOURCE_DETAIL_FAMILY),
        (1, queued_runner.ENRICHMENT_FAMILY),
        (1, queued_runner.SOURCE_DETAIL_FAMILY),
    ]


def test_worker_stops_general_claims_after_llm_budget_exhaustion_and_keeps_caps(monkeypatch) -> None:
    # A database without the document-reading family (migration 20261205100000): the rule of before.
    monkeypatch.setattr(queued_runner.general_lane_claims, "pdf_family_available", lambda: False)
    calls: list[tuple[int, str]] = []
    budget_exhausted = False
    monkeypatch.setattr(
        queued_runner,
        "_read_due_enrichment_family_counts",
        lambda: {
            queued_runner.SOURCE_DETAIL_FAMILY: 10,
            queued_runner.ENRICHMENT_FAMILY: 20,
        },
    )

    def fake_batch(*, limit: int, family: str, provider_clients: dict | None = None) -> int:
        nonlocal budget_exhausted
        calls.append((limit, family))
        if family == queued_runner.ENRICHMENT_FAMILY:
            assert not budget_exhausted
            budget_exhausted = True
            # This is the state set by run_enrichment_queue_batch after it
            # restores the claimed general jobs for a provider budget stop.
            queued_runner._WORKER_LLM_BUDGET_EXHAUSTED.set(True)
        return 1

    monkeypatch.setattr(queued_runner, "run_enrichment_queue_batch", fake_batch)

    assert (
        queued_runner.run_enrichment_queue_worker(
            max_jobs=queued_runner.ENRICHMENT_MAX_JOBS + 10,
            budget_seconds=queued_runner.ENRICHMENT_BUDGET_SECONDS + 10,
        )
        == queued_runner.ENRICHMENT_MAX_JOBS
    )
    assert len(calls) == queued_runner.ENRICHMENT_MAX_JOBS
    assert calls[0][1] == queued_runner.SOURCE_DETAIL_FAMILY
    assert calls[1][1] == queued_runner.ENRICHMENT_FAMILY
    assert sum(family == queued_runner.ENRICHMENT_FAMILY for _, family in calls) == 1
    assert all(family == queued_runner.SOURCE_DETAIL_FAMILY for _, family in calls[2:])
    assert all(limit == 1 for limit, _ in calls)
    assert queued_runner._WORKER_LLM_BUDGET_EXHAUSTED.get() is None


@pytest.mark.parametrize(
    "max_jobs_env,expected_jobs",
    [(None, ENRICHMENT_MAX_JOBS), ("2", 2), (str(ENRICHMENT_MAX_JOBS + 10), ENRICHMENT_MAX_JOBS)],
)
def test_enrichment_worker_reads_its_job_limit_under_the_name_the_runner_sets(
    monkeypatch, max_jobs_env, expected_jobs
) -> None:
    """Le nom posé par le lanceur abaisse le plafond du travailleur, sans jamais le dépasser."""
    if max_jobs_env is None:
        monkeypatch.delenv(ENRICHMENT_MAX_JOBS_ENV, raising=False)
    else:
        monkeypatch.setenv(ENRICHMENT_MAX_JOBS_ENV, max_jobs_env)
    monkeypatch.setenv(ENRICHMENT_BUDGET_SECONDS_ENV, str(ENRICHMENT_BUDGET_SECONDS))
    monkeypatch.setattr(
        queued_runner,
        "_read_due_enrichment_family_counts",
        lambda: {queued_runner.SOURCE_DETAIL_FAMILY: 1_000, queued_runner.ENRICHMENT_FAMILY: 1_000},
    )
    monkeypatch.setattr(
        queued_runner, "run_enrichment_queue_batch", lambda *, limit, family, provider_clients=None: 1
    )

    assert queued_runner.run_enrichment_queue_worker() == expected_jobs


def test_worker_reaches_bounded_180_job_cap_without_concurrent_claims(monkeypatch) -> None:
    active_claims = 0
    max_active_claims = 0
    calls: list[tuple[int, str]] = []
    monkeypatch.setattr(
        queued_runner,
        "_read_due_enrichment_family_counts",
        lambda: {
            queued_runner.SOURCE_DETAIL_FAMILY: 1_000,
            queued_runner.ENRICHMENT_FAMILY: 1_000,
        },
    )

    def fast_batch(*, limit: int, family: str, provider_clients: dict | None = None) -> int:
        nonlocal active_claims, max_active_claims
        assert active_claims == 0
        active_claims += 1
        max_active_claims = max(max_active_claims, active_claims)
        calls.append((limit, family))
        active_claims -= 1
        return 1

    monkeypatch.setattr(queued_runner, "run_enrichment_queue_batch", fast_batch)

    assert queued_runner.run_enrichment_queue_worker(max_jobs=999, budget_seconds=1200) == 180
    assert queued_runner.ENRICHMENT_MAX_JOBS == 180
    assert len(calls) == 180
    assert max_active_claims == 1
    assert active_claims == 0


def test_worker_budget_breaker_uses_real_batch_and_keeps_detail_claims(monkeypatch, caplog) -> None:
    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://example.test/worker-budget-breaker",
            "description": "Maison",
        }
    )
    general_job = {
        "id": "general-budget-job",
        "source_url": sale.source_url,
        "job_type": "fact_extraction",
        "attempt_count": 2,
        "locked_at": "2026-09-30T08:00:00+00:00",
    }
    claim_calls: list[tuple[str, int]] = []
    deferred: list[tuple[list[dict[str, object]], BaseException]] = []
    detail_number = 0
    general_claims = 0

    monkeypatch.setattr(
        queued_runner,
        "_read_due_enrichment_family_counts",
        lambda: {
            queued_runner.SOURCE_DETAIL_FAMILY: 10,
            queued_runner.ENRICHMENT_FAMILY: 20,
        },
    )

    def claim(*, family: str, limit: int) -> list[dict[str, object]]:
        nonlocal detail_number, general_claims
        claim_calls.append((family, limit))
        if family == "enrichment_pdf":
            # A database without migration 20261205100000 refuses the document-reading family: the rule of before.
            request = httpx.Request("POST", "https://supabase.test/rest/v1/rpc/claim_auction_enrichment_jobs_request")
            response = httpx.Response(400, json={"code": "22023", "message": "refused"}, request=request)
            raise httpx.HTTPStatusError("refused", request=request, response=response)
        if family == queued_runner.ENRICHMENT_FAMILY:
            general_claims += 1
            if general_claims > 1:
                raise AssertionError("general lane was claimed after budget exhaustion")
            return [general_job]
        detail_number += 1
        return [
            {
                "id": f"detail-{detail_number}",
                "source_url": f"https://example.test/detail-{detail_number}",
                "job_type": queued_runner.SOURCE_DETAIL_FAMILY,
                "attempt_count": 1,
                "locked_at": "2026-09-30T08:00:00+00:00",
            }
        ]

    monkeypatch.setattr(queued_runner, "claim_auction_enrichment_jobs_family_from_supabase", claim)
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"llm_prompt_version": "test"})
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _: sale)
    monkeypatch.setattr(queued_runner, "settle_source_change_without_documents", lambda _: None)
    monkeypatch.setattr(queued_runner, "needs_fact_extraction", lambda _: False)
    monkeypatch.setattr(queued_runner, "create_llm_client", lambda: object())
    monkeypatch.setattr(
        queued_runner,
        "enrich_sale_with_llm",
        lambda *args, **kwargs: (_ for _ in ()).throw(
            queued_runner.LLMRequestBudgetExhausted("Hourly request limit reached")
        ),
    )
    monkeypatch.setattr(
        queued_runner,
        "run_source_detail_jobs",
        lambda jobs, *, settings, clients, on_deferred=None: len(jobs),
    )
    monkeypatch.setattr(
        queued_runner,
        "defer_budget_jobs",
        lambda jobs, error: deferred.append((jobs, error)),
    )
    # Keep the assertion on actual transitions separate from terminal status:
    # an unavailable read must not invent completed jobs.
    monkeypatch.setattr(queued_runner, "_read_worker_claim_status_counts", lambda _: None)

    with caplog.at_level("INFO", logger=queued_runner.LOGGER.name):
        assert queued_runner.run_enrichment_queue_worker(max_jobs=4, budget_seconds=1200) == 4

    # After the refusal of the AI budget, one claim of document readings is refused by the database (22023), once:
    # from then on, no general claim until the end of the run, as before.
    assert [family for family, _ in claim_calls] == [
        queued_runner.SOURCE_DETAIL_FAMILY,
        queued_runner.ENRICHMENT_FAMILY,
        queued_runner.SOURCE_DETAIL_FAMILY,
        "enrichment_pdf",
        queued_runner.SOURCE_DETAIL_FAMILY,
    ]
    assert general_claims == 1
    assert len(deferred) == 1
    assert deferred[0][0] == [general_job]
    assert isinstance(deferred[0][1], queued_runner.LLMRequestBudgetExhausted)
    assert general_job["attempt_count"] == 2
    assert general_job["locked_at"] == "2026-09-30T08:00:00+00:00"
    outcome = next(
        record.getMessage()
        for record in caplog.records
        if "Enrichment worker outcome summary" in record.getMessage()
    )
    assert "claimed=4" in outcome
    assert "deferred_requested=1" in outcome
    assert "status_snapshot=unavailable" in outcome
    assert "completed=" not in outcome
    assert queued_runner._WORKER_CLAIMED_JOB_IDS.get() is None
    assert queued_runner._WORKER_DEFERRED_JOB_IDS.get() is None
    assert queued_runner._WORKER_LLM_BUDGET_EXHAUSTED.get() is None


def test_worker_does_not_fallback_to_general_after_budget_breaker_when_details_empty(monkeypatch) -> None:
    # A database without the document-reading family (migration 20261205100000): the rule of before.
    monkeypatch.setattr(queued_runner.general_lane_claims, "pdf_family_available", lambda: False)
    calls: list[str] = []
    monkeypatch.setattr(
        queued_runner,
        "_read_due_enrichment_family_counts",
        lambda: {
            queued_runner.SOURCE_DETAIL_FAMILY: 10,
            queued_runner.ENRICHMENT_FAMILY: 20,
        },
    )

    def fake_batch(*, limit: int, family: str, provider_clients: dict | None = None) -> int:
        calls.append(family)
        if family == queued_runner.ENRICHMENT_FAMILY:
            queued_runner._WORKER_LLM_BUDGET_EXHAUSTED.set(True)
            return 1
        return 0

    monkeypatch.setattr(queued_runner, "run_enrichment_queue_batch", fake_batch)

    assert queued_runner.run_enrichment_queue_worker(max_jobs=2, budget_seconds=1200) == 1
    assert calls == [
        queued_runner.SOURCE_DETAIL_FAMILY,
        queued_runner.ENRICHMENT_FAMILY,
        queued_runner.SOURCE_DETAIL_FAMILY,
    ]
    assert queued_runner._WORKER_LLM_BUDGET_EXHAUSTED.get() is None


def test_worker_outcome_summary_separates_statuses_from_deferred_requests(caplog) -> None:
    deferred_token = queued_runner._WORKER_DEFERRED_JOB_IDS.set({"job-b", "job-d"})
    try:
        with caplog.at_level("INFO", logger=queued_runner.LOGGER.name):
            queued_runner._log_worker_outcome_summary(
                {"job-a", "job-b", "job-c", "job-d"},
                {"completed": 1, "failed": 1, "cancelled": 1, "queued": 1},
            )
    finally:
        queued_runner._WORKER_DEFERRED_JOB_IDS.reset(deferred_token)

    summary = next(
        record.getMessage()
        for record in caplog.records
        if "Enrichment worker outcome summary" in record.getMessage()
    )
    assert "claimed=4" in summary
    assert "completed=1" in summary
    assert "failed=1" in summary
    assert "cancelled=1" in summary
    assert "deferred_requested=2" in summary
    assert "observed_queued=1" in summary
    assert "missing=0" in summary


def test_worker_job_timing_log_whitelists_job_type(caplog) -> None:
    job = {
        "job_type": "https://private.example/client-job?token=secret",
        "_worker_started_at_monotonic": time.monotonic() - 1.0,
    }
    with caplog.at_level("INFO", logger=queued_runner.LOGGER.name):
        queued_runner._log_worker_job_transition(job, outcome="deferred")

    message = next(
        record.getMessage()
        for record in caplog.records
        if "Enrichment job transition" in record.getMessage()
    )
    assert "job_type=unknown" in message
    assert "private.example" not in message


def test_source_detail_claim_batch_size_is_bounded_and_invalid_values_are_safe(monkeypatch) -> None:
    monkeypatch.setenv("PIPELINE_ENRICHMENT_SOURCE_DETAIL_CLAIM_BATCH_SIZE", "99")
    assert queued_runner._enrichment_claim_batch_size(queued_runner.SOURCE_DETAIL_FAMILY) == 5

    monkeypatch.setenv("PIPELINE_ENRICHMENT_SOURCE_DETAIL_CLAIM_BATCH_SIZE", "invalid")
    assert queued_runner._enrichment_claim_batch_size(queued_runner.SOURCE_DETAIL_FAMILY) == 2
    assert queued_runner._enrichment_claim_batch_size(queued_runner.ENRICHMENT_FAMILY) == 1


def test_enrichment_worker_logs_lane_counts_and_stop_reason(monkeypatch, caplog) -> None:
    monkeypatch.setattr(queued_runner, "run_enrichment_queue_batch", lambda **kwargs: 0)

    with caplog.at_level("INFO", logger=queued_runner.LOGGER.name):
        assert queued_runner.run_enrichment_queue_worker(max_jobs=1, budget_seconds=1200) == 0

    summary = next(record.getMessage() for record in caplog.records if "Enrichment worker summary" in record.getMessage())
    assert "handled=0" in summary
    assert "handled_source_detail=0" in summary
    assert "handled_enrichment=0" in summary
    assert "claim_batches=2" in summary
    assert "stop=queues_empty" in summary


def test_worker_pdf_deadline_is_scoped_and_leaves_finalization_margin(monkeypatch) -> None:
    observed_remaining: list[float | None] = []

    def fake_batch(**_kwargs) -> int:
        observed_remaining.append(pdf_deadline.pdf_deadline_remaining())
        return 0

    monkeypatch.setattr(queued_runner, "run_enrichment_queue_batch", fake_batch)

    assert queued_runner._run_enrichment_queue_worker(max_jobs=1, budget_seconds=1200) == 0
    assert observed_remaining
    assert all(
        value is not None
        and 0 < value <= 1200 - queued_runner.pdf_finalization_margin_seconds(1200)
        for value in observed_remaining
    )
    assert pdf_deadline.pdf_deadline_remaining() is None


def test_worker_pdf_deadline_scope_resets_when_batch_raises(monkeypatch) -> None:
    observed_remaining: list[float | None] = []

    def failing_batch(**_kwargs) -> int:
        observed_remaining.append(pdf_deadline.pdf_deadline_remaining())
        raise RuntimeError("batch failed")

    monkeypatch.setattr(queued_runner, "run_enrichment_queue_batch", failing_batch)

    with pytest.raises(RuntimeError, match="batch failed"):
        queued_runner._run_enrichment_queue_worker(max_jobs=1, budget_seconds=1200)
    assert observed_remaining and observed_remaining[0] is not None
    assert pdf_deadline.pdf_deadline_remaining() is None
    assert source_task_deadline_remaining() is None
    assert llm_task_deadline_remaining() is None


def test_worker_source_and_llm_deadline_scopes_use_existing_finalization_margin(monkeypatch) -> None:
    observed_remaining: list[tuple[float | None, float | None]] = []

    def fake_batch(**_kwargs) -> int:
        observed_remaining.append((source_task_deadline_remaining(), llm_task_deadline_remaining()))
        return 0

    monkeypatch.setattr(queued_runner, "run_enrichment_queue_batch", fake_batch)
    started = time.monotonic()
    queued_runner.run_enrichment_queue_batch_with_deadline(
        limit=1,
        family=queued_runner.SOURCE_DETAIL_FAMILY,
        provider_clients={},
        worker_deadline=started + 10,
        finalization_margin_seconds=2,
    )

    assert observed_remaining
    assert all(remaining is not None and 0 < remaining <= 8 for remaining in observed_remaining[0])
    assert source_task_deadline_remaining() is None
    assert llm_task_deadline_remaining() is None


def test_worker_does_not_claim_inside_pdf_finalization_margin(monkeypatch) -> None:
    calls: list[dict[str, object]] = []
    timestamps = iter([100.0, 158.0, 158.0])
    monkeypatch.setattr(queued_runner.time, "monotonic", lambda: next(timestamps))
    monkeypatch.setattr(
        queued_runner,
        "run_enrichment_queue_batch",
        lambda **kwargs: calls.append(kwargs) or 1,
    )

    assert queued_runner._run_enrichment_queue_worker(max_jobs=1, budget_seconds=60) == 0
    assert calls == []


def test_worker_stops_slow_tasks_before_claiming_past_budget(monkeypatch, caplog) -> None:
    clock = [0.0]
    claim_start_times: list[float] = []
    active_claims = 0
    max_active_claims = 0
    monkeypatch.setattr(queued_runner.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(
        queued_runner,
        "_read_due_enrichment_family_counts",
        lambda: {
            queued_runner.SOURCE_DETAIL_FAMILY: 1_000,
            queued_runner.ENRICHMENT_FAMILY: 0,
        },
    )

    def slow_batch(*, limit: int, family: str, provider_clients: dict | None = None) -> int:
        nonlocal active_claims, max_active_claims
        assert active_claims == 0
        claim_start_times.append(clock[0])
        active_claims += 1
        max_active_claims = max(max_active_claims, active_claims)
        clock[0] += 30.0
        active_claims -= 1
        return 1

    monkeypatch.setattr(queued_runner, "run_enrichment_queue_batch", slow_batch)

    with caplog.at_level("INFO", logger=queued_runner.LOGGER.name):
        handled = queued_runner._run_enrichment_queue_worker(max_jobs=180, budget_seconds=60)

    assert handled == 2
    assert claim_start_times == [0.0, 30.0]
    assert all(start < 60.0 - queued_runner.pdf_finalization_margin_seconds(60) for start in claim_start_times)
    assert max_active_claims == 1
    assert active_claims == 0
    summary = next(record.getMessage() for record in caplog.records if "Enrichment worker summary" in record.getMessage())
    assert "stop=budget" in summary


def test_worker_short_budget_keeps_a_scaled_pdf_margin_and_processes_job(monkeypatch) -> None:
    observed_remaining: list[float | None] = []

    def fake_batch(**_kwargs) -> int:
        observed_remaining.append(pdf_deadline.pdf_deadline_remaining())
        return 1

    monkeypatch.setattr(queued_runner, "run_enrichment_queue_batch", fake_batch)

    assert queued_runner._run_enrichment_queue_worker(max_jobs=1, budget_seconds=60) == 1
    assert observed_remaining and observed_remaining[0] is not None
    assert 0 < observed_remaining[0] <= 60 - queued_runner.pdf_finalization_margin_seconds(60)
    assert queued_runner.pdf_finalization_margin_seconds(60) < queued_runner.PDF_FINALIZATION_MARGIN_SECONDS


def test_enrichment_worker_gives_empty_lane_slot_to_other_family(monkeypatch) -> None:
    calls: list[str] = []

    def fake_batch(*, limit: int, family: str, provider_clients: dict | None = None) -> int:
        calls.append(family)
        return 0 if family == queued_runner.SOURCE_DETAIL_FAMILY else 1

    monkeypatch.setattr(queued_runner, "run_enrichment_queue_batch", fake_batch)

    assert queued_runner.run_enrichment_queue_worker(max_jobs=1, budget_seconds=1200) == 1
    assert calls == [queued_runner.SOURCE_DETAIL_FAMILY, queued_runner.ENRICHMENT_FAMILY]


def test_enrichment_worker_reuses_provider_clients_between_detail_claims(monkeypatch) -> None:
    jobs = iter(
        [
            {"id": "detail-1", "job_type": "source_detail"},
            {"id": "detail-2", "job_type": "source_detail"},
        ]
    )
    observed_maps: list[dict[str, object]] = []
    observed_clients: list[object] = []

    def claim(*, family: str, limit: int) -> list[dict[str, object]]:
        if family != queued_runner.SOURCE_DETAIL_FAMILY:
            return []
        try:
            return [next(jobs)]
        except StopIteration:
            return []

    def process_details(*args, settings, clients, on_deferred=None) -> int:
        observed_maps.append(clients)
        client = clients.setdefault(
            "https://provider.test",
            SimpleNamespace(
                _access_denials=1,
                _retry_not_before="2099-01-01T00:00:00+00:00",
            ),
        )
        observed_clients.append(client)
        return 1

    monkeypatch.setattr(queued_runner, "claim_auction_enrichment_jobs_family_from_supabase", claim)
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {})
    monkeypatch.setattr(queued_runner, "run_source_detail_jobs", process_details)

    assert queued_runner.run_enrichment_queue_worker(max_jobs=2, budget_seconds=1200) == 2
    assert observed_maps[0] is observed_maps[1]
    assert observed_clients[0] is observed_clients[1]
    assert observed_clients[1]._access_denials == 1
    assert observed_clients[1]._retry_not_before == "2099-01-01T00:00:00+00:00"


def test_general_budget_deferral_is_a_handled_lane_outcome(monkeypatch) -> None:
    from src.pipeline_usage import PipelineBudgetExhausted

    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://example.test/general-budget",
            "description": "Maison",
        }
    )
    job = {
        "id": "job-general-budget",
        "source_url": sale.source_url,
        "job_type": "fact_extraction",
        "attempt_count": 1,
        "locked_at": "2026-09-13T08:00:00+00:00",
    }
    deferred: list[tuple[list[dict[str, object]], PipelineBudgetExhausted]] = []

    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_family_from_supabase",
        lambda *, family, limit: [job],
    )
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"llm_prompt_version": "test"})
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _: sale)
    monkeypatch.setattr(queued_runner, "create_llm_client", lambda: object())
    monkeypatch.setattr(
        queued_runner,
        "enrich_sale_with_llm",
        lambda *args, **kwargs: (_ for _ in ()).throw(
            PipelineBudgetExhausted("Daily AI budget exhausted")
        ),
    )
    monkeypatch.setattr(
        queued_runner,
        "defer_budget_jobs",
        lambda jobs, error: deferred.append((jobs, error)),
    )

    worker_token = queued_runner._WORKER_LLM_BUDGET_EXHAUSTED.set(False)
    try:
        assert queued_runner.run_enrichment_queue_batch(limit=1, family=queued_runner.ENRICHMENT_FAMILY) == 1
        assert queued_runner._WORKER_LLM_BUDGET_EXHAUSTED.get() is True
    finally:
        queued_runner._WORKER_LLM_BUDGET_EXHAUSTED.reset(worker_token)
    assert len(deferred) == 1
    assert deferred[0][0] == [job]
    assert isinstance(deferred[0][1], PipelineBudgetExhausted)


@pytest.mark.parametrize(
    "error_factory",
    [
        lambda: queued_runner.LLMEnrichmentDeferred("fact checkpoint deferred"),
        lambda: queued_runner.LLMRequestDeterministicCooldown("deterministic cooldown"),
    ],
    ids=["fact_checkpoint", "deterministic_cooldown"],
)
def test_non_budget_deferrals_do_not_open_general_breaker(monkeypatch, error_factory) -> None:
    from src.llm_cache import LLMCacheUnavailable

    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://example.test/non-budget-defer",
            "description": "Maison",
        }
    )
    job = {
        "id": "job-non-budget-defer",
        "source_url": sale.source_url,
        "job_type": "fact_extraction",
        "attempt_count": 2,
        "locked_at": "2026-09-13T08:00:00+00:00",
    }
    deferred: list[tuple[list[dict[str, object]], BaseException]] = []

    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_family_from_supabase",
        lambda *, family, limit: [job],
    )
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"llm_prompt_version": "test"})
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _: sale)
    monkeypatch.setattr(queued_runner, "settle_source_change_without_documents", lambda _: None)
    monkeypatch.setattr(queued_runner, "create_llm_client", lambda: object())
    monkeypatch.setattr(
        queued_runner,
        "enrich_sale_with_llm",
        lambda *args, **kwargs: (_ for _ in ()).throw(error_factory()),
    )
    monkeypatch.setattr(
        queued_runner,
        "defer_budget_jobs",
        lambda jobs, error: deferred.append((jobs, error)),
    )

    worker_token = queued_runner._WORKER_LLM_BUDGET_EXHAUSTED.set(False)
    try:
        assert queued_runner.run_enrichment_queue_batch(
            limit=1, family=queued_runner.ENRICHMENT_FAMILY
        ) == 1
        assert queued_runner._WORKER_LLM_BUDGET_EXHAUSTED.get() is False
    finally:
        queued_runner._WORKER_LLM_BUDGET_EXHAUSTED.reset(worker_token)
    assert deferred and deferred[0][0] == [job]

    # Cache transport failures are also queue deferrals, but must not look like
    # provider budget exhaustion to the worker breaker.
    cache_error = LLMCacheUnavailable("LLM durable cache read unavailable")
    worker_token = queued_runner._WORKER_LLM_BUDGET_EXHAUSTED.set(False)
    try:
        monkeypatch.setattr(
            queued_runner,
            "enrich_sale_with_llm",
            lambda *args, **kwargs: (_ for _ in ()).throw(cache_error),
        )
        deferred.clear()
        assert queued_runner.run_enrichment_queue_batch(
            limit=1, family=queued_runner.ENRICHMENT_FAMILY
        ) == 1
        assert queued_runner._WORKER_LLM_BUDGET_EXHAUSTED.get() is False
    finally:
        queued_runner._WORKER_LLM_BUDGET_EXHAUSTED.reset(worker_token)
    assert deferred and deferred[0][0] == [job]


def test_fact_job_waits_for_pdf_cache_without_consuming_attempt(monkeypatch) -> None:
    from src.pipeline_usage import QueueJobDeferred

    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://example.test/pdf-prerequisite",
            "description": "Maison",
            "documents": [{"label": "PV", "url": "https://example.test/pv.pdf"}],
        }
    )
    job = {
        "id": "job-fact-before-pdf",
        "source_url": sale.source_url,
        "job_type": "fact_extraction",
        "attempt_count": 2,
        "locked_at": "2026-09-13T08:00:00+00:00",
    }
    deferred = []
    finished = []

    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_family_from_supabase",
        lambda *, family, limit: [job],
    )
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"llm_prompt_version": "test"})
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _: sale)
    monkeypatch.setattr(queued_runner, "settle_source_change_without_documents", lambda _: None)
    monkeypatch.setattr(queued_runner, "eligible_pdf_job_due_at", lambda _: datetime.now(UTC))
    monkeypatch.setattr(queued_runner, "create_llm_client", lambda: (_ for _ in ()).throw(AssertionError()))
    monkeypatch.setattr(
        queued_runner,
        "defer_budget_jobs",
        lambda jobs, error: deferred.append((jobs, error)),
    )
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, **kwargs: finished.append((job_id, kwargs)),
    )

    assert queued_runner.run_enrichment_queue_batch(
        limit=1, family=queued_runner.ENRICHMENT_FAMILY
    ) == 1
    assert deferred and deferred[0][0] == [job]
    assert isinstance(deferred[0][1], QueueJobDeferred)
    assert "PDF text cache" in str(deferred[0][1])
    assert finished == []


def test_fact_job_stops_waiting_when_pdf_prerequisite_is_terminal(monkeypatch) -> None:
    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://example.test/pdf-terminal",
            "description": "Maison",
            "documents": [{"label": "PV", "url": "https://example.test/pv.pdf"}],
        }
    )
    sale.raw_payload["document_analysis"] = {
        "checked_at": datetime.now(UTC).isoformat(),
        "input_fingerprint": document_fingerprint(sale.documents),
        "progress_schema_version": 1,
        "manifest_complete": True,
        "documents_listed": 1,
        "documents_extracted": 0,
        "failed_documents": 0,
        "blocked_documents": 1,
        "blocked_document_urls": [sale.documents[0]["url"]],
        "blocked_document_reasons": [{"url": sale.documents[0]["url"], "reason": "robots"}],
        "skipped_document_urls": [],
        "terminal_document_urls": [],
    }
    job = {
        "id": "job-fact-terminal-pdf",
        "source_url": sale.source_url,
        "job_type": "fact_extraction",
        "attempt_count": 2,
        "locked_at": "2026-09-13T08:00:00+00:00",
    }
    finished = []
    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_family_from_supabase",
        lambda *, family, limit: [job],
    )
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"llm_prompt_version": "test"})
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _: sale)
    monkeypatch.setattr(queued_runner, "settle_source_change_without_documents", lambda _: None)
    monkeypatch.setattr(queued_runner, "eligible_pdf_job_due_at", lambda _: None)
    monkeypatch.setattr(queued_runner, "create_llm_client", lambda: (_ for _ in ()).throw(AssertionError()))
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, **kwargs: finished.append((job_id, kwargs)),
    )

    assert queued_runner.run_enrichment_queue_batch(
        limit=1, family=queued_runner.ENRICHMENT_FAMILY
    ) == 1
    assert len(finished) == 1
    assert finished[0][0] == job["id"]
    assert finished[0][1]["cancelled"] is True
    assert finished[0][1]["error_message"].startswith("review_required:")


def test_fact_job_with_partial_pdf_manifest_is_deferred_without_llm(monkeypatch) -> None:
    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://example.test/pdf-partial-manifest",
            "description": "Maison",
            "documents": [
                {"label": "PV", "url": "https://example.test/pv.pdf"},
                {"label": "CCV", "url": "https://example.test/ccv.pdf"},
            ],
        }
    )
    first_url, second_url = [document["url"] for document in sale.documents]
    sale.raw_payload["document_analysis"] = {
        "checked_at": datetime.now(UTC).isoformat(),
        "input_fingerprint": document_fingerprint(sale.documents),
        "progress_schema_version": 1,
        "manifest_complete": False,
        "failed_documents": 0,
        "failed_document_urls": [],
        "pending_document_urls": [second_url],
        "document_progress": [],
        "blocked_document_urls": [],
        "skipped_document_urls": [],
        "terminal_document_urls": [],
    }
    job = {
        "id": "job-fact-partial-pdf",
        "source_url": sale.source_url,
        "job_type": "fact_extraction",
        "attempt_count": 1,
        "locked_at": "2026-09-30T08:00:00+00:00",
    }
    deferred = []
    finished = []
    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_family_from_supabase",
        lambda *, family, limit: [job],
    )
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"llm_prompt_version": "test"})
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _: sale)
    monkeypatch.setattr(queued_runner, "settle_source_change_without_documents", lambda _: None)
    monkeypatch.setattr(queued_runner, "eligible_pdf_job_due_at", lambda _: datetime.now(UTC))
    monkeypatch.setattr(
        queued_runner,
        "create_llm_client",
        lambda: (_ for _ in ()).throw(AssertionError("partial PDF evidence must not invoke the LLM")),
    )
    monkeypatch.setattr(
        queued_runner,
        "defer_budget_jobs",
        lambda jobs, error: deferred.append((jobs, error)),
    )
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, **kwargs: finished.append((job_id, kwargs)),
    )

    assert queued_runner.run_enrichment_queue_batch(limit=1, family=queued_runner.ENRICHMENT_FAMILY) == 1
    assert deferred and deferred[0][0] == [job]
    assert finished == []
    assert first_url not in sale.raw_payload["document_analysis"]["pending_document_urls"]
    assert second_url in sale.raw_payload["document_analysis"]["pending_document_urls"]


def test_fact_job_with_current_exhausted_pdf_failure_is_reviewed_without_llm(monkeypatch) -> None:
    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://example.test/pdf-exhausted",
            "description": "Maison",
            "documents": [{"label": "PV", "url": "https://example.test/pv.pdf"}],
        }
    )
    checked_at = datetime.now(UTC).isoformat()
    document_url = sale.documents[0]["url"]
    sale.raw_payload["document_analysis"] = {
        "checked_at": checked_at,
        "input_fingerprint": document_fingerprint(sale.documents),
        "progress_schema_version": 1,
        "manifest_complete": False,
        "failed_documents": 1,
        "failed_document_urls": [document_url],
        "pending_document_urls": [document_url],
        "document_progress": [],
        "blocked_document_urls": [],
        "skipped_document_urls": [],
        "terminal_document_urls": [],
    }
    job = {
        "id": "job-fact-exhausted-pdf",
        "source_url": sale.source_url,
        "job_type": "fact_extraction",
        "attempt_count": 1,
        "locked_at": "2026-09-30T08:00:00+00:00",
    }
    finished = []
    deferred = []
    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_family_from_supabase",
        lambda *, family, limit: [job],
    )
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"llm_prompt_version": "test"})
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _: sale)
    monkeypatch.setattr(
        queued_runner,
        "pdf_enrichment_input_hash_for_sale",
        lambda *_args, **_kwargs: "pipeline_v2:current",
    )
    monkeypatch.setattr(queued_runner, "settle_source_change_without_documents", lambda _: None)
    monkeypatch.setattr(
        queued_runner,
        "read_pdf_job_states_for_sale",
        lambda _, **_kwargs: [{
            "status": "failed",
            "attempt_count": 4,
            "max_attempts": 4,
            "input_hash": "pipeline_v2:current",
            "updated_at": checked_at,
        }],
    )
    monkeypatch.setattr(
        queued_runner,
        "eligible_pdf_job_due_at",
        lambda _: (_ for _ in ()).throw(AssertionError("exhausted PDF state must not recheck eligibility")),
    )
    monkeypatch.setattr(
        queued_runner,
        "create_llm_client",
        lambda: (_ for _ in ()).throw(AssertionError("exhausted PDF evidence must not invoke the LLM")),
    )
    monkeypatch.setattr(
        queued_runner,
        "defer_budget_jobs",
        lambda jobs, error: deferred.append((jobs, error)),
    )
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, **kwargs: finished.append((job_id, kwargs)),
    )

    assert queued_runner.run_enrichment_queue_batch(limit=1, family=queued_runner.ENRICHMENT_FAMILY) == 1
    assert deferred == []
    assert finished == [
        (
            job["id"],
            {
                "succeeded": False,
                "cancelled": True,
                "error_message": "review_required: PDF extraction retry budget exhausted",
                "attempt_count": job["attempt_count"],
                "locked_at": job["locked_at"],
            },
        )
    ]


def test_pdf_retry_cap_ignores_exhausted_previous_generation(monkeypatch) -> None:
    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://example.test/pdf-generation-boundary",
            "description": "Maison",
            "documents": [{"label": "PV", "url": "https://example.test/pv.pdf"}],
        }
    )
    document_url = sale.documents[0]["url"]
    checked_at = "2026-09-30T09:00:00+00:00"
    sale.raw_payload["document_analysis"] = {
        "checked_at": checked_at,
        "input_fingerprint": document_fingerprint(sale.documents),
        "failed_documents": 1,
        "failed_document_urls": [document_url],
    }
    monkeypatch.setattr(
        queued_runner,
        "pdf_enrichment_input_hash_for_sale",
        lambda *_args, **_kwargs: "pipeline_v2:current",
    )
    states = [
        {
            "status": "failed",
            "attempt_count": 4,
            "max_attempts": 4,
            "input_hash": "pipeline_v2:old",
            "created_at": "2026-09-29T09:00:00+00:00",
            "updated_at": "2026-09-30T12:00:00+00:00",
        },
        {
            "status": "queued",
            "attempt_count": 0,
            "max_attempts": 4,
            "input_hash": "pipeline_v2:current",
            "created_at": "2026-09-30T09:30:00+00:00",
            "updated_at": "2026-09-30T09:30:00+00:00",
        },
    ]
    monkeypatch.setattr(
        queued_runner,
        "read_pdf_job_states_for_sale",
        lambda _, **_kwargs: states,
    )

    assert not queued_runner._pdf_failure_reached_retry_cap(sale, sale.source_url)

    states[1].update(
        {
            "status": "failed",
            "attempt_count": 4,
            "updated_at": "2026-09-30T10:00:00+00:00",
        }
    )
    assert queued_runner._pdf_failure_reached_retry_cap(sale, sale.source_url)


def test_pdf_retry_cap_accepts_current_exhaustion_without_failure_marker(monkeypatch) -> None:
    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://example.test/pdf-download-failure-before-marker",
            "description": "Maison",
            "documents": [{"label": "PV", "url": "https://example.test/pv.pdf"}],
        }
    )
    document_url = sale.documents[0]["url"]
    checked_at = "2026-09-30T09:00:00+00:00"
    sale.raw_payload["document_analysis"] = {
        "checked_at": checked_at,
        "input_fingerprint": document_fingerprint(sale.documents),
        "progress_schema_version": 1,
        "manifest_complete": False,
        # The download failed before analysis could attach a URL-level marker.
        "failed_documents": 0,
        "failed_document_urls": [],
        "pending_document_urls": [document_url],
    }
    monkeypatch.setattr(
        queued_runner,
        "pdf_enrichment_input_hash_for_sale",
        lambda *_args, **_kwargs: "pipeline_v2:current",
    )
    states = [
        {
            "status": "failed",
            "attempt_count": 4,
            "max_attempts": 4,
            "input_hash": "pipeline_v2:old",
            "created_at": "2026-09-29T09:00:00+00:00",
            "updated_at": "2026-09-30T12:00:00+00:00",
        },
        {
            "status": "queued",
            "attempt_count": 0,
            "max_attempts": 4,
            "input_hash": "pipeline_v2:current",
            "created_at": "2026-09-30T09:30:00+00:00",
            "updated_at": "2026-09-30T09:30:00+00:00",
        },
    ]
    monkeypatch.setattr(
        queued_runner,
        "read_pdf_job_states_for_sale",
        lambda _, **_kwargs: states,
    )

    # A newer queued generation with the same input revision is still
    # actionable, so it must prevent fact cancellation.
    assert not queued_runner._pdf_failure_reached_retry_cap(sale, sale.source_url)

    states[1].update(
        {
            "status": "failed",
            "attempt_count": 4,
            "updated_at": "2026-09-30T10:00:00+00:00",
        }
    )
    # The exact current row proves exhaustion even though the analysis has no
    # failed_documents/failed_document_urls marker.
    assert queued_runner._pdf_failure_reached_retry_cap(sale, sale.source_url)

    # Missing or unreadable queue state is inconclusive and must leave the
    # dependent claim waiting for a later PDF observation.
    monkeypatch.setattr(queued_runner, "read_pdf_job_states_for_sale", lambda _, **_kwargs: [])
    assert not queued_runner._pdf_failure_reached_retry_cap(sale, sale.source_url)
    monkeypatch.setattr(
        queued_runner,
        "read_pdf_job_states_for_sale",
        lambda _, **_kwargs: (_ for _ in ()).throw(RuntimeError("queue unavailable")),
    )
    assert not queued_runner._pdf_failure_reached_retry_cap(sale, sale.source_url)


def test_partial_pdf_checkpoint_failure_consumes_pdf_retry(monkeypatch) -> None:
    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://example.test/pdf-checkpoint-persistence",
            "description": "Maison",
            "documents": [{"label": "PV", "url": "https://example.test/pv.pdf"}],
        }
    )
    document_url = sale.documents[0]["url"]
    sale.raw_payload["document_analysis"] = {
        "checked_at": "2026-09-30T09:00:00+00:00",
        "input_fingerprint": document_fingerprint(sale.documents),
        "progress_schema_version": 1,
        "manifest_complete": False,
        "failed_documents": 0,
        "failed_document_urls": [],
        "pending_document_urls": [document_url],
        "document_progress": [],
        "blocked_document_urls": [],
        "skipped_document_urls": [],
        "terminal_document_urls": [],
    }
    job = {
        "id": "job-pdf-checkpoint-persistence",
        "source_url": sale.source_url,
        "job_type": "pdf",
        "attempt_count": 2,
        "locked_at": "2026-09-30T08:00:00+00:00",
    }
    finished = []
    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_family_from_supabase",
        lambda *, family, limit: [job],
    )
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"llm_prompt_version": "test"})
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _: sale)
    monkeypatch.setattr(queued_runner, "restore_persisted_pdf_progress_for_sale", lambda _: [])
    monkeypatch.setattr(queued_runner, "documents_are_current", lambda _: False)
    monkeypatch.setattr(
        queued_runner,
        "enrich_sale_from_pdfs",
        lambda _: SimpleNamespace(errors=0),
    )
    monkeypatch.setattr(queued_runner, "manifest_is_complete", lambda *_args: False)
    monkeypatch.setattr(queued_runner, "upsert_sales_to_supabase", lambda *_args, **_kwargs: 0)
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, **kwargs: finished.append((job_id, kwargs)),
    )

    assert queued_runner.run_enrichment_queue_batch(
        limit=1, family=queued_runner.ENRICHMENT_FAMILY
    ) == 1
    # Lot R6 (11/11/2026) : le message porte le motif du refus, que seul le journal du worker donnait. Ici la
    # vente du test n'a pas de révision (``updated_at``), d'où ``no_analysis_or_revision``.
    assert finished == [
        (
            job["id"],
            {
                "succeeded": False,
                "error_message": (
                    "PDF document checkpoint was not persisted; retry required: no_analysis_or_revision"
                ),
                "attempt_count": job["attempt_count"],
                "locked_at": job["locked_at"],
            },
        )
    ]


def test_shared_pdf_and_fact_claim_defers_fact_attempt_after_pdf_failure(monkeypatch) -> None:
    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://example.test/pdf-fact-shared-failure",
            "documents": [{"label": "PV", "url": "https://example.test/pv.pdf"}],
        }
    )
    document_url = sale.documents[0]["url"]
    jobs = [
        {
            "id": "job-pdf-shared-failure",
            "source_url": sale.source_url,
            "job_type": "pdf",
            "attempt_count": 2,
            "locked_at": "2026-09-30T08:00:00+00:00",
        },
        {
            "id": "job-facts-shared-failure",
            "source_url": sale.source_url,
            "job_type": "fact_extraction",
            "attempt_count": 2,
            "locked_at": "2026-09-30T08:00:00+00:00",
        },
    ]
    finished = []
    deferred = []
    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_from_supabase",
        lambda limit: jobs,
    )
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _: sale)
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"llm_prompt_version": "test"})
    monkeypatch.setattr(queued_runner, "settle_source_change_without_documents", lambda _: None)

    def failed_pdf(current_sale):
        current_sale.raw_payload["document_analysis"] = {
            "checked_at": datetime.now(UTC).isoformat(),
            "input_fingerprint": document_fingerprint(current_sale.documents),
            "progress_schema_version": 1,
            "manifest_complete": False,
            "failed_documents": 0,
            "failed_document_urls": [document_url],
            "pending_document_urls": [document_url],
            "blocked_document_urls": [],
            "skipped_document_urls": [],
            "terminal_document_urls": [],
            "document_progress": [],
            "cache_proof": {"version": 1, "documents": []},
            "profiles": [],
        }
        raise RuntimeError("Document extraction incomplete; retry required")

    monkeypatch.setattr(queued_runner, "enrich_sale_from_pdfs", failed_pdf)
    monkeypatch.setattr(
        queued_runner,
        "create_llm_client",
        lambda: (_ for _ in ()).throw(AssertionError("PDF failure must block the LLM")),
    )
    monkeypatch.setattr(
        queued_runner,
        "upsert_sales_to_supabase",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(AssertionError("failed PDF must not publish")),
    )
    checkpoint_calls = []
    monkeypatch.setattr(
        queued_runner,
        "_persist_pdf_checkpoint_for_sale",
        lambda current_sale, **kwargs: checkpoint_calls.append((current_sale, kwargs)) or False,
    )
    monkeypatch.setattr(
        queued_runner,
        "defer_budget_jobs",
        lambda jobs_to_defer, error: deferred.append((jobs_to_defer, error)),
    )
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, **kwargs: finished.append((job_id, kwargs)),
    )

    assert queued_runner.run_enrichment_queue_batch(limit=2) == 2
    assert [job["id"] for job in deferred[0][0]] == [jobs[1]["id"]]
    assert [job_id for job_id, _kwargs in finished] == [jobs[0]["id"]]
    assert finished[0][1]["succeeded"] is False
    # Lot R6 : le motif du refus s'intercale quand la validation en donne un. Le point d'étape simulé ici n'en
    # donne pas, et celui de la restauration qui précède la passe (cache local absent) ne lui est pas attribué.
    assert finished[0][1]["error_message"] == (
        "PDF document checkpoint was not persisted; retry required: "
        "Document extraction incomplete; retry required"
    )
    assert checkpoint_calls == [(sale, {"pdf_job": jobs[0], "recorded_analysis": None})]


def test_general_budget_does_not_defer_completed_fact_claim_job(monkeypatch) -> None:
    from src.pipeline_usage import PipelineBudgetExhausted

    sale = normalize_sale(
        {
            "source_name": "info_encheres",
            "source_url": "https://example.test/mixed-budget",
            "description": "Maison",
            "source_blocks": {"occupation": "Libre de toute occupation"},
        }
    )
    fact_job = {
        "id": "job-fact-claims",
        "source_url": sale.source_url,
        "job_type": "fact_claims",
        "attempt_count": 2,
        "locked_at": "2026-09-13T08:00:00+00:00",
    }
    llm_job = {
        "id": "job-facts",
        "source_url": sale.source_url,
        "job_type": "fact_extraction",
        "attempt_count": 1,
        "locked_at": "2026-09-13T08:00:00+00:00",
    }
    deferred: list[tuple[list[dict[str, object]], PipelineBudgetExhausted]] = []
    finished: list[tuple[str, bool, str | None]] = []

    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_family_from_supabase",
        lambda *, family, limit: [fact_job, llm_job],
    )
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"llm_prompt_version": "test"})
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _: sale)
    monkeypatch.setattr(queued_runner, "retry_fact_claims_to_supabase", lambda _: 1)
    monkeypatch.setattr(queued_runner, "settle_source_change_without_documents", lambda _: None)
    monkeypatch.setattr(queued_runner, "create_llm_client", lambda: object())
    monkeypatch.setattr(
        queued_runner,
        "enrich_sale_with_llm",
        lambda *args, **kwargs: (_ for _ in ()).throw(
            PipelineBudgetExhausted("Daily AI budget exhausted")
        ),
    )
    monkeypatch.setattr(
        queued_runner,
        "defer_budget_jobs",
        lambda jobs, error: deferred.append((jobs, error)),
    )
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, succeeded, error_message=None, **kwargs: finished.append(
            (job_id, succeeded, error_message)
        ),
    )

    assert queued_runner.run_enrichment_queue_batch(
        limit=2, family=queued_runner.ENRICHMENT_FAMILY
    ) == 2
    assert len(deferred) == 1
    assert deferred[0][0] == [llm_job]
    assert isinstance(deferred[0][1], PipelineBudgetExhausted)
    assert finished == [("job-fact-claims", True, None)]


@pytest.mark.parametrize('progress_made,should_defer', [(True, True), (False, False)])
def test_pdf_checkpoint_deferral_does_not_complete_or_loop_without_progress(
    monkeypatch,
    progress_made,
    should_defer,
) -> None:
    from src.pdf_ocr import PdfDocumentOcrBudgetExceeded

    sale = normalize_sale(
        {
            'source_name': 'avoventes',
            'source_url': 'https://example.test/pdf-checkpoint',
            'description': 'Maison',
            'documents': [{'label': 'PV', 'url': 'https://example.test/pv.pdf'}],
        }
    )
    job = {
        'id': 'job-pdf-checkpoint',
        'source_url': sale.source_url,
        'job_type': 'pdf',
        'attempt_count': 4,
        'locked_at': '2026-09-13T08:00:00+00:00',
    }
    deferred = []
    finished = []
    checkpoint_calls = []
    error = PdfDocumentOcrBudgetExceeded(
        'OCR pass budget reached; 75/100 pages checkpointed; retry resumes',
        checkpointed_pages=75,
        total_pages=100,
        new_progress_pages=1 if progress_made else 0,
    )

    monkeypatch.setattr(
        queued_runner,
        'claim_auction_enrichment_jobs_family_from_supabase',
        lambda *, family, limit: [job],
    )
    monkeypatch.setattr(queued_runner, 'load_settings', lambda: {'llm_prompt_version': 'test'})
    monkeypatch.setattr(queued_runner, 'fetch_sale_for_data_refresh', lambda _: sale)
    monkeypatch.setattr(queued_runner, 'enrich_sale_from_pdfs', lambda *_args, **_kwargs: (_ for _ in ()).throw(error))
    monkeypatch.setattr(
        queued_runner,
        '_persist_pdf_checkpoint_for_sale',
        lambda current_sale, **kwargs: checkpoint_calls.append((current_sale, kwargs)) or True,
    )
    monkeypatch.setattr(queued_runner, 'defer_budget_jobs', lambda jobs, exc: deferred.append((jobs, exc)))
    monkeypatch.setattr(
        queued_runner,
        'finish_auction_enrichment_job_in_supabase',
        lambda job_id, **kwargs: finished.append((job_id, kwargs)),
    )

    assert queued_runner.run_enrichment_queue_batch(limit=1, family=queued_runner.ENRICHMENT_FAMILY) == 1
    assert bool(deferred) is should_defer
    assert finished == [] if should_defer else finished[0][1]['succeeded'] is False
    if should_defer:
        assert len(checkpoint_calls) == 1
        assert checkpoint_calls[0][0] is sale
        assert checkpoint_calls[0][1]['pdf_job'] is job
        assert checkpoint_calls[0][1]['error'] is error
        assert deferred[0][0] == [job]
        assert deferred[0][0][0]['id'] == job['id']
        assert deferred[0][0][0]['attempt_count'] == 4
        assert deferred[0][0][0]['locked_at'] == job['locked_at']
    else:
        assert finished[0][1]['succeeded'] is False
        assert finished[0][1]['error_message']
        assert job['attempt_count'] == 4


def test_pdf_no_progress_consumes_only_pdf_retry_in_shared_claim(monkeypatch) -> None:
    from src.pdf_deadline import PdfExtractionDeferred
    from src.pipeline_usage import QueueJobDeferred

    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://example.test/pdf-no-progress-shared",
            "description": "Maison",
            "documents": [{"label": "PV", "url": "https://example.test/pv.pdf"}],
        }
    )
    jobs = [
        {
            "id": "job-pdf-no-progress",
            "source_url": sale.source_url,
            "job_type": "pdf",
            "attempt_count": 2,
            "locked_at": "2026-09-30T08:00:00+00:00",
        },
        {
            "id": "job-facts-no-progress",
            "source_url": sale.source_url,
            "job_type": "fact_extraction",
            "attempt_count": 2,
            "locked_at": "2026-09-30T08:00:00+00:00",
        },
    ]
    deferred = []
    finished = []
    error = PdfExtractionDeferred(
        "OCR pass budget reached without a new page",
        checkpointed_pages=0,
        total_pages=1,
        new_progress_pages=0,
    )
    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_family_from_supabase",
        lambda *, family, limit: jobs,
    )
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"llm_prompt_version": "test"})
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _: sale)
    monkeypatch.setattr(
        queued_runner,
        "enrich_sale_from_pdfs",
        lambda *_args, **_kwargs: (_ for _ in ()).throw(error),
    )
    monkeypatch.setattr(
        queued_runner,
        "defer_budget_jobs",
        lambda jobs_to_defer, exc: deferred.append((jobs_to_defer, exc)),
    )
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, **kwargs: finished.append((job_id, kwargs)),
    )

    assert queued_runner.run_enrichment_queue_batch(
        limit=2, family=queued_runner.ENRICHMENT_FAMILY
    ) == 2
    assert [job["id"] for job in deferred[0][0]] == [jobs[1]["id"]]
    assert isinstance(deferred[0][1], QueueJobDeferred)
    assert [job_id for job_id, _kwargs in finished] == [jobs[0]["id"]]
    assert finished[0][1]["succeeded"] is False


def test_pdf_deadline_deferral_restores_claim_without_consuming_retry(monkeypatch) -> None:
    from src.pdf_deadline import PdfDeadlineExceeded

    sale = normalize_sale(
        {
            'source_name': 'avoventes',
            'source_url': 'https://example.test/pdf-deadline',
            'description': 'Maison',
            'documents': [{'label': 'PV', 'url': 'https://example.test/pv.pdf'}],
        }
    )
    job = {
        'id': 'job-pdf-deadline',
        'source_url': sale.source_url,
        'job_type': 'pdf',
        'attempt_count': 2,
        'locked_at': '2026-09-30T08:00:00+00:00',
    }
    deferred: list[tuple[list[dict[str, object]], BaseException]] = []
    finished: list[tuple[str, dict[str, object]]] = []
    error = PdfDeadlineExceeded(
        'PDF worker deadline reached; retry resumes from checkpoint',
        checkpointed_pages=0,
        total_pages=8,
        new_progress_pages=0,
    )

    monkeypatch.setattr(
        queued_runner,
        'claim_auction_enrichment_jobs_family_from_supabase',
        lambda *, family, limit: [job],
    )
    monkeypatch.setattr(queued_runner, 'load_settings', lambda: {'llm_prompt_version': 'test'})
    monkeypatch.setattr(queued_runner, 'fetch_sale_for_data_refresh', lambda _: sale)
    monkeypatch.setattr(
        queued_runner,
        'enrich_sale_from_pdfs',
        lambda *_args, **_kwargs: (_ for _ in ()).throw(error),
    )
    monkeypatch.setattr(queued_runner, 'defer_budget_jobs', lambda jobs, exc: deferred.append((jobs, exc)))
    monkeypatch.setattr(
        queued_runner,
        'finish_auction_enrichment_job_in_supabase',
        lambda job_id, **kwargs: finished.append((job_id, kwargs)),
    )

    assert queued_runner.run_enrichment_queue_batch(limit=1, family=queued_runner.ENRICHMENT_FAMILY) == 1
    assert deferred == [([job], error)]
    assert finished == []


def test_llm_deadline_defers_all_owned_claims_and_stops_the_batch(monkeypatch) -> None:
    sales = {
        url: normalize_sale({'source_name': 'avoventes', 'source_url': url, 'description': 'Maison'})
        for url in ('https://example.test/llm-deadline-1', 'https://example.test/llm-deadline-2')
    }
    jobs = [
        {'id': f'job-llm-deadline-{index}', 'source_url': url, 'job_type': 'fact_extraction',
         'attempt_count': 2, 'locked_at': '2026-09-30T08:00:00+00:00'}
        for index, url in enumerate(sales, 1)
    ]
    error = LLMTaskDeadlineExceeded('polling prediction', deadline=1, remaining=-1)
    deferred = []
    fetched = []
    calls = []
    finished = []
    monkeypatch.setattr(
        queued_runner, 'claim_auction_enrichment_jobs_family_from_supabase',
        lambda *, family, limit: jobs,
    )
    monkeypatch.setattr(queued_runner, 'load_settings', lambda: {'llm_prompt_version': 'test'})
    monkeypatch.setattr(
        queued_runner, 'fetch_sale_for_data_refresh',
        lambda url: fetched.append(url) or sales[url],
    )
    monkeypatch.setattr(queued_runner, 'settle_source_change_without_documents', lambda _: None)
    monkeypatch.setattr(queued_runner, 'create_llm_client', lambda: object())

    def expire(sale, **kwargs):
        calls.append(sale.source_url)
        raise error

    monkeypatch.setattr(queued_runner, 'enrich_sale_with_llm', expire)
    monkeypatch.setattr(queued_runner, 'defer_budget_jobs', lambda claimed, exc: deferred.append((list(claimed), exc)))
    monkeypatch.setattr(
        queued_runner, 'finish_auction_enrichment_job_in_supabase',
        lambda *args, **kwargs: finished.append((args, kwargs)),
    )

    assert queued_runner.run_enrichment_queue_batch(limit=2, family=queued_runner.ENRICHMENT_FAMILY) == 2
    assert calls == [jobs[0]['source_url']]
    assert fetched == [jobs[0]['source_url']]
    assert deferred == [(jobs, error)]
    assert finished == []


def test_failed_pdf_job_records_document_path_without_query_token(monkeypatch) -> None:
    sale = normalize_sale({
        "source_name": "vench",
        "source_url": "https://www.vench.fr/vente-123.html",
        "documents": [{"label": "PV", "url": "https://documents.test/pv.pdf?token=secret"}],
    })
    job = {"id": "job-pdf", "source_url": sale.source_url, "job_type": "pdf", "attempt_count": 1}
    finished = []

    monkeypatch.setattr(
        queued_runner,
        "claim_auction_enrichment_jobs_family_from_supabase",
        lambda *, family, limit: [job],
    )
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"llm_prompt_version": "test"})
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _url: sale)

    def fail_pdf_extract(current_sale):
        current_sale.raw_payload["document_analysis"] = {
            "failed_documents": 1,
            "failed_document_urls": ["https://documents.test/pv.pdf?token=secret"],
            "failed_document_diagnostics": [{
                "url": "https://documents.test/pv.pdf?token=secret",
                "status": "incomplete",
                "failed_pages": [2, 4],
                "failure_reasons": ["ocr_failed", "empty_page_not_proven_blank"],
                "text": "private PDF text",
            }],
        }
        return SimpleNamespace(errors=1, network_failures=[])  # une erreur de lecture, pas du site

    monkeypatch.setattr(queued_runner, "enrich_sale_from_pdfs", fail_pdf_extract)
    monkeypatch.setattr(
        queued_runner, "upsert_sales_to_supabase",
        lambda *args, **kwargs: pytest.fail("partial PDF facts must not be published"),
    )
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, **kwargs: finished.append((job_id, kwargs)),
    )

    assert queued_runner.run_enrichment_queue_batch(limit=1, family=queued_runner.ENRICHMENT_FAMILY) == 1
    message = finished[0][1]["error_message"]
    assert "1 extraction errors, 1 failed documents" in message
    assert "documents.test/pv.pdf" in message
    assert "status=incomplete failed_pages=2,4" in message
    assert "reasons=empty_page_not_proven_blank,ocr_failed" in message
    assert "token=secret" not in message
    assert "private PDF text" not in message


@pytest.mark.parametrize(("facts_version", "reads"), [(None, True), (DOCUMENT_FACTS_VERSION, False)])
def test_a_pdf_job_reads_again_documents_whose_facts_used_older_rules(monkeypatch, facts_version, reads) -> None:
    """Fresh documents are read again when their facts came from older rules (offer deadlines, 02/11/2026)."""
    from src.config import EncheresPubliquesAccessNotAuthorized

    sale = normalize_sale(
        {
            "source_name": "cessions_etat",
            "source_url": "https://cessions.example.test/biens/hotel",
            "documents": [{"label": "Cahier des charges", "url": "https://documents.example.test/ccv.pdf"}],
        }
    )
    if facts_version:
        sale.raw_payload["document_facts_version"] = facts_version
    job = {"id": "job-pdf", "source_url": sale.source_url, "job_type": "pdf", "attempt_count": 1}
    read: list[str] = []
    stop = EncheresPubliquesAccessNotAuthorized("stop after the PDF stage")

    def _enrich(current, *_args, **_kwargs):
        read.append(current.source_url)
        raise stop

    monkeypatch.setattr(queued_runner, "claim_auction_enrichment_jobs_family_from_supabase", lambda *, family, limit: [job])
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"llm_prompt_version": "test"})
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _: sale)
    monkeypatch.setattr(queued_runner, "restore_persisted_pdf_progress_for_sale", lambda _: None)
    monkeypatch.setattr(queued_runner, "documents_are_current", lambda _: True)
    monkeypatch.setattr(queued_runner, "enrich_sale_from_pdfs", _enrich)
    monkeypatch.setattr(queued_runner, "defer_budget_jobs", lambda claimed, exc: None)
    monkeypatch.setattr(queued_runner, "finish_auction_enrichment_job_in_supabase", lambda job_id, **kwargs: None)
    monkeypatch.setattr(queued_runner, "upsert_sales_to_supabase", lambda *args, **kwargs: None)

    queued_runner.run_enrichment_queue_batch(limit=1, family=queued_runner.ENRICHMENT_FAMILY)

    assert read == ([sale.source_url] if reads else [])


def test_partial_manifest_without_an_advancing_pdf_job_waits_six_hours(monkeypatch) -> None:
    """No PDF job can advance it: the pass waits for the document backlog instead of returning every tick."""
    sale = normalize_sale(
        {
            "source_name": "avoventes",
            "source_url": "https://example.test/pdf-partial-no-job",
            "description": "Maison",
            "documents": [{"label": "CCV", "url": "https://example.test/ccv.pdf"}],
        }
    )
    sale.raw_payload["document_analysis"] = {
        "checked_at": datetime.now(UTC).isoformat(),
        "input_fingerprint": document_fingerprint(sale.documents),
        "progress_schema_version": 1,
        "manifest_complete": False,
        "failed_documents": 0,
        "failed_document_urls": [],
        "pending_document_urls": ["https://example.test/ccv.pdf"],
        "document_progress": [],
        "blocked_document_urls": [],
        "skipped_document_urls": [],
        "terminal_document_urls": [],
    }
    job = {"id": "job-fact-partial-no-pdf", "source_url": sale.source_url, "job_type": "fact_extraction", "attempt_count": 1}
    deferred = []
    monkeypatch.setattr(queued_runner, "claim_auction_enrichment_jobs_family_from_supabase", lambda *, family, limit: [job])
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"llm_prompt_version": "test"})
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _: sale)
    monkeypatch.setattr(queued_runner, "settle_source_change_without_documents", lambda _: None)
    monkeypatch.setattr(queued_runner, "eligible_pdf_job_due_at", lambda _: None)
    monkeypatch.setattr(queued_runner, "_pdf_failure_reached_retry_cap", lambda *_args, **_kwargs: False)
    monkeypatch.setattr(queued_runner, "create_llm_client", lambda: pytest.fail("partial PDF evidence must not invoke the LLM"))
    monkeypatch.setattr(queued_runner, "defer_budget_jobs", lambda jobs, error: deferred.append((jobs, error)))
    monkeypatch.setattr(queued_runner, "finish_auction_enrichment_job_in_supabase", lambda job_id, **kwargs: pytest.fail("not finished"))

    queued_runner.run_enrichment_queue_batch(limit=1, family=queued_runner.ENRICHMENT_FAMILY)

    assert deferred and deferred[0][0] == [job]
    error = deferred[0][1]
    assert "manifest is still partial" in str(error)
    wait = (error.next_attempt_at - datetime.now(UTC)).total_seconds()
    assert 5.9 * 3600 < wait <= 6 * 3600


def test_a_job_is_finished_only_for_the_attempt_this_worker_claimed(monkeypatch) -> None:
    finished: list[tuple[str, dict[str, object]]] = []
    monkeypatch.setattr(
        queued_runner,
        "finish_auction_enrichment_job_in_supabase",
        lambda job_id, **kwargs: finished.append((job_id, kwargs)) or True,
    )

    claimed = {"id": "job-1", "attempt_count": "2", "locked_at": "2026-11-12T08:00:00+00:00"}
    assert queued_runner._finish_job(claimed, succeeded=True, attempt_count=9) is True
    assert queued_runner._finish_job({"id": "job-2"}, succeeded=False, error_message="boom") is True

    assert finished == [
        ("job-1", {"succeeded": True, "attempt_count": 2, "locked_at": "2026-11-12T08:00:00+00:00"}),
        ("job-2", {"succeeded": False, "error_message": "boom"}),
    ]


class _LockSession:
    """A lock session that grants the catalogue writer lock at once."""

    autocommit = False

    def execute(self, statement, parameters=()):
        return SimpleNamespace(fetchone=lambda: (True,))

    def close(self) -> None:
        pass


def test_the_worker_claims_no_batch_once_its_catalogue_lock_may_be_lost(monkeypatch) -> None:
    # 14/11/2026 (D19): the queue worker held the lock for its whole run and never checked it.
    from src.catalogue_lock import CatalogueLockLost, catalogue_writer_lock

    claims: list[str | None] = []
    monkeypatch.setattr(
        queued_runner, "_claim_enrichment_queue_jobs", lambda *, limit, family: claims.append(family) or []
    )

    with catalogue_writer_lock("postgresql://example/db", connect=lambda url: _LockSession(), heartbeat_seconds=0) as lock:
        assert queued_runner.run_enrichment_queue_batch(limit=1, family="enrichment") == 0
        lock.mark_lost()
        with pytest.raises(CatalogueLockLost):
            queued_runner.run_enrichment_queue_batch(limit=1, family="source_detail")

    assert claims == ["enrichment"]


def test_the_worker_exits_with_a_failure_code_when_its_lock_is_lost(monkeypatch, capsys) -> None:
    from src.catalogue_lock import LOCK_LOST_EXIT_CODE, CatalogueLockLost

    def lost() -> int:
        raise CatalogueLockLost("heartbeat failed")

    monkeypatch.setattr(queued_runner, "catalogue_writer_lock", lambda **kwargs: nullcontext())
    monkeypatch.setattr(queued_runner, "_run_as_script", lost)

    assert queued_runner.run_with_catalogue_lock() == LOCK_LOST_EXIT_CODE != 0
    assert "Verrou du catalogue perdu" in capsys.readouterr().out
    monkeypatch.setattr(queued_runner, "_run_as_script", lambda: 0)
    assert queued_runner.run_with_catalogue_lock() == 0


def test_a_lock_lost_during_the_last_batch_still_fails_the_job(monkeypatch, capsys) -> None:
    # No claim follows the last batch, so nothing raised: the worker still exits with a failure code.
    from contextlib import contextmanager

    from src.catalogue_lock import LOCK_LOST_EXIT_CODE, catalogue_writer_lock

    held: dict[str, object] = {}

    @contextmanager
    def lock(**_kwargs):
        with catalogue_writer_lock("postgresql://example/db", connect=lambda url: _LockSession(), heartbeat_seconds=0) as handle:
            held["handle"] = handle
            yield handle

    def last_batch() -> int:
        held["handle"].mark_lost()  # the heartbeat fails while the last batch runs
        return 0

    monkeypatch.setattr(queued_runner, "catalogue_writer_lock", lock)
    monkeypatch.setattr(queued_runner, "_run_as_script", last_batch)

    assert queued_runner.run_with_catalogue_lock() == LOCK_LOST_EXIT_CODE
    assert "Verrou du catalogue perdu" in capsys.readouterr().out


@pytest.mark.parametrize(
    ("lane", "argv", "mode"),
    [
        ({}, ["src.queued_runner", "--enrichment-only"], "exclusive"),
        (
            {"PIPELINE_ENRICHMENT_GENERAL_WORKERS": "2"},
            ["src.queued_runner", "--enrichment-only", "--family", "enrichment"],
            "shared",
        ),
    ],
    ids=["single-worker-exclusive", "parallel-lane-shared"],
)
def test_the_queue_worker_writes_the_catalogue_only_under_its_writer_lock(monkeypatch, lane, argv, mode) -> None:
    """17/11/2026 : la file tourne à côté des collectes ; chaque écriture du travailleur doit tenir le verrou.

    Le chemin réel de ``python -m src.queued_runner --enrichment-only`` : ``run_with_catalogue_lock``, puis le
    travailleur et un lot réclamé. Chaque écriture en base de ce chemin (réclamation, rejeu des faits d'une vente,
    fin des tâches) doit voir le verrou des écritures du catalogue tenu ; le test échoue si l'une d'elles passe hors
    du bloc qui le tient. Hermétique : aucune base, quelle que soit ``SUPABASE_DB_URL``. Vrai dans les deux modes :
    travailleur unique (verrou exclusif) et travailleur général de la voie parallèle (verrou partagé).
    """
    from src import catalogue_lock
    from src.catalogue_lock import catalogue_writer_lock

    for name, value in lane.items():
        monkeypatch.setenv(name, value)
    modes: list[str] = []
    writes: list[tuple[str, bool]] = []

    def lock_held() -> bool:
        with catalogue_lock._HELD_GUARD:
            handles = list(catalogue_lock._HELD)
        return bool(handles) and not any(handle.lost for handle in handles)

    def write(name: str):
        return lambda *args, **kwargs: writes.append((name, lock_held())) or True

    sale_url = "https://example.test/sale"
    claimed = {"done": False}

    def claim(*, limit: int, family: str | None) -> list[dict[str, object]]:
        writes.append(("claim", lock_held()))
        if family != queued_runner.ENRICHMENT_FAMILY or claimed["done"]:
            return []
        claimed["done"] = True
        return [
            {"id": "job-1", "job_type": "display_description", "source_url": sale_url},
            {"id": "job-2", "job_type": "fact_claims", "source_url": sale_url, "fact_claims_snapshot": {}},
        ]

    sale = SimpleNamespace(source_name="vench", source_url=sale_url, source_urls=[sale_url], documents=[])
    monkeypatch.setattr(queued_runner, "load_settings", lambda: {"supabase_db_url": ""})
    monkeypatch.setattr(queued_runner, "_log_worker_claim_status_snapshot", lambda _ids: None)
    monkeypatch.setattr(queued_runner, "_claim_enrichment_queue_jobs", claim)
    monkeypatch.setattr(queued_runner, "fetch_sale_for_data_refresh", lambda _url: sale)
    monkeypatch.setattr(queued_runner, "require_encheres_publiques_sale_access", lambda **_kwargs: None)
    monkeypatch.setattr(queued_runner, "require_sale_not_withdrawn", lambda *_args: None)
    monkeypatch.setattr(queued_runner, "retry_fact_claims_to_supabase", write("fact_claims"))
    monkeypatch.setattr(queued_runner, "finish_auction_enrichment_job_in_supabase", write("finish"))
    monkeypatch.setattr(
        queued_runner,
        "catalogue_writer_lock",
        lambda **kwargs: modes.append(kwargs["mode"]) or catalogue_writer_lock(
            "postgresql://example/db", connect=lambda url: _LockSession(), heartbeat_seconds=0, **kwargs
        ),
    )
    monkeypatch.setattr(sys, "argv", argv)

    assert queued_runner.run_with_catalogue_lock() == 0

    assert modes == [mode]
    assert [name for name, _held in writes if name != "claim"] == ["finish", "fact_claims", "finish"]
    assert all(held for _name, held in writes), writes
    assert not lock_held()


def test_the_worker_claims_nothing_once_a_collection_is_pending(monkeypatch, tmp_path) -> None:
    """La file cède la place : plus aucun lot dès qu'une collecte est demandée, et le lanceur en est informé."""
    from src import collection_priority
    from src.enrichment_queue_limits import COLLECTION_PENDING_STOP_REASON, ENRICHMENT_WORKER_REPORT_ENV

    report = tmp_path / "report.json"
    monkeypatch.setenv(ENRICHMENT_WORKER_REPORT_ENV, str(report))
    pending = iter([False, True])
    monkeypatch.setattr(collection_priority, "yield_to_sources", lambda: next(pending))
    batches: list[str] = []
    monkeypatch.setattr(
        queued_runner,
        "run_enrichment_queue_batch",
        lambda *, limit, family, provider_clients=None: batches.append(family) or 1,
    )

    assert queued_runner.run_enrichment_queue_worker(max_jobs=50, budget_seconds=600) == 1

    assert len(batches) == 1
    written = json.loads(report.read_text(encoding="utf-8"))
    assert written["stop_reason"] == COLLECTION_PENDING_STOP_REASON
    assert written["handled"] == 1


def test_the_worker_reports_an_empty_queue_to_the_scheduled_unit(monkeypatch, tmp_path) -> None:
    from src.enrichment_queue_limits import ENRICHMENT_WORKER_REPORT_ENV, QUEUES_EMPTY_STOP_REASON

    report = tmp_path / "report.json"
    monkeypatch.setenv(ENRICHMENT_WORKER_REPORT_ENV, str(report))
    monkeypatch.setattr(
        queued_runner, "run_enrichment_queue_batch", lambda *, limit, family, provider_clients=None: 0
    )

    assert queued_runner.run_enrichment_queue_worker(max_jobs=50, budget_seconds=600) == 0
    assert json.loads(report.read_text(encoding="utf-8"))["stop_reason"] == QUEUES_EMPTY_STOP_REASON


def test_the_worker_writes_no_report_without_the_runner_variable(monkeypatch, tmp_path) -> None:
    from src.enrichment_queue_limits import ENRICHMENT_WORKER_REPORT_ENV

    monkeypatch.delenv(ENRICHMENT_WORKER_REPORT_ENV, raising=False)
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(
        queued_runner, "run_enrichment_queue_batch", lambda *, limit, family, provider_clients=None: 0
    )

    queued_runner.run_enrichment_queue_worker(max_jobs=5, budget_seconds=600)
    assert list(tmp_path.iterdir()) == []

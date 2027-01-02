from __future__ import annotations

import os
from contextlib import nullcontext
from datetime import UTC, datetime, timedelta

import httpx
import psycopg
import pytest

from src import llm_requests
from src.enrichment.llm_client import (
    LLMProviderOutputRefused,
    cancel_provider_output_refusal_jobs,
)
from src.storage import supabase_client


def _settings(**overrides):
    settings = {
        "supabase_url": None,
        "supabase_service_role_key": None,
        "supabase_db_url": None,
    }
    settings.update(overrides)
    return settings


def test_llm_request_context_is_nested_and_maps_auction_id() -> None:
    assert llm_requests.current_llm_request_context() == {}
    with llm_requests.llm_request_context(auction_id="sale-1", job_id="job-1", reason="outer"):
        assert llm_requests.current_llm_request_context() == {
            "auction_id": "sale-1",
            "sale_id": "sale-1",
            "job_id": "job-1",
            "reason": "outer",
        }
        with llm_requests.llm_request_context(stage="facts", reason="inner"):
            assert llm_requests.current_llm_request_context()["sale_id"] == "sale-1"
            assert llm_requests.current_llm_request_context()["stage"] == "facts"
            assert llm_requests.current_llm_request_context()["reason"] == "inner"
        assert llm_requests.current_llm_request_context()["reason"] == "outer"
    assert llm_requests.current_llm_request_context() == {}


def test_rest_reservation_is_atomic_rpc_with_context(monkeypatch) -> None:
    captured: dict[str, object] = {}

    def fake_post(url, *, headers, json, timeout):
        captured.update(url=url, headers=headers, json=json, timeout=timeout)
        return httpx.Response(
            200,
            json="reservation-1",
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(llm_requests, "load_settings", lambda: _settings(
        supabase_url="https://db.example.test",
        supabase_service_role_key="service-key",
    ))
    monkeypatch.setattr(llm_requests.httpx, "post", fake_post)

    with llm_requests.llm_request_context(
        sale_id="sale-1",
        job_id="job-1",
        source_url="https://example.test/sale",
        stage="facts",
        reason="cache_miss",
    ):
        reservation = llm_requests.reserve_llm_request(
            provider="anthropic",
            model="owner/model:v1",
            request_kind="fact_extraction",
            attempt_number=1,
            max_calls_per_hour=2,
        )

    assert reservation == "reservation-1"
    assert str(captured["url"]).endswith("/rest/v1/rpc/reserve_llm_request")
    assert captured["json"] == {
        "p_provider": "anthropic",
        "p_model": "owner/model:v1",
        "p_request_kind": "fact_extraction",
        "p_attempt_number": 1,
        "p_max_calls_per_hour": 2,
        "p_request_key": None,
        "p_sale_id": "sale-1",
        "p_job_id": "job-1",
        "p_source_url": "https://example.test/sale",
        "p_stage": "facts",
        "p_reason": "cache_miss",
    }


def test_production_without_budget_storage_fails_closed(monkeypatch) -> None:
    monkeypatch.setenv("VERCEL_ENV", "production")
    monkeypatch.setattr(llm_requests, "load_settings", lambda: _settings())

    with pytest.raises(llm_requests.LLMRequestStorageUnavailable, match="not configured"):
        llm_requests.reserve_llm_request(
            provider="anthropic",
            model="owner/model:v1",
            request_kind="display_description",
            attempt_number=1,
            max_calls_per_hour=2,
        )


def test_budget_rpc_rejection_does_not_send_provider_post(monkeypatch) -> None:
    calls = []

    def fake_post(url, **kwargs):
        calls.append(url)
        return httpx.Response(
            400,
            json={"message": "Hourly LLM request budget exhausted"},
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(llm_requests, "load_settings", lambda: _settings(
        supabase_url="https://db.example.test",
        supabase_service_role_key="service-key",
    ))
    monkeypatch.setattr(llm_requests.httpx, "post", fake_post)

    with pytest.raises(llm_requests.LLMRequestBudgetExhausted):
        llm_requests.reserve_llm_request(
            provider="anthropic",
            model="owner/model:v1",
            request_kind="fact_extraction",
            attempt_number=1,
            max_calls_per_hour=2,
        )

    assert calls == ["https://db.example.test/rest/v1/rpc/reserve_llm_request"]


def test_unresolved_request_key_is_fail_closed(monkeypatch) -> None:
    def fake_post(url, **kwargs):
        return httpx.Response(
            400,
            json={"message": "Unresolved LLM request key requires provider reconciliation before retry"},
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(llm_requests, "load_settings", lambda: _settings(
        supabase_url="https://db.example.test",
        supabase_service_role_key="service-key",
    ))
    monkeypatch.setattr(llm_requests.httpx, "post", fake_post)

    with pytest.raises(llm_requests.LLMRequestUnresolved):
        llm_requests.reserve_llm_request(
            provider="anthropic",
            model="owner/model:v1",
            request_kind="fact_extraction",
            attempt_number=2,
            max_calls_per_hour=2,
            request_key="same-payload-key",
        )


def test_deterministic_request_cooldown_has_dedicated_24_hour_error(monkeypatch) -> None:
    def fake_post(url, **kwargs):
        return httpx.Response(
            400,
            json={
                "message": (
                    "Unresolved deterministic LLM request key is blocked for 24 hours "
                    "after invalid JSON or structured validation failure"
                )
            },
            request=httpx.Request("POST", url),
        )

    monkeypatch.setattr(
        llm_requests,
        "load_settings",
        lambda: _settings(
            supabase_url="https://db.example.test",
            supabase_service_role_key="service-key",
        ),
    )
    monkeypatch.setattr(llm_requests.httpx, "post", fake_post)

    with pytest.raises(llm_requests.LLMRequestDeterministicCooldown) as cooldown:
        llm_requests.reserve_llm_request(
            provider="anthropic",
            model="owner/model:v1",
            request_kind="fact_extraction",
            attempt_number=1,
            max_calls_per_hour=2,
            request_key="same-invalid-output",
        )

    assert cooldown.value.next_attempt_at > datetime.now(UTC) + timedelta(hours=23)


def test_provider_refusal_multi_job_requires_cas_confirmation() -> None:
    jobs = [
        {"id": "job-facts", "job_type": "fact_extraction"},
        {"id": "job-pdf", "job_type": "pdf"},
    ]
    finished: list[tuple[str, dict[str, object]]] = []
    terminal: list[list[dict[str, object]]] = []
    deferred: list[list[dict[str, object]]] = []

    def finish_job(job: dict[str, object], **kwargs) -> bool:
        finished.append((str(job["id"]), kwargs))
        return str(job["id"]) == "job-pdf"

    assert cancel_provider_output_refusal_jobs(
        LLMProviderOutputRefused(request_kind="fact_extraction"),
        jobs,
        finish_job=finish_job,
        mark_terminal=terminal.append,
        defer_jobs=deferred.append,
    ) is True
    assert [job_id for job_id, _ in finished] == ["job-facts"]
    assert finished[0][1]["cancelled"] is True
    assert deferred == [[jobs[1]]]
    assert terminal == []


def test_provider_refusal_continues_after_finish_exception() -> None:
    jobs = [
        {"id": "job-lost", "job_type": "fact_extraction"},
        {"id": "job-facts", "job_type": "fact_extraction"},
        {"id": "job-pdf", "job_type": "pdf"},
    ]
    terminal: list[list[dict[str, object]]] = []
    deferred: list[list[dict[str, object]]] = []

    def finish_job(job: dict[str, object], **kwargs) -> bool:
        if job["id"] == "job-lost":
            raise RuntimeError("lease confirmation unavailable")
        return True

    assert cancel_provider_output_refusal_jobs(
        LLMProviderOutputRefused(),
        jobs,
        finish_job=finish_job,
        mark_terminal=terminal.append,
        defer_jobs=deferred.append,
    ) is True
    assert terminal == [[jobs[1]]]
    assert deferred == [[jobs[2]]]


def test_the_calls_left_follow_the_count_of_the_reservation(monkeypatch) -> None:
    """Même compte que ``public.reserve_llm_request`` : une heure glissante, sans les demandes rendues."""
    server = os.getenv("PIPELINE_TEST_DB_URL")
    if not server:
        pytest.skip("Requires disposable PostgreSQL")
    with psycopg.connect(server) as db:
        db.execute("create schema if not exists public")
        db.execute("drop table if exists public.llm_usage_events")
        db.execute("create table public.llm_usage_events(provider text, created_at timestamptz, request_status text)")
        db.execute(
            """insert into public.llm_usage_events values
                 ('anthropic', now(), 'succeeded'), ('anthropic', now(), 'reserved'), ('anthropic', now(), 'released'),
                 ('anthropic', now() - interval '2 hours', 'succeeded'), ('autre', now(), 'succeeded')"""
        )
        monkeypatch.setattr(llm_requests, "load_settings", lambda: _settings(supabase_db_url="postgresql://x"))
        monkeypatch.setattr(supabase_client, "shared_postgres_connection", lambda _: nullcontext(db))
        assert [llm_requests.calls_left_this_hour("anthropic", cap) for cap in (0, 1, 5)] == [None, 0, 3]
        db.rollback()
    monkeypatch.setattr(llm_requests, "load_settings", _settings)
    assert llm_requests.calls_left_this_hour("anthropic", 5) is None

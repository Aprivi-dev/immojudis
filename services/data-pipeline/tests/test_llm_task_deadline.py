from __future__ import annotations

from pathlib import Path

import pytest

from src import llm_task_deadline
from src.enrichment import extract_structured as extraction
from src.models import AuctionSale


def test_deadline_scope_resets_and_bounds_timeouts(monkeypatch: pytest.MonkeyPatch) -> None:
    now = [10.0]
    monkeypatch.setattr(llm_task_deadline.time, "monotonic", lambda: now[0])

    assert llm_task_deadline.llm_task_deadline_remaining() is None
    with llm_task_deadline.llm_task_deadline_scope(25.0):
        assert llm_task_deadline.llm_task_deadline_remaining() == 15.0
        assert llm_task_deadline.llm_task_bounded_timeout(30.0, "test request") == 15.0
        now[0] = 25.0
        with pytest.raises(llm_task_deadline.LLMTaskDeadlineExceeded) as exc_info:
            llm_task_deadline.ensure_llm_task_deadline("test request")
        assert exc_info.value.operation == "test request"
        assert exc_info.value.deadline == 25.0
    assert llm_task_deadline.llm_task_deadline_remaining() is None


def _sale() -> AuctionSale:
    return AuctionSale(
        source_name="test",
        source_url="https://example.test/sale",
        raw_text="Maison à Bordeaux.",
    )


def test_fact_checkpoint_survives_deadline_before_next_chunk(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("LLM_ENABLED", "true")
    monkeypatch.setenv("INCREMENTAL_ENRICHMENT", "true")
    monkeypatch.setenv("LLM_FACT_MAX_CHUNKS", "0")
    monkeypatch.setattr(extraction, "load_llm_fact_context_chunks_for_sale", lambda *_a, **_kw: ["chunk-A", "chunk-B"])
    monkeypatch.setattr(extraction, "load_cached_result", lambda *_a, **_kw: None)
    monkeypatch.setattr(extraction, "save_cached_result", lambda *_a, **_kw: None)

    class CheckpointClient:
        model = "test-model"
        calls = 0

        def is_available(self) -> bool:
            return True

        def generate_json(self, system_prompt: str, user_prompt: str) -> dict[str, object]:
            self.calls += 1
            if self.calls == 1:
                return {}
            raise llm_task_deadline.LLMTaskDeadlineExceeded("second fact chunk")

    with pytest.raises(llm_task_deadline.LLMTaskDeadlineExceeded, match="second fact chunk"):
        extraction.enrich_sale_with_llm(_sale(), client=CheckpointClient(), output_dir=tmp_path)

    assert len(list((tmp_path / "chunks").glob("*.json"))) == 1


def test_a_single_call_scope_inside_a_pass_scope_follows_its_own_rule() -> None:
    with llm_task_deadline.llm_task_deadline_scope(2000.0, require_answer_time=True):
        assert llm_task_deadline.llm_answer_time_required() is True
        with llm_task_deadline.llm_task_deadline_scope(1090.0):
            assert llm_task_deadline.llm_answer_time_required() is False
        assert llm_task_deadline.llm_answer_time_required() is True
    assert llm_task_deadline.llm_answer_time_required() is False

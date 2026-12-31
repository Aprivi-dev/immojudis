from __future__ import annotations

from decimal import Decimal

from src import pipeline_usage


def test_token_pricing_uses_provider_counts() -> None:
    metrics = {"input_token_count": 3000, "output_token_count": 500, "predict_time": 30}
    cost, source = pipeline_usage._prediction_cost("qwen/qwen3-7-plus", metrics)

    assert cost == Decimal("0.0013785")
    assert source == pipeline_usage.TOKEN_PRICES["qwen/qwen3-7-plus"][2]


def test_missing_token_counts_keep_the_conservative_reservation() -> None:
    cost, source = pipeline_usage._prediction_cost("qwen/qwen3-7-plus", {"predict_time": 2})

    assert cost is None
    assert source == pipeline_usage.TOKEN_PRICES["qwen/qwen3-7-plus"][2]


def test_unrecognised_model_does_not_get_a_misleading_price() -> None:
    cost, source = pipeline_usage._prediction_cost(
        "other/model", {"input_token_count": 100, "output_token_count": 100}
    )

    assert cost is None
    assert source is None

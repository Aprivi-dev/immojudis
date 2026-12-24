"""Valuation model: past-only local features, exported statistics, promotion gate (P2-08)."""

from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import pandas as pd
import pytest

from src import valuation_activation_gate as gate
from src import valuation_local_market as lm
from src import valuation_training as vt
from src.valuation_activation_gate import decide_activation
from src.valuation_local_market import (
    CellLevel,
    export_local_market,
    lookup_exported_local_market,
    past_cell_levels,
    resolve_local_market,
)
from src.valuation_training import ActiveModel, predict_lightgbm_dump


class FakeH3:
    """Deterministic grid: finer resolutions give smaller cells."""

    @staticmethod
    def latlng_to_cell(latitude: float, longitude: float, resolution: int) -> str:
        scale = 10 ** (resolution - 6)
        return f"{resolution}:{round(latitude * scale)}:{round(longitude * scale)}"


def _sales(prices: list[float], *, cells: list[tuple[float, float]] | None = None, start="2024-01-01") -> pd.DataFrame:
    dates = pd.date_range(start, periods=len(prices), freq="D", tz="UTC")
    cells = cells or [(44.84, -0.58)] * len(prices)
    return pd.DataFrame(
        {
            "sale_date": dates,
            "target_price_per_m2": prices,
            "latitude": [cell[0] for cell in cells],
            "longitude": [cell[1] for cell in cells],
        }
    )


def _levels(frame: pd.DataFrame, segment: str = "apartment"):
    return past_cell_levels(frame, resolutions=lm.local_market_resolutions(segment), h3_module=FakeH3)


# --- past-only statistics -----------------------------------------------------


def test_each_row_only_sees_the_sales_before_it() -> None:
    prices = [3000, 3100, 2900, 3300, 3200, 3500, 3400, 3600]
    levels, _, _ = _levels(_sales(prices))
    finest = levels[0]
    logs = np.log(prices)

    assert finest.count.tolist() == list(range(len(prices)))
    assert np.isnan(finest.mean[0])
    for index in range(1, len(prices)):
        assert finest.mean[index] == pytest.approx(logs[:index].mean())
    for index in range(2, len(prices)):
        assert finest.std[index] == pytest.approx(logs[:index].std(ddof=1))


def test_changing_a_sale_never_changes_the_features_of_earlier_or_same_rows() -> None:
    base = [3000 + 25 * index for index in range(40)]
    reference, _, _ = _levels(_sales(base))
    for changed in (0, 17, 39):
        edited = list(base)
        edited[changed] = 90_000  # an extreme outlier
        levels, _, _ = _levels(_sales(edited))
        for before, after in zip(reference, levels, strict=True):
            untouched = slice(0, changed + 1)  # the row itself is excluded from its own statistics
            np.testing.assert_allclose(after.count[untouched], before.count[untouched])
            np.testing.assert_allclose(after.mean[untouched], before.mean[untouched], equal_nan=True)
            np.testing.assert_allclose(after.std[untouched], before.std[untouched], equal_nan=True)


def test_the_spread_is_past_only_too_not_just_the_mean() -> None:
    """The old training excluded the row from the mean but kept it in the standard deviation."""
    prices = [3000.0] * 12 + [30_000.0]
    levels, _, _ = _levels(_sales(prices))
    finest = levels[0]

    assert finest.std[12] == pytest.approx(0.0, abs=1e-9)  # the outlier does not widen its own spread


def test_cells_are_independent_and_rows_without_coordinates_have_no_history() -> None:
    frame = _sales([3000, 5000, 3010, 5010, 3020, 5020], cells=[(44.84, -0.58), (45.5, 1.0)] * 3)
    frame.loc[0, "latitude"] = np.nan
    levels, _, _ = _levels(frame)

    assert levels[0].count.tolist() == [0, 0, 0, 1, 1, 2]
    assert levels[0].mean[3] == pytest.approx(math.log(5000))


# --- the shared selection function --------------------------------------------


def _level(resolution: int, count, mean, std) -> CellLevel:
    return CellLevel(resolution, np.array(count, dtype=float), np.array(mean, dtype=float), np.array(std, dtype=float))


def test_finest_cell_with_enough_sales_wins_then_coarser_then_fallback() -> None:
    levels = [
        _level(9, [5, 4, 0, 9], [8.1, 8.2, np.nan, 8.0], [0.20, 0.30, np.nan, 0.10]),
        _level(8, [50, 50, 7, 3], [8.5, 8.6, 8.7, 8.8], [0.40, 0.40, 0.50, 0.50]),
    ]

    mean, spread, sample_size_log = resolve_local_market(levels, fallback_mean=7.9, fallback_spread=0.9)

    assert mean.tolist() == [8.1, 8.6, 8.7, 8.0]
    assert spread[0] == pytest.approx(0.20 * lm.LOCAL_SPREAD_MULTIPLIER)
    assert spread[1] == pytest.approx(0.40 * lm.LOCAL_SPREAD_MULTIPLIER)
    # Row 3 had no qualifying cell at resolution 8 (3 sales) but 9 sales at resolution 9.
    assert sample_size_log[3] == pytest.approx(math.log1p(9))

    only_coarse = [_level(9, [1], [8.0], [0.1]), _level(8, [2], [8.0], [0.1])]
    mean, spread, sample_size_log = resolve_local_market(only_coarse, fallback_mean=7.9, fallback_spread=0.9)
    assert (mean[0], spread[0], sample_size_log[0]) == (7.9, 0.9, 0.0)


def test_minimum_sample_spread_floor_and_sample_size_cap() -> None:
    levels = [_level(9, [4, 5, 5, 400], [8.0, 8.0, 8.0, 8.0], [0.3, 0.0, 0.3, 0.3])]

    mean, spread, sample_size_log = resolve_local_market(levels, fallback_mean=7.0, fallback_spread=1.0)

    assert mean.tolist() == [7.0, 8.0, 8.0, 8.0]  # 4 sales is not enough, 5 is
    assert spread[1] == lm.LOCAL_SPREAD_FLOOR
    assert sample_size_log[3] == pytest.approx(math.log1p(lm.LOCAL_SAMPLE_SIZE_CAP))


# --- export and training/serving consistency ----------------------------------


def _market(rows: int = 400, seed: int = 3) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    centers = [(44.84, -0.58, 4200.0), (44.90, -0.50, 3000.0), (44.70, -0.70, 2200.0)]
    picks = rng.integers(0, len(centers), size=rows)
    cells = [(centers[pick][0] + rng.normal(0, 0.004), centers[pick][1] + rng.normal(0, 0.004)) for pick in picks]
    prices = [centers[pick][2] * math.exp(rng.normal(0, 0.15)) for pick in picks]
    return _sales(prices, cells=cells)


def test_exported_cells_only_contain_cells_the_selection_can_use() -> None:
    frame = _market()
    export = export_local_market(frame, resolutions=(9, 8, 7), h3_module=FakeH3)

    assert export["resolutions"] == [9, 8, 7]
    assert export["cellFormat"] == ["count", "mean", "std"]
    assert export["algorithm"]["minSample"] == lm.LOCAL_MARKET_MIN_SAMPLE
    for cells in export["cells"].values():
        assert cells
        assert all(count >= lm.LOCAL_MARKET_MIN_SAMPLE and std > 0 for count, _mean, std in cells.values())
    assert export["fittedThrough"] == frame["sale_date"].max().date().isoformat()
    json.dumps(export)  # JSON serialisable as stored in the artifact


def test_serving_features_from_the_export_equal_the_training_features() -> None:
    """A valuation made after the last sale uses the exported statistics and must match training."""
    history = _market()
    future_points = [(44.84, -0.58), (44.90, -0.50), (44.70, -0.70), (45.9, 2.0), (44.8401, -0.5801)]
    export = export_local_market(history, resolutions=(9, 8, 7), h3_module=FakeH3)

    for latitude, longitude in future_points:
        appended = pd.concat(
            [
                history,
                pd.DataFrame(
                    {
                        "sale_date": [history["sale_date"].max() + pd.Timedelta(1, unit="D")],
                        "target_price_per_m2": [3000.0],
                        "latitude": [latitude],
                        "longitude": [longitude],
                    }
                ),
            ],
            ignore_index=True,
        )
        trained, _ = lm.add_past_local_market_features(appended, segment="apartment", h3_module=FakeH3)
        served = lookup_exported_local_market(export, latitude, longitude, h3_module=FakeH3)

        last = trained.iloc[-1]
        assert served["local_median_log"] == pytest.approx(last["local_median_log"], abs=5e-4)
        assert served["local_spread_log"] == pytest.approx(last["local_spread_log"], abs=5e-4)
        assert served["local_sample_size_log"] == pytest.approx(last["local_sample_size_log"], abs=1e-9)


def test_export_is_trimmed_to_the_best_populated_cells_and_says_so(monkeypatch) -> None:
    monkeypatch.setattr(lm, "MAX_EXPORTED_CELLS_PER_RESOLUTION", 2)

    export = export_local_market(_market(), resolutions=(9, 8, 7), h3_module=FakeH3)

    assert export["truncated"] is True
    assert all(len(cells) <= 2 for cells in export["cells"].values())


# --- LightGBM dump evaluation (mirrors the TypeScript serving code) ------------


def _leaf(value: float) -> dict:
    return {"leaf_value": value}


def _split(feature: int, threshold: float, left: dict, right: dict, *, default_left=True, decision="<=") -> dict:
    return {
        "split_feature": feature,
        "threshold": threshold,
        "decision_type": decision,
        "default_left": default_left,
        "left_child": left,
        "right_child": right,
    }


def test_dump_evaluation_sums_trees_and_routes_missing_values_like_the_typescript() -> None:
    dump = {
        "tree_info": [
            {"tree_structure": _split(0, 5.0, _leaf(1.0), _leaf(2.0))},
            {"tree_structure": _split(1, 0.0, _leaf(10.0), _leaf(20.0), default_left=False)},
        ]
    }
    matrix = np.array([[5.0, -1.0], [5.1, 0.0], [np.nan, np.nan], [1.0, 3.0]])

    assert predict_lightgbm_dump(dump, matrix).tolist() == [11.0, 12.0, 21.0, 21.0]


def test_dump_evaluation_strict_inequality_average_output_and_unsupported_splits() -> None:
    strict = {"tree_info": [{"tree_structure": _split(0, 5.0, _leaf(1.0), _leaf(2.0), decision="<")}]}
    assert predict_lightgbm_dump(strict, np.array([[5.0], [4.9]])).tolist() == [2.0, 1.0]

    averaged = {"average_output": True, "tree_info": [{"tree_structure": _leaf(2.0)}, {"tree_structure": _leaf(4.0)}]}
    assert predict_lightgbm_dump(averaged, np.array([[0.0]])).tolist() == [3.0]

    categorical = {"tree_info": [{"tree_structure": _split(0, 5.0, _leaf(1.0), _leaf(2.0), decision="==")}]}
    assert np.isnan(predict_lightgbm_dump(categorical, np.array([[5.0]]))).all()
    assert np.isnan(predict_lightgbm_dump({"tree_info": []}, np.array([[0.0]]))).all()


# --- activation gate ----------------------------------------------------------


def _gap(ci_low: float = -3.0, ci_high: float = -1.0) -> dict:
    return {
        "metric": "median_ape_pct",
        "gap_pp": (ci_low + ci_high) / 2,
        "ci_low_pp": ci_low,
        "ci_high_pp": ci_high,
        "confidence_pct": 95.0,
        "resamples": 1000,
        "rows": 400,
    }


def _report(
    candidate: float,
    naive: float,
    active: dict | None = None,
    coverage: float | None = 80.0,
    test_rows: int = 400,
    gap_vs_naive: dict | None = None,
    gap_vs_active: dict | None = None,
    blend: dict | None = None,
) -> dict:
    active = active or {"status": "none"}
    return {
        "blend": blend or _blend(),
        "candidate": {"median_ape_pct": candidate},
        "naive": {"gate_median_ape_pct": naive},
        "active": active,
        "coverage": {"served_interval_pct": coverage} if coverage is not None else {},
        "split": {"test_rows": test_rows},
        "provenance": {"code_commit": "0" * 40, "input": {"sha256": "1" * 64}},
        "error_gap": {
            "metric": "median_ape_pct",
            "vs_naive": gap_vs_naive or _gap(),
            "vs_active": (gap_vs_active or _gap()) if active.get("status") == "evaluated" else None,
        },
    }


def _blend(comparables: float = 14.0, forte: float = 12.0, correcte: float = 11.5, fragile: float = 11.0) -> dict:
    """A served-blend block as ``evaluate_served_blend`` writes it (median APE per quality tier)."""

    def scores(median: float) -> dict:
        return {"median_ape_pct": median, "p75_ape_pct": median * 2, "interval_coverage_pct": 80.0}

    return {
        "status": "evaluated",
        "rows": 380,
        "test_rows": 400,
        "model_only": scores(10.0),
        "comparables_only": scores(comparables),
        "served_blend": {
            "forte": {"quality_score_min": 78, "model_weight": 0.35, **scores(forte)},
            "correcte": {"quality_score_min": 58, "model_weight": 0.45, **scores(correcte)},
            "fragile": {"quality_score_min": 0, "model_weight": 0.6, **scores(fragile)},
        },
    }


def _evaluated(version: str, median_ape: float) -> dict:
    return {"status": "evaluated", "version": version, "median_ape_pct": median_ape}


def test_nothing_activates_unless_requested() -> None:
    decision = decide_activation(_report(5, 20), requested=False)

    assert decision.activate is False
    assert decision.reasons == ("activation not requested",)


def test_a_model_beating_the_naive_reference_and_the_active_model_is_activated() -> None:
    assert decide_activation(_report(9.0, 12.0, _evaluated("v1", 10.0)), requested=True).activate is True
    assert decide_activation(_report(9.0, 12.0), requested=True).activate is True  # first model of the segment


@pytest.mark.parametrize("candidate", [10.0, 10.5, 25.0])
def test_a_model_not_better_than_the_active_one_is_never_activated(candidate: float) -> None:
    decision = decide_activation(_report(candidate, 40.0, _evaluated("v1", 10.0)), requested=True)

    assert decision.activate is False
    assert "active model v1" in decision.reasons[0]


@pytest.mark.parametrize("candidate", [12.0, 12.4, 30.0])
def test_a_model_not_better_than_the_naive_reference_is_never_activated(candidate: float) -> None:
    decision = decide_activation(_report(candidate, 12.0), requested=True)

    assert decision.activate is False
    assert "naive local reference" in decision.reasons[0]


def test_an_active_model_that_cannot_be_evaluated_blocks_activation() -> None:
    active = {"status": "unevaluable", "version": "v0", "reason": "artifact is not a lightgbm-json-v1 quantile model"}

    decision = decide_activation(_report(5.0, 12.0, active), requested=True)

    assert decision.activate is False
    assert "could not be evaluated" in decision.reasons[0]


def test_both_failures_are_reported() -> None:
    decision = decide_activation(_report(15.0, 12.0, _evaluated("v1", 10.0)), requested=True)

    assert len(decision.reasons) == 2


# --- interval coverage gate -------------------------------------------------------


@pytest.mark.parametrize("coverage", [70.0, 70.01, 79.9, 92.0])
def test_a_model_whose_interval_holds_out_of_sample_can_be_activated(coverage: float) -> None:
    assert decide_activation(_report(9.0, 12.0, coverage=coverage), requested=True).activate is True


@pytest.mark.parametrize("coverage", [0.0, 60.0, 69.99])
def test_a_model_whose_interval_misses_too_many_sales_is_never_activated(coverage: float) -> None:
    decision = decide_activation(_report(5.0, 12.0, coverage=coverage), requested=True)

    assert decision.activate is False
    assert len(decision.reasons) == 1
    assert f"covers {coverage}%" in decision.reasons[0]
    assert "70.0% floor" in decision.reasons[0]
    assert "nominal 80.0%" in decision.reasons[0]


def test_a_coverage_that_was_not_measured_blocks_activation() -> None:
    decision = decide_activation(_report(5.0, 12.0, coverage=None), requested=True)

    assert decision.activate is False
    assert "not measured" in decision.reasons[0]
    assert decide_activation({k: v for k, v in _report(5.0, 12.0).items() if k != "coverage"}, requested=True).activate is False


# --- sample size and paired bootstrap gate (n° 22) ------------------------------------


def test_the_minimum_number_of_test_sales_to_activate_is_300() -> None:
    assert gate.MIN_ACTIVATION_TEST_ROWS == 300
    assert decide_activation(_report(9.0, 12.0, test_rows=300), requested=True).activate is True
    decision = decide_activation(_report(9.0, 12.0, test_rows=299), requested=True)
    assert decision.activate is False
    assert "299 chronological test sales" in decision.reasons[0]
    assert "300" in decision.reasons[0]


def test_a_report_without_the_number_of_test_sales_never_activates() -> None:
    report = _report(9.0, 12.0)
    del report["split"]
    decision = decide_activation(report, requested=True)
    assert decision.activate is False
    assert "unknown number" in decision.reasons[0]


def test_an_interval_that_touches_zero_against_the_naive_reference_blocks_activation() -> None:
    decision = decide_activation(_report(9.0, 12.0, gap_vs_naive=_gap(-4.0, 0.2)), requested=True)

    assert decision.activate is False
    assert len(decision.reasons) == 1
    assert "naive local reference" in decision.reasons[0]
    assert "does not lie entirely below zero" in decision.reasons[0]


def test_an_interval_that_touches_zero_against_the_active_model_blocks_activation() -> None:
    decision = decide_activation(
        _report(9.0, 12.0, _evaluated("v1", 10.0), gap_vs_active=_gap(-2.0, 0.0)), requested=True
    )

    assert decision.activate is False
    assert "active model v1" in decision.reasons[0]
    assert "[-2.0, 0.0]" in decision.reasons[0]


def test_a_missing_interval_blocks_activation_like_a_missing_coverage() -> None:
    report = _report(9.0, 12.0, _evaluated("v1", 10.0))
    report["error_gap"] = None
    decision = decide_activation(report, requested=True)

    assert decision.activate is False
    assert len(decision.reasons) == 2
    assert all("was not computed" in reason for reason in decision.reasons)
    # No active model: only the naive reference needs its interval.
    no_active = _report(9.0, 12.0)
    no_active["error_gap"]["vs_active"] = None
    assert decide_activation(no_active, requested=True).activate is True


def test_paired_bootstrap_proves_a_consistent_improvement_even_on_noisy_sales() -> None:
    rng = np.random.default_rng(3)
    base = rng.gamma(2.0, 6.0, size=400)  # noisy errors shared by both models
    gap = gate.paired_bootstrap_error_gap(base - 1.5, base, resamples=300)

    assert gap["rows"] == 400 and gap["resamples"] == 300 and gap["confidence_pct"] == 95.0
    assert gap["gap_pp"] == pytest.approx(-1.5, abs=1e-9)
    assert gap["ci_low_pp"] <= gap["gap_pp"] <= gap["ci_high_pp"] < 0


def test_paired_bootstrap_does_not_prove_identical_or_unrelated_models_apart() -> None:
    rng = np.random.default_rng(4)
    errors = rng.gamma(2.0, 6.0, size=400)
    same = gate.paired_bootstrap_error_gap(errors, errors, resamples=200)
    assert same["gap_pp"] == 0.0 and same["ci_high_pp"] == 0.0  # not < 0: no activation

    other = rng.gamma(2.0, 6.0, size=400)  # same distribution, different sales: pure noise
    noise = gate.paired_bootstrap_error_gap(errors, other, resamples=300)
    assert noise["ci_low_pp"] < 0 < noise["ci_high_pp"]


def test_a_model_ten_percent_worse_on_75_sales_is_never_proven_better() -> None:
    """The simulation behind n° 22: 75 sales, a model 10 % worse than the active one."""
    proven_better = 0
    for trial in range(40):
        rng = np.random.default_rng(100 + trial)
        reference = rng.gamma(2.0, 6.0, size=75)
        candidate = np.abs(reference * 1.10 + rng.normal(0, 4.0, size=75))
        gap = gate.paired_bootstrap_error_gap(candidate, reference, resamples=200)
        proven_better += gap["ci_high_pp"] < 0
    assert proven_better == 0


def test_paired_bootstrap_rejects_unpaired_or_empty_errors() -> None:
    with pytest.raises(ValueError, match="same length"):
        gate.paired_bootstrap_error_gap(np.array([1.0, 2.0]), np.array([1.0]))
    with pytest.raises(ValueError, match="non-empty"):
        gate.paired_bootstrap_error_gap(np.array([]), np.array([]))
    with pytest.raises(ValueError, match="finite"):
        gate.paired_bootstrap_error_gap(np.array([1.0, np.nan]), np.array([1.0, 2.0]))


def test_the_javascript_publication_gate_uses_the_same_numbers() -> None:
    script = (
        Path(__file__).resolve().parents[3] / "scripts" / "lib" / "valuation-promotion-gate.mjs"
    ).read_text(encoding="utf-8")

    assert f"MIN_ACTIVATION_TEST_ROWS = {gate.MIN_ACTIVATION_TEST_ROWS};" in script
    assert f"MIN_COVERAGE_PCT = {int(gate.MIN_PROMOTION_COVERAGE_PCT)};" in script


def test_the_coverage_floor_is_below_nominal_and_not_below_the_absolute_reject_threshold() -> None:
    assert gate.MIN_PROMOTION_COVERAGE_PCT < gate.CONFIDENCE_LEVEL * 100
    assert gate.MIN_PROMOTION_COVERAGE_PCT >= 70.0


def test_accuracy_and_coverage_failures_are_all_reported_accuracy_first() -> None:
    decision = decide_activation(_report(15.0, 12.0, _evaluated("v1", 10.0), coverage=55.0), requested=True)

    assert len(decision.reasons) == 3
    assert "naive local reference" in decision.reasons[0]
    assert "served interval" in decision.reasons[2]


# --- served blend (D19) ----------------------------------------------------------


def test_a_blend_no_worse_than_the_comparables_at_every_tier_can_be_activated() -> None:
    assert decide_activation(_report(9.0, 12.0, blend=_blend(comparables=14.0)), requested=True).activate is True
    tie = _blend(comparables=12.0, forte=12.0, correcte=12.0, fragile=12.0)
    assert decide_activation(_report(9.0, 12.0, blend=tie), requested=True).activate is True


@pytest.mark.parametrize("tier", ["forte", "correcte", "fragile"])
def test_a_blend_worse_than_the_comparables_at_any_tier_is_never_activated(tier: str) -> None:
    blend = _blend(comparables=14.0)
    blend["served_blend"][tier]["median_ape_pct"] = 14.01

    decision = decide_activation(_report(9.0, 12.0, _evaluated("v1", 10.0), blend=blend), requested=True)

    assert decision.activate is False
    assert len(decision.reasons) == 1
    assert f"'{tier}' comparables" in decision.reasons[0]
    assert "worse than the comparables alone (14.0%)" in decision.reasons[0]


def test_every_tier_worse_than_the_comparables_is_reported() -> None:
    blend = _blend(comparables=10.0, forte=11.0, correcte=12.0, fragile=13.0)

    decision = decide_activation(_report(9.0, 12.0, blend=blend), requested=True)

    assert [reason.split("'")[1] for reason in decision.reasons] == ["forte", "correcte", "fragile"]


@pytest.mark.parametrize(
    "blend",
    [
        None,
        {"status": "not_evaluated", "reason": "no test sale has a cell with enough earlier sales"},
        {"status": "evaluated", "comparables_only": {"median_ape_pct": 10.0}, "served_blend": {}},
    ],
)
def test_a_blend_that_was_not_evaluated_blocks_activation(blend) -> None:
    report = _report(9.0, 12.0)
    report["blend"] = blend

    decision = decide_activation(report, requested=True)

    assert decision.activate is False
    assert "blend" in decision.reasons[-1]


def test_force_never_bypasses_the_served_blend_rule(tmp_path, monkeypatch) -> None:
    metrics = vt.TrainingMetrics(500, 100, 400, 12.0, 9.0, 14.0, 80.0, 30.0, 0.8)  # passes every threshold
    bundle = vt.ModelBundle(
        "apartment", "v", vt.FEATURE_NAMES, {}, {}, metrics, 700, "2024-01-01", "2025-01-01",
        report=_report(9.0, 12.0, blend=_blend(comparables=10.0, forte=9.5, correcte=9.8, fragile=10.5)),
    )
    monkeypatch.setattr(vt, "train_segment_model", lambda frame, **kwargs: bundle)
    monkeypatch.setattr(vt, "write_model_bundle", lambda *a, **k: tmp_path / "bundle.json")
    monkeypatch.setattr(vt, "write_training_report", lambda *a, **k: tmp_path / "report.json")

    forced = vt.train_frame_if_eligible(
        pd.DataFrame({"x": range(200)}),
        segment="apartment",
        version="v",
        options=_ready_to_train_options(tmp_path, activate=True, force=True),
    )

    assert forced is not None and vt.bundle_is_activated(forced) is False
    assert forced.report["promotion"]["reasons"] == gate.served_blend_reasons(forced.report["blend"])
    assert "'fragile' comparables" in forced.report["promotion"]["reasons"][0]


def test_interval_coverage_counts_inside_below_and_above() -> None:
    result = vt.interval_coverage(
        actual=np.array([100.0, 90.0, 110.0, 130.0, 70.0, 100.0, 120.0, 80.0]),
        low=np.full(8, 80.0),
        high=np.full(8, 120.0),
    )

    assert result == {"inside_pct": 75.0, "below_pct": 12.5, "above_pct": 12.5, "rows": 8}
    with pytest.raises(ValueError):
        vt.interval_coverage(np.array([]), np.array([]), np.array([]))


class _Quantile:
    """Stands in for a fitted LightGBM quantile model: returns a fixed log price per row."""

    def __init__(self, values: list[float]) -> None:
        self.values = np.array(values, dtype=float)

    def predict(self, x: pd.DataFrame) -> np.ndarray:
        return self.values[: len(x)]


class _Conformal:
    def __init__(self, low: list[float], high: list[float]) -> None:
        self.low = np.array(low, dtype=float)
        self.high = np.array(high, dtype=float)

    def predict_interval(self, x: pd.DataFrame):
        intervals = np.stack([self.low[: len(x)], self.high[: len(x)]], axis=1)[:, :, None]
        return np.zeros(len(x)), intervals


def _served_coverage(models, conformal, calibration, test, *, actual: np.ndarray) -> dict:
    low, _, high = vt.served_model_quantiles(models, conformal, calibration, test)
    return vt.interval_coverage(actual, low, high)


def test_served_coverage_applies_the_exported_corrections_like_the_typescript_serving_code() -> None:
    # Calibration rows: the raw p10 sits 0.10 above the MAPIE lower bound, the raw p90 0.20 below the upper one.
    calibration = pd.DataFrame({"x": range(3)})
    conformal = _Conformal(low=[7.0, 7.0, 7.0], high=[9.0, 9.0, 9.0])
    lower = _Quantile([7.10] * 3)
    upper = _Quantile([8.80] * 3)
    median = _Quantile([8.0] * 3)
    test = pd.DataFrame({"x": range(2)})

    # Test rows: lower 7.10, upper 8.80, p50 8.0 -> corrections 0.10 and 0.20 -> [exp(7.0), exp(9.0)].
    served = _served_coverage(
        (lower, upper, median), conformal, calibration, test, actual=np.array([np.exp(8.99), np.exp(9.01)])
    )

    assert served == {"inside_pct": 50.0, "below_pct": 0.0, "above_pct": 50.0, "rows": 2}


def test_served_coverage_floors_negative_corrections_at_zero_and_clamps_around_the_median() -> None:
    calibration = pd.DataFrame({"x": range(3)})
    # MAPIE would tighten both bounds (negative corrections): the served interval does not follow.
    conformal = _Conformal(low=[7.5] * 3, high=[8.5] * 3)
    lower = _Quantile([7.0] * 3)
    upper = _Quantile([9.0] * 3)
    median = _Quantile([8.0] * 3)
    test = pd.DataFrame({"x": range(2)})

    served = _served_coverage(
        (lower, upper, median), conformal, calibration, test, actual=np.array([np.exp(7.05), np.exp(8.95)])
    )

    assert served["inside_pct"] == 100.0
    # A p10 above the p50 is clamped to the p50, so the interval never inverts.
    inverted = _served_coverage(
        (_Quantile([8.5] * 3), _Quantile([7.5] * 3), median),
        _Conformal(low=[8.5] * 3, high=[7.5] * 3),
        calibration,
        test,
        actual=np.array([np.exp(8.0), np.exp(8.1)]),
    )
    assert inverted["inside_pct"] == 50.0


def _ready_to_train_options(tmp_path: Path, **overrides):
    return vt.TrainingOptions(segments=("apartment",), min_rows=100, output_dir=tmp_path, **overrides)


def test_force_bypasses_absolute_thresholds_but_never_the_relative_gate(tmp_path, monkeypatch) -> None:
    metrics = vt.TrainingMetrics(500, 100, 100, 60.0, 55.0, 70.0, 10.0, 300.0, 0.8)  # fails every threshold
    bundle = vt.ModelBundle(
        "apartment", "v", vt.FEATURE_NAMES, {}, {}, metrics, 700, "2024-01-01", "2025-01-01",
        report=_report(55.0, 12.0, _evaluated("v1", 10.0)),
    )
    monkeypatch.setattr(vt, "train_segment_model", lambda frame, **kwargs: bundle)
    monkeypatch.setattr(vt, "write_model_bundle", lambda *a, **k: tmp_path / "bundle.json")
    monkeypatch.setattr(vt, "write_training_report", lambda *a, **k: tmp_path / "report.json")
    frame = pd.DataFrame({"x": range(200)})

    with pytest.raises(ValueError, match="rejected"):
        vt.train_frame_if_eligible(frame, segment="apartment", version="v", options=_ready_to_train_options(tmp_path, activate=True))

    forced = vt.train_frame_if_eligible(
        frame, segment="apartment", version="v", options=_ready_to_train_options(tmp_path, activate=True, force=True)
    )
    assert forced is bundle
    assert vt.bundle_is_activated(forced) is False
    assert forced.report["promotion"]["activation_requested"] is True
    assert len(forced.report["promotion"]["reasons"]) == 2


def test_a_rejected_model_leaves_its_reason_and_metrics_but_no_bundle(tmp_path, monkeypatch) -> None:
    metrics = vt.TrainingMetrics(500, 100, 40, 60.0, 9.0, 14.0, 65.0, 30.0, 0.8, 64.0)
    report = _report(9.0, 12.0, _evaluated("v1", 8.0)) | {"split": {"test_rows": 40}}
    bundle = vt.ModelBundle(
        "apartment", "v", vt.FEATURE_NAMES, {}, {}, metrics, 700, "2024-01-01", "2025-01-01", report=report
    )
    summary = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))
    monkeypatch.setattr(vt, "train_segment_model", lambda frame, **kwargs: bundle)
    output = tmp_path / "models"

    with pytest.raises(ValueError, match="rejected") as rejection:
        vt.train_frame_if_eligible(
            pd.DataFrame({"x": range(200)}), segment="apartment", version="v", options=_ready_to_train_options(output)
        )

    # The report alone: without a bundle, there is nothing to publish.
    assert [path.name for path in output.iterdir()] == ["apartment-v.report.json"]
    written = json.loads((output / "apartment-v.report.json").read_text(encoding="utf-8"))
    assert written["promotion"] == {
        "activation_requested": False,
        "activate": False,
        "reasons": [str(rejection.value)],
    }
    for failure in ("fewer than 50 chronological test rows", "MAPE 60.0% > 40%", "coverage 65.0% < 72%"):
        assert failure in str(rejection.value)
    assert written["rejected_metrics"]["test_mape_pct"] == 60.0
    assert written["rejected_metrics"]["served_interval_coverage_pct"] == 64.0
    assert f"| 40 | no | {rejection.value} |" in summary.read_text(encoding="utf-8")


def test_training_publishes_a_draft_when_the_gate_refuses_activation(tmp_path, monkeypatch) -> None:
    metrics = vt.TrainingMetrics(500, 100, 100, 12.0, 9.0, 14.0, 80.0, 30.0, 0.8)
    report = _report(9.0, 12.0, _evaluated("v1", 8.0)) | {"split": {"test_rows": 100}}
    bundle = vt.ModelBundle(
        "apartment", "v", vt.FEATURE_NAMES, {}, {}, metrics, 700, "2024-01-01", "2025-01-01", report=report
    )
    published: list[tuple[str, bool]] = []
    monkeypatch.setattr(vt, "valuation_database_url", lambda: "postgresql://example/db")
    monkeypatch.setattr(vt, "fetch_active_model_for_segment", lambda url, segment: ActiveModel("v1", {}, {}))
    monkeypatch.setattr(vt, "train_segment_model", lambda frame, **kwargs: bundle)
    monkeypatch.setattr(vt, "write_model_bundle", lambda *a, **k: tmp_path / "b.json")
    monkeypatch.setattr(vt, "write_training_report", lambda *a, **k: tmp_path / "r.json")
    monkeypatch.setattr(vt, "publish_model_bundle", lambda url, b, *, activate: published.append((b.segment, activate)))
    monkeypatch.setattr(
        vt, "load_local_training_transactions", lambda *a, **k: {"apartment": pd.DataFrame({"x": range(5)})}
    )
    options = vt.TrainingOptions(
        segments=("apartment",), input_path=tmp_path / "dvf.csv", min_rows=1, output_dir=tmp_path, publish=True, activate=True
    )

    vt.train_valuation_models(options)

    assert published == [("apartment", False)]


def test_activation_still_publishes_when_the_gate_agrees(tmp_path, monkeypatch) -> None:
    metrics = vt.TrainingMetrics(500, 100, 100, 12.0, 9.0, 14.0, 80.0, 30.0, 0.8)
    bundle = vt.ModelBundle(
        "apartment", "v", vt.FEATURE_NAMES, {}, {}, metrics, 700, "2024-01-01", "2025-01-01",
        report=_report(9.0, 12.0, _evaluated("v1", 11.0)),
    )
    published: list[bool] = []
    monkeypatch.setattr(vt, "valuation_database_url", lambda: "postgresql://example/db")
    monkeypatch.setattr(vt, "load_local_training_transactions", lambda *a, **k: {"apartment": pd.DataFrame({"x": range(5)})})
    monkeypatch.setattr(vt, "fetch_active_model_for_segment", lambda url, segment: None)
    monkeypatch.setattr(vt, "train_segment_model", lambda frame, **kwargs: bundle)
    monkeypatch.setattr(vt, "write_model_bundle", lambda *a, **k: tmp_path / "b.json")
    monkeypatch.setattr(vt, "write_training_report", lambda *a, **k: tmp_path / "r.json")
    monkeypatch.setattr(vt, "publish_model_bundle", lambda url, b, *, activate: published.append(activate))

    vt.train_valuation_models(
        vt.TrainingOptions(
            segments=("apartment",), input_path=tmp_path / "dvf.csv", min_rows=1, output_dir=tmp_path,
            publish=True, activate=True,
        )
    )

    assert published == [True]


# --- active model evaluation ---------------------------------------------------


def test_active_model_is_scored_on_the_same_sales_as_the_candidate() -> None:
    constant = {"tree_info": [{"tree_structure": _leaf(math.log(3000.0))}]}
    active = ActiveModel(
        "v1",
        {"format": "lightgbm-json-v1", "featureNames": ["surface_m2"], "models": {"p50": constant}},
        {"test_mape_pct": 21.5},
    )
    features = pd.DataFrame({"surface_m2": [40.0, 50.0, 60.0, 70.0]})
    actual = np.array([3000.0, 3300.0, 2700.0, 6000.0])

    result = _score_active(active, features, actual)

    assert result["status"] == "evaluated"
    assert result["version"] == "v1"
    assert result["reported_test_mape_pct"] == 21.5
    assert result["median_ape_pct"] == pytest.approx(np.median([0, 9.09, 11.11, 50]), abs=0.01)


TEST_START = pd.Timestamp("2025-01-01", tz="UTC")


def _score_active(active: ActiveModel | None, features: pd.DataFrame, actual: np.ndarray) -> dict:
    """Score ``active`` with ten sales at 2 000 EUR/m2 (log 7.6) known before the test period, of 12 read."""
    history = _sales([2000.0] * 10)
    return vt.score_active_model(
        active, features, actual, history=history, candidate_sales=12, test_start=TEST_START, h3_module=FakeH3
    )[0]


def _active_with_export(
    local_mean: float,
    *,
    with_export: bool = True,
    fitted_through: str | None = "2024-12-31",
    training_rows: int | None = None,
) -> ActiveModel:
    """An active model whose only variable is the local median: 5 000 above log 8.0, 2 000 below."""
    tree = _split(0, 8.0, _leaf(math.log(2000.0)), _leaf(math.log(5000.0)))
    artifact: dict = {
        "format": "lightgbm-json-v1",
        "featureNames": ["local_median_log"],
        "models": {"p50": {"tree_info": [{"tree_structure": tree}]}},
    }
    if with_export:
        cell = FakeH3.latlng_to_cell(44.84, -0.58, 9)
        artifact["localMarket"] = {
            "formatVersion": lm.LOCAL_MARKET_FORMAT_VERSION,
            "resolutions": [9, 8, 7],
            "fittedThrough": fitted_through,
            "fallback": {"mean": 7.0, "spread": 0.9},
            "cells": {"9": {cell: [40, local_mean, 0.2]}},
        }
    return ActiveModel("v1", artifact, {}, training_rows)


def test_active_model_is_scored_with_its_own_local_variables_not_the_candidates() -> None:
    # The candidate's past-only variables say 7.0 (-> 2 000 EUR/m2); the active model's own export says 9.0 (-> 5 000).
    features = pd.DataFrame(
        {"latitude": [44.84, 44.84], "longitude": [-0.58, -0.58], "local_median_log": [7.0, 7.0]}
    )
    actual = np.array([5000.0, 5000.0])

    result = _score_active(_active_with_export(9.0), features, actual)

    assert result["status"] == "evaluated"
    assert result["local_features_source"] == "own_export"
    assert result["median_ape_pct"] == 0.0  # scored on 9.0, the candidate's 7.0 would give 60 %
    assert features["local_median_log"].tolist() == [7.0, 7.0]  # the candidate's frame is left untouched


def test_an_active_model_older_than_the_export_keeps_the_approximation_and_says_so() -> None:
    features = pd.DataFrame(
        {"latitude": [44.84], "longitude": [-0.58], "local_median_log": [7.0]}
    )
    legacy = _active_with_export(9.0, with_export=False)

    result = _score_active(legacy, features, np.array([2000.0]))

    assert result["local_features_source"] == "candidate_past_only_approximation"
    assert result["median_ape_pct"] == 0.0
    malformed = _active_with_export(9.0)
    malformed.artifact["localMarket"]["formatVersion"] = 2
    result = _score_active(malformed, features, np.array([2000.0]))
    assert result["local_features_source"] == "candidate_past_only_approximation"


@pytest.mark.parametrize("fitted_through", ["2025-01-01", "2025-06-30", None])
def test_an_active_export_that_reaches_the_test_period_is_rebuilt_without_it(fitted_through: str | None) -> None:
    # The stored export says 9.0 (-> 5 000 EUR/m2) because it holds the test sales themselves. The sales
    # known before the test period are at 2 000: that is what the active model must be scored on.
    features = pd.DataFrame({"latitude": [44.84], "longitude": [-0.58], "local_median_log": [9.0]})
    active = _active_with_export(9.0, fitted_through=fitted_through, training_rows=12)

    result = _score_active(active, features, np.array([5000.0]))

    assert result["local_features_source"] == "own_export_before_test"
    assert (result["sales_in_active_export"], result["sales_read_by_candidate"]) == (12, 12)
    assert result["median_ape_pct"] == 60.0  # 2 000 for 5 000, not the 0 % of the leaked export


@pytest.mark.parametrize("training_rows", [13, None])
def test_an_active_export_of_one_more_sale_or_of_unknown_size_is_kept(training_rows: int | None) -> None:
    features = pd.DataFrame({"latitude": [44.84], "longitude": [-0.58], "local_median_log": [7.0]})
    active = _active_with_export(9.0, fitted_through="2025-06-30", training_rows=training_rows)

    result = _score_active(active, features, np.array([5000.0]))

    assert result["local_features_source"] == "own_export_including_test"
    assert (result["sales_in_active_export"], result["sales_read_by_candidate"]) == (training_rows, 12)
    assert result["median_ape_pct"] == 0.0  # read from its own export: the active model has the advantage


def test_active_model_that_cannot_be_scored_is_reported_not_ignored() -> None:
    features = pd.DataFrame({"surface_m2": [40.0]})
    actual = np.array([3000.0])

    assert _score_active(None, features, actual) == {"status": "none"}
    legacy = ActiveModel("v0", {"format": "something-else"}, {})
    assert _score_active(legacy, features, actual)["status"] == "unevaluable"
    broken = ActiveModel(
        "v2",
        {"format": "lightgbm-json-v1", "featureNames": ["surface_m2"], "models": {"p50": {"tree_info": []}}},
        {},
    )
    assert _score_active(broken, features, actual)["status"] == "unevaluable"


def test_fetch_active_model_reads_the_active_lightgbm_row() -> None:
    executed: list[tuple[str, tuple]] = []

    class Cursor:
        def __enter__(self):
            return self

        def __exit__(self, *exc_info):
            return None

        def execute(self, statement, parameters):
            executed.append((" ".join(statement.split()), parameters))

        def fetchone(self):
            return ("lgbm-v1", {"format": "lightgbm-json-v1"}, {"test_mape_pct": 12.0}, 350_000)

    class Connection:
        def cursor(self):
            return Cursor()

    active = vt.fetch_active_model(Connection(), "house")

    assert active == ActiveModel("lgbm-v1", {"format": "lightgbm-json-v1"}, {"test_mape_pct": 12.0}, 350_000)
    statement, parameters = executed[0]
    assert "status = 'active'" in statement and "framework = 'lightgbm_quantile'" in statement
    assert parameters == (vt.MODEL_KEY, "house")


# --- reports -------------------------------------------------------------------


def test_training_report_and_registry_metrics_carry_the_comparison(tmp_path) -> None:
    metrics = vt.TrainingMetrics(500, 100, 100, 12.0, 9.0, 14.0, 80.0, 30.0, 0.8)
    report = _report(9.0, 12.0, _evaluated("v1", 11.0)) | {
        "split": {"test_rows": 100},
        "promotion": {"activation_requested": True, "activate": True, "reasons": []},
    }
    bundle = vt.ModelBundle(
        "apartment", "v9", vt.FEATURE_NAMES, {}, {}, metrics, 700, "2024-01-01", "2025-01-01", report=report
    )

    path = vt.write_training_report(bundle, tmp_path)

    assert path.name == "apartment-v9.report.json"
    assert json.loads(path.read_text())["candidate"]["median_ape_pct"] == 9.0
    registry = vt.published_training_metrics(bundle)
    assert registry["test_mape_pct"] == 12.0  # still the key the serving code reads
    assert registry["comparison"] == {
        "candidate_median_ape_pct": 9.0,
        "active_version": "v1",
        "active_median_ape_pct": 11.0,
        "naive_median_ape_pct": 12.0,
        "served_interval_coverage_pct": 80.0,
        "activated": True,
        "error_gap": report["error_gap"],
        "blend": report["blend"],
    }
    assert registry["provenance"] == report["provenance"]
    # Le lot publié par scripts/publish-valuation-models.mjs porte le même bloc que le registre.
    assert json.loads(vt.write_model_bundle(bundle, tmp_path).read_text())["metrics"] == registry
    summary = vt.format_step_summary([bundle])
    assert "| apartment | 9.0% | 11.0% (v1) | 12.0% | 80.0% | 12.0% vs 14.0% | 100 | yes | - |" in summary
    report["blend"] = {"status": "not_evaluated", "reason": "no cell"}
    assert "| 80.0% | not evaluated | 100 |" in vt.format_step_summary([bundle])


# --- end to end with the real stack -------------------------------------------


@pytest.fixture
def small_models(monkeypatch):
    """Keep LightGBM fast in tests; the training logic is unchanged."""
    pytest.importorskip("lightgbm")
    pytest.importorskip("mapie")
    original = vt.make_quantile_estimator

    def small(estimator_class, *, alpha):
        estimator = original(estimator_class, alpha=alpha)
        estimator.set_params(n_estimators=25, n_jobs=2, min_child_samples=10)
        return estimator

    monkeypatch.setattr(vt, "make_quantile_estimator", small)


def _training_frame(rows: int = 1500, seed: int = 11) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    centers = [(44.84, -0.58, 4200.0), (44.86, -0.55, 3200.0), (44.80, -0.62, 2600.0)]
    dates = pd.date_range("2022-01-01", periods=rows, freq="12h", tz="UTC")
    records = []
    for index in range(rows):
        latitude, longitude, base = centers[int(rng.integers(0, len(centers)))]
        surface = float(rng.integers(20, 140))
        price = base * (1 + 0.00005 * index) * (1 + (60 - surface) / 300) * math.exp(rng.normal(0, 0.1))
        records.append(
            {
                "sale_date": dates[index],
                "source_mutation_id": f"sale-{index:05d}",
                "total_price_eur": price * surface,
                "built_surface_m2": surface,
                "land_surface_m2": None,
                "property_type": "Appartement",
                "dvf_property_type_code": "121",
                "rooms_count": int(max(1, surface // 25)),
                "latitude": latitude + rng.normal(0, 0.006),
                "longitude": longitude + rng.normal(0, 0.006),
            }
        )
    return vt.prepare_training_frame(pd.DataFrame(records))


def test_published_model_is_refit_on_train_and_calibration_and_recalibrated_on_the_newest_window(small_models) -> None:
    pytest.importorskip("h3")
    bundle = vt.train_segment_model(_training_frame(), segment="apartment", version="t1")

    report = bundle.report
    split = report["split"]
    published = report["published_model"]
    assert published["refit_rows"] == split["train_rows"] + split["calibration_rows"]
    assert published["recalibration_rows"] == split["test_rows"]
    assert published["recalibration_window"] == split["test_period"]
    assert published["metrics_describe"].startswith("validation model")
    # Metrics are those of the held-out validation, computed on rows nobody fitted.
    assert bundle.metrics.train_rows == split["train_rows"]
    assert bundle.metrics.test_rows == split["test_rows"]
    assert bundle.artifact["calibration"]["lowerCorrection"] == bundle.calibration["lowerCorrection"]
    assert set(report["naive"]) == {"local_geometric_mean", "train_cell_median", "gate_median_ape_pct"}
    assert report["active"] == {"status": "none"}
    assert report["candidate"]["median_ape_pct"] < report["naive"]["gate_median_ape_pct"]
    coverage = report["coverage"]
    assert coverage["rows"] == split["test_rows"]
    assert coverage["nominal_pct"] == 80.0
    assert coverage["promotion_floor_pct"] == gate.MIN_PROMOTION_COVERAGE_PCT
    assert 0.0 <= coverage["served_interval_pct"] <= 100.0
    assert coverage["served_interval_pct"] + coverage["below_pct"] + coverage["above_pct"] == pytest.approx(
        100.0, abs=0.05
    )
    assert bundle.metrics.served_interval_coverage_pct == coverage["served_interval_pct"]
    # The served blend is scored on the test sales that have comparables, at every quality tier.
    blend = report["blend"]
    assert blend["status"] == "evaluated"
    assert blend["test_rows"] == split["test_rows"]
    assert 0 < blend["rows"] <= split["test_rows"]
    assert blend["model_test_mape_pct"] == bundle.metrics.test_mape_pct
    assert set(blend["served_blend"]) == {"forte", "correcte", "fragile"}
    for scores in (blend["model_only"], blend["comparables_only"], *blend["served_blend"].values()):
        assert scores["median_ape_pct"] <= scores["p75_ape_pct"]
        assert scores["interval_coverage_pct"] + scores["below_pct"] + scores["above_pct"] == pytest.approx(
            100.0, abs=0.05
        )
    json.dumps(vt.published_training_metrics(bundle))  # the blend block fits in the jsonb column


def test_artifact_carries_the_cell_statistics_needed_to_rebuild_the_features(small_models) -> None:
    h3 = pytest.importorskip("h3")
    frame = _training_frame()
    bundle = vt.train_segment_model(frame, segment="apartment", version="t1")

    local_market = bundle.artifact["localMarket"]
    assert bundle.artifact["featureNames"] == list(vt.FEATURE_NAMES)
    assert {"local_median_log", "local_spread_log", "local_sample_size_log"} <= set(vt.FEATURE_NAMES)
    assert local_market["resolutions"] == [9, 8, 7]
    assert local_market["fittedThrough"] == frame["sale_date"].max().date().isoformat()
    json.dumps(bundle.artifact)  # stays JSON serialisable for the jsonb column
    served = lookup_exported_local_market(local_market, 44.84, -0.58, h3_module=h3)
    assert 7.5 < served["local_median_log"] < 9.0 and served["local_spread_log"] >= lm.LOCAL_SPREAD_FLOOR


def test_dump_evaluation_matches_the_booster_it_was_dumped_from(small_models) -> None:
    pytest.importorskip("h3")
    from lightgbm import LGBMRegressor

    featured, _ = lm.add_past_local_market_features(_training_frame(), segment="apartment")
    features = vt.feature_frame(featured)
    estimator = vt.make_quantile_estimator(LGBMRegressor, alpha=0.5)
    estimator.fit(features, np.log(featured["target_price_per_m2"].to_numpy(dtype=float)))

    mine = predict_lightgbm_dump(estimator.booster_.dump_model(), features.to_numpy(dtype=float))

    np.testing.assert_allclose(mine, estimator.predict(features), rtol=1e-9, atol=1e-9)


def test_end_to_end_gate_with_a_weak_and_an_identical_active_model(small_models, tmp_path) -> None:
    pytest.importorskip("h3")
    frame = _training_frame(rows=2600)  # about 390 test sales: enough to be allowed to activate
    first = vt.train_segment_model(frame, segment="apartment", version="t1")
    assert first.report["split"]["test_rows"] >= gate.MIN_ACTIVATION_TEST_ROWS
    assert first.report["error_gap"]["vs_active"] is None
    assert first.report["error_gap"]["vs_naive"]["rows"] == first.report["split"]["test_rows"]

    weak = ActiveModel(
        "weak",
        {
            "format": "lightgbm-json-v1",
            "featureNames": list(vt.FEATURE_NAMES),
            "models": {"p50": {"tree_info": [{"tree_structure": _leaf(math.log(9000.0))}]}},
        },
        {"test_mape_pct": 70.0},
    )
    options = _ready_to_train_options(tmp_path, activate=True)
    against_weak = vt.train_frame_if_eligible(frame, segment="apartment", version="t2", options=options, active_model=weak)
    assert against_weak is not None
    assert against_weak.report["active"]["status"] == "evaluated"
    assert against_weak.report["active"]["median_ape_pct"] > against_weak.report["candidate"]["median_ape_pct"]
    assert against_weak.report["active"]["local_features_source"] == "candidate_past_only_approximation"
    assert against_weak.report["error_gap"]["vs_active"]["ci_high_pp"] < 0
    # The weak active model is beaten for sure; whether the candidate is also proven better than the
    # naive reference (paired bootstrap, ~390 sales, 25-tree test models) is up to the data.
    proven_vs_naive = against_weak.report["error_gap"]["vs_naive"]["ci_high_pp"] < 0
    blend_holds = not gate.served_blend_reasons(against_weak.report["blend"])
    assert vt.bundle_is_activated(against_weak) is (
        proven_vs_naive
        and blend_holds
        and against_weak.report["candidate"]["median_ape_pct"] < against_weak.report["naive"]["gate_median_ape_pct"]
    )
    if not proven_vs_naive:
        assert "naive local reference" in " ".join(against_weak.report["promotion"]["reasons"])

    identical = ActiveModel("same", first.artifact, first.metrics.__dict__, first.training_rows)
    against_same = vt.train_frame_if_eligible(
        frame, segment="apartment", version="t3", options=options, active_model=identical
    )
    assert against_same is not None
    report = against_same.report
    assert report["active"]["status"] == "evaluated"
    assert report["active"]["local_features_source"] == "own_export_before_test"
    assert report["active"]["sales_in_active_export"] == report["active"]["sales_read_by_candidate"] == len(frame)
    # Whatever the scores, the decision follows the rule: strictly better than both references, with
    # a paired bootstrap interval of each gap entirely below zero.
    gaps = report["error_gap"]
    expected = (
        report["candidate"]["median_ape_pct"]
        < min(report["naive"]["gate_median_ape_pct"], report["active"]["median_ape_pct"])
        and gaps["vs_naive"]["ci_high_pp"] < 0
        and gaps["vs_active"]["ci_high_pp"] < 0
        and not gate.served_blend_reasons(report["blend"])
    )
    assert vt.bundle_is_activated(against_same) is expected
    assert (tmp_path / "apartment-t3.report.json").exists()
    assert (tmp_path / "apartment-t3.json").exists()


# --- workflow ------------------------------------------------------------------

TRAINING_WORKFLOW = (
    Path(__file__).resolve().parents[3] / ".github" / "workflows" / "valuation-model-training.yml"
).read_text(encoding="utf-8")


def test_training_workflow_publishes_drafts_unless_activation_is_explicitly_requested() -> None:
    activate = TRAINING_WORKFLOW.split("      activate:\n", 1)[1].split("      confirm_target:", 1)[0]
    assert "default: false" in activate
    assert "default: true" not in activate
    confirm = TRAINING_WORKFLOW.split("      confirm_target:\n", 1)[1].split("\npermissions:", 1)[0]
    assert "required: false" in confirm
    # The confirmation is still enforced when someone does activate.
    assert 'REQUESTED_ACTIVATE" = "true" ] && [ "$REQUESTED_CONFIRM_TARGET" != "production"' in TRAINING_WORKFLOW
    assert 'args+=(--activate)' in TRAINING_WORKFLOW


def test_training_workflow_keeps_the_report_of_a_rejected_model() -> None:
    upload = TRAINING_WORKFLOW.split("- name: Upload auditable model bundle", 1)[1]
    assert "        id: train\n" in TRAINING_WORKFLOW
    assert "if: ${{ success() || steps.train.outcome == 'failure' }}" in upload
    assert "path: services/data-pipeline/data/processed/valuation_models/*.json" in upload

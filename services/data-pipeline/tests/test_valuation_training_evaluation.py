"""Rigour of the training evaluation: no price of the test period, one order, a traceable report."""

from __future__ import annotations

import hashlib
import json
import math
import re
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd
import pytest

from src import valuation_training as vt
from src.valuation_local_market import export_local_market
from src.valuation_training_provenance import sales_fingerprint

pytest.importorskip("lightgbm")
pytest.importorskip("mapie")
pytest.importorskip("h3")

CENTERS = [(44.84, -0.58, 4200.0), (44.86, -0.55, 3200.0), (44.80, -0.62, 2600.0)]


@pytest.fixture(autouse=True)
def small_models(monkeypatch):
    original = vt.make_quantile_estimator

    def small(estimator_class: Any, *, alpha: float) -> Any:
        return original(estimator_class, alpha=alpha).set_params(n_estimators=20, n_jobs=2, min_child_samples=10)

    monkeypatch.setattr(vt, "make_quantile_estimator", small)


def _raw_sales(rows: int = 900, *, per_day: int = 10) -> pd.DataFrame:
    """Sales as read from the DVF table: whole days shared by ``per_day`` sales."""
    rng = np.random.default_rng(7)
    first_day = pd.Timestamp("2024-01-01")
    records = []
    for index in range(rows):
        latitude, longitude, base = CENTERS[int(rng.integers(0, len(CENTERS)))]
        surface = float(rng.integers(20, 140))
        records.append(
            {
                "sale_date": (first_day + pd.Timedelta(index // per_day, unit="D")).date().isoformat(),
                "source_mutation_id": f"2024-{index:06d}",
                "total_price_eur": base * surface * math.exp(rng.normal(0, 0.15)),
                "built_surface_m2": surface,
                "land_surface_m2": None,
                "property_type": "Appartement",
                "dvf_property_type_code": "121",
                "rooms_count": int(max(1, surface // 25)),
                "latitude": latitude + rng.normal(0, 0.004),
                "longitude": longitude + rng.normal(0, 0.004),
            }
        )
    return pd.DataFrame(records)


def _train(raw: pd.DataFrame, **kwargs: Any) -> vt.ModelBundle:
    return vt.train_segment_model(vt.prepare_training_frame(raw), segment="apartment", version="t", **kwargs)


def _scored_inputs(monkeypatch, raw: pd.DataFrame, **kwargs: Any) -> tuple[pd.DataFrame, np.ndarray, vt.ModelBundle]:
    """The variables the models are scored on, and the naive cell reference, of a training on ``raw``."""
    captured: dict[str, Any] = {}
    build_report = vt.build_comparison_report
    cell_reference = vt.static_cell_median_reference

    def spy_report(**arguments: Any) -> dict[str, Any]:
        captured["features"] = arguments["test_features"]
        return build_report(**arguments)

    def spy_reference(*arguments: Any, **options: Any) -> np.ndarray:
        captured["reference"] = cell_reference(*arguments, **options)
        return captured["reference"]

    with monkeypatch.context() as patch:
        patch.setattr(vt, "build_comparison_report", spy_report)
        patch.setattr(vt, "static_cell_median_reference", spy_reference)
        bundle = _train(raw, **kwargs)
    return captured["features"], captured["reference"], bundle


def _with_test_prices_tripled(raw: pd.DataFrame, test_start: str) -> pd.DataFrame:
    changed = raw.copy()
    changed.loc[changed["sale_date"] >= test_start, "total_price_eur"] *= 3
    return changed


# --- no price of the test period in the scores -----------------------------------


def test_no_price_of_the_test_period_enters_the_variables_the_models_are_scored_on(monkeypatch) -> None:
    # 905 sales, 10 a day: the test period starts in the middle of a day, so sales of its first day also
    # sit in the calibration window. They must not enter the statistics either.
    raw = _raw_sales(905)
    features, reference, bundle = _scored_inputs(monkeypatch, raw)
    test_start = bundle.report["split"]["test_period"][0]
    days = raw["sale_date"].tolist()
    assert days[len(raw) - len(features) - 1] == test_start

    changed_features, changed_reference, _ = _scored_inputs(monkeypatch, _with_test_prices_tripled(raw, test_start))

    pd.testing.assert_frame_equal(changed_features, features)
    np.testing.assert_array_equal(changed_reference, reference)
    # The naive local reference and the comparables of the blend read these very variables.
    assert features["local_sample_size_log"].gt(0).any()


def test_the_scores_use_the_statistics_known_just_before_the_test_period(monkeypatch) -> None:
    raw = _raw_sales(905)
    features, _, bundle = _scored_inputs(monkeypatch, raw)
    test_start = bundle.report["split"]["test_period"][0]
    known = vt.prepare_training_frame(raw.loc[raw["sale_date"] < test_start])
    export = export_local_market(known, resolutions=(9, 8, 7))

    for row in features.iloc[[0, len(features) // 2, -1]].itertuples():
        served = vt.exported_local_market_features(
            export, pd.DataFrame({"latitude": [row.latitude], "longitude": [row.longitude]})
        ).iloc[0]
        assert row.local_median_log == served["local_median_log"]
        assert row.local_spread_log == served["local_spread_log"]
        assert row.local_sample_size_log == served["local_sample_size_log"]


def test_the_active_model_does_not_know_the_test_prices_through_its_own_export() -> None:
    raw = _raw_sales()
    test_start = _train(raw).report["split"]["test_period"][0]
    changed = _with_test_prices_tripled(raw, test_start)
    # An older training read the newest 600 of these sales: fewer than the 760 known before the test period.
    active = _active_reading_its_cells(vt.prepare_training_frame(changed).tail(600))

    scores = _train(changed, active_model=active).report["active"]

    assert scores["local_features_source"] == "own_export_before_test"
    assert (scores["own_export_rows"], scores["history_rows"]) == (600, 760)
    # Prices tripled overnight at the start of the test period: unforeseeable, about 67 % of error.
    assert scores["median_ape_pct"] > 60


def test_a_candidate_trained_on_fewer_sales_never_passes_a_better_active_model(tmp_path, monkeypatch) -> None:
    # 2 500 blocks whose price levels have nothing to do with their neighbours'. The active model knows 16 sales
    # of each. The candidate, trained with a reduced limit, knows 2: too few for a cell, so it only learns the
    # effect of the surface. That is enough to beat the naive reference, not the active model.
    small = vt.make_quantile_estimator
    monkeypatch.setattr(
        vt, "make_quantile_estimator", lambda cls, *, alpha: small(cls, alpha=alpha).set_params(n_estimators=150)
    )
    rng = np.random.default_rng(5)
    rows, limited_rows = 40_000, 6_000
    blocks = rng.integers(0, 2_500, rows)
    levels = rng.normal(8.3, 0.5, 2_500)
    surface = rng.uniform(20, 140, rows)
    sales = pd.DataFrame(
        {
            "sale_date": pd.Timestamp("2022-01-01", tz="UTC") + pd.to_timedelta(np.arange(rows) // 20, unit="D"),
            "source_mutation_id": [f"{index:06d}" for index in range(rows)],
            "surface_m2": surface,
            "land_surface_m2": np.nan,
            "rooms_count": 2.0,
            "latitude": 44.0 + 0.008 * (blocks // 50),
            "longitude": 1.0 + 0.011 * (blocks % 50),
            "target_price_per_m2": np.exp(levels[blocks] + (80 - surface) / 100 + rng.normal(0, 0.05, rows)),
        }
    )
    active = _active_reading_its_cells(sales)

    bundle = vt.train_frame_if_eligible(
        sales.tail(limited_rows),
        segment="apartment",
        version="t",
        options=vt.TrainingOptions(segments=("apartment",), output_dir=tmp_path, activate=True, force=True),
        active_model=active,
    )

    assert bundle is not None
    scores = bundle.report["active"]
    assert scores["median_ape_pct"] < bundle.report["candidate"]["median_ape_pct"]
    assert vt.bundle_is_activated(bundle) is False
    assert any("does not beat the active model" in reason for reason in bundle.report["promotion"]["reasons"])
    assert scores["local_features_source"] == "own_export_including_test"
    assert scores["own_export_rows"] == rows
    assert scores["history_rows"] < limited_rows


def _active_reading_its_cells(sales: pd.DataFrame) -> vt.ActiveModel:
    """The registry row of an active model trained on ``sales`` that returns the mean price of the cell."""
    artifact = {
        "format": "lightgbm-json-v1",
        "featureNames": ["local_median_log"],
        "models": {"p50": {"tree_info": [{"tree_structure": _staircase(7.0, 10.0, 256)}]}},
        "localMarket": export_local_market(sales, resolutions=(9, 8, 7)),
    }

    class Registry:
        def cursor(self) -> Registry:
            return self

        def __enter__(self) -> Registry:
            return self

        def __exit__(self, *exc_info: object) -> None:
            return None

        def execute(self, statement: str, parameters: tuple[str, str]) -> None:
            return None

        def fetchone(self) -> tuple[Any, ...]:
            return "v1", artifact, {}, len(sales)

    active = vt.fetch_active_model(Registry(), "apartment")
    assert active is not None
    return active


def _staircase(low: float, high: float, steps: int) -> dict[str, Any]:
    """A tree returning its only variable, rounded to a step."""
    middle = (low + high) / 2
    if steps == 1:
        return {"leaf_value": middle}
    return {
        "split_feature": 0,
        "threshold": middle,
        "decision_type": "<=",
        "left_child": _staircase(low, middle, steps // 2),
        "right_child": _staircase(middle, high, steps // 2),
    }


def test_the_published_model_still_learns_from_every_sale() -> None:
    raw = _raw_sales()
    bundle = _train(raw)
    every_sale = export_local_market(vt.prepare_training_frame(raw), resolutions=(9, 8, 7))

    assert bundle.artifact["localMarket"] == every_sale
    assert every_sale["fittedThrough"] == raw["sale_date"].max()


def test_a_test_period_without_any_earlier_sale_is_refused() -> None:
    with pytest.raises(ValueError, match="precedes the test period"):
        _train(_raw_sales(300, per_day=300))


# --- one order ---------------------------------------------------------------------


def _comparable(bundle: vt.ModelBundle) -> str:
    report = {key: value for key, value in bundle.report.items() if key != "generated_at"}
    return json.dumps([bundle.artifact, bundle.metrics.__dict__, report], sort_keys=True, default=str)


def test_the_same_sales_in_another_order_give_the_same_split_and_the_same_model() -> None:
    raw = _raw_sales(905)
    shuffled = raw.sample(frac=1, random_state=3)

    expected = vt.chronological_split(vt.prepare_training_frame(raw))
    for part, other in zip(expected, vt.chronological_split(vt.prepare_training_frame(shuffled)), strict=True):
        assert other["source_mutation_id"].tolist() == part["source_mutation_id"].tolist()
    assert _comparable(_train(shuffled)) == _comparable(_train(raw))


def test_a_local_file_in_another_order_keeps_the_same_sales(tmp_path) -> None:
    raw = _raw_sales(200)
    source = raw.rename(columns={column: name for name, column in vt.LOCAL_SOURCE_COLUMNS.items()})
    source["nature_mutation"] = "Vente"
    # Every fifth mutation sells a second flat: none of its rows may be kept, wherever they are read.
    source = pd.concat([source, source.iloc[::5]], ignore_index=True)

    kept = []
    for order in range(4):
        path = tmp_path / f"dvf-{order}.csv"
        source.sample(frac=1, random_state=order).to_csv(path, index=False)
        frame = vt.load_local_training_transactions(path, segments=("apartment",), limit=33, chunk_size=20)["apartment"]
        kept.append(frame["source_mutation_id"].tolist())

    single = [name for index, name in enumerate(raw["source_mutation_id"]) if index % 5]
    assert kept == [single[-33:]] * 4


def test_the_row_limit_of_the_database_query_is_decided_by_date_then_identifier(monkeypatch) -> None:
    queries: list[str] = []

    def read_sql_query(query: str, connection: object, params: tuple[object, ...]) -> pd.DataFrame:
        queries.append(" ".join(query.split()))
        return _raw_sales(20)

    monkeypatch.setattr(pd, "read_sql_query", read_sql_query)
    vt.fetch_training_transactions(object(), segment="apartment", limit=20)

    assert queries[0].endswith("order by sale_date desc, source_mutation_id desc limit %s")


# --- provenance ----------------------------------------------------------------------


def test_the_report_says_which_code_dependencies_and_sales_trained_the_model(tmp_path) -> None:
    raw = _raw_sales()
    bundle = _train(raw)
    lock = Path(vt.__file__).resolve().parents[1] / "requirements-valuation.lock"

    text = vt.write_training_report(bundle, tmp_path).read_text(encoding="utf-8")
    provenance = json.loads(text)["provenance"]

    assert re.fullmatch(r"[0-9a-f]{40}(-dirty)?", provenance["code_commit"])
    assert provenance["requirements_lock"] == {
        "file": "requirements-valuation.lock",
        "sha256": hashlib.sha256(lock.read_bytes()).hexdigest(),
    }
    assert provenance["input"]["source"] == "DVF"
    assert provenance["input"]["rows"] == len(raw)
    assert provenance["input"]["sale_period"] == [raw["sale_date"].min(), raw["sale_date"].max()]
    assert re.fullmatch(r"[0-9a-f]{64}", provenance["input"]["sha256"])
    assert not any(identifier in text for identifier in raw["source_mutation_id"])


def test_the_input_fingerprint_changes_with_a_single_price() -> None:
    raw = _raw_sales()
    corrected = raw.copy()
    corrected.loc[450, "total_price_eur"] += 1

    fingerprints = {_train(sales).report["provenance"]["input"]["sha256"] for sales in (raw, corrected)}

    assert len(fingerprints) == 2


def test_the_input_fingerprint_does_not_depend_on_the_storage_types() -> None:
    sales = vt.prepare_training_frame(_raw_sales(50))
    other = sales.assign(
        sale_date=sales["sale_date"].dt.tz_localize(None).astype("datetime64[s]"),
        rooms_count=sales["rooms_count"].astype("int64"),
        surface_m2=sales["surface_m2"].astype("Int64"),
        land_surface_m2=pd.Series([None] * len(sales), dtype="object"),
    )

    assert sales_fingerprint(other) == sales_fingerprint(sales)


def test_outside_a_git_checkout_the_training_stops_before_reading_any_sale(monkeypatch) -> None:
    def no_checkout() -> str:
        raise RuntimeError("not a git repository")

    def must_not_be_read(*_arguments: Any, **_options: Any) -> None:
        raise AssertionError("the sales were read")

    monkeypatch.setattr(vt, "code_commit", no_checkout)
    monkeypatch.setattr(vt, "load_local_training_transactions", must_not_be_read)
    monkeypatch.setattr(vt, "valuation_database_url", must_not_be_read)

    for input_path in (None, Path("dvf.csv")):
        with pytest.raises(RuntimeError, match="not a git repository"):
            vt.train_valuation_models(vt.TrainingOptions(segments=("apartment",), input_path=input_path))

"""Local market variables of the valuation model: H3 cell statistics of the past sale prices.

Split out of ``valuation_training``. The same selection rule (``resolve_local_market``) reads two sources:
the sales preceding each row, to fit a model, and a frozen export of the cells (``localMarket`` in the
artifact), to serve it or to score it on a later period. No database, no model.
"""

from __future__ import annotations

import logging
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np
import pandas as pd

LOGGER = logging.getLogger(__name__)

LOCAL_MARKET_FEATURES = ("local_median_log", "local_spread_log", "local_sample_size_log")
# Local market features: one definition shared by training (statistics of the
# sales that precede each row) and serving (statistics exported in the model
# artifact under "localMarket"). See resolve_local_market().
LOCAL_MARKET_FORMAT_VERSION = 1
LOCAL_MARKET_MIN_SAMPLE = 5
LOCAL_SPREAD_MULTIPLIER = 2.563  # width of a p10-p90 band, in standard deviations
LOCAL_SPREAD_FLOOR = 0.05
LOCAL_SAMPLE_SIZE_CAP = 100
LOCAL_GLOBAL_MIN_HISTORY = 30
MAX_EXPORTED_CELLS_PER_RESOLUTION = 100_000


@dataclass(frozen=True)
class CellLevel:
    """Statistics of the earlier sales sharing each row's H3 cell at one resolution."""

    resolution: int
    count: np.ndarray
    mean: np.ndarray
    std: np.ndarray


def local_market_resolutions(segment: str) -> tuple[int, ...]:
    return (8, 7, 6) if segment == "house" else (9, 8, 7)


def resolve_local_market(
    levels: Sequence[CellLevel],
    *,
    fallback_mean: np.ndarray | float,
    fallback_spread: np.ndarray | float,
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Pick each row's local market statistics: the finest cell with enough sales.

    This is the single definition of ``local_median_log``, ``local_spread_log``
    and the sample size, whatever the source of the cell statistics: the
    training pipeline feeds it the statistics of the sales preceding each row,
    and serving feeds it the statistics exported in the artifact
    (``lookup_exported_local_market``). A cell qualifies with at least
    ``LOCAL_MARKET_MIN_SAMPLE`` sales; the spread is the standard deviation of
    the log price per m2 scaled to a p10-p90 band.
    """
    size = len(levels[0].count)
    mean = np.full(size, np.nan)
    spread = np.full(size, np.nan)
    count = np.zeros(size, dtype=float)
    for level in levels:
        eligible = (
            np.isnan(mean)
            & (level.count >= LOCAL_MARKET_MIN_SAMPLE)
            & np.isfinite(level.mean)
            & np.isfinite(level.std)
        )
        mean[eligible] = level.mean[eligible]
        spread[eligible] = np.maximum(LOCAL_SPREAD_FLOOR, level.std[eligible] * LOCAL_SPREAD_MULTIPLIER)
        count[eligible] = level.count[eligible]
    missing = ~np.isfinite(mean)
    mean[missing] = np.broadcast_to(np.asarray(fallback_mean, dtype=float), size)[missing]
    spread[missing] = np.broadcast_to(np.asarray(fallback_spread, dtype=float), size)[missing]
    count[missing] = 0
    return mean, spread, np.log1p(np.minimum(count, LOCAL_SAMPLE_SIZE_CAP))


def past_cell_levels(
    ordered: pd.DataFrame,
    *,
    resolutions: Sequence[int],
    h3_module: Any,
) -> tuple[list[CellLevel], np.ndarray, np.ndarray]:
    """Per-row statistics computed from the sales strictly before that row.

    ``ordered`` must be sorted (``valuation_training.order_sales``). A row never sees its own price,
    nor any later sale, so training features carry the same information a
    valuation made on that date would have (no leave-one-out leakage, in the
    mean or in the spread). Sales sharing a date are taken in that order.
    Returns the cell levels and the past-only global fallback (mean, spread).
    """
    target_log = np.log(ordered["target_price_per_m2"].to_numpy(dtype=float))
    shift = float(np.mean(target_log))
    centered = target_log - shift
    levels: list[CellLevel] = []
    for resolution in resolutions:
        cells = pd.Series(market_cells(ordered, resolution=resolution, h3_module=h3_module), dtype="object")
        valid = cells.notna().to_numpy()
        grouped = pd.DataFrame(
            {"cell": cells.fillna("").to_numpy(), "x": centered, "x2": centered * centered}
        ).groupby("cell", sort=False)
        count = np.where(valid, grouped.cumcount().to_numpy(dtype=float), 0.0)
        prior_sum = grouped["x"].cumsum().to_numpy() - centered
        prior_squares = grouped["x2"].cumsum().to_numpy() - centered * centered
        mean, std = _moments(count, prior_sum, prior_squares, shift)
        levels.append(CellLevel(resolution, count, mean, std))

    position = np.arange(len(ordered), dtype=float)
    mean, std = _moments(
        position,
        np.cumsum(centered) - centered,
        np.cumsum(centered * centered) - centered * centered,
        shift,
    )
    enough = position >= LOCAL_GLOBAL_MIN_HISTORY
    fallback_mean = np.where(enough, mean, np.nan)
    fallback_spread = np.where(enough, np.maximum(LOCAL_SPREAD_FLOOR, std * LOCAL_SPREAD_MULTIPLIER), np.nan)
    return levels, fallback_mean, fallback_spread


def _moments(
    count: np.ndarray, total: np.ndarray, squares: np.ndarray, shift: float
) -> tuple[np.ndarray, np.ndarray]:
    """Mean and sample standard deviation from (count, sum, sum of squares) of centered values."""
    with np.errstate(divide="ignore", invalid="ignore"):
        mean = np.where(count >= 1, total / count + shift, np.nan)
        variance = (squares - total * total / count) / (count - 1)
    std = np.where(count >= 2, np.sqrt(np.maximum(variance, 0.0)), np.nan)
    return mean, std


def add_past_local_market_features(
    ordered: pd.DataFrame,
    *,
    segment: str,
    h3_module: Any = None,
) -> tuple[pd.DataFrame, dict[str, Any]]:
    """Attach past-only local market features and build the artifact's ``localMarket`` export."""
    if h3_module is None:
        import h3 as h3_module

    resolutions = local_market_resolutions(segment)
    levels, fallback_mean, fallback_spread = past_cell_levels(
        ordered, resolutions=resolutions, h3_module=h3_module
    )
    mean, spread, sample_size_log = resolve_local_market(
        levels, fallback_mean=fallback_mean, fallback_spread=fallback_spread
    )
    enriched = ordered.copy()
    enriched["local_median_log"] = mean
    enriched["local_spread_log"] = spread
    enriched["local_sample_size_log"] = sample_size_log
    return enriched, export_local_market(ordered, resolutions=resolutions, h3_module=h3_module)


def export_local_market(
    ordered: pd.DataFrame,
    *,
    resolutions: Sequence[int],
    h3_module: Any = None,
) -> dict[str, Any]:
    """Cell statistics over every sale of ``ordered``: what serving needs to rebuild the local features.

    Only cells with enough sales are exported, since no other cell is ever
    selected by ``resolve_local_market``.
    """
    if h3_module is None:
        import h3 as h3_module

    target_log = np.log(ordered["target_price_per_m2"].to_numpy(dtype=float))
    cells_by_resolution: dict[str, dict[str, list[float]]] = {}
    truncated = False
    for resolution in resolutions:
        cells = pd.Series(market_cells(ordered, resolution=resolution, h3_module=h3_module), dtype="object")
        grouped = (
            pd.DataFrame({"cell": cells.to_numpy(), "x": target_log})
            .dropna(subset=["cell"])
            .groupby("cell")["x"]
            .agg(["count", "mean", "std"])
        )
        grouped = grouped.loc[(grouped["count"] >= LOCAL_MARKET_MIN_SAMPLE) & grouped["std"].notna()]
        if len(grouped) > MAX_EXPORTED_CELLS_PER_RESOLUTION:
            LOGGER.warning(
                "Exporting only the %s best-populated of %s cells at resolution %s.",
                MAX_EXPORTED_CELLS_PER_RESOLUTION,
                len(grouped),
                resolution,
            )
            grouped = grouped.sort_values("count", ascending=False).head(MAX_EXPORTED_CELLS_PER_RESOLUTION)
            truncated = True
        cells_by_resolution[str(resolution)] = {
            str(cell): [int(row["count"]), round(float(row["mean"]), 4), round(float(row["std"]), 4)]
            for cell, row in grouped.iterrows()
        }
    overall_mean = float(np.mean(target_log))
    overall_spread = max(LOCAL_SPREAD_FLOOR, float(np.std(target_log, ddof=1)) * LOCAL_SPREAD_MULTIPLIER)
    return {
        "formatVersion": LOCAL_MARKET_FORMAT_VERSION,
        "algorithm": {
            "description": (
                "For a point, compute its H3 cell at each resolution (finest first) and use the first "
                "cell with count >= minSample: local_median_log = mean, local_spread_log = "
                "max(spreadFloor, std * spreadMultiplier), local_sample_size_log = log1p(min(count, "
                "sampleSizeCap)). With no qualifying cell use fallback.mean / fallback.spread and a "
                "sample size of 0. Cell values are mean and sample standard deviation of "
                "log(price per m2)."
            ),
            "minSample": LOCAL_MARKET_MIN_SAMPLE,
            "spreadMultiplier": LOCAL_SPREAD_MULTIPLIER,
            "spreadFloor": LOCAL_SPREAD_FLOOR,
            "sampleSizeCap": LOCAL_SAMPLE_SIZE_CAP,
        },
        "resolutions": list(resolutions),
        "fittedThrough": pd.Timestamp(ordered["sale_date"].max()).date().isoformat(),
        "truncated": truncated,
        "fallback": {"mean": round(overall_mean, 4), "spread": round(overall_spread, 4)},
        "cells": cells_by_resolution,
        "cellFormat": ["count", "mean", "std"],
    }


def exported_local_market_features(
    local_market: dict[str, Any], points: pd.DataFrame, *, h3_module: Any = None
) -> pd.DataFrame:
    """The three local-market variables of each point, read from an export like serving reads them."""
    if h3_module is None:
        import h3 as h3_module

    levels: list[CellLevel] = []
    for resolution in local_market["resolutions"]:
        exported = local_market["cells"].get(str(resolution)) or {}
        statistics = np.array(
            [
                exported.get(cell) or (0, np.nan, np.nan)
                for cell in market_cells(points, resolution=int(resolution), h3_module=h3_module)
            ],
            dtype=float,
        ).reshape(-1, 3)
        levels.append(CellLevel(int(resolution), statistics[:, 0], statistics[:, 1], statistics[:, 2]))
    resolved = resolve_local_market(
        levels,
        fallback_mean=float(local_market["fallback"]["mean"]),
        fallback_spread=float(local_market["fallback"]["spread"]),
    )
    return pd.DataFrame(dict(zip(LOCAL_MARKET_FEATURES, resolved, strict=True)), index=points.index)


def lookup_exported_local_market(
    local_market: dict[str, Any],
    latitude: float,
    longitude: float,
    *,
    h3_module: Any,
) -> dict[str, float]:
    """Reference implementation of the serving-side computation (the TypeScript port mirrors it)."""
    point = pd.DataFrame({"latitude": [latitude], "longitude": [longitude]})
    features = exported_local_market_features(local_market, point, h3_module=h3_module)
    return {name: float(features[name].iloc[0]) for name in LOCAL_MARKET_FEATURES}


def market_cells(frame: pd.DataFrame, *, resolution: int, h3_module: Any) -> list[str | None]:
    cells: list[str | None] = []
    for latitude, longitude in zip(frame["latitude"], frame["longitude"], strict=True):
        try:
            cells.append(h3_module.latlng_to_cell(float(latitude), float(longitude), resolution))
        except (TypeError, ValueError):
            cells.append(None)
    return cells

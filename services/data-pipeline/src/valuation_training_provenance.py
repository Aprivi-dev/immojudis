"""Where a trained valuation model comes from: code, locked dependencies, input sales.

Written in the training report (``report["provenance"]``) to tell whether two trainings are comparable.
Aggregates and digests only: no sale identifier, address or price of a sale.
"""

from __future__ import annotations

import hashlib
import subprocess
from pathlib import Path
from typing import Any

import pandas as pd

PIPELINE_ROOT = Path(__file__).resolve().parents[1]
REQUIREMENTS_LOCK = PIPELINE_ROOT / "requirements-valuation.lock"
# The values the features and the target are computed from.
FINGERPRINT_COLUMNS = (
    "sale_date",
    "surface_m2",
    "land_surface_m2",
    "rooms_count",
    "latitude",
    "longitude",
    "target_price_per_m2",
)


def training_provenance(ordered: pd.DataFrame) -> dict[str, Any]:
    """Provenance of a training on ``ordered``, the sales in training order."""
    return {
        "code_commit": code_commit(),
        "requirements_lock": {
            "file": REQUIREMENTS_LOCK.name,
            "sha256": hashlib.sha256(REQUIREMENTS_LOCK.read_bytes()).hexdigest(),
        },
        "input": {
            "source": "DVF",
            "rows": len(ordered),
            "sale_period": [
                ordered["sale_date"].min().date().isoformat(),
                ordered["sale_date"].max().date().isoformat(),
            ],
            "sha256": sales_fingerprint(ordered),
        },
    }


def code_commit() -> str:
    """Full hash of the checked-out commit, with ``-dirty`` when a tracked file was modified.

    Fails outside a Git checkout: a model whose code is unknown must not be trained.
    """
    described = subprocess.run(
        ["git", "--no-optional-locks", "describe", "--always", "--dirty", "--abbrev=40", "--exclude=*"],
        cwd=PIPELINE_ROOT,
        check=True,
        capture_output=True,
        text=True,
    )
    return described.stdout.strip()


def sales_fingerprint(ordered: pd.DataFrame) -> str:
    """SHA-256 of the sales, in order: one changed, added, removed or moved sale changes it."""
    row_hashes = pd.util.hash_pandas_object(ordered[list(FINGERPRINT_COLUMNS)], index=False)
    return hashlib.sha256(row_hashes.to_numpy(dtype="<u8").tobytes()).hexdigest()

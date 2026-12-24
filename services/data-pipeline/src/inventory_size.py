"""Un inventaire vide, ou qui a soudain perdu la moitié de ses annonces, ne prouve pas qu'elles ont disparu du site.

Les tailles des derniers inventaires complets sont reportées de passage en passage dans la couverture de la source, et la
plus grande sert de référence : une liste qui rétrécit par paliers ne passe pas inaperçue. Au bout de
``REFERENCE_MAX_AGE``, une taille durablement réduite devient la nouvelle norme : la source ne reste pas bloquée. Le
plafond de retrait en base (``withdraw_missing_source_sales``) s'applique toujours.
"""

from __future__ import annotations

from collections.abc import Mapping
from datetime import datetime, timedelta
from typing import Any

from src.timestamps import aware_timestamp

REFERENCE_KEY = "inventory_references"
REFUSAL_KEY = "inventory_refusal"
REFERENCE_MAX_AGE = timedelta(days=7)
# Sous cette taille, perdre la moitié des annonces est la vie ordinaire d'une petite source.
REFERENCE_MIN_SIZE = 10


def refusal(coverage: Mapping[str, Any], previous: Mapping[str, Any], *, now: datetime) -> str | None:
    """Pourquoi cet inventaire ne peut pas compter comme complet ; ``None`` s'il le peut ou si sa taille est inconnue."""
    size = coverage.get("listings_emitted")
    if not isinstance(size, int):
        return None
    if size == 0:
        return "inventory_empty"
    reference = max((known["size"] for known in _recent(previous, now)), default=0)
    return "inventory_too_short" if reference >= REFERENCE_MIN_SIZE and size * 2 < reference else None


def reference_after(
    coverage: Mapping[str, Any], previous: Mapping[str, Any], *, complete: bool, now: datetime
) -> list[dict[str, Any]]:
    """Les tailles à garder, une par jour (la plus grande) : celles d'avant, et ce passage si sa liste a été lue en entier."""
    by_day = {known["at"][:10]: known for known in _recent(previous, now)}
    size = coverage.get("listings_emitted")
    if complete and isinstance(size, int):
        today = now.isoformat()
        known = by_day.get(today[:10])
        if known is None or known["size"] <= size:
            by_day[today[:10]] = {"size": size, "at": today}
    return [by_day[day] for day in sorted(by_day)]


def _recent(coverage: Mapping[str, Any], now: datetime) -> list[dict[str, Any]]:
    known = coverage.get(REFERENCE_KEY)
    return [
        {"size": item["size"], "at": read_at.isoformat()}
        for item in (known if isinstance(known, list) else [])
        if isinstance(item, Mapping) and isinstance(item.get("size"), int)
        and (read_at := aware_timestamp(item.get("at"))) is not None and now - read_at <= REFERENCE_MAX_AGE
    ]

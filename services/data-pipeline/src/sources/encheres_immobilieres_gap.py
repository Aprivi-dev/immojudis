"""Enchères Immobilières annonce parfois une vente de plus que sa liste n'en montre : reconnaître ce seul cas.

La liste est alors lue jusqu'au bout et le passage est réussi. L'inventaire n'est pas dit complet pour autant : l'annonce
jamais montrée peut être une vente que nous avons déjà. L'écart dure de passage en passage : la règle des deux inventaires
complets (``src.source_absence``) la retirerait à tort. Aucune absence n'est donc comptée tant que l'écart est là.

Une vente vraiment disparue reste alors affichée jusqu'à sa date : au-delà de ``MAX_GAP_AGE``, l'écart n'est plus toléré.
"""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass, field
from datetime import datetime, timedelta
from typing import Any

from src.timestamps import aware_timestamp

STOP_REASON = "one_listing_never_shown"
GAP_SINCE_KEY = "listing_gap_since"
GAP_REFUSAL = "listing_gap_too_long"
MAX_GAP_AGE = timedelta(days=14)
_SKIPPED_SAMPLE = 20


def gap_since(coverage: Mapping[str, Any], previous: Mapping[str, Any], *, now: datetime) -> str | None:
    """Début de l'écart, repris de passage en passage (même en échec) jusqu'à ce que le total corresponde."""
    seen = coverage.get("unique_listings_seen")
    if seen is not None and seen == coverage.get("advertised_total"):
        return None
    if known := aware_timestamp(previous.get(GAP_SINCE_KEY)):
        return known.isoformat()
    return now.isoformat() if coverage.get("stop_reason") == STOP_REASON else None


def gap_refusal(coverage: Mapping[str, Any], *, now: datetime) -> str | None:
    """Pourquoi cet écart n'est plus toléré ; ``None`` s'il l'est encore, ou si le passage n'en a pas."""
    since = aware_timestamp(coverage.get(GAP_SINCE_KEY))
    if coverage.get("stop_reason") != STOP_REASON or since is None:
        return None
    return GAP_REFUSAL if now - since > MAX_GAP_AGE else None


@dataclass(frozen=True)
class ListPage:
    index: int
    listings: frozenset[str]
    advertised_total: int | None
    advertised_last_pages: tuple[int, ...] = ()
    #: Annonces portées par la page que nous n'avons pas su lire : numéro et raison.
    skipped: Mapping[str, str] = field(default_factory=dict)

    def summary(self) -> dict[str, Any]:
        """Ce que la couverture enregistre : assez pour voir quelle condition a manqué."""
        return {
            "page": self.index,
            "listings": len(self.listings),
            "listings_on_page": len(self.listings | self.skipped.keys()),
            "skipped_listings": dict(list(self.skipped.items())[:_SKIPPED_SAMPLE]),
            "advertised_total": self.advertised_total,
            "advertised_last_pages": list(self.advertised_last_pages),
        }


def only_one_listing_never_shown(pages: list[ListPage]) -> bool:
    """Toutes les pages annoncées ont été lues, la suivante est vide, et il manque exactement une annonce au total."""
    if len(pages) < 2 or [page.index for page in pages] != list(range(1, len(pages) + 1)):
        return False  # une page en erreur manque à la suite
    *shown, end = pages
    # Le total figure aussi sur la page vide : une page de blocage ou de connexion n'en porte pas.
    totals = {page.advertised_total for page in pages}
    total = totals.pop()
    if totals or total is None or end.listings:
        return False
    sizes = [len(page.listings) for page in shown]
    page_size = max(sizes)
    if page_size == 0 or any(size != page_size for size in sizes[:-1]):
        return False
    last_announced = max(math.ceil(total / page_size), *(last for page in pages for last in page.advertised_last_pages), 0)
    if end.index <= last_announced:
        return False
    # Une annonce montrée deux fois : la liste a bougé pendant la lecture, une autre a pu passer entre deux pages.
    seen = frozenset().union(*(page.listings for page in shown))
    if any(page.skipped.keys() - seen for page in pages):
        return False  # le site la montre : c'est nous qui ne savons pas la lire
    return len(seen) == sum(sizes) == total - 1

"""Listes fermées de la publication automatique des informations reçues (décision du propriétaire du 29/11/2026).

Seul endroit du worker qui les définit : champs éligibles, occupations que le registre tient, types de pièce
publiables (cahier des conditions de vente, conditions de vente ; tout autre type, nul compris, est refusé), types de
bien connus et bornes de la mise à prix (euros, incluses). Mêmes listes que ``AUTO_PUBLICATION_CLOSED_LISTS``
(``src/lib/information-agent/auto-publication-policy.ts``) et
``app_private.information_agent_auto_publication_closed_lists()`` (migration 20270105002900) : test de concordance,
qui lit les trois textes.
"""

from __future__ import annotations

from dataclasses import dataclass


@dataclass(frozen=True)
class ClosedLists:
    fields: tuple[str, ...]
    occupancy_values: tuple[str, ...]
    document_kinds: tuple[str, ...]
    property_types: tuple[str, ...]
    starting_price_eur: tuple[int, int]


AUTO_PUBLICATION_CLOSED_LISTS = ClosedLists(
    fields=(
        "surface_m2",
        "land_surface_m2",
        "rooms_count",
        "starting_price_eur",
        "occupancy_status",
        "visit_information",
    ),
    occupancy_values=("vacant", "occupied", "rented"),
    document_kinds=("cahier_conditions_vente", "conditions_vente"),
    property_types=("house", "apartment", "building", "commercial", "mixed", "land", "parking", "other"),
    starting_price_eur=(1, 100_000_000),
)

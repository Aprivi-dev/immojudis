"""Vente à créneau dont la fiche n'a pas été relue : la date et le créneau que cette page donnait restent.

Une vignette peut taire la date, ou n'en donner qu'une partie (le jour seul, une seule borne). Ce qu'elle ne dit pas se
reprend de la dernière lecture de la même page, jamais d'une autre : l'ouverture et la clôture vont ensemble.
"""

from __future__ import annotations

from copy import deepcopy
from datetime import datetime

from src.models import AuctionSale
from src.sale_schedule import INTERRUPTED, Statement, civil_day, has_known_time, with_date_of
from src.sources.common import card_interrupted_status
from src.timestamps import aware_timestamp

_BOUNDS = ("opens_at", "closes_at")


def completed_card(card: AuctionSale, page: AuctionSale, stored: AuctionSale, *, shared: bool) -> AuctionSale:
    """``card``, avec la date et le créneau de ``page`` (sa dernière lecture) si elle ne les contredit pas.

    ``stored`` : la vente enregistrée. Une date qu'une vignette contraire en a déjà retirée ne revient pas.
    """
    from src.sale_finalization import derive_sale_facts  # importe ``source_readings``, qui importe ce module

    if stored.sale_date is None or not _bounds(stored) or not _is_silent(card, page, stored):
        return card
    if page.status in INTERRUPTED or card_interrupted_status(card.raw_payload):
        return card
    if shared and card.status == stored.status != page.status:
        return card  # statut peut-être repris de la vente, donc d'une autre page
    if card.starting_price_eur not in (None, page.starting_price_eur):
        return card
    dated = with_date_of(Statement.of(card), Statement.of(page))
    # Une vignette sans statut ne dit rien de celui de la page.
    status = page.status if card.status == "unknown" else card.status
    payload = deepcopy(dict(dated.payload))
    # Les citations suivent l'ordre des clés : celui de la vignette, que la base ne garde pas.
    given, schedule = card.raw_payload.get("source_sale_schedule") or {}, payload["source_sale_schedule"]
    payload["source_sale_schedule"] = {name: schedule[name] for name in [*given, *schedule] if name in schedule}
    completed = card.model_copy(deep=True, update={"status": status, "sale_date": dated.sale_date, "raw_payload": payload})
    # Les faits de la vignette ont été déduits d'un créneau incomplet : la vague finale réécrirait la vente à chaque passage.
    derive_sale_facts(completed)
    return completed


def _is_silent(card: AuctionSale, page: AuctionSale, stored: AuctionSale) -> bool:
    """La vignette ne dit rien d'autre que la page : aucune date, une borne identique ou le même jour."""
    known, given = _bounds(page), _bounds(card)
    if card.sale_date is None and card.raw_payload.get("source_sale_schedule") == stored.raw_payload.get("source_sale_schedule"):
        given = {}  # créneau repris de la vente enregistrée (``known_enrichment``), pas de la vignette
    if not known or len(given) == len(_BOUNDS):
        return False
    if card.sale_date is None and not given:
        return True
    if given and (given.items() <= known.items()):
        return True
    # La signature des vignettes ne compare que le jour : sans borne, ou avec un jour sans heure, c'est la même date.
    return civil_day(card.sale_date) == civil_day(page.sale_date) and not (given and has_known_time(card.sale_date))


def _bounds(sale: AuctionSale) -> dict[str, datetime | None]:
    """Les bornes données par le créneau de la vente, en instants."""
    schedule = sale.raw_payload.get("source_sale_schedule")
    if not isinstance(schedule, dict):
        return {}
    return {name: aware_timestamp(schedule[name]) for name in _BOUNDS if schedule.get(name)}

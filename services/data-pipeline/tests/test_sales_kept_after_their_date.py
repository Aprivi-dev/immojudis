"""Ventes à garder après leur date : reportée sans nouvelle date, en ligne sans fin connue, prolongée."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
import time_machine
from merged_sale_rounds import TODAY, Catalogue, hearing, page

from src.admission import UNKNOWN_END_MARGIN, is_catalogue_expired, retention_deadline
from src.models import AuctionSale
from src.sale_schedule import Statement, with_reread_facts
from src.sources import licitor
from src.sources.encheres_publiques import _sale_date_role, _source_sale_schedule
from src.timestamps import NEW_HEARING, OPENING, SALE_DATE_ROLE

VENCH, ONLINE = "https://www.vench.fr/vente-1.html", "https://www.encheres-publiques.com/encheres/lot-1"
OPENS, CLOSES = 1789556400, 1789642800
OPENED = datetime.fromtimestamp(OPENS, UTC)


# --- ce que la source dit de sa date ---------------------------------------------------------------------


@pytest.mark.parametrize(("lot", "event", "role"), [
    ({"type": "En ligne", "ouverture_date": OPENS}, {}, OPENING),
    ({"ouverture_date": OPENS}, {}, OPENING),
    ({"type": "En ligne"}, {"ouverture_date": OPENS}, OPENING),
    ({"type": "En ligne", "ouverture_date": CLOSES, "fermeture_date": OPENS}, {}, OPENING),
    ({"type": "En ligne", "ouverture_date": OPENS, "fermeture_date": CLOSES}, {}, None),
    ({"type": "En salle", "ouverture_date": OPENS}, {}, None),
    ({"ouverture_date": OPENS}, {"titre": "Vente au Tribunal judiciaire de Bordeaux le 9 Juin 2026"}, None),
    ({"type": "En ligne", "fermeture_date": OPENS}, {}, None),
    ({"type": "En ligne"}, {}, None),
])
def test_an_online_lot_says_when_its_date_is_only_an_opening(lot: dict, event: dict, role: str | None) -> None:
    opens = lot.get("ouverture_date") or lot.get("fermeture_date") or event.get("ouverture_date")

    assert _sale_date_role(lot, {}, event, opens, _source_sale_schedule(lot, event)) == role


@pytest.mark.parametrize(("lines", "role"), [
    (["Vente reportée"], None),
    (["Vente reportée du 10 septembre 2026"], None),
    (["Vente reportée du 10 septembre au 15 octobre 2026 à 14h"], NEW_HEARING),
    (["Vente reportée au 15 octobre 2026 à 14h", "Vente reportée"], None),
])
def test_a_postponement_says_whether_the_new_hearing_is_known(lines: list[str], role: str | None) -> None:
    assert licitor._sale_date_role(["Jeudi 10 septembre 2026 à 14h", *lines]) == role


# --- échéance --------------------------------------------------------------------------------------------


def _online_sale(raw: dict, status: str = "upcoming") -> AuctionSale:
    return AuctionSale(source_name="encheres_publiques", source_url=ONLINE, sale_date=OPENED, status=status, raw_payload=raw)


def test_a_known_opening_keeps_the_sale_for_the_margin_but_not_in_the_catalogue() -> None:
    opened, dated = _online_sale({SALE_DATE_ROLE: OPENING}), _online_sale({})

    assert retention_deadline(opened) == retention_deadline(dated) + UNKNOWN_END_MARGIN
    assert is_catalogue_expired(opened, OPENED) and is_catalogue_expired(dated, OPENED)


def test_a_readable_window_or_an_ended_sale_follows_the_ordinary_rule() -> None:
    window = {"opens_at": OPENED.isoformat(), "closes_at": (OPENED + timedelta(days=2)).isoformat()}
    with_window = _online_sale({SALE_DATE_ROLE: OPENING, "source_sale_schedule": window})

    assert retention_deadline(with_window) == OPENED + timedelta(days=3)
    assert retention_deadline(_online_sale({SALE_DATE_ROLE: OPENING}, "past")) == OPENED + timedelta(days=1)


# --- relectures ------------------------------------------------------------------------------------------


def _in(days: float) -> str:
    return (TODAY + timedelta(days=days)).replace(hour=8, minute=0).isoformat()


def _online(closes_in: float | None, **facts: object) -> dict:
    schedule = {"opens_at": _in(8), "closes_at": _in(closes_in)} if closes_in else None
    role = {} if schedule else {SALE_DATE_ROLE: OPENING}
    return page(ONLINE, **{
        "source_name": "encheres_publiques", "status": "à venir", "sale_date": _in(8), "source_sale_schedule": schedule,
        **role, **facts,
    })


def _same_day_without_time() -> dict:
    return page(VENCH, source_name="vench", sale_date=hearing(8).split(" à ")[0])


@pytest.mark.parametrize("first_pages", [
    [_same_day_without_time(), _online(12)],
    [_online(12), _same_day_without_time()],
    [_online(12)],
], ids=["secondary", "main", "alone"])
def test_a_prolonged_online_sale_takes_the_window_read_again(first_pages: list[dict]) -> None:
    catalogue = Catalogue()
    for raw in first_pages:
        catalogue.read(raw)
    sale = catalogue.read(_online(20))

    assert sale.raw_payload["source_sale_schedule"]["closes_at"] == _in(20)
    assert retention_deadline(sale) >= datetime.fromisoformat(_in(21))


@pytest.mark.parametrize("reread", [_online(10), _online(None)], ids=["shorter", "unreadable"])
def test_a_window_read_again_never_closes_the_sale_earlier(reread: dict) -> None:
    catalogue = Catalogue()
    for raw in (_same_day_without_time(), _online(12), reread):
        sale = catalogue.read(raw)

    assert sale.raw_payload["source_sale_schedule"]["closes_at"] == _in(12)


def test_only_the_source_that_gave_the_window_replaces_it() -> None:
    def said(closes_in: float | None) -> Statement:
        return Statement("upcoming", OPENED, _online(closes_in))

    kept = said(12)

    assert with_reread_facts(kept, said(20), said(12)).payload["source_sale_schedule"]["closes_at"] == _in(20)
    for spoken in (None, said(None), said(15)):
        assert with_reread_facts(kept, said(20), spoken) == kept
        assert with_reread_facts(kept, said(20), spoken).payload == kept.payload


def test_a_sale_stored_before_the_fact_existed_learns_it_from_the_next_reading() -> None:
    catalogue = Catalogue()
    catalogue.read(_online(None, **{SALE_DATE_ROLE: None}))
    sale = catalogue.read(_online(None))

    assert sale.raw_payload[SALE_DATE_ROLE] == OPENING
    # Puis la fin devient lisible : elle remplace la marge, même après l'ouverture.
    with time_machine.travel(TODAY + timedelta(days=9), tick=False):
        sale = catalogue.read(_online(12))
    assert retention_deadline(sale) == datetime.fromisoformat(_in(13))

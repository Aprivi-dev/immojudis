"""Vente à créneau dont la fiche n'est pas relue : seule la date que la même page donnait peut rester."""

from __future__ import annotations

import json
from copy import deepcopy
from datetime import UTC, datetime, timedelta

import pytest
from merged_sale_rounds import ALPHA, BETA, Published, page

from src import main
from src.admission import retention_deadline
from src.models import AuctionSale
from src.sale_finalization import derive_sale_facts
from src.sources import notaires

DAY = (datetime.now(UTC) + timedelta(days=60)).date()
# Des heures de milieu de journée : le jour est le même à Paris et en UTC.
OPENS = f"{DAY - timedelta(days=1)}T09:00:00+00:00"
CLOSES = f"{DAY}T14:00:00+00:00"
OTHER_CLOSING = f"{DAY}T16:00:00+00:00"
OTHER_OPENING = f"{DAY - timedelta(days=2)}T09:00:00+00:00"
OTHER_DAY = f"{DAY + timedelta(days=40)}T14:00:00+00:00"
WINDOW = {"opens_at": OPENS, "closes_at": CLOSES}
BOTH = {"dateDebutEncheres": OPENS, "dateFinEncheres": CLOSES}
URL = "https://www.immo-interactif.fr/encheres-en-ligne/appartement/bordeaux-33/1"


def _card(price: int = 100000, kind: str = "VNI", **fields: str) -> dict:
    row = {
        "annonceId": "1", "typeTransaction": kind, "inseeDepartement": "33", "communeNom": "Bordeaux",
        "urlDetailAnnonceFr": URL, "codePostal": "33000", "typeBien": "APP",
        "descriptionFr": "Appartement vendu aux enchères en ligne", "prixAffiche": price, **fields,
    }
    return notaires.parse_notaires_json(json.dumps({"annonceResumeDto": [row]}))[0]


def _skip(catalogue: Published, card: dict, flag: str = "_detail_fetch_failed") -> AuctionSale:
    """Un passage où la fiche n'est pas relue ; la collecte ne connaît de la vente que sa ligne, sans ses lectures."""
    card = {**card, flag: True}
    known = {name: value for name, value in catalogue.row.items() if name != "observations"}
    main._hydrate_known_unchanged_sales([card], {url: known for url in known["source_urls"]})
    return catalogue.read(card)


def _online(**fields: str) -> Published:
    catalogue = Published()
    catalogue.read({**_card(**BOTH, **fields), "source_detail_status": "complete"})
    return catalogue


def _window(sale: AuctionSale) -> tuple:
    schedule = sale.raw_payload.get("source_sale_schedule") or {}
    return schedule.get("opens_at"), schedule.get("closes_at")


@pytest.mark.parametrize("flag", ["_known_unchanged", "_detail_fetch_failed"])
@pytest.mark.parametrize("dates", [
    {}, {"seanceDate": str(DAY)}, {"dateFinEncheres": CLOSES}, {"dateFinEncheres": str(DAY)}, {"dateDebutEncheres": OPENS},
], ids=["aucune date", "jour seul", "même clôture", "jour de clôture", "même ouverture"])
def test_the_window_of_the_page_stays_whole(flag: str, dates: dict) -> None:
    catalogue = _online()
    for _ in range(3):
        sale = _skip(catalogue, _card(**dates), flag)
        assert (sale.status, sale.sale_date) == ("upcoming", datetime.fromisoformat(CLOSES))
        assert _window(sale) == (OPENS, CLOSES)
        assert sale.sale_procedure["sale_window"].items() >= WINDOW.items()
        assert retention_deadline(sale) == datetime.fromisoformat(CLOSES) + timedelta(hours=24)


def test_the_final_write_finds_nothing_to_change() -> None:
    """Les faits déduits du créneau le suivent dès la première écriture, dans l'ordre des clés de la vignette."""
    catalogue = _online()
    for item in catalogue.row["observations"]:
        raw = item["reading"]["raw"]
        raw["source_sale_schedule"] = dict(sorted(raw["source_sale_schedule"].items(), reverse=True))
    sale = _skip(catalogue, _card())
    names = ("source_procedure_profile", "source_field_observations")
    written = {name: deepcopy(sale.raw_payload[name]) for name in names}
    assert written["source_procedure_profile"]["fields"]["sale_window"]["value"].items() >= WINDOW.items()
    sale.raw_payload["source_sale_schedule"] = {
        name: sale.raw_payload["source_sale_schedule"][name] for name in _card()["source_sale_schedule"]
    }
    derive_sale_facts(sale)

    assert {name: sale.raw_payload[name] for name in names} == written


@pytest.mark.parametrize(("dates", "expected"), [
    ({"dateFinEncheres": OTHER_CLOSING}, (None, OTHER_CLOSING)),
    ({"dateDebutEncheres": OTHER_OPENING}, (OTHER_OPENING, None)),
    ({"dateDebutEncheres": OPENS, "dateFinEncheres": OTHER_CLOSING}, (OPENS, OTHER_CLOSING)),
    ({"seanceDate": OTHER_DAY[:10]}, (None, None)),
], ids=["autre clôture", "autre ouverture", "deux bornes", "autre jour"])
def test_a_card_that_says_something_else_is_followed(dates: dict, expected: tuple) -> None:
    assert _window(_skip(_online(), _card(**dates))) == expected


def test_a_new_opening_is_followed_with_a_closing_day_without_time() -> None:
    assert _window(_skip(_online(), _card(dateDebutEncheres=OTHER_OPENING, dateFinEncheres=str(DAY))))[0] == OTHER_OPENING


@pytest.mark.parametrize("card", [
    _card(price=90000), {**_card(), "raw_text": "Vente annulée"}, {**_card(), "badge": "Reportée"},
], ids=["autre prix", "annulée", "reportée"])
def test_a_new_price_or_an_interruption_never_brings_the_former_date_back(card: dict) -> None:
    catalogue = _online()
    for _ in range(2):
        assert _skip(catalogue, card).sale_date is None


def test_a_postponed_page_does_not_lend_its_date() -> None:
    catalogue = Published()
    catalogue.read({**_card(**BOTH), "status": "postponed", "source_detail_status": "complete"})

    assert _skip(catalogue, _card()).sale_date is None


def test_a_reread_page_may_withdraw_its_date() -> None:
    assert _online().read({**_card(), "source_detail_status": "complete"}).sale_date is None


def test_a_card_without_price_keeps_the_window() -> None:
    assert _window(_skip(_online(), _card(price=None))) == (OPENS, CLOSES)


def test_a_card_without_status_keeps_the_status_of_its_page() -> None:
    assert _skip(_online(), {**_card(), "status": "unknown"}).status == "upcoming"


def _dated(url: str, closes: str = CLOSES, **fields: object) -> dict:
    return page(url, sale_date=closes, source_sale_schedule={"opens_at": OPENS, "closes_at": closes}, **fields)


def _closed(status: str, price: str | None = None) -> dict:
    return page(ALPHA, sale_date=None, source_sale_schedule=None, status=status, adjudication_price_eur=price)


@pytest.mark.parametrize("status", ["past", "adjudicated"])
@pytest.mark.parametrize("pages", [(ALPHA,), (ALPHA, BETA)], ids=["seule", "partagée"])
def test_a_closed_sale_stays_closed_at_its_own_date(status: str, pages: tuple) -> None:
    catalogue = Published()
    for url in pages:
        catalogue.read(_dated(url))
    for _ in range(2):
        sale = _skip(catalogue, _closed(status))
        assert (sale.status, sale.sale_date) == (status, datetime.fromisoformat(CLOSES))


@pytest.mark.parametrize("status", ["past", "adjudicated"])
def test_a_shared_sale_closed_with_one_bound_stays_closed(status: str) -> None:
    catalogue = Published()
    for url in (ALPHA, BETA):
        catalogue.read(_dated(url))
    card = page(ALPHA, sale_date=CLOSES, status=status, source_sale_schedule={"opens_at": None, "closes_at": CLOSES})
    for _ in range(2):
        assert _skip(catalogue, card).status == status


@pytest.mark.parametrize(("status", "price"), [("past", None), ("adjudicated", None), ("adjudicated", "150000")])
def test_a_closed_page_does_not_close_the_sale_another_page_put_back(status: str, price: str | None) -> None:
    catalogue = Published()
    for raw in (_dated(ALPHA), _dated(BETA), _dated(BETA, OTHER_DAY)):
        catalogue.read(raw)
    for _ in range(2):
        sale = _skip(catalogue, _closed(status, price))
        assert (sale.status, sale.sale_date) == ("upcoming", datetime.fromisoformat(OTHER_DAY))


@pytest.mark.parametrize("status", ["past", "adjudicated"])
def test_a_silent_page_does_not_take_the_status_another_page_gave(status: str) -> None:
    catalogue = Published()
    for raw in (_dated(ALPHA), _dated(BETA), _dated(ALPHA, status=status)):
        catalogue.read(raw)
    silent = page(BETA, sale_date=None, source_sale_schedule=None)
    assert "status" not in silent
    sale = _skip(catalogue, silent)
    readings = {item["source_url"]: item["reading"] for item in catalogue.row["observations"]}

    assert (sale.status, sale.sale_date) == (status, datetime.fromisoformat(CLOSES))
    assert readings[BETA]["facts"]["status"] == "upcoming"


def test_a_window_that_has_ended_keeps_its_date() -> None:
    """La fin du créneau clôt la vente sans que la page l'ait dit."""
    ended = {name: (datetime.now(UTC) - timedelta(days=days)).isoformat() for name, days in
             (("dateDebutEncheres", 3), ("dateFinEncheres", 1))}
    catalogue = Published()
    catalogue.read({**_card(**ended), "source_detail_status": "complete"})
    catalogue.row["status"] = "past"

    assert _skip(catalogue, _card(bienVendu="OUI")).sale_date is not None


def test_a_shared_window_stays_whole_when_the_card_gives_its_day() -> None:
    catalogue = Published()
    for url in (ALPHA, BETA):
        catalogue.read(_dated(url))

    assert _window(_skip(catalogue, page(ALPHA, sale_date=str(DAY)))) == (OPENS, CLOSES)


@pytest.mark.parametrize(("text", "price"), [("Vente reportée", "100000"), ("Annonce", "90000")], ids=["reportée", "autre prix"])
def test_a_withdrawn_date_does_not_come_back_with_a_silent_card(text: str, price: str) -> None:
    """Sans créneau, la vignette laisse celui de la vente en place : seule la date retirée dit qu'elle l'a contredite."""
    catalogue = Published()
    catalogue.read(_dated(ALPHA))
    silent = page(ALPHA, sale_date=None, source_sale_schedule=None, starting_price_eur=price)

    assert _skip(catalogue, {**silent, "raw_text": text}).sale_date is None
    assert _skip(catalogue, silent).sale_date is None


def test_without_the_reading_of_the_page_nothing_is_taken_back() -> None:
    catalogue = _online()
    for item in catalogue.row["observations"]:
        item.pop("reading")

    assert _skip(catalogue, _card()).sale_date is None


@pytest.mark.parametrize("card", [
    page(ALPHA, sale_date=None), page(ALPHA, sale_date=None, status="past"), page(ALPHA, sale_date=str(DAY)),
], ids=["sans date", "close", "jour seul"])
def test_a_hearing_is_left_as_its_card_gives_it(card: dict) -> None:
    catalogue = Published()
    catalogue.read(page(ALPHA, sale_date=CLOSES))
    sale = _skip(catalogue, card)

    assert sale.sale_date == (datetime.fromisoformat(f"{DAY}T00:00:00+00:00") if card.get("sale_date") else None)


@pytest.mark.parametrize("status", ["upcoming", "past", "adjudicated"])
def test_a_page_without_window_takes_nothing_from_the_window_of_another(status: str) -> None:
    catalogue = Published()
    catalogue.read(page(ALPHA, sale_date=CLOSES))
    catalogue.read(_dated(BETA))
    sale = _skip(catalogue, _closed(status))

    assert (sale.status, _window(sale)) == ("upcoming", (OPENS, CLOSES))


def test_an_undated_card_with_another_closing_is_followed() -> None:
    catalogue = Published()
    catalogue.read(_dated(ALPHA))
    card = page(ALPHA, sale_date=None, source_sale_schedule={"opens_at": None, "closes_at": OTHER_CLOSING})

    assert _window(_skip(catalogue, card)) == (None, OTHER_CLOSING)


def test_a_dated_card_without_window_keeps_its_own_date() -> None:
    sale = _skip(_online(), {**_card(kind="VAE", seanceDate=str(DAY)), "source_sale_schedule": None})

    assert sale.raw_payload["sale_date"] == str(DAY)

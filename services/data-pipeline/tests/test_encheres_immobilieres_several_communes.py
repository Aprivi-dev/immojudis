"""Biens dans plusieurs communes (« Dépt. 31 » sur la carte) ou mis à prix lot par lot (« LOTS MULTIPLES »)."""

from __future__ import annotations

import json

import pytest

from src.admission import MULTI_LOT_QUARANTINE, quarantine_reason
from src.normalize import normalize_sale
from src.sources import encheres_immobilieres as source

TITLE = "Appartement Maison - PREMIERVILLE (31000) SECONDVILLE (81360)"
SEVERAL = f"14 JANV Appartement {TITLE} Dépt. 31 Mise à prix : LOTS MULTIPLES faculté de baisse Voir le bien"
UNREADABLE = "14 JANV Appartement Studio - Lieu inconnu Mise à prix : 9 000 € Voir le bien"
LOTS = [{"designation": "Lot n° 1 Appartement", "prix": 250000}, {"designation": "Lot n° 2 Maison", "prix": 40000}]


def _ordinary(place: str) -> str:
    return f"14 JANV Maison Maison 90 m² - {place} Mise à prix : 50 000 € Voir le bien"


def _card(number: int, text: str) -> str:
    return f'<div><a href="/ventes/{number}-bien">{text}</a></div>'


def _list_page(cards: dict[int, str], total: int) -> str:
    return f"<p>{total} biens en vente</p>" + "".join(_card(number, text) for number, text in cards.items())


def _detail_page(number: int, *, price: str = "LOTS MULTIPLES", script: bool = True, **vente: object) -> str:
    several = {
        "id": number, "titre": TITLE, "prix": 0, "adresse": "", "codePostal": "", "ville": "", "departement": "31",
        "adressesMultiples": True, "latitude": 43.5, "longitude": 1.5, "dateVente": "$D2027-01-14T14:00:00.000Z",
        "lots": LOTS, **vente,
    }
    flight = json.dumps('5:{"vente":' + json.dumps(several) + "}")
    return (
        f"<h1>{several['titre']}</h1><p>Annonce n°</p><p>{number}</p><p>MISE À PRIX</p><p>{price}</p><h2>Descriptif du bien</h2>"
        "<p>LOT N° 1</p><p>PREMIERVILLE (31000)</p><p>Mise à prix : 250 000,00 €</p>"
        "<p>LOT N° 2</p><p>SECONDVILLE (81360)</p><p>Mise à prix : 40 000,00 €</p>"
        "<p>Consultez d'autres ventes</p><p>Mise à prix : LOTS MULTIPLES</p>"
        + (f"<script>self.__next_f.push([1,{flight}])</script>" if script else "")
    )


def _read(card: str, detail: str | None = None):
    [sale] = source.parse_encheres_immobilieres_html(_card(9, card))
    if detail:
        source._enrich_sale_from_detail(type("Client", (), {"get": lambda self, url: detail})(), sale, [])
    return normalize_sale(sale)


@pytest.mark.parametrize("department", ["31", "2A", "2B", "974"])
def test_the_department_written_by_the_site_is_read_without_inventing_a_place(department) -> None:
    sale = _read(SEVERAL.replace("Dépt. 31", f"Dépt. {department}"))

    assert (sale.department, sale.city, sale.postal_code) == (department, None, None)
    assert sale.title == TITLE
    assert sale.starting_price_eur is None


def test_a_commune_named_with_its_department_in_the_title_is_not_the_commune_of_the_sale() -> None:
    sale = _read(SEVERAL.replace("(31000)", "(31)").replace("(81360)", "(81)"))

    assert (sale.department, sale.city) == ("31", None)


@pytest.mark.parametrize("department", ["31", "2A", "2B", "974"])
def test_an_ordinary_card_gives_its_commune(department) -> None:
    sale = _read(_ordinary(f"EXEMPLEVILLE ({department})"))

    assert (sale.city, sale.department, sale.title) == ("Exempleville", department, "Maison 90 m² -")


@pytest.mark.parametrize("title", [TITLE, "Appartement à PREMIERVILLE (31) et maison à SECONDVILLE (81)"])
def test_the_page_does_not_give_the_point_of_the_department_and_the_sale_is_withheld(title) -> None:
    sale = _read(SEVERAL, _detail_page(9, titre=title))

    assert (sale.latitude, sale.longitude) == (None, None)
    assert (sale.department, sale.city, sale.postal_code) == ("31", None, None)
    assert sale.sale_date.isoformat() == "2027-01-14T13:00:00+00:00"
    assert "ville" not in sale.raw_payload["source_blocks"]
    assert quarantine_reason(sale) == MULTI_LOT_QUARANTINE


def test_one_price_for_all_the_lots_stays_publishable_and_a_located_sale_keeps_its_point() -> None:
    detail = _detail_page(9, price="290 000 €", prix=290000, adresse="1 rue Fictive", codePostal="31000", ville="PREMIERVILLE")

    sale = _read(_ordinary("PREMIERVILLE (31)"), detail)

    assert quarantine_reason(sale) is None
    assert (float(sale.latitude), float(sale.longitude)) == (43.5, 1.5)


@pytest.mark.parametrize("detail", [
    pytest.param(_detail_page(9, script=False), id="sans objet vente"),
    pytest.param(_detail_page(9, lots=[]), id="aucun lot dans l'objet"),
    pytest.param(_detail_page(9, lots=[LOTS[0], {"designation": "Lot n° 2 Maison"}]), id="un seul lot chiffré"),
])
def test_several_lots_in_several_communes_withhold_the_sale_whatever_the_state_of_the_page(detail) -> None:
    assert quarantine_reason(_read(SEVERAL, detail)) == MULTI_LOT_QUARANTINE


def test_the_page_alone_says_that_each_lot_has_its_price() -> None:
    read = source.parse_encheres_immobilieres_detail_html(_detail_page(9), f"{source.BASE_URL}/ventes/9-bien")

    assert quarantine_reason(normalize_sale(read)) == MULTI_LOT_QUARANTINE


@pytest.mark.parametrize("state", [
    pytest.param({}, id="fiche entière"),
    pytest.param({"script": False}, id="sans objet vente"),
    pytest.param({"lots": []}, id="aucun lot dans l'objet"),
    pytest.param({"lots": LOTS[:1]}, id="un seul lot chiffré"),
])
@pytest.mark.parametrize("card_price", ["LOTS MULTIPLES", ""])
def test_several_lots_in_one_commune_withhold_the_sale_too(card_price, state) -> None:
    card = _ordinary("PREMIERVILLE (31)").replace("50 000 €", card_price)
    sale = _read(card, _detail_page(9, codePostal="31000", ville="PREMIERVILLE", **state))

    assert sale.city == "Premierville"
    assert quarantine_reason(sale) == MULTI_LOT_QUARANTINE


def test_the_card_alone_withholds_the_sale_until_the_page_gives_one_price() -> None:
    silent = _detail_page(9, price="", lots=[])
    priced = _detail_page(9, prix=290000)

    assert quarantine_reason(_read(SEVERAL)) == MULTI_LOT_QUARANTINE
    assert quarantine_reason(_read(SEVERAL, silent)) == MULTI_LOT_QUARANTINE
    assert quarantine_reason(_read(SEVERAL, priced)) is None


def test_several_lots_in_a_neighbour_sale_do_not_concern_the_page() -> None:
    detail = _detail_page(9, price="50 000 €", script=False)

    assert quarantine_reason(_read(_ordinary("PREMIERVILLE (31)"), detail)) is None


def _coverage(monkeypatch, last_card: str) -> dict:
    ordinary = _ordinary("EXEMPLEVILLE (33)")
    pages = [
        _list_page({1: ordinary, 2: ordinary}, 5),
        _list_page({3: ordinary, 4: last_card}, 5),
        _list_page({5: _ordinary("ILEVILLE (2A)")}, 5),
        _list_page({}, 5),
    ]

    class Client:
        def __init__(self, **kwargs) -> None:
            pass

        def get(self, url: str) -> str:
            if "/ventes/" in url:
                return _detail_page(int(source._external_id_from_url(url)))
            return pages[int(url.partition("page=")[2] or 1) - 1]

    monkeypatch.setattr(source, "PoliteHttpClient", Client)
    monkeypatch.setattr(source, "load_settings", lambda: {
        "user_agent": "test", "request_delay_seconds": 0, "request_timeout_seconds": 1,
    })
    return source.scrape_encheres_immobilieres_aquitaine_result(max_pages=len(pages)).coverage


def test_the_whole_list_is_a_complete_inventory(monkeypatch) -> None:
    coverage = _coverage(monkeypatch, SEVERAL)

    assert coverage["coverage_complete"] is True
    assert (coverage["advertised_total"], coverage["unique_listings_seen"]) == (5, 5)


def test_an_unreadable_card_still_forbids_any_conclusion(monkeypatch) -> None:
    coverage = _coverage(monkeypatch, UNREADABLE)

    assert coverage["coverage_complete"] is False
    assert "scoped_inventory_complete" not in coverage
    assert coverage["list_pages"][1]["skipped_listings"] == {"4": "unreadable_link"}

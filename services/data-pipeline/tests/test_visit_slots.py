"""Les visites de plusieurs sources forment une seule liste, pour l'audience retenue. Données fictives."""

from __future__ import annotations

from datetime import date, time, timedelta

import pytest
from merged_sale_rounds import ALPHA, BETA, MONTHS, TODAY, Catalogue, hearing, page

from src.dedupe import merge_duplicate_sales
from src.visit_slots import slot_of, united


def _visit(days: int, hours: str = "de 10h à 11h") -> str:
    day = TODAY + timedelta(days=days)
    return f"Visite le {day.day} {MONTHS[day.month - 1]} {day.year} {hours}"


def _slashed(days: int, hour: str) -> str:
    return f"{TODAY + timedelta(days=days):%d/%m/%Y} {hour}"


FIRST, SECOND, THIRD = _visit(10), _visit(12), _visit(14)


@pytest.mark.parametrize(
    "text",
    [
        "Visite sur place le mardi 2 mars 2027 de 14h00 à 15h00", "02/03/2027 à 14:00", "2027-03-02 14:00",
        "2027-03-02T14:00:00+01:00", "LE MARDI 02 MARS 2027 DE 14H00 A 15H00", "de 14 à 15h le 2 mars 2027",
        "mardi 2 mars 2027 à 14h — 12 rue des Essais",
    ],
)
def test_a_slot_is_a_day_and_a_starting_hour(text):
    assert slot_of(text) == (date(2027, 3, 2), time(14))


@pytest.mark.parametrize("text", ["Sur rendez-vous", "mardi 2 mars à 14h", "les 2 mars 2027 et 4 mars 2027 à 14h", "31/02/2027 à 10h"])
def test_an_uncertain_day_only_equals_the_same_text(text):
    assert slot_of(text) == slot_of(text.upper()) != slot_of(f"{text} (étage)")


def test_a_day_without_an_hour_gives_way_to_an_hour_of_that_day():
    assert united(["02/03/2027", "04/03/2027", "2 mars 2027 à 14h"]) == ["04/03/2027", "2 mars 2027 à 14h"]


@pytest.mark.parametrize(
    ("texts", "left"),
    [
        (["2 mars 2027 à 10h", "2 mars 2027 de 10h à 12h"], ["2 mars 2027 de 10h à 12h"]),
        (["2 mars 2027 de 10h à 12h", "02/03/2027 10:00"], ["2 mars 2027 de 10h à 12h"]),
        (["2 mars 2027 10h – 11h", "le 2 mars 2027 entre 10 h 00 et 11 h 00"], ["2 mars 2027 10h – 11h"]),
        (["2 mars 2027", "2 mars 2027 de 10h à 11h et de 14h à 15h"], ["2 mars 2027 de 10h à 11h et de 14h à 15h"]),
    ],
)
def test_the_text_that_gives_the_most_hours_stays(texts, left):
    assert united(texts) == left


@pytest.mark.parametrize("several", ["2 mars 2027 de 10h à 11h et de 14h à 15h", "2 mars 2027 à 10h et 14h"])
def test_a_text_with_several_ranges_neither_replaces_nor_is_replaced(several):
    for single in ("2 mars 2027 à 10h", "2 mars 2027 de 10h à 12h", "2 mars 2027 de 14h à 15h"):
        assert united([single, several]) == [single, several]
        assert united([several, single]) == [several, single]
    assert united([several, several.upper()]) == [several]


def test_the_range_of_the_other_site_completes_an_hour_and_reading_again_changes_nothing():
    base = Catalogue()
    short, long = _visit(10, "à 10h"), _visit(10, "de 10h à 12h")
    several = _visit(12, "de 10h à 11h et de 14h à 15h")
    base.read(page(ALPHA, visit_dates=[short, SECOND]))
    pages = page(BETA, visit_dates=[long, several]), page(ALPHA, visit_dates=[short, SECOND])
    for raw in (*pages, *pages):
        assert set(base.read(raw).visit_dates) == {long, SECOND, several}


def test_the_slots_of_both_sites_are_joined_once_and_each_site_keeps_its_own():
    base = Catalogue()
    base.read(page(ALPHA, visit_dates=[FIRST, SECOND]))
    sale = base.read(page(BETA, visit_dates=[_slashed(12, "10:00"), THIRD]))

    assert sale.visit_dates == [FIRST, SECOND, THIRD]
    own = {item["source_url"]: item["reading"]["facts"]["visit_dates"] for item in sale.observations}
    assert own == {ALPHA: [FIRST, SECOND], BETA: [_slashed(12, "10:00"), THIRD]}
    for raw in (page(ALPHA, visit_dates=[FIRST, SECOND]), page(BETA, visit_dates=[_slashed(12, "10:00"), THIRD])):
        assert base.read(raw).visit_dates == [FIRST, SECOND, THIRD]


@pytest.mark.parametrize(("site", "left"), [(ALPHA, [SECOND, THIRD]), (BETA, [FIRST, SECOND])])
def test_a_slot_its_own_site_withdraws_leaves_unless_the_other_gives_it(site, left):
    base = Catalogue()
    base.read(page(ALPHA, visit_dates=[FIRST, SECOND]))
    base.read(page(BETA, visit_dates=[SECOND, THIRD]))
    assert base.read(page(site, visit_dates=[])).visit_dates == left


def test_the_slots_of_a_replaced_hearing_leave():
    base = Catalogue()
    base.read(page(ALPHA, visit_dates=[FIRST]))
    base.read(page(BETA, visit_dates=[SECOND]))
    later = _visit(60)

    assert base.read(page(ALPHA, sale_date=hearing(75), visit_dates=[later])).visit_dates == [later]
    assert base.read(page(BETA, visit_dates=[SECOND])).visit_dates == [later]
    new = page(BETA, sale_date=hearing(75), visit_dates=[_visit(62)])
    assert base.read(new).visit_dates == [later, _visit(62)]


def test_a_slot_read_in_a_document_stays_beside_those_of_the_sites():
    base = Catalogue()
    base.read(page(ALPHA))
    base.row["visit_dates"] = [FIRST]
    base.row["raw_payload"]["pdf_visit_dates_extraction"] = {"visit_dates": [FIRST], "source": "pdf"}
    assert base.read(page(BETA, visit_dates=[SECOND])).visit_dates == [SECOND, FIRST]
    assert set(base.read(page(ALPHA)).visit_dates) == {FIRST, SECOND}


def test_a_page_not_read_again_withdraws_nothing():
    base = Catalogue()
    base.read(page(ALPHA, visit_dates=[FIRST]))
    base.read(page(BETA, visit_dates=[SECOND]))
    card = {**page(BETA), "_detail_fetch_failed": True, "source_detail_status": "failed"}
    assert base.read(card).visit_dates == [FIRST, SECOND]


def test_two_sites_read_in_one_run_join_their_slots():
    base = Catalogue()
    first = base.reading(page(ALPHA, visit_dates=[FIRST, SECOND]))
    second = base.reading(page(BETA, visit_dates=[SECOND, THIRD]))
    [sale] = merge_duplicate_sales([first, second])
    assert set(sale.visit_dates) == {FIRST, SECOND, THIRD} and len(sale.visit_dates) == 3

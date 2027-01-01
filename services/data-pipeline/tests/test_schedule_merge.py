"""Statut et date d'une vente vue par plusieurs sources : décidés ensemble, jamais l'un sans l'autre."""

from datetime import timedelta
from decimal import Decimal
from itertools import pairwise

import pytest
import time_machine
from merged_sale_rounds import ALPHA, BETA, TODAY, Catalogue, day, day_in, hearing, page

from src.dedupe import _merge_into
from src.normalize import normalize_sale
from src.publication_identity import merge_revision
from src.sources.avoventes import parse_avoventes_detail_html
from src.stored_sales import sale_from_storage_row

OLD, NEW, LATER = hearing(30), hearing(58), hearing(95)
OLD_DAY, NEW_DAY, LATER_DAY = day_in(30), day_in(58), day_in(95)


def _schedule(sale):
    return sale.status, day(sale)


def _announced(status, date=OLD):
    catalogue = Catalogue()
    catalogue.read(page(ALPHA))
    catalogue.read(page(BETA))
    catalogue.read(page(ALPHA, status=status, sale_date=date))
    return catalogue


@pytest.mark.parametrize("status", ["cancelled", "withdrawn", "postponed"])
def test_an_interruption_survives_a_source_that_is_silent_or_late(status):
    catalogue = _announced(status)
    for _ in range(2):
        assert _schedule(catalogue.read(page(BETA))) == (status, OLD_DAY)
        assert _schedule(catalogue.read(page(BETA, status="à venir"))) == (status, OLD_DAY)
        assert _schedule(catalogue.read(page(ALPHA, status=status))) == (status, OLD_DAY)


def test_an_interruption_survives_a_page_that_no_longer_gives_a_date():
    catalogue = _announced("cancelled")
    assert catalogue.read(page(BETA, sale_date=None)).status == "cancelled"
    assert catalogue.read(page(ALPHA, sale_date=None)).status == "cancelled"


def test_an_interruption_announced_by_the_second_source_survives_the_first():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA))
    catalogue.read(page(BETA))
    assert _schedule(catalogue.read(page(BETA, status="cancelled"))) == ("cancelled", OLD_DAY)
    assert _schedule(catalogue.read(page(ALPHA))) == ("cancelled", OLD_DAY)


def test_an_interruption_known_first_survives_the_first_reading_of_another_source():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, status="cancelled"))
    assert _schedule(catalogue.read(page(BETA))) == ("cancelled", OLD_DAY)


def test_a_postponement_keeps_its_new_date_until_the_other_source_catches_up():
    catalogue = _announced("postponed", NEW)
    assert _schedule(catalogue.stored()) == ("postponed", NEW_DAY)
    assert _schedule(catalogue.read(page(BETA))) == ("postponed", NEW_DAY)
    # La nouvelle date est ensuite publiée partout, puis la mention disparaît.
    assert _schedule(catalogue.read(page(BETA, sale_date=NEW))) == ("postponed", NEW_DAY)
    assert _schedule(catalogue.read(page(ALPHA, sale_date=NEW))) == ("upcoming", NEW_DAY)
    assert _schedule(catalogue.read(page(BETA, sale_date=NEW))) == ("upcoming", NEW_DAY)


def test_an_undated_postponement_does_not_take_back_the_date_the_other_source_already_gave():
    catalogue = Catalogue()
    catalogue.read(page(BETA))
    catalogue.read(page(ALPHA, status="postponed", sale_date=None))
    assert _schedule(catalogue.read(page(BETA))) == ("postponed", None)


def test_an_undated_postponement_ends_with_the_date_a_new_source_brings():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, status="postponed", sale_date=None))
    for url, facts in ((BETA, {"sale_date": NEW}), (ALPHA, {"status": "postponed", "sale_date": None})) * 2:
        assert _schedule(catalogue.read(page(url, **facts))) == ("upcoming", NEW_DAY)


def test_a_passed_date_gives_way_to_the_coming_one_of_a_known_source():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA))
    catalogue.read(page(BETA, sale_date=NEW))
    catalogue.row.update(sale_date=TODAY.replace(year=TODAY.year - 1).isoformat(), status="past")
    assert _schedule(catalogue.read(page(ALPHA, sale_date=hearing(-3)))) == ("upcoming", NEW_DAY)


@pytest.mark.parametrize("status", ["cancelled", "withdrawn"])
def test_an_interruption_of_a_passed_hearing_gives_way_to_a_coming_one(status):
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, sale_date=hearing(-3), status=status))
    for _ in range(2):
        assert _schedule(catalogue.read(page(BETA, sale_date=NEW))) == ("upcoming", NEW_DAY)
        assert _schedule(catalogue.read(page(ALPHA, sale_date=hearing(-3), status=status))) == ("upcoming", NEW_DAY)


@pytest.mark.parametrize("status", ["cancelled", "withdrawn", "postponed"])
def test_the_source_itself_restores_the_sale(status):
    catalogue = _announced(status)
    assert _schedule(catalogue.read(page(ALPHA))) == ("upcoming", OLD_DAY)
    assert _schedule(catalogue.read(page(BETA))) == ("upcoming", OLD_DAY)


def test_a_restoration_does_not_erase_the_same_announcement_made_by_another_source():
    catalogue = _announced("cancelled")
    catalogue.read(page(BETA, status="cancelled"))
    assert catalogue.read(page(ALPHA)).status == "cancelled"
    assert catalogue.read(page(BETA)).status == "upcoming"


def test_a_listing_card_does_not_restore_a_sale():
    """Fiche non relue : l'absence de mention sur la vignette ne dit rien."""
    catalogue = _announced("cancelled")
    assert catalogue.read({**page(ALPHA), "_detail_fetch_failed": True}).status == "cancelled"


@pytest.mark.parametrize("status", ["cancelled", "withdrawn", "postponed"])
def test_a_later_postponement_by_another_source_wins_and_stays(status):
    catalogue = _announced(status)
    assert _schedule(catalogue.read(page(BETA, status="postponed", sale_date=NEW))) == ("postponed", NEW_DAY)
    assert _schedule(catalogue.read(page(ALPHA, status=status))) == ("postponed", NEW_DAY)


def test_another_source_that_moves_its_own_date_later_reports_the_sale():
    catalogue = _announced("postponed")
    assert _schedule(catalogue.read(page(BETA, sale_date=NEW))) == ("upcoming", NEW_DAY)
    assert _schedule(catalogue.read(page(ALPHA, status="postponed"))) == ("upcoming", NEW_DAY)
    assert _schedule(catalogue.read(page(BETA, sale_date=NEW))) == ("upcoming", NEW_DAY)


def test_a_source_that_first_appears_with_another_date_does_not_lift_a_cancellation():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, status="cancelled"))
    assert _schedule(catalogue.read(page(BETA, sale_date=NEW))) == ("cancelled", OLD_DAY)


@pytest.mark.parametrize("status", ["cancelled", "withdrawn", "postponed"])
@pytest.mark.parametrize("new_date_first", [True, False])
def test_an_interruption_leaves_the_much_later_hearing_another_source_still_announces(status, new_date_first):
    catalogue = Catalogue()
    for url in (ALPHA, BETA):
        catalogue.read(page(url))
    readings = [page(BETA, sale_date=NEW), page(ALPHA, status=status)]
    for _ in range(2):
        for reading in readings if new_date_first else readings[::-1]:
            schedule = _schedule(catalogue.read(reading))
        assert schedule == ("upcoming", NEW_DAY)


@pytest.mark.parametrize("status", ["cancelled", "withdrawn", "postponed"])
@pytest.mark.parametrize("new_date_first", [True, False])
def test_an_interruption_whose_page_drops_its_date_is_still_about_the_hearing_it_gave(status, new_date_first):
    catalogue = Catalogue()
    for url in (ALPHA, BETA):
        catalogue.read(page(url))
    readings = [page(BETA, sale_date=NEW), page(ALPHA, status=status, sale_date=None)]
    for _ in range(3):
        for reading in readings if new_date_first else readings[::-1]:
            schedule = _schedule(catalogue.read(reading))
        assert schedule == ("upcoming", NEW_DAY)


@pytest.mark.parametrize("status", ["cancelled", "withdrawn", "postponed"])
def test_an_undated_interruption_by_a_source_that_never_gave_a_date_interrupts_the_sale(status):
    catalogue = Catalogue()
    catalogue.read(page(BETA, sale_date=NEW))
    catalogue.read(page(ALPHA, sale_date=None))
    assert catalogue.read(page(ALPHA, status=status, sale_date=None)).status == status


@pytest.mark.parametrize("status", ["cancelled", "withdrawn", "postponed"])
@pytest.mark.parametrize("interrupted_date", [OLD, None])
@pytest.mark.parametrize("new_date_first", [True, False])
def test_a_reading_without_a_date_does_not_abandon_the_later_hearing(status, interrupted_date, new_date_first):
    catalogue = Catalogue()
    interruption, new_date = page(ALPHA, status=status, sale_date=interrupted_date), page(BETA, sale_date=NEW)
    changes = [new_date, interruption] if new_date_first else [interruption, new_date]
    for reading in (page(ALPHA), page(BETA), *changes):
        catalogue.read(reading)
    for reading in (page(BETA, sale_date=None), interruption, page(BETA, sale_date=None), *[new_date, interruption] * 2):
        assert _schedule(catalogue.read(reading)) == ("upcoming", NEW_DAY)


@pytest.mark.parametrize("status", ["cancelled", "withdrawn", "postponed"])
def test_the_later_hearing_returns_when_its_source_announces_it_again(status):
    catalogue = Catalogue()
    interruption, new_date = page(ALPHA, status=status), page(BETA, sale_date=NEW)
    for reading in (page(ALPHA), page(BETA), new_date, interruption):
        catalogue.read(reading)
    assert _schedule(catalogue.read(page(BETA))) == (status, OLD_DAY)
    for reading in [new_date, interruption] * 2:
        assert _schedule(catalogue.read(reading)) == ("upcoming", NEW_DAY)


@pytest.mark.parametrize("status", ["cancelled", "withdrawn"])
@pytest.mark.parametrize("days", [31, 39])
def test_an_interruption_stands_when_the_dates_only_disagree(status, days):
    catalogue = Catalogue()
    catalogue.read(page(BETA))
    catalogue.read(page(ALPHA, sale_date=hearing(days)))
    assert catalogue.read(page(BETA, status=status)).status == status
    assert _schedule(catalogue.read(page(ALPHA))) == (status, OLD_DAY)


def test_a_source_that_postpones_then_cancels_the_same_hearing_interrupts_the_sale():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA))
    catalogue.read(page(BETA, sale_date=hearing(31)))
    catalogue.read(page(BETA, status="postponed"))
    assert _schedule(catalogue.read(page(BETA, status="cancelled"))) == ("cancelled", OLD_DAY)


@pytest.mark.parametrize("status", ["cancelled", "withdrawn"])
def test_an_interruption_returns_when_no_source_announces_the_later_hearing_any_more(status):
    catalogue = Catalogue()
    for reading in (page(ALPHA), page(BETA, sale_date=NEW), page(ALPHA, status=status)):
        catalogue.read(reading)
    assert _schedule(catalogue.read(page(BETA, status="postponed"))) == (status, OLD_DAY)


@pytest.mark.parametrize(("status", "days"), [
    ("cancelled", 30), ("withdrawn", 30), ("postponed", 30), ("cancelled", 33), ("withdrawn", 33),
])
def test_an_interruption_returns_with_the_hearing_it_is_about(status, days):
    catalogue = Catalogue()
    for reading in (page(ALPHA), page(BETA, sale_date=NEW), page(ALPHA, status=status)):
        catalogue.read(reading)
    for _ in range(2):
        assert _schedule(catalogue.read(page(BETA, sale_date=hearing(days)))) == (status, OLD_DAY)
        assert _schedule(catalogue.read(page(ALPHA, status=status))) == (status, OLD_DAY)


def test_a_cancellation_newer_than_a_postponement_wins_when_it_is_about_the_new_hearing():
    catalogue = _announced("postponed", NEW)
    assert _schedule(catalogue.read(page(BETA, status="cancelled"))) == ("postponed", NEW_DAY)
    assert _schedule(catalogue.read(page(BETA, status="cancelled", sale_date=NEW))) == ("cancelled", NEW_DAY)


def test_a_cancellation_moved_to_a_later_hearing_is_followed_while_another_source_reports_the_old_one():
    catalogue = _announced("cancelled")
    catalogue.read(page(BETA, status="postponed"))
    assert _schedule(catalogue.read(page(ALPHA, status="cancelled", sale_date=NEW))) == ("cancelled", NEW_DAY)
    assert _schedule(catalogue.read(page(BETA, status="postponed"))) == ("cancelled", NEW_DAY)


def test_a_second_postponement_by_the_same_source_replaces_the_first():
    catalogue = _announced("postponed", NEW)
    assert _schedule(catalogue.read(page(ALPHA, status="postponed", sale_date=LATER))) == ("postponed", LATER_DAY)


def test_status_and_date_always_come_from_the_same_source():
    """Quelle que soit la suite de lectures, le couple affiché est celui qu'une source a publié."""
    from itertools import product

    published = [("à venir", OLD), ("cancelled", OLD), ("postponed", NEW), ("à venir", NEW)]
    pairs = {("upcoming", OLD_DAY), ("cancelled", OLD_DAY), ("postponed", NEW_DAY), ("upcoming", NEW_DAY)}
    for steps in product(range(len(published)), repeat=3):
        catalogue = Catalogue()
        for index, step in enumerate(steps):
            status, date = published[step]
            sale = catalogue.read(page(ALPHA if index % 2 == 0 else BETA, status=status, sale_date=date))
            assert _schedule(sale) in pairs
            assert _schedule(sale) in {
                (normalize_sale(page(ALPHA, status=published[seen][0], sale_date=published[seen][1])).status,
                 day(normalize_sale(page(ALPHA, sale_date=published[seen][1]))))
                for seen in steps[: index + 1]
            }


def test_the_payload_describes_the_schedule_that_was_kept():
    """La rétention lit le statut et la date bruts : ils suivent le couple retenu."""
    catalogue = _announced("postponed")
    sale = catalogue.read(page(BETA, sale_date=NEW))
    assert sale.raw_payload["sale_date"] == NEW
    assert "postponed" not in str(sale.raw_payload.get("status") or "")


def test_a_row_where_the_cancellation_was_already_lost_is_repaired():
    catalogue = _announced("cancelled")
    catalogue.row["status"] = "upcoming"
    assert catalogue.read(page(ALPHA, status="cancelled")).status == "cancelled"


@pytest.mark.parametrize("cancelled_first", [True, False])
def test_two_rows_merged_in_memory_keep_the_cancellation(cancelled_first):
    cancelled = normalize_sale(page(ALPHA, status="cancelled"))
    silent = normalize_sale(page(BETA))
    cancelled.raw_payload["source_checks"] = {ALPHA: {"checked_at": "2026-01-01T00:00:00+00:00"}}
    silent.raw_payload["source_checks"] = {BETA: {"checked_at": "2026-01-02T00:00:00+00:00"}}
    target, source = (cancelled, silent) if cancelled_first else (silent, cancelled)
    assert _merge_into(target, source, confidence="address").status == "cancelled"


def test_the_sweep_of_a_listing_without_a_street_keeps_its_cancellation():
    from src.dedupe_streetless import absorb_streetless

    anchor = normalize_sale(page(ALPHA, lawyer_name="Maître Alpha"))
    streetless = normalize_sale(
        page(BETA, address=None, status="cancelled", lawyer_name="Maître Beta", lawyer_contact="01 00 00 00 02")
    )
    result = absorb_streetless(anchor, streetless)
    assert result.status == "cancelled"
    assert (result.lawyer_name, result.lawyer_contact) in {
        ("Maître Alpha", None), ("Maître Beta", "01 00 00 00 02")
    }


def test_a_passed_date_does_not_close_a_sale_another_source_still_announces():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, sale_date=hearing(-2)))
    assert _schedule(catalogue.read(page(BETA))) == ("upcoming", OLD_DAY)
    assert _schedule(catalogue.read(page(ALPHA, sale_date=hearing(-2)))) == ("upcoming", OLD_DAY)


def test_a_late_checkpoint_of_the_second_source_does_not_restore_the_sale():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA))
    late = catalogue.reading(page(BETA))
    catalogue.read(page(BETA, status="cancelled"))
    assert merge_revision(catalogue.stored(), late).status == "cancelled"


# --- un résultat ne vaut que pour l'audience dont il porte la date --------------------------------------------------


@pytest.fixture
def outbid(monkeypatch):
    """Audience d'hier annoncée par les deux sources, puis surenchère annoncée par la seconde."""
    monkeypatch.setattr("src.sale_finalization.finalize_sale_for_app", lambda sale, **_kwargs: None)
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, sale_date=HELD))
    catalogue.read(page(BETA, sale_date=HELD))
    assert _schedule(catalogue.read(OUTBID)) == ("upcoming", NEW_DAY)
    return catalogue


HELD = hearing(-1)
OUTBID = page(BETA, sale_date=NEW, starting_price_eur="132000")


def _result(date, price="120 000"):
    """La fiche du résultat, lue par le vrai collecteur."""
    held = f"<p>Date de la vente : {date}</p>" if date else ""
    raw = parse_avoventes_detail_html(
        "<html><body><h1>Appartement Les Tilleuls</h1><p>Mise à prix : 100 000 €</p>"
        f"<p>Adjugé : {price} €</p>{held}</body></html>", ALPHA
    )
    assert raw["status"] == "adjudicated"
    return page(ALPHA, status=raw["status"], adjudication_price_eur=raw["adjudication_price_eur"],
                sale_date=raw.get("sale_date"), raw_text=f"Adjugé : {price} €")


@pytest.mark.parametrize("date", [HELD, None])
def test_the_result_of_the_first_hearing_does_not_hide_the_outbid_sale(outbid, date):
    for _ in range(2):
        assert _schedule(outbid.reread_detail(_result(date))) == ("upcoming", NEW_DAY)
        assert _schedule(outbid.read(OUTBID)) == ("upcoming", NEW_DAY)


def test_a_sale_already_closed_by_its_result_reopens_with_a_later_hearing(outbid):
    outbid.row.update(status="adjudicated", sale_date=outbid.row["observations"][0]["reading"]["facts"]["sale_date"])
    assert _schedule(outbid.read(OUTBID)) == ("upcoming", NEW_DAY)


def test_a_closed_sale_reopens_even_when_the_result_is_only_repeated(outbid):
    outbid.reread_detail(_result(HELD))
    outbid.row.update(status="adjudicated", sale_date=outbid.row["observations"][0]["reading"]["facts"]["sale_date"])
    assert _schedule(outbid.read(_result(HELD))) == ("upcoming", NEW_DAY)


def test_an_older_result_does_not_answer_for_a_later_hearing_already_held(monkeypatch):
    monkeypatch.setattr("src.sale_finalization.finalize_sale_for_app", lambda sale, **_kwargs: None)
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, sale_date=hearing(-60)))
    catalogue.read(page(BETA, sale_date=HELD))
    assert _schedule(catalogue.reread_detail(_result(hearing(-60)))) == ("past", day_in(-1))


def test_a_sale_put_up_again_long_after_its_result_is_coming(monkeypatch):
    monkeypatch.setattr("src.sale_finalization.finalize_sale_for_app", lambda sale, **_kwargs: None)
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, sale_date=hearing(-200)))
    catalogue.read(page(BETA, sale_date=hearing(-200)))
    assert catalogue.reread_detail(_result(hearing(-200))).status == "adjudicated"
    assert _schedule(catalogue.read(page(BETA, sale_date=NEW))) == ("upcoming", NEW_DAY)
    assert _schedule(catalogue.reread_detail(_result(hearing(-200)))) == ("upcoming", NEW_DAY)


def test_a_result_closes_the_hearing_it_is_about(outbid):
    outbid.read(page(BETA, sale_date=HELD))
    assert _schedule(outbid.reread_detail(_result(HELD))) == ("adjudicated", day_in(-1))


def test_a_source_correcting_its_own_date_gives_the_result(monkeypatch):
    monkeypatch.setattr("src.sale_finalization.finalize_sale_for_app", lambda sale, **_kwargs: None)
    catalogue = Catalogue()
    catalogue.read(page(BETA, sale_date=HELD))
    catalogue.read(page(ALPHA, sale_date=OLD))
    assert _schedule(catalogue.stored()) == ("upcoming", OLD_DAY)
    assert _schedule(catalogue.reread_detail(_result(HELD))) == ("adjudicated", day_in(-1))


@pytest.mark.parametrize("status", ["cancelled", "withdrawn"])
def test_an_interruption_of_the_former_hearing_does_not_hide_the_coming_one(outbid, status):
    for _ in range(2):
        assert _schedule(outbid.reread_detail(page(ALPHA, sale_date=HELD, status=status))) == ("upcoming", NEW_DAY)
        assert _schedule(outbid.read(OUTBID)) == ("upcoming", NEW_DAY)


@pytest.mark.parametrize("status", ["cancelled", "withdrawn"])
@pytest.mark.parametrize("date", [NEW, None])
def test_an_interruption_of_the_coming_hearing_or_without_a_date_hides_the_sale(outbid, status, date):
    for _ in range(2):
        assert outbid.reread_detail(page(ALPHA, sale_date=date, status=status)).status == status
        assert outbid.read(OUTBID).status == status


@pytest.mark.parametrize(("gap", "expected"), [
    (1, ("adjudicated", day_in(-20), 120000)),
    (9, ("adjudicated", day_in(-20), 120000)),
    (10, ("past", day_in(-10), None)),
])
@pytest.mark.parametrize("corrected", [False, True])
def test_a_passed_date_less_than_ten_days_later_is_the_hearing_of_the_result(monkeypatch, gap, expected, corrected):
    monkeypatch.setattr("src.sale_finalization.finalize_sale_for_app", lambda sale, **_kwargs: None)
    catalogue = Catalogue()
    other = hearing(gap - 20)
    # ``corrected`` : la source du résultat donnait elle aussi l'autre date.
    catalogue.read(page(ALPHA, sale_date=other if corrected else hearing(-20)))
    catalogue.read(page(BETA, sale_date=other))
    for _ in range(2):
        sale = catalogue.reread_detail(_result(hearing(-20)))
        assert (*_schedule(sale), _hammer(sale)) == expected
        sale = catalogue.read(page(BETA, sale_date=other))
        assert (*_schedule(sale), _hammer(sale)) == expected


def test_a_coming_hearing_wins_however_close_to_the_result(outbid):
    outbid.read(page(BETA, sale_date=hearing(3)))
    assert _schedule(outbid.reread_detail(_result(HELD))) == ("upcoming", day_in(3))
    merged = _merge_into(normalize_sale(_result(HELD)), normalize_sale(page(BETA, sale_date=hearing(3))), "source_url")
    assert _schedule(merged) == ("upcoming", day_in(3))


@pytest.mark.parametrize("status", ["cancelled", "withdrawn"])
@pytest.mark.parametrize("beta_first", [True, False])
def test_a_former_interruption_never_comes_back_as_time_passes(outbid, status, beta_first):
    """Les personnes qui suivent la vente sont prévenues de chaque changement : il n'y en a qu'un, « passée »."""
    readings = [
        lambda: outbid.reread_detail(page(ALPHA, sale_date=HELD, status=status)),
        lambda: outbid.read(OUTBID),
        lambda: outbid.read(page(ALPHA, sale_date=HELD, status=status)),
        lambda: outbid.reread_detail(OUTBID),
    ]
    seen = [_schedule(outbid.stored())]
    # Avant l'audience, le matin même, le soir même, le lendemain, un mois après.
    for days, hours in ((10, 0), (58, 0), (58, 12), (59, 0), (88, 0)):
        with time_machine.travel(TODAY + timedelta(days=days, hours=hours), tick=False):
            for read in readings[::-1] if beta_first else readings:
                seen.append(_schedule(read()))
    changes = [seen[0], *(after for before, after in pairwise(seen) if after != before)]
    assert changes == [("upcoming", NEW_DAY), ("past", NEW_DAY)]


@pytest.mark.parametrize("status", ["cancelled", "withdrawn", "postponed"])
@pytest.mark.parametrize("interrupted_date", [OLD, None])
def test_an_interruption_left_aside_does_not_come_back_once_its_hearing_has_passed(status, interrupted_date):
    catalogue = Catalogue()
    interruption, new_date = page(ALPHA, status=status, sale_date=interrupted_date), page(BETA, sale_date=NEW)
    for reading in (page(ALPHA), page(BETA), new_date):
        catalogue.read(reading)
    for days in (0, 29, 31, 57):
        with time_machine.travel(TODAY + timedelta(days=days), tick=False):
            for reading in (interruption, new_date):
                assert _schedule(catalogue.read(reading)) == ("upcoming", NEW_DAY)


def test_a_former_postponement_keeps_its_behaviour_as_time_passes(outbid):
    for days in (10, 58, 59, 88):
        with time_machine.travel(TODAY + timedelta(days=days, hours=12), tick=False):
            outbid.read(page(ALPHA, sale_date=HELD, status="postponed"))
            expected = "upcoming" if days < 58 else "past"
            assert _schedule(outbid.read(OUTBID)) == (expected, NEW_DAY)
            assert _schedule(outbid.reread_detail(page(ALPHA, sale_date=HELD, status="postponed"))) == (
                expected, NEW_DAY
            )


def test_a_result_of_the_new_hearing_beats_the_interruption_of_the_former_one(outbid):
    withdrawn = page(ALPHA, sale_date=HELD, status="withdrawn")
    with time_machine.travel(TODAY + timedelta(days=59), tick=False):
        sold = {**OUTBID, "status": "adjudicated", "adjudication_price_eur": "150000"}
        for _ in range(2):
            outbid.reread_detail(withdrawn)
            sale = outbid.read(sold)
            assert (*_schedule(sale), _hammer(sale)) == ("adjudicated", NEW_DAY, 150000)
        assert _schedule(outbid.reread_detail(withdrawn)) == ("adjudicated", NEW_DAY)


@pytest.mark.parametrize("status", ["cancelled", "withdrawn"])
@pytest.mark.parametrize(("gap", "expected"), [(1, None), (9, None), (10, ("past", day_in(-10)))])
def test_a_passed_date_less_than_ten_days_later_is_the_interrupted_hearing(monkeypatch, status, gap, expected):
    monkeypatch.setattr("src.sale_finalization.finalize_sale_for_app", lambda sale, **_kwargs: None)
    interrupted = page(ALPHA, sale_date=hearing(-20), status=status)
    for first, second in ((ALPHA, BETA), (BETA, ALPHA)):
        pages = {ALPHA: interrupted, BETA: page(BETA, sale_date=hearing(gap - 20))}
        catalogue = Catalogue()
        catalogue.read(pages[first])
        for url in (second, first, second):
            assert _schedule(catalogue.read(pages[url])) == (expected or (status, day_in(-20)))


def test_an_interruption_of_the_last_hearing_counts_whatever_the_older_date_of_the_other_source():
    catalogue = Catalogue()
    catalogue.read(page(BETA, sale_date=hearing(-60)))
    for _ in range(2):
        assert catalogue.read(page(ALPHA, sale_date=HELD, status="withdrawn")).status == "withdrawn"
        assert catalogue.read(page(BETA, sale_date=hearing(-60))).status == "withdrawn"


def test_two_sources_closing_one_hearing_a_day_apart_keep_its_price(outbid):
    outbid.reread_detail(_result(hearing(-3)))
    sale = outbid.read(page(BETA, sale_date=hearing(-2), status="adjudicated"))
    assert (sale.status, _hammer(sale)) == ("adjudicated", 120000)


# --- le prix d'adjudication est celui de l'audience retenue ----------------------------------------------------------


def _hammer(sale):
    return sale.adjudication_price_eur


def _price_kept_by_alpha(catalogue):
    readings = {item["source_url"]: item["reading"]["facts"] for item in catalogue.row["observations"]}
    return readings[ALPHA].get("adjudication_price_eur")


@pytest.mark.parametrize("result_first", [True, False])
def test_the_price_of_the_first_hearing_is_not_the_one_of_the_outbid_sale(monkeypatch, result_first):
    monkeypatch.setattr("src.sale_finalization.finalize_sale_for_app", lambda sale, **_kwargs: None)
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, sale_date=HELD))
    catalogue.read(page(BETA, sale_date=HELD))
    if result_first:
        assert _hammer(catalogue.reread_detail(_result(HELD))) == 120000
    catalogue.read(OUTBID)
    for _ in range(2):
        assert _hammer(catalogue.reread_detail(_result(HELD))) is None
        assert _hammer(catalogue.read(OUTBID)) is None
    # La base reçoit un vide explicite, et le prix constaté reste dans l'observation de sa source.
    assert catalogue.row["adjudication_price_eur"] is None
    assert Decimal(_price_kept_by_alpha(catalogue)) == 120000


@pytest.mark.parametrize("second_hearing", [NEW, hearing(-1)])
def test_a_recomputed_row_does_not_take_the_price_back_from_the_page(monkeypatch, second_hearing):
    monkeypatch.setattr("src.sale_finalization.finalize_sale_for_app", lambda sale, **_kwargs: None)
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, sale_date=hearing(-60)))
    catalogue.read(page(BETA, sale_date=second_hearing))
    # La surenchère, même passée sans résultat publié, ne prend pas le prix de la première audience.
    stored = catalogue.reread_detail(_result(hearing(-60)))
    recomputed = sale_from_storage_row(catalogue.row)
    assert _hammer(stored) is None and _hammer(recomputed) is None
    assert _schedule(recomputed) == _schedule(stored)


@pytest.mark.parametrize("by_alpha", [True, False])
def test_a_new_result_replaces_the_one_of_the_former_hearing(monkeypatch, by_alpha):
    monkeypatch.setattr("src.sale_finalization.finalize_sale_for_app", lambda sale, **_kwargs: None)
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, sale_date=hearing(-60)))
    catalogue.read(page(BETA, sale_date=HELD))
    assert _hammer(catalogue.reread_detail(_result(hearing(-60)))) is None
    if by_alpha:
        sale = catalogue.reread_detail(_result(HELD, "150 000"))
    else:
        sale = catalogue.read(page(BETA, sale_date=HELD, status="adjudicated", adjudication_price_eur="150000"))
    assert (_schedule(sale), _hammer(sale)) == (("adjudicated", day_in(-1)), 150000)
    assert "result_of_another_hearing" not in sale.raw_payload


def test_a_result_without_a_date_keeps_its_price(outbid):
    assert _hammer(outbid.reread_detail(_result(None))) == 120000
    outbid.row["adjudication_price_eur"] = None
    assert _hammer(outbid.read(OUTBID)) == 120000


@pytest.mark.parametrize("beta_date", [HELD, None])
def test_the_first_price_comes_back_when_the_outbid_hearing_is_withdrawn(outbid, beta_date):
    assert _hammer(outbid.reread_detail(_result(HELD))) is None
    sale = outbid.read(page(BETA, sale_date=beta_date))
    assert (_schedule(sale), _hammer(sale)) == (("adjudicated", day_in(-1)), 120000)
    assert "result_of_another_hearing" not in sale.raw_payload


def test_a_card_announcing_a_new_hearing_leaves_the_former_result_behind(outbid):
    outbid.reread_detail(_result(HELD))
    card = {**page(ALPHA, sale_date=NEW), "_known_unchanged": True}
    assert _hammer(outbid.read(card)) is None


def test_two_rows_merged_in_memory_follow_the_same_rule():
    sold = normalize_sale(_result(HELD))
    merged = _merge_into(sold, normalize_sale(OUTBID), confidence="source_url")
    assert (_schedule(merged), _hammer(merged)) == (("upcoming", NEW_DAY), None)


# --- une date momentanément absente ---------------------------------------------------------------------------------


def test_a_date_back_after_an_absence_does_not_cancel_the_change_of_the_other_source():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA))
    catalogue.read(page(BETA))
    assert _schedule(catalogue.read(page(BETA, sale_date=NEW))) == ("upcoming", NEW_DAY)
    catalogue.read(page(ALPHA, sale_date=None))
    catalogue.read(page(ALPHA, sale_date=None))
    assert _schedule(catalogue.read(page(ALPHA))) == ("upcoming", NEW_DAY)


def test_a_date_only_its_source_gave_leaves_then_comes_back():
    catalogue = Catalogue()
    catalogue.read(page(BETA))
    catalogue.read(page(ALPHA, sale_date=NEW))
    assert _schedule(catalogue.read(page(ALPHA, sale_date=None))) == ("upcoming", OLD_DAY)
    assert _schedule(catalogue.read(page(ALPHA, sale_date=NEW))) == ("upcoming", NEW_DAY)

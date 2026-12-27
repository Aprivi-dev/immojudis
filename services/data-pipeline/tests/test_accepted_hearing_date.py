"""Date d'audience reçue d'un contact et acceptée : elle tient tant que les sites répètent ce qu'ils affichaient alors."""

from __future__ import annotations

from collections.abc import Callable
from datetime import datetime, timedelta

import pytest
import time_machine
from merged_sale_rounds import TODAY, Published, day, day_in, hearing, page

from src.admission import catalogue_expiry_deadline, retention_deadline
from src.dedupe import merge_duplicate_sales
from src.models import AuctionSale
from src.publication_identity import merge_revision
from src.sale_finalization import settle_merged_facts
from src.timestamps import KEPT_UNTIL, NEW_HEARING, SALE_DATE_ROLE

ALPHA, BETA = "https://avoventes.fr/enchere/1001", "https://www.licitor.com/annonce/1/2/vente/1002.html"
GAMMA = "https://www.vench.fr/vente-1.html"
FACTS = "information_agent_verified_facts"


def _alpha(days: int | None = 8, **facts: object) -> dict:
    return page(ALPHA, sale_date=hearing(days) if days else None, **facts)


def _beta(days: int | None = 8, **facts: object) -> dict:
    return page(BETA, sale_date=hearing(days) if days else None, **facts)


def _window(closes: int) -> dict:
    return {"source_sale_schedule": {"opens_at": f"{day_in(8)}T08:00:00+00:00", "closes_at": f"{day_in(closes)}T08:00:00+00:00"}}


def accept(row: dict, days: int, *, received: str = "2026-01-01T10:00:00+00:00") -> None:
    """Ce que la base écrit à l'acceptation (migration 20270104155000) pour un autre jour."""
    payload = row["raw_payload"]
    schedule = payload.get("source_sale_schedule")
    row["sale_date"] = f"{day_in(days)}T00:00:00+00:00"
    payload["date_precision"] = "day"
    if row["status"] == "postponed":
        payload[SALE_DATE_ROLE] = NEW_HEARING
    if not (schedule and schedule["opens_at"][:10] <= day_in(days) <= schedule["closes_at"][:10]):
        payload.pop("source_sale_schedule", None)
        payload.pop(KEPT_UNTIL, None)
        for procedure in (row["sale_procedure"], payload["sale_procedure"], payload["source_blocks"]["sale_procedure"]):
            for key in ("sale_window", "sale_session"):
                procedure.pop(key, None)
    payload.setdefault(FACTS, {})["sale_date"] = {
        "value": {"value": day_in(days)}, "display_value": "jour", "fact_id": f"fait-{days}", "received_at": received,
        "source": "professional_email", "recipient_kind": "source_lawyer",
    }


def _accepted(*pages: dict, days: int = 40) -> Published:
    catalogue = Published()
    for raw in pages:
        catalogue.read(raw)
    accept(catalogue.row, days)
    return catalogue


def _protected(sale: AuctionSale) -> bool:
    return "sale_date" in sale.raw_payload.get(FACTS, {})


def test_a_site_that_repeats_the_former_date_does_not_bring_it_back() -> None:
    catalogue = _accepted(_alpha())
    for raw in (_alpha(), _alpha(title="Appartement rénové"), _alpha()):
        sale = catalogue.read(raw)

        assert (day(sale), sale.status) == (day_in(40), "upcoming")
        assert sale.raw_payload["date_precision"] == "day" and KEPT_UNTIL not in sale.raw_payload
        # Minuit de Paris après le jour accepté, puis 24 heures.
        assert catalogue_expiry_deadline(sale).date().isoformat() == day_in(40)
        assert retention_deadline(sale).date().isoformat() == day_in(41)


def test_it_holds_when_the_facts_of_a_sale_of_two_sources_are_derived_again() -> None:
    catalogue = _accepted(_alpha(**_window(20)), _beta())
    sale = catalogue.read(_beta())
    before = sale.model_copy(deep=True)

    settle_merged_facts(sale)

    assert (day(sale), sale.status) == (day(before), before.status) == (day_in(40), "upcoming")
    assert _protected(sale) and KEPT_UNTIL not in sale.raw_payload
    assert "closes_at" not in str(sale.sale_procedure)


def test_the_detail_task_keeps_it_too() -> None:
    catalogue = _accepted(_alpha())

    assert day(catalogue.reread_detail(_alpha())) == day_in(40)
    assert day(catalogue.reread_detail(_alpha(title="Appartement rénové"))) == day_in(40)
    assert day(catalogue.reread_detail(_alpha(20))) == day_in(20)


def test_it_still_holds_once_the_former_date_has_passed() -> None:
    catalogue = _accepted(_alpha())
    with time_machine.travel(TODAY + timedelta(days=9), tick=False):
        sale = catalogue.reread_detail(_alpha(title="Appartement rénové"))

    assert (day(sale), sale.status) == (day_in(40), "upcoming")


@pytest.mark.parametrize("days", [5, 40])
@pytest.mark.parametrize("closes", [20, 12])
def test_the_former_window_does_not_come_back(closes: int, days: int) -> None:
    catalogue = _accepted(_alpha(**_window(closes)), days=days)
    sale = catalogue.read(_alpha(**_window(closes)))

    assert day(sale) == day_in(days)
    assert "closes_at" not in str(sale.sale_procedure) + str({**sale.raw_payload, "observations": None})
    assert KEPT_UNTIL not in sale.raw_payload


def test_a_day_inside_the_window_keeps_the_window() -> None:
    catalogue = _accepted(_alpha(**_window(20)), days=12)
    before = catalogue.stored()
    sale = catalogue.read(_alpha(**_window(20)))

    assert day(sale) == day_in(12)
    assert sale.sale_procedure["sale_session"] == before.sale_procedure["sale_session"]
    assert sale.raw_payload[KEPT_UNTIL] == before.raw_payload[KEPT_UNTIL]


@pytest.mark.parametrize("facts", [{"sale_date": hearing(20)}, {"sale_date": hearing(5)}, _window(30)])
def test_another_date_or_window_from_the_site_takes_over(facts: dict) -> None:
    ordinary, catalogue = Published(), _accepted(_alpha())
    ordinary.read(_alpha())
    changed = _alpha() | facts
    expected, sale = ordinary.read(changed), catalogue.read(changed)

    assert (sale.sale_date, sale.status) == (expected.sale_date, expected.status)
    assert sale.sale_procedure.get("sale_session") == expected.sale_procedure.get("sale_session")
    assert sale.raw_payload.get(KEPT_UNTIL) == expected.raw_payload.get(KEPT_UNTIL)
    assert not _protected(sale)
    # Définitif : revenir à l'ancienne date est encore une publication du site.
    assert day(catalogue.read(_alpha())) == day_in(8)


def test_the_accepted_date_published_by_the_site_brings_its_time() -> None:
    catalogue = _accepted(_alpha())
    sale = catalogue.read(_alpha(40))

    assert day(sale) == day_in(40) and sale.sale_date.hour != 0
    assert sale.raw_payload.get("date_precision") != "day"
    # Le site l'a confirmée, puis en publie une autre : la sienne.
    assert day(catalogue.read(_alpha(8))) == day_in(8)


@pytest.mark.parametrize("status", ["cancelled", "withdrawn"])
def test_an_interruption_published_by_the_site_still_hides_the_sale(status: str) -> None:
    catalogue = _accepted(_alpha())
    sale = catalogue.read(_alpha(status=status))

    assert (day(sale), sale.status) == (day_in(40), status)
    # La mention disparaît : la date acceptée vaut toujours.
    sale = catalogue.read(_alpha())
    assert (day(sale), sale.status) == (day_in(40), "upcoming")


def test_a_postponement_takes_the_accepted_date_as_its_new_hearing() -> None:
    catalogue = _accepted(_alpha(status="postponed"))
    for raw in (_alpha(status="postponed"), _alpha(None, status="postponed")):
        sale = catalogue.read(raw)
        assert (day(sale), sale.status, sale.raw_payload[SALE_DATE_ROLE]) == (day_in(40), "postponed", NEW_HEARING)

    sale = catalogue.read(_alpha(20))
    assert (day(sale), sale.status) == (day_in(20), "upcoming")


def test_the_result_of_the_former_hearing_does_not_close_the_new_one() -> None:
    catalogue = _accepted(_alpha())
    with time_machine.travel(TODAY + timedelta(days=9), tick=False):
        sale = catalogue.read(_alpha(status="adjugé", adjudication_price_eur="150000"))

    assert (day(sale), sale.status, sale.adjudication_price_eur) == (day_in(40), "upcoming", None)


def test_a_site_without_a_date_keeps_the_accepted_one_until_it_gives_its_own() -> None:
    catalogue = _accepted(_alpha(None))

    assert day(catalogue.read(_alpha(None, title="Appartement rénové"))) == day_in(40)
    assert day(catalogue.read(_alpha(20))) == day_in(20)


@pytest.mark.parametrize("undated_first", [True, False])
@pytest.mark.parametrize("undated", [_alpha, _beta])
def test_a_site_without_a_date_that_gives_the_former_one_changes_nothing(undated: Callable, undated_first: bool) -> None:
    dated = _beta if undated is _alpha else _alpha
    pages = [undated(None), dated()]
    catalogue = _accepted(*(pages if undated_first else reversed(pages)))

    for raw in (undated(8), dated(), undated(8)):
        assert day(catalogue.read(raw)) == day_in(40)
    assert day(catalogue.read(undated(20))) == day_in(20)


def test_a_site_without_a_date_that_gives_a_passed_one_changes_nothing() -> None:
    catalogue = _accepted(_alpha(None), _beta())
    late = _alpha(3)
    with time_machine.travel(TODAY + timedelta(days=5), tick=False):
        assert day(catalogue.read(late)) == day_in(40)


def test_a_page_that_loses_its_date_publishes_no_other() -> None:
    catalogue = _accepted(_alpha())

    assert day(catalogue.read(_alpha(None))) == day_in(40)
    assert day(catalogue.read(_alpha())) == day_in(40)


# --- plusieurs sources --------------------------------------------------------------------------------------


@pytest.mark.parametrize("days", [5, 40])
def test_every_site_may_repeat_its_own_former_date(days: int) -> None:
    catalogue = _accepted(_alpha(8), _beta(10), days=days)
    for raw in (_beta(10), _alpha(8), _alpha(8, title="Appartement rénové"), _beta(10, title="Bel appartement")):
        sale = catalogue.read(raw)
        assert (day(sale), sale.status) == (day_in(days), "upcoming")


def test_one_site_that_changes_its_date_is_enough() -> None:
    catalogue = _accepted(_alpha(), _beta())
    catalogue.read(_alpha())
    sale = catalogue.read(_beta(20))

    assert day(sale) == day_in(20) and not _protected(sale)
    assert day_in(40) not in str(sale.raw_payload["source_conflicts"])


@pytest.mark.parametrize("order", [(_alpha(), _beta(40)), (_beta(40), _alpha())])
def test_the_site_that_confirms_the_date_gives_its_time_and_the_late_one_changes_nothing(order: tuple[dict, dict]) -> None:
    catalogue = _accepted(_alpha(), _beta())
    for raw in (*order, _alpha()):
        sale = catalogue.read(raw)

    assert day(sale) == day_in(40) and sale.sale_date.hour != 0


@pytest.mark.parametrize(("accepted", "first_seen", "shown"), [
    (40, 8, 40),  # l'ancienne date
    (40, 20, 20),  # à venir et jamais affichée : une nouvelle date, même plus proche
    (40, 60, 60),  # plus tardive : une nouvelle date
    (5, 8, 5),  # l'ancienne date, plus tardive que la date avancée
    (5, 30, 30),
])
def test_a_site_added_later_counts_when_its_date_is_new(accepted: int, first_seen: int, shown: int) -> None:
    sale = _accepted(_alpha(), days=accepted).read(_beta(first_seen))

    assert day(sale) == day_in(shown)


def test_a_former_reading_that_is_lost_does_not_drop_the_answer() -> None:
    catalogue = _accepted(_alpha())
    catalogue.lose_reading(ALPHA)

    assert day(catalogue.read(_alpha(title="Appartement rénové"))) == day_in(40)
    # Ce passage a de nouveau enregistré ce que dit le site.
    assert day(catalogue.read(_alpha(20))) == day_in(20)


def test_a_card_read_without_its_page_keeps_the_former_window_of_the_site() -> None:
    catalogue = _accepted(_alpha(**_window(20)))
    card = {**_alpha(), "_detail_fetch_failed": True}
    del card["source_detail_status"]

    assert day(catalogue.read(card)) == day_in(40)
    assert day(catalogue.read(_alpha(**_window(20)))) == day_in(40)


def test_a_site_added_later_with_a_passed_date_changes_nothing() -> None:
    catalogue = _accepted(_alpha())
    late = _beta(3)
    with time_machine.travel(TODAY + timedelta(days=5), tick=False):
        assert day(catalogue.read(late)) == day_in(40)


def test_the_former_date_stays_known_once_a_site_has_confirmed_the_answer() -> None:
    catalogue = _accepted(_alpha())
    catalogue.read(_alpha(40))

    assert day(catalogue.read(_beta(8))) == day_in(40)


def test_a_confirmation_does_not_move_the_cancelled_hearing_of_another_site() -> None:
    ordinary, catalogue = Published(), _accepted(_alpha(10, status="cancelled"))
    ordinary.read(_alpha(10, status="cancelled"))
    for raw in (_beta(40), page(GAMMA, source_name="vench", sale_date=hearing(20))):
        expected, sale = ordinary.read(raw), catalogue.read(raw)

    assert (day(sale), sale.status) == (day(expected), expected.status) and not _protected(sale)


@pytest.mark.parametrize("status", ["cancelled", "withdrawn"])
def test_a_report_already_known_is_not_forgotten(status: str) -> None:
    catalogue = _accepted(_alpha(), _beta(status=status), _alpha(20))
    for raw in (_alpha(20), _beta(status=status), _alpha(20, title="Appartement rénové")):
        sale = catalogue.read(raw)
        assert (day(sale), sale.status) == (day_in(40), "upcoming")


def test_a_site_that_drops_the_confirmed_date_gives_back_the_ordinary_couple() -> None:
    catalogue = _accepted(_alpha(status="cancelled"), _beta(20))
    assert day(catalogue.read(_beta(40))) == day_in(40)
    sale = catalogue.read(_beta(20))

    assert (day(sale), sale.status) == (day_in(20), "upcoming")


def test_the_same_window_may_be_missing_from_one_reading() -> None:
    catalogue = _accepted(_alpha(**_window(20)))
    for raw in (_alpha(), _alpha(**_window(20)), _alpha(None), _alpha(**_window(20))):
        assert day(catalogue.read(raw)) == day_in(40)
    assert not _protected(catalogue.read(_alpha(**_window(30))))


@pytest.mark.parametrize("empty", [True, False], ids=["no observation", "reading lost"])
def test_a_new_date_is_seen_even_when_the_former_reading_is_lost(empty: bool) -> None:
    catalogue = _accepted(_alpha())
    if empty:
        catalogue.row["observations"] = []
    else:
        catalogue.lose_reading(ALPHA)

    assert day(catalogue.read(_alpha(20))) == day_in(20)


def test_without_any_trace_of_the_former_date_the_answer_is_kept_then_compared() -> None:
    catalogue = _accepted(_alpha())
    catalogue.lose_reading(ALPHA)
    del catalogue.row["raw_payload"]["sale_date"]

    for _ in range(2):
        assert day(catalogue.read(_alpha(20))) == day_in(40)
    assert day(catalogue.read(_alpha(30))) == day_in(30)


def test_a_partial_reading_does_not_shorten_the_guard() -> None:
    catalogue = _accepted(_alpha(**_window(20)), days=12)
    sale = catalogue.read(_alpha())

    assert day(sale) == day_in(12)
    assert retention_deadline(sale).date().isoformat() == day_in(21)


# --- écriture répétée, retrait, doublons ----------------------------------------------------------------------


def test_a_sale_already_merged_can_be_published_again() -> None:
    catalogue = _accepted(_alpha())
    merged = catalogue.read(_alpha())

    assert day(merge_revision(catalogue.stored(), merged)) == day_in(40)


@pytest.mark.parametrize("others", [[], [_beta()]], ids=["alone", "merged"])
def test_a_withdrawn_answer_no_longer_holds_the_date(others: list[dict]) -> None:
    catalogue = _accepted(_alpha(), *others)
    in_memory = catalogue.read(_alpha())
    del catalogue.row["raw_payload"][FACTS]["sale_date"]

    # Même quand la collecte en cours porte encore la réponse.
    assert not _protected(merge_revision(catalogue.stored(), in_memory))
    assert day(catalogue.read(_alpha())) == day_in(8)


def test_an_answer_already_replaced_by_a_site_does_not_come_back() -> None:
    catalogue = _accepted(_alpha(), _beta())
    catalogue.row["sale_date"] = catalogue.reading(_beta(20)).sale_date.isoformat()

    assert day(catalogue.read(_beta(20))) == day_in(20)
    assert day(catalogue.read(_beta(20))) == day_in(20)


def test_an_unreadable_answer_changes_nothing() -> None:
    catalogue = _accepted(_alpha())
    catalogue.row["raw_payload"][FACTS]["sale_date"]["value"] = "bientôt"

    assert day(catalogue.read(_alpha())) == day_in(8)


def _row(raw: dict, sale_id: str) -> Published:
    catalogue = Published()
    catalogue.read(raw)
    catalogue.row["id"] = sale_id
    return catalogue


@pytest.mark.parametrize("answered_first", [True, False])
def test_duplicates_keep_the_answer_received_by_either(answered_first: bool) -> None:
    alpha, beta = _row(_alpha(description="Appartement de trois pièces avec balcon"), "a"), _row(_beta(), "b")
    answered = alpha if answered_first else beta
    accept(answered.row, 40)

    [sale] = merge_duplicate_sales([alpha.stored(), beta.stored()])

    assert day(sale) == day_in(40) and _protected(sale)
    if sale.id != answered.row["id"]:
        # Le dossier part avec l'autre fiche : seule la date suit.
        trace = sale.raw_payload[FACTS]["sale_date"]
        assert trace.keys() == {"value", "received_at", "shown_at_acceptance"} and trace["value"] == {"value": day_in(40)}
    merged = Published()
    merged.store(sale)
    for raw in (_beta(), _alpha(title="Appartement rénové")):
        assert day(merged.read(raw)) == day_in(40)


def test_duplicates_keep_the_last_answer() -> None:
    alpha, beta = _row(_alpha(), "a"), _row(_beta(), "b")
    accept(alpha.row, 40, received="2026-01-02T10:00:00+00:00")
    accept(beta.row, 50, received="2026-01-01T23:00:00+00:00")

    [sale] = merge_duplicate_sales([alpha.stored(), beta.stored()])

    assert day(sale) == day_in(40)


def test_an_older_answer_does_not_replace_the_one_carried_by_a_merge() -> None:
    alpha, beta, gamma = (_row(raw, name) for raw, name in (
        (_alpha(description="Appartement de trois pièces avec balcon"), "a"), (_beta(), "b"),
        (page(GAMMA, source_name="vench", sale_date=hearing(8)), "c"),
    ))
    accept(beta.row, 40, received="2026-01-02T10:00:00+00:00")
    [merged] = merge_duplicate_sales([alpha.stored(), beta.stored()])
    accept(gamma.row, 50, received="2026-01-01T10:00:00+00:00")

    [sale] = merge_duplicate_sales([merged, gamma.stored()])

    assert day(sale) == day_in(40)


def test_a_merged_listing_with_a_new_date_ends_the_protection() -> None:
    alpha, other = _row(_alpha(), "a"), _row(page(GAMMA, source_name="vench", sale_date=hearing(12)), "b")
    # Deux fiches du même jour, dont l'une a un second site qui annonce une autre date.
    other.read(_beta(10))
    assert day(other.read(page(GAMMA, source_name="vench", sale_date=hearing(8)))) == day_in(8)
    accept(alpha.row, 40)

    [sale] = merge_duplicate_sales([alpha.stored(), other.stored()])

    # La règle ordinaire choisit entre les deux ; le désaccord prolonge la garde.
    assert day(sale) == day_in(8) and not _protected(sale)
    assert retention_deadline(sale).date().isoformat() > day_in(38)


def test_the_date_is_a_day_without_a_time() -> None:
    sale = _accepted(_alpha()).read(_alpha())

    assert sale.sale_date == datetime.fromisoformat(f"{day_in(40)}T00:00:00+00:00")

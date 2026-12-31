"""Une vente annulée, masquée, exclue ou retirée ne revient pas en ligne par la page d'un autre site."""

from __future__ import annotations

import pytest
from merged_sale_rounds import hearing
from psycopg.types.json import Jsonb
from test_base_echo_postgres import base as base
from test_run_twins import AVOVENTES, LAWYER, LICITOR, STREET, SURFACE, page
from test_run_twins_postgres import _finish, _rows
from test_run_twins_postgres import new_run as new_run

from src.storage import supabase_client as storage

FACTS = {**SURFACE, **LAWYER}
same_or_no_street = pytest.mark.parametrize("other_site", [STREET, {}], ids=["même adresse", "sans voie"])
HELD_BACK = {
    "trace de rétention": "insert into auction_sale_retention_tombstones values (%s, now() + interval '1 year')",
    "pièces exclues de la lecture": "insert into document_reading_exclusions values (%s)",
    "page exclue": "insert into source_detail_exclusions values (%s, true, null)",
}


def _statuses(base) -> list[tuple[set[str], str]]:
    return [(set(row["source_urls"]), row["status"]) for row in _rows(base).values()]


@same_or_no_street
@pytest.mark.parametrize("order", ["annulée d'abord", "même passage", "même passage, annulée en second"])
def test_a_cancelled_sale_stays_one_cancelled_sale(base, new_run, other_site, order) -> None:
    pages = [page(LICITOR, **STREET, **FACTS, status="cancelled"), page(AVOVENTES, **other_site, **FACTS)]
    if order.endswith("second"):
        pages.reverse()
    for run in [pages[:1], pages[1:]] if order == "annulée d'abord" else [pages]:
        _finish(new_run(*run))
    for _ in range(2):
        assert _statuses(base) == [({LICITOR, AVOVENTES}, "cancelled")]
        _finish(new_run(*pages))


def test_a_sale_cancelled_after_its_publication_stays_one_cancelled_sale(base, new_run) -> None:
    _finish(new_run(page(LICITOR, **STREET, **FACTS)))
    _finish(new_run(page(LICITOR, **STREET, **FACTS, status="cancelled")))
    _finish(new_run(page(AVOVENTES, **FACTS)))
    assert _statuses(base) == [({LICITOR, AVOVENTES}, "cancelled")]


def test_a_cancelled_listing_does_not_cancel_the_sale_online_on_another_site(base, new_run) -> None:
    _finish(new_run(page(AVOVENTES, **FACTS)))
    _finish(new_run(page(LICITOR, **STREET, **FACTS, status="cancelled")))
    assert _statuses(base) == [({AVOVENTES}, "upcoming"), ({LICITOR}, "cancelled")]


@same_or_no_street
def test_a_cancelled_sale_comes_back_at_another_date(base, new_run, other_site) -> None:
    _finish(new_run(page(LICITOR, **STREET, **FACTS, status="cancelled")))
    _finish(new_run(page(AVOVENTES, **other_site, **FACTS, sale_date=hearing(60))))
    assert _statuses(base) == [({AVOVENTES}, "upcoming"), ({LICITOR}, "cancelled")]


@same_or_no_street
def test_a_sale_masked_by_a_review_stays_masked(base, new_run, other_site) -> None:
    _finish(new_run(page(LICITOR, **STREET, **FACTS)))
    base.other_writer.execute(
        "update public.auction_sales set status = 'quarantined', raw_payload = raw_payload || %s",
        (Jsonb({"publication_identity_conflict": {"reason": "revue_humaine", "source_url": LICITOR}}),),
    )
    for _ in range(2):
        _finish(new_run(page(AVOVENTES, **other_site, **FACTS)))
        assert _statuses(base) == [({LICITOR, AVOVENTES}, "quarantined")]


@pytest.mark.parametrize("held", HELD_BACK.values(), ids=HELD_BACK)
def test_the_twin_of_an_excluded_and_masked_sale_waits_with_it(base, new_run, held) -> None:
    _finish(new_run(page(LICITOR, **STREET, **FACTS)))
    base.other_writer.execute("update public.auction_sales set status = 'quarantined'")
    base.other_writer.execute(held, (LICITOR,))
    _finish(new_run(page(AVOVENTES, **FACTS)))
    assert _statuses(base) == [({LICITOR}, "quarantined")]


def test_a_withdrawn_site_leaves_the_sale_online_on_the_other(base, new_run) -> None:
    _finish(new_run(page(LICITOR, **STREET, **FACTS)))
    base.other_writer.execute(
        "update public.auction_sales set raw_payload = raw_payload || %s", (Jsonb({"publication_quarantine": "source_withdrawn"}),)
    )
    base.other_writer.execute("insert into auction_source_state values ('licitor', true)")
    _finish(new_run(page(AVOVENTES, **FACTS)))
    assert ({AVOVENTES}, "upcoming") in _statuses(base)


@pytest.mark.parametrize("held", HELD_BACK.values(), ids=HELD_BACK)
@pytest.mark.parametrize("url", [LICITOR, AVOVENTES])
def test_two_new_listings_do_not_join_when_one_is_held_back(base, new_run, held, url) -> None:
    base.other_writer.execute(held, (url,))
    for _ in range(2):
        _finish(new_run(page(LICITOR, **STREET, **FACTS), page(AVOVENTES, **FACTS)))
        assert all(len(row["source_urls"]) == 1 for row in _rows(base).values())
        if "tombstones" in held:
            assert [row["source_url"] for row in _rows(base).values()] == list({LICITOR, AVOVENTES} - {url})


def test_a_database_that_does_not_answer_leaves_the_pairs_to_the_publication(monkeypatch) -> None:
    def fail(*_args, **_kwargs):
        raise OSError

    settings = {"supabase_url": "https://base.test", "supabase_service_role_key": "clé", "supabase_db_url": "postgresql://base"}
    monkeypatch.setattr(storage, "load_settings", lambda: settings)
    monkeypatch.setattr(storage, "_postgres_connect", fail)
    assert storage.pairs_free_to_join([(None, None)]) == []
    settings["supabase_url"] = None
    assert storage.pairs_free_to_join([(None, None)]) == [(None, None)]

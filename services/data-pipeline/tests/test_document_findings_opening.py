"""Ouverture des constats : chaque vente lue une fois par une seule voie, risques réécrits, essai à blanc éteinte."""

from __future__ import annotations

import json
from collections.abc import Iterator

import psycopg
import pytest

from src import document_findings_opening, document_findings_pass
from src.document_findings_opening import LANES, _added, open_findings
from src.document_findings_synthesis import SYNTHESIS_VOTES
from src.storage import supabase_client
from tests.sale_reading_base import disposable_base
from tests.test_document_findings_pass import ASBESTOS, OCCUPIED, Model
from tests.test_sale_risk_readings import RiskBase


@pytest.fixture
def base(monkeypatch) -> Iterator[RiskBase]:
    monkeypatch.setenv("DOCUMENT_FINDINGS_ENABLED", "true")
    with disposable_base(RiskBase) as base:
        monkeypatch.setattr(supabase_client, "connect", lambda *_, **__: psycopg.connect(base.url))
        monkeypatch.setattr(document_findings_opening, "direct_database_url", lambda _: base.url)
        yield base


def test_every_sale_is_read_once_by_one_lane_and_its_risks_follow(base):
    for index in range(12):
        base.sale(f"vente-{index}", f"Lot {index}. {ASBESTOS}")
    model = Model()
    options = {"reader": model, "max_sales": 100, "budget_seconds": 3000.0}
    counts = open_findings(base.url, **options)
    assert (counts["due"], counts["read"], counts["outcomes"]) == (12, 12, {"read": 12})
    assert counts["ai_calls"] == len(model.prompts) + len(model.syntheses) == 12 * (1 + SYNTHESIS_VOTES)
    assert counts["risks"] == {"rewritten": 12}
    assert set(map(tuple, base.risks().values())) == {("amiante",)}
    # Relancée, ou suivie d'un passage planifié : rien n'est payé une seconde fois.
    assert open_findings(base.url, **options)["due"] == base.run(model)["due"] == 0
    assert len(model.prompts) == 12


def test_a_sale_taken_by_another_pass_is_not_paid_twice(base, monkeypatch):
    base.sale("maison", OCCUPIED)
    other = Model()
    read_pages = document_findings_pass.pages_to_read

    def taken_meanwhile(*args, **kwargs):
        # L'autre passage lit la vente entre la lecture de sa ligne et le premier appel.
        monkeypatch.setattr(document_findings_pass, "pages_to_read", read_pages)
        base.run(other)
        return read_pages(*args, **kwargs)

    monkeypatch.setattr(document_findings_pass, "pages_to_read", taken_meanwhile)
    model = Model()
    assert base.run(model)["outcomes"] == {}
    assert (len(other.prompts), model.prompts, base.outcomes()) == (1, [], {"maison": "read"})


def test_switched_off_the_command_only_estimates(base, monkeypatch, capsys):
    monkeypatch.setenv("DOCUMENT_FINDINGS_ENABLED", "false")
    monkeypatch.setattr(document_findings_opening, "haiku_reader", lambda: pytest.fail("aucun appel"))
    base.sale("maison", OCCUPIED)
    assert document_findings_opening.main([]) == 0
    counts = json.loads(capsys.readouterr().out)
    assert (counts["dry_run"], counts["ai"]["sales"], base.outcomes()) == (True, 1, {})
    assert 0 < counts["ai"]["expected_eur"] < counts["ai"]["maximum_eur"]


def test_switched_on_without_a_key_the_command_fails(base, monkeypatch, capsys):
    monkeypatch.setattr(document_findings_opening, "haiku_reader", lambda: None)
    base.sale("maison", OCCUPIED)
    assert document_findings_opening.main(["--budget-minutes", "20"]) == 1
    assert json.loads(capsys.readouterr().out)["stopped"] == {"ai_unavailable": 1}


@pytest.mark.parametrize("limit,lanes", [(1, [1]), (3, [1, 1, 1]), (6, [2, 2, 1, 1]), (20, [5, 5, 5, 5])])
def test_the_limit_is_never_exceeded(base, monkeypatch, limit, lanes):
    asked = []
    monkeypatch.setattr(
        document_findings_opening, "run_pass", lambda *_, max_sales, lane, **__: asked.append((lane, max_sales)) or {}
    )
    open_findings(base.url, reader=None, max_sales=limit, budget_seconds=60.0)
    assert sorted(asked) == [((index, len(lanes)), share) for index, share in enumerate(lanes)]


def test_a_lost_connection_keeps_the_counts_of_the_readings(base, monkeypatch, capsys):
    base.sale("maison", OCCUPIED)
    monkeypatch.setattr(document_findings_opening, "haiku_reader", Model)
    connections = []

    def lost(connection, *_, **__):
        connections.append(connection)
        connection.close()
        raise psycopg.OperationalError("coupure")

    monkeypatch.setattr(document_findings_opening, "rewrite_outdated_risks", lost)
    monkeypatch.setattr(document_findings_opening, "_REWRITE_EVERY_SECONDS", 0.0)
    assert document_findings_opening.main(["--budget-minutes", "20"]) == 1
    counts = json.loads(capsys.readouterr().out)
    assert (counts["outcomes"], counts["failed"]) == ({"read": 1}, {"OperationalError": len(connections)})
    assert len(set(map(id, connections))) == len(connections) > 1


def test_the_counts_of_the_lanes_are_added():
    lanes = [{"read": 2, "outcomes": {"read": 2}, "stopped": "budget"}, {"read": 1, "outcomes": {"read": 1}}]
    assert _added(lanes) == {"read": 3, "outcomes": {"read": 3}, "stopped": {"budget": 1}}
    assert LANES > 1

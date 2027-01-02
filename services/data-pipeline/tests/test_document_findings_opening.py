"""Ouverture des constats : chaque vente lue une fois par une seule voie, risques réécrits, essai à blanc éteinte."""

from __future__ import annotations

import json
from collections.abc import Iterator
from contextlib import nullcontext
from typing import Any

import psycopg
import pytest
from fake_publication import NoRows, inside_publication

from src import document_findings_opening, document_findings_pass
from src.asset_normalization import extract_risk_occurrences_from_text, normalize_asset_features
from src.document_findings_opening import LANES, _added, open_findings, try_findings
from src.document_findings_synthesis import SYNTHESIS_VOTES
from src.models import AuctionSale
from src.storage import supabase_client
from tests.sale_reading_base import disposable_base
from tests.test_document_findings_pass import ASBESTOS, OCCUPIED, TABLE, Model
from tests.test_sale_risk_readings import RISK_TABLES, RiskBase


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


def test_a_trial_pays_for_a_few_sales_and_changes_no_risk(base, monkeypatch, capsys):
    monkeypatch.setenv("DOCUMENT_FINDINGS_ENABLED", "false")
    for index in range(3):
        base.sale(f"vente-{index}", ASBESTOS, sale_date=f"2099-01-0{index + 1}")
    base.execute("insert into public.auction_risks(source_url, risk_type, risk_label, severity) values ('vente-0', 'legal', 'bail', 5)")
    base.execute("update public.auction_sales set investment_score = 61")
    untouched = [
        f"select to_jsonb(t) from public.{table} t order by 1"
        for table in ("auction_sales", "judicial_sales", "auction_features", *RISK_TABLES)
    ]
    before = [base.execute(query) for query in untouched]
    model = Model()
    monkeypatch.setattr(document_findings_opening, "haiku_reader", lambda: model)
    assert document_findings_opening.main(["--trial", "--max-sales", "2"]) == 0
    output = capsys.readouterr().out
    counts = json.loads(output)
    assert (counts["trial"], counts["outcomes"], "risks" in counts) == (True, {"read": 2}, False)
    assert "vente-" not in output and ASBESTOS not in output
    assert base.outcomes() == {"vente-0": "read", "vente-1": "read"}
    assert [base.execute(query) for query in untouched] == before

    # Interrupteur toujours éteint : le passage planifié ne fait rien.
    stored = base.execute(f"select to_jsonb(t) from {TABLE} t order by 1")
    assert document_findings_pass.main([]) == 0
    assert json.loads(capsys.readouterr().out) == {"skipped": "DOCUMENT_FINDINGS_ENABLED is off"}
    assert base.execute(f"select to_jsonb(t) from {TABLE} t order by 1") == stored

    # L'ouverture ne paie que la vente qui reste, et réécrit les risques des trois.
    monkeypatch.setenv("DOCUMENT_FINDINGS_ENABLED", "true")
    opened = open_findings(base.url, reader=model, max_sales=100, budget_seconds=3000.0)
    assert (opened["due"], len(model.prompts), opened["risks"]) == (1, 3, {"rewritten": 3})


def test_a_publication_after_a_trial_keeps_the_risks_found_by_words(base, monkeypatch):
    monkeypatch.setenv("DOCUMENT_FINDINGS_ENABLED", "false")
    base.sale("maison", ASBESTOS)
    words = extract_risk_occurrences_from_text(OCCUPIED, "maison", source_kind="pdf")
    monkeypatch.setattr(supabase_client, "_risk_occurrence_rows_for_sale", lambda *_: words)

    def published() -> dict[str, list[tuple]]:
        sale = normalize_asset_features(
            AuctionSale(source_name="source-essai", source_url="maison", title="Maison occupée par un locataire")
        )
        written: dict[str, list[dict[str, Any]]] = {}
        with psycopg.connect(base.url) as db, monkeypatch.context() as patch:

            class Findings(NoRows):
                def execute(self, statement: Any, params: Any = None) -> Any:
                    if "auction_sale_current_document_findings" in str(statement):
                        return db.execute(statement, params)
                    return super().execute(statement, params)

            inside_publication(patch, Findings(), lambda table, rows, _: written.update({table: rows}))
            supabase_client._write_sale_revisions([sale], refresh_last_seen=False)
        [row] = written["auction_sales"]
        return {
            "risks": [(risk["risk_label"], risk["severity"]) for risk in written["auction_risks"]],
            "score": [(row["investment_score"], "risk_reading" in row["raw_payload"])],
        }

    before = published()
    assert before["risks"] == [("occupation", 5)] and before["score"][0][0] is not None
    try_findings(base.url, reader=Model(), max_sales=20, budget_seconds=3000.0)
    assert base.states() == {"maison": {"amiante": "present"}}
    assert published() == before


def test_switched_on_a_trial_is_refused(monkeypatch, capsys):
    monkeypatch.setenv("DOCUMENT_FINDINGS_ENABLED", "true")
    monkeypatch.setattr(supabase_client, "connect", lambda *_, **__: pytest.fail("aucune connexion"))
    monkeypatch.setattr(document_findings_opening, "haiku_reader", lambda: pytest.fail("aucun appel"))
    assert document_findings_opening.main(["--trial"]) == 1
    assert capsys.readouterr().out == "Findings trial refused: DOCUMENT_FINDINGS_ENABLED is on\n"


@pytest.mark.parametrize("arguments,limit", [([], 20), (["--max-sales", "5"], 5), (["--max-sales", "2000"], 50)])
def test_a_trial_reads_fifty_sales_at_most(monkeypatch, arguments, limit):
    monkeypatch.setenv("DOCUMENT_FINDINGS_ENABLED", "false")
    asked = []
    monkeypatch.setattr(document_findings_opening, "direct_database_url", lambda _: "postgresql://unused")
    monkeypatch.setattr(document_findings_opening, "haiku_reader", lambda: None)
    monkeypatch.setattr(supabase_client, "connect", lambda *_, **__: nullcontext())
    monkeypatch.setattr(
        document_findings_opening, "run_pass", lambda *_, max_sales, **__: asked.append(max_sales) or {"stopped": "ai_unavailable"}
    )
    # Sans clé, l'essai finit en erreur.
    assert document_findings_opening.main(["--trial", *arguments]) == 1
    assert asked == [limit]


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

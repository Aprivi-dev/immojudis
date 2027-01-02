"""Réécriture des risques d'après les constats en vigueur, sur une base jetable (``PIPELINE_TEST_DB_URL``, textes inventés)."""

from __future__ import annotations

import json
import re
from collections.abc import Iterator
from types import SimpleNamespace
from typing import Any

import psycopg
import pytest
from fake_publication import NoRows, inside_publication
from sale_table_columns import add_model_columns

from src import sale_risk_readings
from src.asset_normalization import extract_risks, normalize_asset_features
from src.catalogue_lock import catalogue_writer_lock
from src.models import AuctionSale
from src.sale_risk_readings import rewrite_outdated_risks, rewrite_risks_of_sale, set_current_risks
from src.sale_risks import READING_KEY
from src.storage import supabase_client as storage
from tests.sale_reading_base import MIGRATIONS, disposable_base
from tests.test_document_findings_pass import ASBESTOS, OCCUPIED, TABLE, Base

RISK_TABLES = ("auction_risks", "auction_risk_occurrences", "auction_score_factors")
EXCLUDE = "insert into public.document_reading_exclusions(source_url) values ('maison')"


def _risk_table_statements() -> Iterator[str]:
    """Les tables des risques et leurs colonnes, telles que les migrations les créent."""
    names = "|".join(RISK_TABLES)
    pattern = re.compile(
        rf"create table if not exists public\.(?:{names}) \(.*?\n\);"
        rf"|alter table public\.(?:{names})\s+add column if not exists [^;]*;",
        re.S,
    )
    for path in sorted(MIGRATIONS.glob("*.sql")):
        yield from pattern.findall(path.read_text(encoding="utf-8"))


class RiskBase(Base):
    def __init__(self, url: str) -> None:
        super().__init__(url)
        with psycopg.connect(url, autocommit=True) as db:
            add_model_columns(db, "public.auction_sales")
            for statement in _risk_table_statements():
                db.execute(statement)
        self.execute(
            """create table public.judicial_sales(source_url text, investment_score numeric, investment_summary text,
                 score_version text, score_confidence numeric, score_factors jsonb, updated_at timestamptz);
               create table public.auction_features(source_url text, investment_score numeric, investment_summary text,
                 updated_at timestamptz);"""
        )

    def sale(self, name: str, *pages: str, **fields: Any) -> None:
        super().sale(
            name, *pages, description="Maison de quatre pièces avec un jardin.", raw_payload=json.dumps({"garde": 1}),
            quality_flags="[]", source_urls="[]", observations="[]", updated_at="2026-01-01", last_seen_at="2026-01-01",
            **fields,
        )  # fmt: skip
        for table in ("judicial_sales", "auction_features"):
            self.execute(f"insert into public.{table}(source_url) values (%s)", (name,))

    def rewrite(self, **options: Any) -> dict[str, Any]:
        with psycopg.connect(self.url) as db:
            return rewrite_outdated_risks(db, self.url, **{"seconds": 300.0, **options})

    def risks(self) -> dict[str, list[str]]:
        rows = self.execute(
            """select sale.source_url, array_agg(risk.risk_label order by risk.risk_label) filter (where risk.id is not null)
                 from public.auction_sales sale left join public.auction_risks risk using (source_url) group by 1"""
        )
        return {name: labels or [] for name, labels in rows}


@pytest.fixture
def base(monkeypatch) -> Iterator[RiskBase]:
    monkeypatch.setenv("DOCUMENT_FINDINGS_ENABLED", "true")
    with disposable_base(RiskBase) as base:
        yield base


def test_a_judged_sale_is_rewritten_once_and_nothing_else_of_it_changes(base):
    base.sale("maison", ASBESTOS)
    base.execute("insert into public.auction_risks(source_url, risk_type, risk_label, severity) values ('maison', 'legal', 'bail', 5)")
    base.run()
    texts = base.execute("select updated_at from public.auction_extractions")
    kept = "select to_jsonb(s) - '{updated_at,raw_payload,investment_score,investment_summary,score_version,score_confidence,score_factors}'::text[] from public.auction_sales s"
    before = base.execute(kept)
    assert base.rewrite() == {"rewritten": 1}
    assert base.risks() == {"maison": ["amiante"]}
    assert base.execute("select evidence, severity from public.auction_risks") == [(None, 3)]
    assert base.execute("select count(*) from public.auction_risk_occurrences") == [(0,)]
    assert base.execute(kept) == before
    assert base.execute("select updated_at from public.auction_extractions") == texts
    [(payload, moved, score)] = base.execute(
        "select raw_payload, updated_at > '2026-06-01', investment_score from public.auction_sales"
    )
    assert (payload["garde"], moved) == (1, True)
    assert base.execute("select investment_score from public.judicial_sales") == [(score,)]
    assert base.execute("select investment_score from public.auction_features") == [(score,)]
    assert base.execute("select count(*) from public.auction_score_factors where factor_key = 'risques'") == [(1,)]
    assert base.rewrite() == {}


def test_a_sale_that_lost_its_findings_loses_its_risks(base):
    base.sale("maison", OCCUPIED)
    base.run()
    base.rewrite()
    assert base.risks() == {"maison": ["occupation"]}
    base.text("maison", ASBESTOS)
    assert base.rewrite() == {"rewritten": 1}
    assert base.risks() == {"maison": []}
    score = "select investment_score, score_factors, raw_payload ->> 'score_status' from public.auction_sales"
    assert base.execute(score) == [(None, [], "risks_not_judged")]
    assert base.execute("select count(*) from public.auction_score_factors") == [(0,)]


def test_judged_sales_come_first_and_the_others_follow(base):
    base.sale("sans-constat", sale_date="2098-01-01")
    base.sale("jugee", OCCUPIED, sale_date="2099-01-01")
    base.sale("passee", sale_date="2020-01-01")
    base.run()
    with psycopg.connect(base.url) as db:
        assert len(sale_risk_readings._outdated_sales(db)) == 2
        [first, _] = sale_risk_readings._outdated_sales(db)
    assert base.execute("select source_url from public.auction_sales where id = %s", (first,)) == [("jugee",)]
    assert base.rewrite() == {"rewritten": 2}


def test_a_rewriting_that_fails_is_taken_again_by_the_next_pass(base):
    base.sale("cassee", ASBESTOS)
    base.sale("suivante", OCCUPIED)
    base.run()
    base.execute("alter table public.auction_risks add constraint essai check (risk_label <> 'amiante')")
    assert base.rewrite() == {"rewritten": 1, "left": 1, "failed": {"CheckViolation": 1}}
    base.execute("alter table public.auction_risks drop constraint essai")
    assert base.rewrite() == {"rewritten": 1}
    assert base.risks() == {"cassee": ["amiante"], "suivante": ["occupation"]}


def test_a_catalogue_being_written_leaves_the_sales_to_the_next_pass(base, monkeypatch):
    base.sale("maison", OCCUPIED)
    base.run()
    monkeypatch.setattr(sale_risk_readings, "LOCK_WAIT_SECONDS", 0.2)
    with catalogue_writer_lock(base.url, label="collecte"):
        assert base.rewrite() == {"lock_timeout": 1, "left": 1}
    assert base.rewrite(seconds=1.0) == {"left": 1}
    assert base.rewrite() == {"rewritten": 1}


@pytest.mark.parametrize("switch", ["true", "false"])
def test_an_excluded_sale_loses_the_risks_of_its_documents_even_past(base, monkeypatch, switch):
    base.sale("maison", OCCUPIED)
    base.run()
    base.rewrite()
    base.execute("update public.auction_sales set sale_date = '2020-01-01'")
    base.execute(EXCLUDE)
    monkeypatch.setenv("DOCUMENT_FINDINGS_ENABLED", switch)
    for done in ("rewritten", "unchanged"):
        with psycopg.connect(base.url) as db:
            assert rewrite_risks_of_sale(db, base.url, "maison", seconds=300.0) == {done: 1}
        assert base.risks() == {"maison": []}
        assert base.execute("select investment_score from public.auction_sales") == [(None,)]


def test_off_the_exclusion_leaves_the_risks_found_by_words(base, monkeypatch):
    base.sale("maison", OCCUPIED)
    base.execute("insert into public.auction_risks(source_url, risk_type, risk_label, severity) values ('maison', 'legal', 'bail', 5)")
    base.execute(EXCLUDE)
    monkeypatch.delenv("DOCUMENT_FINDINGS_ENABLED")
    with psycopg.connect(base.url) as db:
        assert rewrite_risks_of_sale(db, base.url, "maison", seconds=300.0) == {"by_words": 1}
    assert base.risks() == {"maison": ["bail"]}


def test_off_a_publication_returns_a_sale_to_the_words_unless_it_is_excluded(base, monkeypatch):
    """Le retrait des valeurs lues dans les pages publie la vente avant la réécriture de ses risques."""
    base.sale("maison", OCCUPIED)
    monkeypatch.delenv("DOCUMENT_FINDINGS_ENABLED")
    judged = {READING_KEY: {"version": "v1", "risks": [{"subject": "amiante", "severity": 3, "document_type": "dpe"}]}}
    for excluded in (False, True):
        sale = AuctionSale(source_name="source-essai", source_url="maison", title="Maison occupée par un locataire", raw_payload=dict(judged))
        if excluded:
            base.execute(EXCLUDE)
        with psycopg.connect(base.url) as db:
            set_current_risks(db, [sale])
        assert [risk["risk_label"] for risk in extract_risks(sale)] == ([] if excluded else ["occupation"])
        assert (sale.investment_score is None) is excluded


def test_a_publication_takes_the_current_findings(base):
    base.sale("maison", OCCUPIED)
    base.run()
    sale = AuctionSale(source_name="source-essai", source_url="maison", title="Maison avec un bail")
    with psycopg.connect(base.url) as db:
        set_current_risks(db, [sale])
        assert [risk["subject"] for risk in sale.raw_payload[READING_KEY]["risks"]] == ["occupation"]
        db.execute(EXCLUDE)
        set_current_risks(db, [sale])
    assert sale.raw_payload[READING_KEY]["risks"] is None


def test_off_nothing_is_rewritten_and_nothing_of_the_reading_stays(base, monkeypatch):
    base.sale("maison", OCCUPIED)
    base.run()
    monkeypatch.delenv("DOCUMENT_FINDINGS_ENABLED")
    assert base.rewrite() == {}
    sale = AuctionSale(source_name="source-essai", source_url="maison", raw_payload={READING_KEY: {"risks": []}})
    with psycopg.connect(base.url) as db:
        set_current_risks(db, [sale])
    assert READING_KEY not in sale.raw_payload


def test_the_publication_writes_the_risks_and_the_score_of_the_findings(monkeypatch):
    monkeypatch.setenv("DOCUMENT_FINDINGS_ENABLED", "true")
    finding = {"subject": "amiante", "state": "present", "detail": None, "proofs": [{"document_index": 1, "document_type": "dpe"}]}

    class Findings(NoRows):
        def execute(self, statement: Any, params: Any = None) -> Any:
            if "auction_sale_current_document_findings" in str(statement):
                return SimpleNamespace(fetchall=lambda: [("maison", [finding])])
            return super().execute(statement, params)

    written: dict[str, list[dict[str, Any]]] = {}
    inside_publication(monkeypatch, Findings(), lambda table, rows, _: written.update({table: rows}))
    sale = normalize_asset_features(
        AuctionSale(source_name="source-essai", source_url="maison", title="Maison occupée", sale_date="2099-01-01")
    )
    storage._write_sale_revisions([sale], refresh_last_seen=False)
    assert [row["risk_label"] for row in written["auction_risks"]] == ["amiante"]
    [row] = written["auction_sales"]
    assert row["investment_score"] is not None
    assert row["raw_payload"][READING_KEY]["risks"] == [{"subject": "amiante", "severity": 3, "document_type": "dpe"}]
    assert "score_status" not in row["raw_payload"]


def test_the_findings_in_force_are_those_of_today(base):
    """La vue et le passage ont la même règle : ce qui fait relire une vente lui retire aussitôt ses constats."""
    base.sale("maison", OCCUPIED)
    base.run()
    in_force = "select count(*) from public.auction_sale_current_document_findings"
    assert base.execute(in_force) == [(1,)]
    base.execute("update public.auction_sales set title = 'Autre titre'")
    assert base.execute(in_force) == [(0,)]
    base.run()
    assert base.execute(in_force) == [(1,)]
    base.execute(f"update {TABLE} set outcome = 'ai_waiting', findings = null")
    assert base.execute(in_force) == [(0,)]

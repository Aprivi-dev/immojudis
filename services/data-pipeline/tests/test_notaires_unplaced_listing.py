"""Annonce Notaires au lieu indécidable : vue sans être collectée, elle n'empêche pas le retrait des autres ventes."""

from __future__ import annotations

import json
import os
from contextlib import nullcontext
from datetime import timedelta
from types import SimpleNamespace

import pytest

from src import autonomous_runner, collection_evidence, main, municipality_location
from src.config import FRANCE_DEPARTMENTS
from src.sources import notaires
from src.storage.supabase_client import _postgres_connect
from tests.test_autonomy_postgres import create_source_presence, migration, setup

BASE = f"{notaires.BASE_URL}/fr/annonce-immo"
COMMUNES = [{"code_insee": "33063", "name_normalized": "bordeaux", "department_code": "33",
             "postal_codes": ["33000"], "latitude": 44.8, "longitude": -0.5}]
# Le code postal existe en France sous un autre nom, ou manque : rien ne dit si le bien est en France.
UNPLACED = [("Marrakech", "33000"), ("Bordaux", "33000"), ("Bruxelles", None)]


def _row(name: str, city: str | None, postal_code: str | None, department: str = "") -> dict:
    return {"annonceId": name, "typeTransaction": "VNI", "urlDetailAnnonceFr": f"{BASE}/{name}",
            "inseeDepartement": department, "communeNom": city, "codePostal": postal_code, "typeBien": "APP",
            "descriptionFr": "Appartement", "prixAffiche": 100000, "seanceDate": "2030-01-20"}


def _scrape(monkeypatch, communes, rows):
    class Client:
        def __init__(self, **kwargs):
            pass

        def get(self, url):
            return json.dumps({"nbTotalAnnonces": len(rows), "nbPages": 1, "annonceResumeDto": rows})

    def load_communes():
        if communes is None:
            raise OSError("table illisible")
        return communes

    monkeypatch.setattr(municipality_location, "load_communes", load_communes)
    municipality_location.reset_cache()
    monkeypatch.setattr(notaires, "PoliteHttpClient", Client)
    monkeypatch.setattr(notaires, "TARGET_DEPARTMENTS", FRANCE_DEPARTMENTS)
    monkeypatch.setattr(notaires, "TRANSACTION_TYPES", ("VNI",))
    monkeypatch.setattr(notaires, "_enrich_sale_from_detail", lambda *args: True)
    return notaires.scrape_notaires_aquitaine_result(max_pages=1)


@pytest.fixture(autouse=True)
def _no_commune_left_behind():
    yield
    municipality_location.reset_cache()


@pytest.mark.parametrize("city, postal_code", UNPLACED)
def test_an_unplaced_listing_is_reported_without_making_the_inventory_incomplete(monkeypatch, city, postal_code) -> None:
    result = _scrape(monkeypatch, COMMUNES, [_row("placee", "Bordeaux", "33000", "33"), _row("ailleurs", city, postal_code)])

    assert [sale["source_url"] for sale in result.sales] == [f"{BASE}/placee"]
    assert result.coverage["coverage_complete"] is True
    assert result.coverage["unplaced_urls"] == [f"{BASE}/ailleurs"]
    assert result.coverage["certificate"]["exclusion_reasons"] == {f"{BASE}/ailleurs": "department_missing"}


def test_an_unreadable_commune_table_keeps_the_inventory_incomplete(monkeypatch) -> None:
    result = _scrape(monkeypatch, None, [_row("placee", "Bordeaux", "33000", "33"), _row("ailleurs", "Marrakech", "33000")])

    assert result.coverage["coverage_complete"] is False
    assert result.coverage["unplaced_urls"] == []
    assert result.coverage["certificate"]["unhandled_reasons"] == {f"{BASE}/ailleurs": "department_missing"}


def _withdrawal_schema(db) -> None:
    setup(db)
    create_source_presence(db)
    db.execute("""create function app_private.auction_sale_is_publicly_visible(uuid) returns boolean
        language sql as $$ select true $$""")
    db.execute("""create function app_private.sync_operational_alert(text, text, text, jsonb, boolean, timestamptz)
        returns void language sql as $$ select $$""")
    db.execute(migration("20261029150100_withdraw_missing_sources_small_source_floor.sql").strip()
               .removeprefix("begin;").removesuffix("commit;"))


def _collect(monkeypatch, db, communes, *, hours_ago: int) -> str:
    """Un passage : la liste montre une vente placée et une vente au lieu indécidable, plus la vente « disparue »."""
    result = _scrape(monkeypatch, communes, [_row("placee", "Bordeaux", "33000", "33"), _row("ailleurs", "Marrakech", "33000")])
    monkeypatch.setattr(main, "_enabled_scrapers", lambda *args, **kwargs: {"notaires": None})
    monkeypatch.setattr(main, "_run_scraper", lambda *args, **kwargs: (result, 0.0))
    monkeypatch.setattr(main, "_report_collection_progress", lambda *args, **kwargs: None)
    monkeypatch.setattr(collection_evidence, "load_settings", lambda: {"supabase_db_url": "db"})
    monkeypatch.setattr("src.storage.supabase_client.connect", lambda url: nullcontext(db))
    run_id = str(db.execute(
        """insert into auction_runs(source, status, started_at, finished_at)
           values ('notaires', 'succeeded', now() - %s, now() - %s) returning id""",
        (timedelta(hours=hours_ago),) * 2).fetchone()[0])
    main._scrape_sources(SimpleNamespace(
        options=main.PipelineOptions(source="notaires"), settings={}, errors={}, timings={}, run_id=run_id,
        known_signatures={}, known_details={}, raw_by_source={}, raw_sales=[], scrape_coverage={}))
    autonomous_runner.record_source_presence(db, run_id, "notaires", "available", result.coverage["coverage_complete"])
    return run_id


@pytest.mark.parametrize("communes, action, vanished, counted", [
    (COMMUNES, "withdrawn", "withdrawn", ("present", 0)),
    (None, "none", "upcoming", (None, 0)),
])
def test_the_vanished_sale_is_withdrawn_and_the_unplaced_one_is_kept(
    monkeypatch, communes, action, vanished, counted,
) -> None:
    url = os.getenv("PIPELINE_TEST_DB_URL")
    if not url:
        pytest.skip("Requires disposable PostgreSQL")
    with _postgres_connect(url) as db:
        try:
            _withdrawal_schema(db)
            for name in ("placee", "ailleurs", "disparue"):
                db.execute("""insert into auction_sales(source_url, source_name, status, sale_date)
                    values (%s, 'notaires', 'upcoming', now() + interval '1 day')""", (f"{BASE}/{name}",))
            _collect(monkeypatch, db, communes, hours_ago=13)
            db.execute("update app_private.auction_sale_source_presence set absent_since = absent_since - interval '13 hours'")
            run_id = _collect(monkeypatch, db, communes, hours_ago=0)
            db.execute("""update auction_source_state set last_inventory_complete_at = now()
                where source_name = 'notaires'""")

            report = db.execute("select app_private.withdraw_missing_source_sales('notaires')").fetchone()[0]

            assert report["action"] == action
            assert dict(db.execute("select source_url, status from auction_sales").fetchall()) == {
                f"{BASE}/placee": "upcoming", f"{BASE}/ailleurs": "upcoming", f"{BASE}/disparue": vanished}
            assert db.execute("""select p.state, p.absent_inventories from app_private.auction_sale_source_presence p
                join auction_sales s on s.id = p.sale_id where s.source_url = %s""", (f"{BASE}/ailleurs",)).fetchone() == counted
            items = db.execute("""select decision, reason from auction_collection_items
                where run_id = %s and source_url = %s""", (run_id, f"{BASE}/ailleurs")).fetchall()
            assert items == ([("excluded", "department_missing")] if communes else [])
            # Sa vente proche, dont la date de contrôle ne bouge plus, ne rapproche pas la prochaine collecte.
            assert [row["source_url"] for row in autonomous_runner._schedule_evidence_rows(db, run_id, "notaires")] == [
                f"{BASE}/placee"]
        finally:
            db.rollback()

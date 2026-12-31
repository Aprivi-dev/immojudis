"""Ventes chargées et verrouillées pour chercher la jumelle d'une annonce, sur une base PostgreSQL jetable."""

from __future__ import annotations

import os
import threading
from uuid import uuid4

import pytest
from sale_table_columns import add_model_columns
from test_hearing_twin import AVOVENTES, LICITOR, STRONG, VENCH, _sale
from test_hearing_twin import _no_reference as _no_reference

from src.hearing_twin import whole_run
from src.publication_identity import _candidate_lock_query, _hearings_to_read, resolve_publication_identities
from src.storage.supabase_client import _postgres_connect

INCOMING = {**STRONG, "address": "12 bis rue Pasteur, 99100 Villeneuve", "postal_code": None}
TABLES = (
    "auction_sales, auction_sale_retention_tombstones, auction_source_state, document_reading_exclusions,"
    " source_detail_exclusions"
)
PUBLICATION_LOCK = "select pg_advisory_xact_lock(hashtextextended('immojudis:outcome_catalogue_bridge:v1',0))"


@pytest.fixture
def connect():
    url = os.getenv("PIPELINE_TEST_DB_URL")
    if not url:
        pytest.skip("Requires disposable PostgreSQL")
    with _postgres_connect(url) as setup:
        setup.execute(f"drop table if exists {TABLES}")
        setup.execute("create table auction_sales(id uuid primary key default gen_random_uuid(), source_url text unique)")
        add_model_columns(setup)
        setup.execute("create index on auction_sales(sale_date)")
        setup.execute("create index on auction_sales using gin(source_urls)")
        setup.execute("create table auction_sale_retention_tombstones(source_url text, sale_date timestamptz)")
        setup.execute("create table auction_source_state(source_name text, catalogue_withdrawn boolean)")
        setup.execute("create table document_reading_exclusions(source_url text)")
        setup.execute("create table source_detail_exclusions(source_url text, active boolean, expires_at timestamptz)")
    yield lambda: _postgres_connect(url)
    with _postgres_connect(url) as cleanup:
        cleanup.execute(f"drop table {TABLES}")


def _insert(db, sale) -> None:
    db.execute(
        """insert into auction_sales(id,source_url,source_urls,source_name,city,postal_code,address,tribunal_code,
             property_type,starting_price_eur,sale_date,status,surface_m2,app_surface_m2,raw_payload,observations,quality_flags)
           values (%s,%s,jsonb_build_array(%s::text),%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,'{}','[]','[]')""",
        (uuid4(), sale.source_url, sale.source_url, sale.source_name, sale.city, sale.postal_code, sale.address,
         sale.tribunal_code, sale.property_type, sale.starting_price_eur, sale.sale_date, sale.status, sale.surface_m2,
         sale.app_surface_m2),
    )


def _publish(db, *sales) -> list[str]:
    with whole_run(sales):
        return [sale.source_url for sale in resolve_publication_identities(db, list(sales))]


def _locked(db, sale) -> set[str]:
    query, params = _candidate_lock_query([sale.source_url], [], [], [], [], _hearings_to_read([sale]))
    ids = [row[0] for row in db.execute(query, params).fetchall()]
    return {row[0] for row in db.execute("select source_url from auction_sales where id=any(%s)", (ids,)).fetchall()}


def test_only_the_same_day_and_price_are_locked_and_nothing_more_for_a_known_listing(connect) -> None:
    incoming = _sale(AVOVENTES, **INCOMING)
    with connect() as db:
        _insert(db, _sale(LICITOR, **STRONG))
        _insert(db, _sale(LICITOR.replace("1001", "1002"), source="licitor", **STRONG | {"starting_price_eur": "61000"}))
        later = _sale(LICITOR.replace("1001", "1003"), source="licitor", **STRONG)
        _insert(db, later)
        db.execute("update auction_sales set sale_date=sale_date+interval '1 day' where source_url=%s", (later.source_url,))

        assert _locked(db, incoming) == {LICITOR}
        _insert(db, incoming)
        assert _locked(db, incoming) == {AVOVENTES}


def test_a_late_evening_hearing_belongs_to_its_paris_day(connect) -> None:
    with connect() as db:
        _insert(db, _sale(LICITOR, **STRONG))
        midnight = "(date_trunc('day', sale_date at time zone 'Europe/Paris') at time zone 'Europe/Paris')"
        for moment, found in (("", {LICITOR}), ("- interval '1 second'", set()), ("+ interval '23 hours 30 minutes'", {LICITOR})):
            db.execute(f"update auction_sales set sale_date={midnight} {moment}")
            assert _locked(db, _sale(AVOVENTES, **INCOMING)) == found
            db.execute("update auction_sales set sale_date=%s", (_sale(LICITOR, **STRONG).sale_date,))


def _held(url: str) -> dict[str, tuple[str, tuple]]:
    """Ce qui tient à l'écart la vente qui porte cette adresse, et que la ligne elle-même ne dit pas."""
    return {
        "trace de rétention": ("insert into auction_sale_retention_tombstones values (%s, now() + interval '1 year')", (url,)),
        "pièces exclues de la lecture": ("insert into document_reading_exclusions values (%s)", (url,)),
        "page exclue": ("insert into source_detail_exclusions values (%s, true, null)", (url,)),
    }


@pytest.mark.parametrize("held", list(_held("")))
@pytest.mark.parametrize("url", [LICITOR, AVOVENTES, VENCH, VENCH.replace("170001", "170002")])
def test_a_listing_held_under_any_of_its_addresses_joins_nothing(connect, url, held) -> None:
    """Les deux dernières adresses sont celles qu'une vente a reprises d'une autre annonce."""
    incoming = _sale(AVOVENTES, **INCOMING)
    incoming.source_urls = [AVOVENTES, VENCH]
    with connect() as db:
        _insert(db, _sale(LICITOR, **STRONG))
        absorbed = VENCH.replace("170001", "170002")
        db.execute("update auction_sales set source_urls=source_urls || jsonb_build_array(%s::text)", (absorbed,))
        db.execute(*_held(url)[held])
        assert _publish(db, incoming) == [AVOVENTES]


@pytest.mark.parametrize("site", ["licitor", "avoventes"])
def test_a_withdrawn_site_joins_nothing(connect, site) -> None:
    with connect() as db:
        _insert(db, _sale(LICITOR, **STRONG))
        db.execute("insert into auction_source_state values (%s, true)", (site,))
        assert _publish(db, _sale(AVOVENTES, **INCOMING)) == [AVOVENTES]


def test_what_holds_nothing_back_lets_the_sales_join(connect) -> None:
    with connect() as db:
        _insert(db, _sale(LICITOR, **STRONG))
        db.execute("insert into auction_source_state values ('vench', true), ('licitor', false)")
        db.execute("insert into source_detail_exclusions values (%s, false, null), (%s, true, now() - interval '1 day')",
                   (LICITOR, AVOVENTES))
        db.execute("insert into auction_sale_retention_tombstones values (%s, now() - interval '1 year')", (AVOVENTES,))
        assert _publish(db, _sale(AVOVENTES, **INCOMING)) == [LICITOR]


def test_two_passes_at_once_publish_one_sale(connect) -> None:
    """Le second passage attend le verrou de publication, puis voit la vente que le premier vient d'écrire."""
    written: list[str] = []

    def second_pass() -> None:
        with connect() as db:
            db.execute(PUBLICATION_LOCK)
            written.extend(_publish(db, _sale(AVOVENTES, **INCOMING)))

    with connect() as first:
        first.execute(PUBLICATION_LOCK)
        waiting = threading.Thread(target=second_pass)
        waiting.start()
        [sale] = resolve_publication_identities(first, [_sale(LICITOR, **STRONG)])
        _insert(first, sale)
    waiting.join(30)

    assert written == [LICITOR]

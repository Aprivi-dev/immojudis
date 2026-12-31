"""Identité persistée d'une annonce Vench / Petites Affiches : fusion en mémoire de deux lignes déjà stockées."""

import json
import os

import pytest
from sale_table_columns import add_model_columns

from src.dedupe import merge_duplicate_sales
from src.normalize import normalize_sale
from src.publication_identity import _candidate_lock_query, resolve_publication_identities, sale_from_row
from src.reviewed_aliases import registry_from_rows
from src.storage.duplicate_sweep import build_plan
from src.storage.supabase_client import _postgres_connect

VENCH_URL = "https://www.vench.fr/vente-166526-une-maison-ondres.html"
PA_URL = (
    "https://www.petitesaffiches.fr/encheres-immobilieres/vente/immobiliere/j/"
    "une-maison-a-ondres-166526.html"
)


@pytest.fixture(autouse=True)
def isolate_reviewed_alias_registry(monkeypatch):
    monkeypatch.setattr("src.publication_identity.load_reviewed_aliases", lambda _connection: registry_from_rows([]))


@pytest.fixture
def db():
    url = os.getenv("PIPELINE_TEST_DB_URL")
    if not url:
        pytest.skip("Requires disposable PostgreSQL")
    with _postgres_connect(url) as connection:
        try:
            connection.execute(
                """create table auction_sales(id uuid default gen_random_uuid(),source_url text primary key,
                source_urls jsonb,source_name text,postal_code text,content_hash text,
                address text,city text,starting_price_eur numeric,sale_date timestamptz,
                raw_payload jsonb default '{}',status text default 'active',
                quality_flags jsonb default '[]',updated_at timestamptz)"""
            )
            add_model_columns(connection)
            yield connection
        finally:
            connection.rollback()


def _incoming(source_name: str, url: str, **extra):
    return normalize_sale(
        {
            "source_name": source_name,
            "source_url": url,
            "city": "Ondres",
            "postal_code": "40440",
            "property_type": "house",
            "starting_price_eur": 50000,
            "sale_date": "2026-11-10T14:00:00+01:00",
            **extra,
        }
    )


def _insert(db, source_name: str, url: str, *, city="Ondres", postal_code="40440", price=50000) -> str:
    return str(
        db.execute(
            """insert into auction_sales(source_url,source_urls,source_name,postal_code,city,
            starting_price_eur,sale_date) values (%s,%s::jsonb,%s,%s,%s,%s,'2026-11-10T14:00:00+01:00')
            returning id""",
            (url, f'["{url}"]', source_name, postal_code, city, price),
        ).fetchone()[0]
    )


def _statuses(db) -> dict[str, str]:
    def text(value):
        return value.decode() if isinstance(value, bytes) else value

    rows = db.execute("select source_url,status from auction_sales").fetchall()
    return {text(url): text(status) for url, status in rows}


def test_two_persisted_rows_merged_in_one_run_are_not_quarantined(db) -> None:
    vench_id = _insert(db, "vench", VENCH_URL)
    _insert(db, "petites_affiches", PA_URL)
    merged = merge_duplicate_sales([_incoming("vench", VENCH_URL), _incoming("petites_affiches", PA_URL)])
    assert len(merged) == 1 and set(merged[0].source_urls) == {VENCH_URL, PA_URL}

    result = resolve_publication_identities(db, merged)

    # Les deux annonces ne disparaissent pas : la ligne de priorité la plus haute (Vench) reçoit la
    # fusion, l'autre reste visible jusqu'au balayage de réconciliation.
    assert [row.source_url for row in result] == [VENCH_URL]
    assert result[0].id == vench_id
    assert {VENCH_URL, PA_URL} <= set(result[0].source_urls)
    assert "property_identity_conflict" not in result[0].quality_flags
    assert result[0].status != "quarantined"
    assert _statuses(db) == {VENCH_URL: "active", PA_URL: "active"}


def test_primary_row_does_not_depend_on_arrival_order(db) -> None:
    _insert(db, "petites_affiches", PA_URL)
    vench_id = _insert(db, "vench", VENCH_URL)
    merged = merge_duplicate_sales([_incoming("petites_affiches", PA_URL), _incoming("vench", VENCH_URL)])

    result = resolve_publication_identities(db, merged)

    assert [(row.source_url, row.id) for row in result] == [(VENCH_URL, vench_id)]


def test_rows_claimed_together_without_a_shared_listing_link_stay_apart_and_visible(db) -> None:
    _insert(db, "licitor", "https://example.test/a")
    _insert(db, "avoventes", "https://example.test/b")
    incoming = _incoming("licitor", "https://example.test/a")
    incoming.source_urls = ["https://example.test/a", "https://example.test/b"]

    assert resolve_publication_identities(db, [incoming]) == []
    assert "quarantined" not in _statuses(db).values()


def test_persisted_rows_with_the_same_listing_id_in_two_places_stay_apart_and_visible(db) -> None:
    _insert(db, "vench", VENCH_URL)
    _insert(db, "petites_affiches", PA_URL, city="Lyon", postal_code="69003")
    incoming = _incoming("vench", VENCH_URL)
    incoming.source_urls = [VENCH_URL, PA_URL]

    assert resolve_publication_identities(db, [incoming]) == []
    assert "quarantined" not in _statuses(db).values()


def test_listing_id_lookup_finds_the_other_source_row_without_postal_code(db) -> None:
    pa_id = _insert(db, "petites_affiches", PA_URL, city="Ondres (40)", postal_code=None)
    # Un numéro voisin n'est jamais chargé par le motif (aucun verrou, aucune fusion).
    _insert(db, "petites_affiches", PA_URL.replace("166526", "1665261"), city="Ondres (40)", postal_code=None)

    result = resolve_publication_identities(db, [_incoming("vench", VENCH_URL)])

    assert [(row.source_url, row.id) for row in result] == [(PA_URL, pa_id)]
    assert VENCH_URL in result[0].source_urls


def test_listing_id_lookup_does_not_lock_unrelated_sources(db) -> None:
    # Même numéro dans l'URL d'une autre source : hors périmètre du motif Vench / Petites Affiches.
    _insert(db, "licitor", "https://www.licitor.com/annonce/10/90/00/x/166526.html", city="Lyon", postal_code="69003")
    rows = db.execute(*_candidate_lock_query([VENCH_URL], [], [], [], ["166526"])).fetchall()

    assert rows == []


def test_candidate_lock_query_isolates_the_unindexable_listing_pattern() -> None:
    without_listing, params = _candidate_lock_query(["u"], ["40440"], ["h"], [], [])
    assert " like " not in without_listing and len(params) == 5

    sql, params = _candidate_lock_query(["u"], ["40440"], ["h"], [], ["166526"])
    # Le motif à joker initial vit dans sa propre branche, filtrée par source et limitée.
    assert sql.count(" like any(") == 2 and "union (select" in sql and "limit %s" in sql
    assert sql.index("union") > sql.index("a.content_hash") and sql.rstrip().endswith("for no key update")
    assert params[-1] == 10
    assert ["%/vente-166526-%"] in params and ["%-166526.html%"] in params
    assert "vench" in params and "petites_affiches" in params


def _write(db, sales) -> None:
    for sale in sales:
        db.execute(
            "update auction_sales set source_urls=%s::jsonb,starting_price_eur=%s,sale_date=%s where source_url=%s",
            (json.dumps(sale.source_urls), sale.starting_price_eur, sale.sale_date, sale.source_url),
        )


def _proposed(db) -> list[tuple[str, list[str]]]:
    """Les paires (conservée, supprimées) que le rapport des doublons propose sur ces lignes."""
    rows = [sale_from_row(row[0]) for row in db.execute("select to_jsonb(s) from auction_sales s").fetchall()]
    return [
        (group.primary.source_url, [row.source_url for row in group.secondaries])
        for group in build_plan(rows, registry_from_rows([])).groups
    ]


def test_a_stored_twin_left_in_place_never_takes_the_merge_back_and_stays_in_the_report(db) -> None:
    """Une collecte ne supprime plus la fiche en double : les passages suivants écrivent toujours la même fiche."""
    _insert(db, "vench", VENCH_URL)
    _insert(db, "petites_affiches", PA_URL)
    vench, twin = ("vench", VENCH_URL), ("petites_affiches", PA_URL)

    for read in ([vench, twin], [twin, vench], [twin], [vench], [vench, twin]):
        result = resolve_publication_identities(db, merge_duplicate_sales([_incoming(*page) for page in read]))
        _write(db, result)

        assert [row.source_url for row in result] == [VENCH_URL]
        assert _proposed(db) == [(VENCH_URL, [PA_URL])]


def test_a_twin_left_with_an_old_date_comes_back_in_the_report_once_its_own_page_is_read(db) -> None:
    """Limite connue : entre les deux lectures, la paire se contredit et sort du rapport."""
    _insert(db, "vench", VENCH_URL)
    _insert(db, "petites_affiches", PA_URL)
    postponed = {"sale_date": "2026-12-15T14:00:00+01:00"}
    both = [_incoming("vench", VENCH_URL, **postponed), _incoming("petites_affiches", PA_URL, **postponed)]

    _write(db, resolve_publication_identities(db, merge_duplicate_sales(both)))
    assert _proposed(db) == []

    alone = resolve_publication_identities(db, [_incoming("petites_affiches", PA_URL, **postponed)])
    _write(db, alone)
    assert [row.source_url for row in alone] == [PA_URL]
    assert _proposed(db) == [(VENCH_URL, [PA_URL])]

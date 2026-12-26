"""Les ventes dont la lecture des pages accepte le tribunal, du texte de l'annonce à la condition SQL (PostgreSQL)."""

from __future__ import annotations

import os
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest
from psycopg.types.json import Jsonb

from src.document_vision_reading import READABLE_SALE_SQL
from src.information_sufficiency import is_court_sale
from src.models import AuctionSale
from src.normalize import normalize_sale
from src.sale_procedure import classify_sale_procedure
from src.sources.licitor import parse_licitor_detail_html
from src.sources.petites_affiches import parse_petites_affiches_detail_html
from src.sources.vench import parse_vench_detail_html
from src.storage.supabase_client import _postgres_connect

FIXTURES = Path(__file__).parent / "fixtures"
COLUMNS = {
    "source_url": "text", "source_urls": "jsonb", "source_name": "text", "primary_source": "text",
    "quality_flags": "jsonb", "sale_venue_type": "text", "sale_verification_status": "text",
    "sale_legal_framework": "text", "sale_procedure": "jsonb",
}  # fmt: skip


@pytest.fixture
def is_readable() -> Iterator[Callable[[AuctionSale], bool]]:
    url = os.getenv("PIPELINE_TEST_DB_URL")
    if not url:
        pytest.skip("Requires disposable PostgreSQL")
    casts = ", ".join(f"%s::{kind}" for kind in COLUMNS.values())
    # Aucune exclusion ici : la règle des exclusions a ses propres tests.
    query = (
        "with exclusions as (select null::text as source_url where false) "
        f"select {READABLE_SALE_SQL.replace('public.document_reading_exclusions', 'exclusions')} "
        f"from (values ({casts})) as sale({', '.join(COLUMNS)})"
    )
    with _postgres_connect(url) as db:

        def readable(sale: AuctionSale) -> bool:
            values: list[Any] = [
                Jsonb(getattr(sale, name)) if kind == "jsonb" else getattr(sale, name)
                for name, kind in COLUMNS.items()
            ]
            return bool(db.execute(query, values).fetchone()[0])

        yield readable


def _sale(text: str, **fields: Any) -> AuctionSale:
    values = {"source_name": "licitor", "source_url": "https://example.test/vente", "raw_text": text, **fields}
    return classify_sale_procedure(AuctionSale(**values))


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("Tribunal judiciaire de Bordeaux", True),
        ("TRIBUNAL\n  JUDICIAIRE d'Agen", True),
        ("Vente à la barre", True),
        ("VENTE AUX ENCHÈRES À LA BARRE", True),
        ("Audience d’adjudication du 4 mars", True),
        ("Audience d'adjudication au tribunal judiciaire", True),
        ("Cession de gré à gré, par avocat inscrit au barreau", False),
        ("Cession de gré à gré, par avocat inscrit au barreau du tribunal judiciaire de Pau", False),
        ("Tribunal judiciaire de Pau. Vente domaniale", False),
        ("Tribunal judiciaire de Pau. Vente volontaire", False),
        ("Appartement à vendre", False),
    ],
)
def test_a_sale_of_unknown_framework_is_read_when_the_listing_names_the_court(
    is_readable: Callable[[AuctionSale], bool], text: str, expected: bool
) -> None:
    assert is_readable(_sale(text)) is expected


def test_a_judicial_framework_is_enough_beside_a_bar_mention(is_readable: Callable[[AuctionSale], bool]) -> None:
    assert is_readable(_sale("Saisie immobilière, avocat inscrit au barreau"))


@pytest.mark.parametrize(
    "procedure",
    [
        {},
        {"verification": None},
        {"verification": {"facts": "tribunal judiciaire"}},
        {"verification": {"facts": [{"key": "venue_type"}]}},
        {"verification": {"facts": [{"key": "venue_type", "evidence": []}]}},
        {"verification": {"facts": [{"key": "venue_type", "evidence": "tribunal judiciaire"}]}},
        {"verification": {"facts": [{"key": "venue_type", "evidence": ["tribunal judiciaire", None]}]}},
        {"verification": {"facts": [{"key": "venue_type", "evidence": [["tribunal judiciaire"]]}]}},
        {"verification": {"facts": [{"key": "venue_type", "evidence": ["Tribunal judiciaire de Pau, au barreau"]}]}},
        {"verification": {"facts": [{"key": "competent_court", "evidence": ["tribunal judiciaire"]}]}},
    ],
)
def test_a_court_without_a_usable_proof_is_not_read(
    is_readable: Callable[[AuctionSale], bool], procedure: dict[str, Any]
) -> None:
    sale = _sale("Tribunal judiciaire de Pau")
    sale.sale_procedure = procedure
    assert not is_readable(sale)


@pytest.mark.parametrize(
    ("parse", "source", "count"),
    [
        (parse_licitor_detail_html, "licitor", 1),
        (parse_petites_affiches_detail_html, "petites_affiches", 5),
        (parse_vench_detail_html, "vench", 3),
    ],
    ids=["licitor", "petites_affiches", "vench"],
)
def test_the_confirmed_court_sales_of_the_stored_pages_are_read(
    is_readable: Callable[[AuctionSale], bool], parse: Callable[[str, str], dict[str, Any]], source: str, count: int
) -> None:
    confirmed = {}
    for page in FIXTURES.glob(f"{source}_fiche_*.html"):
        raw = parse(page.read_text(encoding="utf-8"), f"https://example.test/{page.stem}")
        sale = classify_sale_procedure(normalize_sale(raw))
        if is_court_sale(sale):
            confirmed[page.stem] = is_readable(sale)
    assert len(confirmed) == count and all(confirmed.values()), confirmed

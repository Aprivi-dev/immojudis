"""Risques et signaux tirés des pièces, écrits avec ou sans le fichier local des textes (``PIPELINE_TEST_DB_URL``).

Le fichier local n'est qu'un cache : la même vente doit garder les mêmes lignes quand le processus qui l'écrit ne l'a
pas. Chaque test crée sa propre base, supprimée ensuite.
"""

from __future__ import annotations

import copy
import hashlib
import os
import re
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import psycopg
import pytest
from fake_sale_base import patch_neighbouring_tables
from sale_table_columns import add_model_columns

from src import pdf_fact_extraction
from src.models import AuctionSale
from src.pdf_document_selection import store_document_analysis_status
from src.pdf_progress import PDF_TEXT_CACHE_VERSION
from src.storage import supabase_client as storage

MIGRATIONS = Path(__file__).resolve().parents[3] / "supabase" / "migrations"
TABLES = ("auction_risks", "auction_risk_occurrences", "auction_urban_planning_signals", "auction_score_factors")
# Des adresses hors de l'ordre alphabétique : l'ordre de lecture des pièces compte dans le choix des lignes.
REPORT, TERMS = "https://example.test/z-constat.pdf", "https://example.test/a-cahier.pdf"
PAGES = {
    REPORT: [
        "Présence d'amiante repérée dans la toiture du garage. Le bien est occupé par un locataire.",
        "Gros travaux de rénovation à prévoir, toiture en mauvais état.",
    ],
    TERMS: [
        "Une servitude de passage grève la parcelle cadastrée section AB. Zone UB du plan local d'urbanisme.",
        "Le permis de construire délivré est caduc. Présence de plomb dans les peintures.",
    ],
}


def _create_statements() -> Iterator[str]:
    """Les tables filles telles que les migrations les créent, colonnes ajoutées ensuite comprises."""
    wanted = "|".join((*TABLES, "auction_documents", "auction_extractions"))
    create = re.compile(rf"create table if not exists public\.(?:{wanted}) \(.*?\n\);", re.S)
    columns = re.compile(rf"alter table public\.(?:{wanted})\s+add column if not exists [^;]*;", re.S)
    for path in sorted(MIGRATIONS.glob("*.sql")):
        text = path.read_text(encoding="utf-8")
        yield from create.findall(text)
        yield from columns.findall(text)


class Catalogue:
    def __init__(self, url: str, texts: Path):
        self.url, self.texts = url, texts

    def write(self, sale: AuctionSale) -> None:
        with psycopg.connect(self.url) as connection:
            token = storage._PUBLICATION_CONNECTION.set(connection)
            try:
                storage._upsert_asset_tables([copy.deepcopy(sale)], datetime.now(UTC).isoformat())
            finally:
                storage._PUBLICATION_CONNECTION.reset(token)

    def forget_files(self) -> None:
        for path in self.texts.glob("*.json"):
            path.unlink()

    def execute(self, statement: str, params: Any = None) -> None:
        with psycopg.connect(self.url, autocommit=True) as db:
            db.execute(statement, params)

    def rows(self) -> dict[str, list[str]]:
        with psycopg.connect(self.url) as db:
            return {
                table: sorted(row[0] for row in db.execute(
                    f"select (to_jsonb(t) - '{{id,created_at,updated_at}}'::text[])::text from public.{table} t"
                ).fetchall())
                for table in TABLES
            }

    def piece_rows(self, url: str) -> int:
        """Lignes tirées du texte de la pièce (son libellé donne aussi des signaux, de nature ``document``)."""
        with psycopg.connect(self.url) as db:
            return db.execute(
                """select (select count(*) from public.auction_risk_occurrences where document_url = %(url)s)
                    + (select count(*) from public.auction_urban_planning_signals
                        where document_url = %(url)s and source_kind = 'pdf')""",
                {"url": url},
            ).fetchone()[0]


@pytest.fixture
def catalogue(monkeypatch, tmp_path: Path) -> Iterator[Catalogue]:
    root = os.getenv("PIPELINE_TEST_DB_URL")
    if not root:
        pytest.skip("Requires disposable PostgreSQL")
    name = f"pieces_{uuid.uuid4().hex[:10]}"
    with psycopg.connect(root, autocommit=True) as admin:
        admin.execute(f"create database \"{name}\" template template0 encoding 'UTF8'")
    url = re.sub(r"/[^/?]+(\?|$)", rf"/{name}\1", root, count=1)
    try:
        with psycopg.connect(url, autocommit=True) as db:
            db.execute("create table public.auction_sales(source_url text primary key)")
            add_model_columns(db)
            for table in ("auction_surface_derivations", "auction_surface_measurements"):
                db.execute(f"create table public.{table}(source_url text)")
            for statement in _create_statements():
                db.execute(statement)
            db.execute("alter table public.auction_documents drop constraint if exists auction_documents_document_url_key")
            db.execute("create unique index on public.auction_documents(source_url, document_url)")
            db.execute("insert into public.auction_sales(source_url) values (%s)", (_sale().source_url,))
        write = storage._transaction_write
        monkeypatch.setattr(
            storage, "_transaction_write",
            lambda table, *args, **kwargs: [] if table in {"auction_features", "auction_surfaces"}
            else write(table, *args, **kwargs),
        )
        monkeypatch.setattr(storage, "PDF_TEXTS_DIR", tmp_path)
        monkeypatch.setattr(pdf_fact_extraction, "PDF_TEXTS_DIR", tmp_path)
        yield Catalogue(url, tmp_path)
    finally:
        with psycopg.connect(root, autocommit=True) as admin:
            admin.execute(f'drop database if exists "{name}" with (force)')


def _payload(url: str) -> dict[str, Any]:
    pages = PAGES[url]
    text = " ".join(pages)
    return {
        "label": "Constat" if url == REPORT else "Cahier des conditions de vente", "url": url, "type": "pdf",
        "document_type": "pv_huissier" if url == REPORT else "cahier_conditions_vente",
        "file_path": "/tmp/piece.pdf", "text": text, "text_chars": len(text),
        "sha256": hashlib.sha256(url.encode()).hexdigest(),
        "cache_version": PDF_TEXT_CACHE_VERSION, "complete": True, "failed_pages": [],
        "extraction_status": "extracted", "extraction_method": "pymupdf_pages", "page_count": len(pages),
        "pages": [{"page": n, "text": page, "chars": len(page), "status": "text", "confidence": 0.9}
                  for n, page in enumerate(pages, 1)],
    }


def _sale() -> AuctionSale:
    return AuctionSale(
        source_name="licitor", source_url="https://example.test/vente", title="Maison", starting_price_eur=100000,
        description="Maison avec jardin, présence de termites signalée.",
        documents=[{"label": _payload(url)["label"], "url": url} for url in (REPORT, TERMS)],
        score_factors=[{"factor_key": "risques", "delta": -5, "weight": 1}],
    )


def _read_sale() -> AuctionSale:
    """Une vente dont chaque pièce vient d'être lue : manifeste, preuve et fichier local."""
    sale, texts = _sale(), [_payload(REPORT), _payload(TERMS)]
    pdf_fact_extraction.write_pdf_text_cache(sale, texts)
    store_document_analysis_status(sale, sale.documents, texts)
    return sale


def _current(sale: AuctionSale) -> None:
    pass


def _stale_check(sale: AuctionSale) -> None:
    for item in sale.raw_payload["document_analysis"]["cache_proof"]["documents"]:
        item["http_checked_at"] = (datetime.now(UTC) - timedelta(days=30)).isoformat()


def _incomplete_manifest(sale: AuctionSale) -> None:
    sale.raw_payload["document_analysis"].update(manifest_complete=False, http_revalidation_pending_urls=[TERMS])


@pytest.mark.parametrize("proof", [_current, _stale_check, _incomplete_manifest])
def test_a_sale_written_without_its_local_text_keeps_the_rows_of_its_pieces(catalogue: Catalogue, proof) -> None:
    sale = _read_sale()
    catalogue.write(sale)
    with_file = catalogue.rows()
    assert catalogue.piece_rows(REPORT) and catalogue.piece_rows(TERMS)

    catalogue.forget_files()
    proof(sale)
    catalogue.write(sale)
    assert catalogue.rows() == with_file

    # Le passage suivant, fichier repris de la base ou toujours absent, n'y change rien non plus.
    catalogue.write(sale)
    assert catalogue.rows() == with_file


def test_the_enrichment_queue_keeps_them_too(catalogue: Catalogue, monkeypatch) -> None:
    """La file écrit la vente entière, souvent sur une machine qui n'a jamais lu ses pièces."""
    write_child_tables = storage._upsert_asset_tables
    patch_neighbouring_tables(monkeypatch)
    monkeypatch.setattr(storage, "_upsert_asset_tables", write_child_tables)
    monkeypatch.setattr(storage, "load_settings", lambda: {
        "supabase_url": "http://127.0.0.1:9", "supabase_service_role_key": "local-test-only",
        "supabase_db_url": catalogue.url,
    })
    sale = _read_sale()
    sale.updated_at = datetime.now(UTC)
    catalogue.execute("update public.auction_sales set updated_at = %s", (sale.updated_at,))
    assert storage.upsert_sales_to_supabase([sale], refresh_last_seen=False) == 1
    with_file = catalogue.rows()
    assert catalogue.piece_rows(REPORT) and catalogue.piece_rows(TERMS)

    catalogue.forget_files()
    _stale_check(sale)
    assert storage.upsert_sales_to_supabase([sale], refresh_last_seen=False) == 1

    assert catalogue.rows() == with_file


def test_rows_lost_by_an_earlier_write_are_rebuilt_from_the_recorded_text(catalogue: Catalogue) -> None:
    sale = _read_sale()
    catalogue.write(sale)
    with_file = catalogue.rows()
    catalogue.forget_files()
    _stale_check(sale)
    for table in TABLES:
        catalogue.execute(f"delete from public.{table}")

    catalogue.write(sale)

    assert catalogue.rows() == with_file


def test_existing_rows_stay_when_the_text_is_found_nowhere(catalogue: Catalogue) -> None:
    sale = _read_sale()
    catalogue.write(sale)
    with_file = catalogue.rows()
    catalogue.forget_files()
    catalogue.execute("delete from public.auction_extractions")

    catalogue.write(sale)
    catalogue.write(sale)

    assert catalogue.rows() == with_file


def test_only_the_piece_whose_text_is_missing_keeps_its_rows(catalogue: Catalogue) -> None:
    sale = _read_sale()
    catalogue.write(sale)
    with_file = catalogue.rows()
    pdf_fact_extraction.write_pdf_text_cache(sale, [_payload(REPORT)])
    catalogue.execute("delete from public.auction_extractions")

    catalogue.write(sale)

    assert catalogue.rows() == with_file


def _replaced(sale: AuctionSale) -> None:
    """Le site sert un autre fichier à la même adresse ; il n'a pas encore pu être lu."""
    for profile in sale.raw_payload["document_analysis"]["profiles"]:
        if profile["url"] == TERMS:
            profile.update(sha256=hashlib.sha256(b"autre").hexdigest(), extraction_status="failed", complete=False)


def _removed(sale: AuctionSale) -> None:
    sale.documents = [document for document in sale.documents if document["url"] != TERMS]


def _skipped(sale: AuctionSale) -> None:
    sale.raw_payload["document_analysis"]["skipped_document_urls"] = [TERMS]


def _dead_link(sale: AuctionSale) -> None:
    sale.raw_payload["document_analysis"]["terminal_document_urls"] = [TERMS]


@pytest.mark.parametrize("change", [_replaced, _removed, _skipped, _dead_link])
def test_a_piece_which_really_changed_loses_its_rows_and_the_others_keep_theirs(catalogue: Catalogue, change) -> None:
    sale = _read_sale()
    catalogue.write(sale)
    report_rows = catalogue.piece_rows(REPORT)
    catalogue.forget_files()
    change(sale)
    for item in sale.raw_payload["document_analysis"]["cache_proof"]["documents"]:
        if item["url"] == TERMS:
            item["text_present"] = False

    catalogue.write(sale)

    assert catalogue.piece_rows(TERMS) == 0
    assert catalogue.piece_rows(REPORT) == report_rows


def _failed_reading(sha256: str | None) -> AuctionSale:
    """Le cahier vient d'échouer à la lecture ; ``sha256`` : l'empreinte du fichier reçu, si une a été relevée."""
    failed = {**_payload(TERMS), "text": "", "text_chars": 0, "pages": [], "page_count": 0, "sha256": sha256,
              "extraction_status": "failed", "complete": False}
    sale, texts = _sale(), [_payload(REPORT), failed]
    pdf_fact_extraction.write_pdf_text_cache(sale, texts)
    store_document_analysis_status(sale, sale.documents, texts)
    return sale


OTHER_FILE = hashlib.sha256(b"autre fichier").hexdigest()


def test_a_replaced_piece_loses_its_rows_even_after_a_failure_without_a_file_hash(catalogue: Catalogue) -> None:
    catalogue.write(_read_sale())
    rows = catalogue.piece_rows(TERMS)
    catalogue.write(_failed_reading(None))
    catalogue.forget_files()
    catalogue.write(_failed_reading(None))
    assert catalogue.piece_rows(TERMS) == rows > 0

    catalogue.write(_failed_reading(OTHER_FILE))

    assert catalogue.piece_rows(TERMS) == 0


def test_a_piece_replaced_while_the_list_of_pieces_changes_loses_its_rows(catalogue: Catalogue) -> None:
    """Le manifeste ne vaut plus pour la nouvelle liste : seule la ligne écrite de la pièce porte la nouvelle empreinte."""
    catalogue.write(_read_sale())
    report_rows = catalogue.piece_rows(REPORT)
    sale = _failed_reading(OTHER_FILE)
    sale.documents = [*sale.documents, {"label": "Plan", "url": "https://example.test/plan.pdf"}]

    catalogue.write(sale)

    assert (catalogue.piece_rows(TERMS), catalogue.piece_rows(REPORT)) == (0, report_rows)


def test_a_kept_row_goes_through_the_personal_data_filter_again(catalogue: Catalogue) -> None:
    sale = _read_sale()
    catalogue.write(sale)
    catalogue.forget_files()
    catalogue.execute("delete from public.auction_extractions")
    catalogue.execute("update public.auction_risk_occurrences set excerpt = excerpt || ' Monsieur Jean TESTEUR, débiteur saisi'")

    catalogue.write(sale)

    assert catalogue.piece_rows(REPORT)
    assert "TESTEUR" not in str(catalogue.rows())


def test_a_sale_whose_pieces_were_never_read_is_judged_on_its_listing(catalogue: Catalogue) -> None:
    catalogue.write(_sale())

    assert "termites" in str(catalogue.rows()["auction_risks"])
    assert catalogue.piece_rows(REPORT) == catalogue.piece_rows(TERMS) == 0

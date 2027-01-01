"""Passage qui lit la référence cadastrale dans les pièces : ce qui est relu, écrit, journalisé (textes inventés).

Les tests de la base s'exécutent sur une base jetable (``PIPELINE_TEST_DB_URL``), sinon ils sont ignorés.
"""

from __future__ import annotations

import json
import os
import re
import uuid
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import psycopg
import pytest

from src import document_parcels_pass
from src.config import load_settings
from src.document_parcels import RULE_VERSION
from src.storage import supabase_client

MIGRATIONS = Path(__file__).resolve().parents[3] / "supabase" / "migrations"
MIGRATION = MIGRATIONS / "20270106000100_sale_document_parcels.sql"
DESIGNATION = "Le bien mis en vente est une maison cadastrée section AB n° 12 pour 06 a 40 ca."


def test_the_view_reads_the_rule_version_of_the_pipeline():
    assert f"parcels.rule_version = '{RULE_VERSION}'" in MIGRATION.read_text(encoding="utf-8")


def test_the_pass_is_off_by_default(monkeypatch, capsys):
    monkeypatch.delenv("DOCUMENT_PARCELS_ENABLED", raising=False)
    monkeypatch.setattr(supabase_client, "connect", lambda *_: pytest.fail("aucune connexion"))
    assert load_settings()["document_parcels_enabled"] is False
    assert document_parcels_pass.main([]) == 0
    assert json.loads(capsys.readouterr().out) == {"skipped": "DOCUMENT_PARCELS_ENABLED is off"}


def test_an_error_leaves_only_its_type_in_the_log(monkeypatch, capsys):
    def refuse(*_args: Any) -> Any:
        raise psycopg.errors.CheckViolation("Failing row contains (AB 12, https://pieces.example/1.pdf)")

    monkeypatch.setenv("DOCUMENT_PARCELS_ENABLED", "true")
    monkeypatch.setenv("SUPABASE_DB_URL", "postgresql://unused")
    monkeypatch.setattr(supabase_client, "connect", refuse)
    assert document_parcels_pass.main([]) == 1
    captured = capsys.readouterr()
    assert (captured.out, captured.err) == ("Document parcels stopped: CheckViolation\n", "")


class Base:
    """Les seules tables lues, et la vraie migration de la table écrite."""

    def __init__(self, url: str) -> None:
        self.url = url
        exclusion = (
            MIGRATIONS / "20270104230000_information_agent_reading_exclusion_and_identity_opposition.sql"
        ).read_text(encoding="utf-8")
        self.execute(
            """create table public.auction_sales(id uuid primary key default gen_random_uuid(), source_url text unique not null,
                 source_urls jsonb, city text, postal_code text, quality_flags jsonb, raw_payload jsonb, sale_date timestamptz,
                 status text not null default 'upcoming');
               create table public.auction_extractions(id uuid primary key default gen_random_uuid(), source_url text not null,
                 provider text not null, result jsonb, updated_at timestamptz not null default clock_timestamp());
               create table public.document_reading_exclusions(source_url text primary key, reason text);"""
        )
        function = re.search(
            r"create or replace function public\.sales_excluded_from_document_reading\(.*?\n\$\$;", exclusion, re.S
        )
        assert function is not None
        self.execute(function.group())
        self.execute(MIGRATION.read_text(encoding="utf-8"))

    def execute(self, statement: str, parameters: Any = None) -> list[tuple]:
        with psycopg.connect(self.url, autocommit=True) as db:
            cursor = db.execute(statement, parameters)
            return cursor.fetchall() if cursor.description else []

    def sale(self, name: str, *pages: str, **fields: Any) -> None:
        values = {"source_url": name, "city": "Exempleville", "postal_code": "33999", **fields}
        self.execute(
            f"insert into public.auction_sales({', '.join(values)}) values ({', '.join(['%s'] * len(values))})",
            list(values.values()),
        )
        if pages:
            self.text(name, *pages)

    def text(self, name: str, *pages: str) -> None:
        manifest = [{
            "url": f"https://pieces.example/{name}.pdf", "label": "PV descriptif", "document_type": "pv_huissier",
            "pages": [{"page": number, "text": text} for number, text in enumerate(pages, start=1)],
        }]  # fmt: skip
        self.execute(
            "insert into public.auction_extractions(source_url, provider, result) values (%s, 'pdf_text', %s)",
            (name, json.dumps(manifest)),
        )

    def run(self, **options: Any) -> dict[str, Any]:
        with psycopg.connect(self.url) as db:
            return document_parcels_pass.run_pass(db, **options)

    def outcomes(self) -> dict[str, str]:
        return dict(self.execute(
            "select source_url, outcome from public.auction_sale_document_parcels join public.auction_sales on id = sale_id"
        ))  # fmt: skip

    def served(self) -> list[str]:
        return [
            row[0] for row in self.execute("select source_url from public.auction_sale_document_parcel_refs order by 1")
        ]


@pytest.fixture
def base() -> Iterator[Base]:
    server = os.getenv("PIPELINE_TEST_DB_URL")
    if not server:
        pytest.skip("Requires disposable PostgreSQL")
    name = f"parcels_{uuid.uuid4().hex[:12]}"
    with psycopg.connect(server, autocommit=True) as db:
        # Les rôles sont communs à toutes les bases du serveur : mêmes attributs que chez Supabase et dans les autres tests.
        for role, attributes in (("anon", ""), ("authenticated", ""), ("service_role", "bypassrls")):
            if not db.execute("select 1 from pg_roles where rolname = %s", (role,)).fetchone():
                db.execute(f"create role {role} nologin {attributes}")
        db.execute(f"create database {name}")
    try:
        yield Base(psycopg.conninfo.make_conninfo(server, dbname=name))
    finally:
        with psycopg.connect(server, autocommit=True) as db:
            db.execute(f"drop database {name} with (force)")


def test_the_reference_is_stored_with_its_document_and_page_and_no_quote(base):
    base.sale("maison", "Première page sans désignation du bien vendu.", DESIGNATION)
    base.sale("sans-piece")
    assert base.run() == {"due": 1, "read": 1, "outcomes": {"found": 1}}
    [row] = base.execute("select to_jsonb(parcels) from public.auction_sale_document_parcels parcels")
    proof = {
        key: row[0][key] for key in ("parcel_refs", "total_area_m2", "document_type", "document_url", "page_number")
    }
    assert proof == {
        "parcel_refs": [{"prefix": "000", "section": "AB", "number": "12"}], "total_area_m2": 640,
        "document_type": "pv_huissier", "document_url": "https://pieces.example/maison.pdf", "page_number": 2,
    }  # fmt: skip
    assert "maison cadastrée" not in json.dumps(row[0], ensure_ascii=False)
    assert base.served() == ["maison"]


def test_an_unchanged_sale_is_not_read_again(base):
    base.sale("maison", DESIGNATION)
    base.run()
    assert base.run()["due"] == 0


@pytest.mark.parametrize(
    "change",
    [
        "update public.auction_sales set city = 'Autreville'",
        "update public.auction_sales set postal_code = '33998'",
        "update public.auction_sales set quality_flags = '[\"multi_lot_sale\"]'",
        'update public.auction_sales set raw_payload = \'{"source_lot_selection": {"status": "ambiguous"}}\'',
        "update public.auction_extractions set updated_at = now() + interval '1 hour'",
        "update public.auction_sale_document_parcels set rule_version = 'masque'",
    ],
)
def test_what_the_rule_reads_brings_the_sale_back(base, change):
    base.sale("maison", DESIGNATION)
    base.run()
    base.execute(change)
    assert base.run()["due"] == 1
    assert base.run()["due"] == 0


def test_a_sale_loses_its_reference_with_the_text_that_proved_it(base):
    base.sale("modifiee", DESIGNATION)
    base.sale("supprimee", DESIGNATION)
    base.run()
    base.text("modifiee", "Le bien est une maison dont la désignation a été retirée.")
    base.execute("delete from public.auction_extractions where source_url = 'supprimee'")
    base.run()
    assert base.outcomes() == {"modifiee": "no_reference", "supprimee": "no_document"}
    assert base.served() == []
    assert base.run()["due"] == 0


def test_an_excluded_sale_is_neither_read_nor_served(base):
    base.sale("lue", DESIGNATION)
    base.run()
    base.sale("jamais-lue", DESIGNATION, source_urls=json.dumps(["absorbee"]))
    base.execute("insert into public.document_reading_exclusions(source_url) values ('lue'), ('absorbee')")
    assert base.run()["due"] == 0
    assert (base.outcomes(), base.served()) == ({"lue": "found"}, [])


def test_only_upcoming_sales_are_read(base):
    base.sale("passee", DESIGNATION, sale_date="2020-01-01")
    base.sale("retiree", DESIGNATION, status="cancelled")
    assert base.run()["due"] == 0


def test_a_lot_of_a_listing_with_several_lots_has_no_reference(base):
    base.sale(
        "lot", DESIGNATION, raw_payload=json.dumps({"source_lot_selection": {"status": "selected", "lot_number": 1}})
    )
    base.run()
    assert base.outcomes() == {"lot": "several_lots"}


def test_a_dry_run_counts_every_sale_and_writes_nothing(base):
    base.sale("lue", DESIGNATION)
    base.run()
    base.sale("nouvelle", "Le bien est une maison sans référence au cadastre.")
    assert base.run(dry_run=True) == {
        "due": 2, "read": 2, "outcomes": {"found": 1, "no_reference": 1}, "dry_run": True,
    }  # fmt: skip
    assert base.outcomes() == {"lue": "found"}


def test_a_sale_in_error_is_counted_and_does_not_block_the_next_ones(base, monkeypatch, capsys):
    base.sale("en-panne", "Texte en panne. " + DESIGNATION, sale_date="2099-01-01")
    base.sale("suivante", DESIGNATION, sale_date="2099-01-02")
    read = document_parcels_pass.read_document_parcels

    def fail(sale: Any, documents: Any) -> Any:
        if "en panne" in documents[0].pages[1]:
            raise ValueError("AB 12, https://pieces.example/en-panne.pdf")
        return read(sale, documents)

    monkeypatch.setattr(document_parcels_pass, "read_document_parcels", fail)
    monkeypatch.setenv("DOCUMENT_PARCELS_ENABLED", "true")
    monkeypatch.setattr(supabase_client, "connect", lambda *_: psycopg.connect(base.url))
    monkeypatch.setattr(document_parcels_pass, "direct_database_url", lambda _: base.url)
    assert document_parcels_pass.main([]) == 1
    counts = {"due": 2, "read": 1, "outcomes": {"found": 1}, "failed": {"ValueError": 1}}
    captured = capsys.readouterr()
    assert (json.loads(captured.out), captured.err) == (counts, "")
    assert base.outcomes() == {"suivante": "found"}
    assert base.run()["due"] == 1


def test_a_refused_write_is_rolled_back_before_the_next_sale(base):
    base.sale("refusee", DESIGNATION, sale_date="2099-01-01")
    base.sale("suivante", "Le bien est une maison sans référence au cadastre.", sale_date="2099-01-02")
    base.execute(
        "alter table public.auction_sale_document_parcels add constraint essai check (outcome <> 'found') not valid"
    )
    assert base.run()["failed"] == {"CheckViolation": 1}
    assert base.outcomes() == {"suivante": "no_reference"}


def test_a_pass_is_bounded_and_resumes(base):
    for index in range(3):
        base.sale(f"vente-{index}", DESIGNATION, sale_date=f"2099-01-0{index + 1}")
    assert base.run(max_sales=1)["read"] == 1
    ticks = iter([0.0, 1.0, 121.0])
    assert base.run(clock=lambda: next(ticks)) == {"due": 2, "read": 1, "outcomes": {"found": 1}, "stopped": "budget"}
    assert set(base.outcomes()) == {"vente-0", "vente-1"}

"""Base jetable des passages qui lisent le texte enregistré des pièces : les seules tables lues, et les vraies migrations de la
table écrite. Sans ``PIPELINE_TEST_DB_URL``, les tests qui s'en servent sont ignorés."""

from __future__ import annotations

import json
import os
import re
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any, ClassVar

import psycopg
import pytest

MIGRATIONS = Path(__file__).resolve().parents[3] / "supabase" / "migrations"
_EXCLUSION_MIGRATION = MIGRATIONS / "20270104230000_information_agent_reading_exclusion_and_identity_opposition.sql"


class SaleReadingBase:
    migrations: ClassVar[tuple[Path, ...]]

    def __init__(self, url: str) -> None:
        self.url = url
        self.execute(
            """create table public.auction_sales(id uuid primary key default gen_random_uuid(), source_url text unique not null,
                 source_name text not null default 'source-essai', observations jsonb, source_urls jsonb, city text, postal_code text,
                 property_type text, title text, description text, quality_flags jsonb, raw_payload jsonb, sale_date timestamptz,
                 status text not null default 'upcoming');
               create table public.auction_extractions(id uuid primary key default gen_random_uuid(), source_url text not null,
                 provider text not null, result jsonb, updated_at timestamptz not null default clock_timestamp());
               create table public.auction_cadastre_parcels(source_url text, section text, parcel_number text, match_kind text);
               create table public.document_reading_exclusions(source_url text primary key, reason text);
               create table public.user_sale_unlocks(sale_id uuid);
               create table public.user_favorites(sale_id uuid);
               create schema app_private;
               create function app_private.catalogue_withdrawn_sources() returns text[] language sql as
                 $$select array['source-retiree']$$;
               create function app_private.sale_is_fully_withdrawn(text, jsonb, text[]) returns boolean language sql as
                 $$select $1 = any ($3)$$;"""
        )
        function = re.search(
            r"create or replace function public\.sales_excluded_from_document_reading\(.*?\n\$\$;",
            _EXCLUSION_MIGRATION.read_text(encoding="utf-8"),
            re.S,
        )
        assert function is not None
        self.execute(function.group())
        for migration in self.migrations:
            self.execute(migration.read_text(encoding="utf-8"))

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


@contextmanager
def disposable_base[Base: SaleReadingBase](kind: type[Base]) -> Iterator[Base]:
    server = os.getenv("PIPELINE_TEST_DB_URL")
    if not server:
        pytest.skip("Requires disposable PostgreSQL")
    name = f"reading_{uuid.uuid4().hex[:12]}"
    with psycopg.connect(server, autocommit=True) as db:
        # Les rôles sont communs à toutes les bases du serveur : mêmes attributs que chez Supabase et dans les autres tests.
        for role, attributes in (("anon", ""), ("authenticated", ""), ("service_role", "bypassrls")):
            if not db.execute("select 1 from pg_roles where rolname = %s", (role,)).fetchone():
                db.execute(f"create role {role} nologin {attributes}")
        db.execute(f"create database {name}")
    try:
        yield kind(psycopg.conninfo.make_conninfo(server, dbname=name))
    finally:
        with psycopg.connect(server, autocommit=True) as db:
            db.execute(f"drop database {name} with (force)")

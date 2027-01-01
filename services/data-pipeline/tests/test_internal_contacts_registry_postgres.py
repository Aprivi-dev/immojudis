"""SQL du registre des contacts internes exécuté sur une vraie base PostgreSQL jetable.

``test_internal_contacts_registry.py`` ne compare que des sous-chaînes du SQL : ici ``_INSERT_SQL`` est
exécuté pour de bon, par ``write_internal_contacts_connection`` (relecture des ids, un point de sauvegarde par
ligne). Il faut ``PIPELINE_TEST_DB_URL`` (service ``postgres`` de ``ci.yml``) ; sans elle, les tests sont
ignorés. Chaque test crée sa propre base, supprimée ensuite.

Le schéma reprend les colonnes, contraintes et gardes du registre qui comptent pour cette écriture
(``20260928160000_information_agent_contact_registry.sql`` et ``20261023120000_information_agent_legal_safeguards.sql``,
dont le déclencheur d'opposition est exécuté tel quel), sans les tables ni les rôles du reste de l'application.
Adresses fictives (exemple.test).
"""

from __future__ import annotations

import os
import re
import uuid
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from src.internal_contact_readings import partially_read
from src.models import INTERNAL_CONTACTS_KEY, AuctionSale
from src.normalize import normalize_sale
from src.storage import internal_contacts as registry

URL = "https://www.licitor.com/annonce/10/99/99/vente-aux-encheres/un-appartement/paris-16eme/paris/109999.html"
FIRST = "2026-10-14T10:00:00+00:00"
SECOND = "2026-10-15T10:00:00+00:00"

SCHEMA = """
create table public.auction_sales (
  id uuid primary key default gen_random_uuid(),
  source_url text not null unique
);

create table public.information_agent_contacts (
  id uuid primary key default gen_random_uuid(),
  sale_id uuid references public.auction_sales(id) on delete set null,
  scope_sale_id uuid,
  email text not null,
  normalized_email text generated always as (lower(btrim(email))) stored,
  display_name text,
  role text not null default 'source_contact' check (
    role in (
      'lawyer', 'notary', 'commissaire_de_justice', 'organizer', 'source_contact', 'manual_professional'
    )
  ),
  provenance jsonb not null default '[]'::jsonb,
  verification_status text not null default 'unverified' check (
    verification_status in ('unverified', 'source_observed', 'verified', 'rejected')
  ),
  opposition_status text not null default 'unknown' check (opposition_status in ('unknown', 'none', 'opposed')),
  bounce_status text not null default 'none' check (bounce_status in ('none', 'temporary', 'permanent')),
  source_name text,
  source_url text,
  metadata jsonb not null default '{}'::jsonb,
  last_seen_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  source_kind text,
  observed_at timestamptz,
  observed_by text,
  source_directory_name text,
  observed_by_user_id uuid,
  opposed_at timestamptz,
  identity_keys text[] not null default '{}'::text[],
  constraint information_agent_contacts_identity_unique unique nulls not distinct (scope_sale_id, normalized_email),
  constraint information_agent_contacts_source_kind_check check (
    source_kind is null
    or source_kind in ('sale_listing', 'other_listing', 'firm_website', 'official_directory', 'admin_entry')
  ),
  constraint information_agent_contacts_observed_by_check check (observed_by is null or observed_by in ('agent', 'admin')),
  constraint information_agent_contacts_typed_source_check check (
    (source_kind is null) = (observed_at is null) and (source_kind is null) = (observed_by is null)
  )
);

create function public.guard_information_agent_contact_scope() returns trigger language plpgsql as $$
begin
  if new.scope_sale_id is distinct from new.sale_id then
    raise exception using errcode = '23514', message = 'A contact scope must match its sale at insertion time.';
  end if;
  return new;
end;
$$;

create trigger information_agent_contacts_scope_guard before insert on public.information_agent_contacts
for each row execute function public.guard_information_agent_contact_scope();

create schema app_private;
create table public.information_agent_identity_oppositions (
  identity_key text primary key,
  opposed_at timestamptz not null default now()
);
create table public.information_agent_missions (
  recipient_email text,
  recipient_identity_keys text[] not null default '{}'::text[],
  status text,
  sent_at timestamptz,
  provider_message_id text
);
"""
SAFEGUARDS = Path(__file__).parents[3] / "supabase/migrations/20261023120000_information_agent_legal_safeguards.sql"


def _opposition_trigger() -> str:
    """Fonctions d'opposition par identité et leur déclencheur, lus dans la migration."""
    migration = SAFEGUARDS.read_text(encoding="utf-8")
    statements = [
        re.search(rf"create or replace function app_private\.{name}\(.*?\n\$\$;", migration, re.DOTALL)
        for name in ("information_agent_identity_is_blocked", "apply_information_agent_identity_opposition")
    ]
    trigger = re.search(r"create trigger immojudis_information_agent_contacts_identity_opposition.*?;", migration, re.DOTALL)
    return "\n".join(found[0] for found in (*statements, trigger) if found)


@pytest.fixture
def registry_db() -> Iterator[Any]:
    base = os.getenv("PIPELINE_TEST_DB_URL")
    if not base:
        pytest.skip("Requires disposable PostgreSQL")
    psycopg = pytest.importorskip("psycopg")

    name = f"contacts_{uuid.uuid4().hex[:10]}"
    with psycopg.connect(base, autocommit=True) as admin:
        admin.execute(f"create database \"{name}\" template template0 encoding 'UTF8'")
    url = re.sub(r"/[^/?]+(\?|$)", rf"/{name}\1", base, count=1)
    try:
        with psycopg.connect(url, autocommit=True) as db:
            db.execute(SCHEMA)
            db.execute(_opposition_trigger())
            yield db
    finally:
        with psycopg.connect(base, autocommit=True) as admin:
            admin.execute(f'drop database if exists "{name}" with (force)')


def _sale(*emails: str) -> AuctionSale:
    return AuctionSale(
        source_name="licitor",
        source_url=URL,
        sale_date=datetime.now(UTC) + timedelta(days=30),
        internal_contacts=[
            {"email": email, "name": "Maître Exemple, Avocat", "role": "lawyer", "source_url": URL} for email in emails
        ],
    )


def _sale_id(db: Any) -> str:
    return str(db.execute("insert into public.auction_sales(source_url) values (%s) returning id", (URL,)).fetchone()[0])


def _row(db: Any, email: str) -> dict[str, Any] | None:
    found = db.execute(
        "select to_jsonb(c) from public.information_agent_contacts c where normalized_email = %s", (email,)
    ).fetchall()
    assert len(found) <= 1
    return found[0][0] if found else None


def _count(db: Any) -> int:
    return db.execute("select count(*) from public.information_agent_contacts").fetchone()[0]


def test_two_writes_of_one_address_leave_one_refreshed_row_that_keeps_its_first_observation_date(
    registry_db: Any,
) -> None:
    sale_id = _sale_id(registry_db)
    email = "maitre@exemple.test"

    assert registry.write_internal_contacts_connection(registry_db, [_sale(email)], FIRST) == 1
    first = _row(registry_db, email)
    assert first is not None
    assert first["scope_sale_id"] == first["sale_id"] == sale_id
    assert (first["source_kind"], first["observed_by"], first["verification_status"]) == (
        "sale_listing",
        "agent",
        "source_observed",
    )
    assert first["source_url"] == URL and first["source_name"] == "licitor" and first["role"] == "lawyer"
    assert datetime.fromisoformat(first["observed_at"]) == datetime.fromisoformat(FIRST)

    assert registry.write_internal_contacts_connection(registry_db, [_sale(email)], SECOND) == 1
    second = _row(registry_db, email)
    assert second is not None and _count(registry_db) == 1  # idempotent : ni doublon ni erreur
    assert datetime.fromisoformat(second["observed_at"]) == datetime.fromisoformat(SECOND)
    assert datetime.fromisoformat(second["last_seen_at"]) == datetime.fromisoformat(SECOND)
    assert second["created_at"] == first["created_at"]  # la date du premier relevé n'est jamais réécrite
    assert second["id"] == first["id"]


def test_an_address_read_again_on_another_site_takes_that_whole_origin(registry_db: Any) -> None:
    _sale_id(registry_db)
    email = "maitre@exemple.test"
    page = "https://avoventes.fr/enchere/un-bien-exemple"
    registry.write_internal_contacts_connection(registry_db, [_sale(email)], FIRST)
    first = _row(registry_db, email)
    sale = _sale(email)
    sale.internal_contacts = [{**sale.internal_contacts[0], "source_name": "avoventes", "source_url": page}]

    registry.write_internal_contacts_connection(registry_db, [sale], SECOND)

    second = _row(registry_db, email)
    assert first is not None and second is not None and _count(registry_db) == 1
    assert (second["source_name"], second["source_url"]) == ("avoventes", page)
    assert second["metadata"]["observation_channel"] == registry.AVOVENTES_CHANNEL
    assert second["provenance"][0]["source_url"] == page
    assert second["created_at"] == first["created_at"]


def test_an_opposed_address_is_neither_written_nor_refreshed(registry_db: Any) -> None:
    sale_id = _sale_id(registry_db)
    # Opposition globale (sans portée) et opposition portée par la vente : toutes deux bloquent l'adresse.
    # Une ligne d'opposition ne garde aucune donnée de source (déclencheur de la migration).
    registry_db.execute(
        "insert into public.information_agent_contacts (email, opposition_status) values (%s, 'opposed')",
        ("globale@exemple.test",),
    )
    registry_db.execute(
        "insert into public.information_agent_contacts (sale_id, scope_sale_id, email, opposition_status) "
        "values (%s, %s, %s, 'opposed')",
        (sale_id, sale_id, "portee@exemple.test"),
    )
    before = {email: _row(registry_db, email) for email in ("globale@exemple.test", "portee@exemple.test")}

    written = registry.write_internal_contacts_connection(
        registry_db, [_sale("Globale@Exemple.test", "portee@exemple.test", "libre@exemple.test")], FIRST
    )

    assert written == 3  # les trois instructions s'exécutent ; seules les adresses libres produisent une ligne
    assert _count(registry_db) == 3
    assert {email: _row(registry_db, email) for email in before} == before  # lignes d'opposition intactes
    free = _row(registry_db, "libre@exemple.test")
    assert free is not None and free["opposition_status"] == "unknown"

    registry.write_internal_contacts_connection(registry_db, [_sale("globale@exemple.test", "portee@exemple.test")], SECOND)
    assert {email: _row(registry_db, email) for email in before} == before


def test_a_row_of_another_kind_is_never_rewritten(registry_db: Any) -> None:
    sale_id = _sale_id(registry_db)
    email = "saisie@exemple.test"
    registry_db.execute(
        "insert into public.information_agent_contacts "
        "(sale_id, scope_sale_id, email, display_name, role, verification_status, opposition_status, "
        " source_name, source_url, source_kind, observed_at, observed_by, last_seen_at) "
        "values (%s, %s, %s, 'Saisie administrateur', 'manual_professional', 'verified', 'none', "
        " 'admin', 'https://exemple.test/cabinet', 'admin_entry', %s, 'admin', %s)",
        (sale_id, sale_id, email, "2026-09-01T00:00:00+00:00", "2026-09-01T00:00:00+00:00"),
    )
    before = _row(registry_db, email)

    registry.write_internal_contacts_connection(registry_db, [_sale(email)], FIRST)
    registry.write_internal_contacts_connection(registry_db, [_sale(email)], SECOND)

    assert _count(registry_db) == 1
    assert _row(registry_db, email) == before  # ni observed_at, ni source_url, ni nom, ni type n'ont bougé


def _reading(email: str, **contact: str) -> AuctionSale:
    sale = _sale(email)
    sale.internal_contacts = [{**sale.internal_contacts[0], **contact}]
    return sale


def _identity(row: dict[str, Any] | None) -> tuple[Any, Any]:
    assert row is not None
    return row["role"], row["display_name"]


def test_a_new_reading_corrects_the_role_the_name_and_the_origin_together(registry_db: Any) -> None:
    _sale_id(registry_db)
    email = "etude@exemple.test"
    page = f"{URL}?lecture=2"
    registry.write_internal_contacts_connection(registry_db, [_sale(email)], FIRST)

    corrected = _reading(email, role="commissaire_de_justice", name="Maître Autre, Commissaire de justice", source_url=page)
    registry.write_internal_contacts_connection(registry_db, [corrected], SECOND)

    row = _row(registry_db, email)
    assert _identity(row) == ("commissaire_de_justice", "Maître Autre, Commissaire de justice")
    assert row is not None and row["source_url"] == row["provenance"][0]["source_url"] == page
    assert row["metadata"]["observation_channel"] == registry.OBSERVATION_CHANNEL


@pytest.mark.parametrize(
    ("reading", "expected"),
    [
        ({"name": ""}, ("lawyer", "Maître Exemple, Avocat")),
        ({"name": "", "role": "notary"}, ("notary", None)),
        ({"name": "Maître Autre"}, ("lawyer", "Maître Autre")),
    ],
)
def test_an_empty_name_replaces_a_known_one_only_with_another_role(
    registry_db: Any, reading: dict[str, str], expected: tuple[str, str | None]
) -> None:
    _sale_id(registry_db)
    email = "maitre@exemple.test"
    registry.write_internal_contacts_connection(registry_db, [_sale(email)], FIRST)

    registry.write_internal_contacts_connection(registry_db, [_reading(email, **reading)], SECOND)

    assert _identity(_row(registry_db, email)) == expected


@pytest.mark.parametrize("channel", registry._COLLECTION_CHANNELS)
def test_identity_keys_never_describe_a_replaced_name(registry_db: Any, channel: str) -> None:
    _sale_id(registry_db)
    email = "maitre@exemple.test"
    keys = ["lawyer|paris|exemple jeanne"]
    registry.write_internal_contacts_connection(registry_db, [_sale(email)], FIRST)
    registry_db.execute(
        "update public.information_agent_contacts set identity_keys = %s, "
        "metadata = metadata || jsonb_build_object('observation_channel', %s::text)",
        (keys, channel),
    )

    registry.write_internal_contacts_connection(registry_db, [_sale(email)], SECOND)
    same = _row(registry_db, email)
    assert same is not None and same["identity_keys"] == keys

    registry.write_internal_contacts_connection(registry_db, [_reading(email, name="Maître Autre")], SECOND)
    renamed = _row(registry_db, email)
    assert renamed is not None and renamed["identity_keys"] == []


@pytest.mark.parametrize("metadata", ['{"observation_channel": "information_agent_draft"}', "{}"])
def test_a_listing_row_written_by_the_agent_keeps_its_content(registry_db: Any, metadata: str) -> None:
    sale_id = _sale_id(registry_db)
    email = "maitre@exemple.test"
    registry_db.execute(
        "insert into public.information_agent_contacts "
        "(sale_id, scope_sale_id, email, display_name, role, source_name, source_url, source_kind, observed_at, "
        " observed_by, identity_keys, metadata) "
        "values (%s, %s, %s, 'Étude Exemple', 'notary', 'licitor', %s, 'sale_listing', %s, 'agent', "
        " array['notary|paris|exemple jeanne'], %s::jsonb)",
        (sale_id, sale_id, email, URL, FIRST, metadata),
    )
    before = _row(registry_db, email)
    assert before is not None

    elsewhere = _reading(email, source_name="avoventes", source_url="https://avoventes.fr/enchere/un-bien-exemple")
    registry.write_internal_contacts_connection(registry_db, [elsewhere], SECOND)
    assert _row(registry_db, email) == before

    registry.write_internal_contacts_connection(registry_db, [_sale(email)], SECOND)
    after = _row(registry_db, email)
    assert after is not None and datetime.fromisoformat(after["observed_at"]) == datetime.fromisoformat(SECOND)
    dates = ("observed_at", "last_seen_at")
    assert {**after, **{key: before[key] for key in dates}} == before


def test_an_address_opposed_after_its_collection_is_never_corrected(registry_db: Any) -> None:
    _sale_id(registry_db)
    email = "maitre@exemple.test"
    registry.write_internal_contacts_connection(registry_db, [_sale(email)], FIRST)
    registry_db.execute(
        "update public.information_agent_contacts set opposition_status = 'opposed' where normalized_email = %s", (email,)
    )
    before = _row(registry_db, email)
    assert before is not None and before["display_name"] is None and before["source_kind"] is None

    registry.write_internal_contacts_connection(registry_db, [_reading(email, role="notary", name="Autre")], SECOND)

    assert _row(registry_db, email) == before


def _page_read(*emails: str, url: str = URL, source: str = "licitor") -> AuctionSale:
    """Vente d'une page dont les contacts viennent d'être lus ; sans adresse, la page n'en donne aucune."""
    contacts = [{"email": email, "name": "Maître Exemple, Avocat", "role": "lawyer", "source_name": source} for email in emails]
    sale = normalize_sale({"source_name": source, "source_url": url, INTERNAL_CONTACTS_KEY: contacts})
    return sale.model_copy(update={"source_url": URL, "sale_date": datetime.now(UTC) + timedelta(days=30)})


def _channel(db: Any, email: str) -> tuple[Any, Any]:
    row = _row(db, email)
    assert row is not None
    return row["metadata"].get("observation_channel"), row["metadata"].get("superseded_channel")


@pytest.mark.parametrize("remaining", [(), ("autre@exemple.test",)])
def test_an_address_its_page_no_longer_gives_is_set_aside_until_it_returns(
    registry_db: Any, remaining: tuple[str, ...]
) -> None:
    _sale_id(registry_db)
    email = "maitre@exemple.test"
    channel = registry.OBSERVATION_CHANNEL
    registry.write_internal_contacts_connection(registry_db, [_page_read(email)], FIRST)
    before = _row(registry_db, email)

    registry.write_internal_contacts_connection(registry_db, [_page_read(*remaining)], SECOND)
    after = _row(registry_db, email)
    assert _channel(registry_db, email) == (f"{channel}_superseded", channel)
    assert before is not None and after is not None
    assert {**after, "metadata": None} == {**before, "metadata": None}  # dates comprises : la purge suit son cours
    for other in remaining:
        assert _channel(registry_db, other) == (channel, None)

    registry.write_internal_contacts_connection(registry_db, [_page_read(email, *remaining)], SECOND)
    assert _channel(registry_db, email) == (channel, None)


def test_without_a_full_reading_of_its_own_page_an_address_stays(registry_db: Any) -> None:
    _sale_id(registry_db)
    email = "maitre@exemple.test"
    registry.write_internal_contacts_connection(registry_db, [_page_read(email)], FIRST)
    before = _row(registry_db, email)

    unread = normalize_sale({"source_name": "licitor", "source_url": URL})
    unread.sale_date = datetime.now(UTC) + timedelta(days=30)
    other = {"email": "autre@exemple.test", "name": "", "role": "lawyer", "source_name": "licitor"}
    partial = normalize_sale({"source_name": "licitor", "source_url": URL, INTERNAL_CONTACTS_KEY: partially_read([other])})
    partial.sale_date = unread.sale_date
    for sale in (
        unread,
        partial,
        _page_read(url=f"{URL}?autre"),
        _page_read(url="https://avoventes.fr/enchere/un-bien-exemple", source="avoventes"),
    ):
        registry.write_internal_contacts_connection(registry_db, [sale], SECOND)
        assert _row(registry_db, email) == before
    assert _channel(registry_db, other["email"]) == (registry.OBSERVATION_CHANNEL, None)


@pytest.mark.parametrize(
    "change",
    [
        "opposition_status = 'opposed'",
        "source_kind = 'admin_entry', observed_by = 'admin'",
        "metadata = '{\"observation_channel\": \"information_agent_draft\"}'",
    ],
)
def test_only_a_row_of_the_collection_is_set_aside(registry_db: Any, change: str) -> None:
    _sale_id(registry_db)
    email = "maitre@exemple.test"
    registry.write_internal_contacts_connection(registry_db, [_page_read(email)], FIRST)
    registry_db.execute(f"update public.information_agent_contacts set {change}")
    before = _row(registry_db, email)

    registry.write_internal_contacts_connection(registry_db, [_page_read()], SECOND)

    assert _row(registry_db, email) == before

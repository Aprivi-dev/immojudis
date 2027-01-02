"""Passage qui lit la référence cadastrale dans les pièces : ce qui est relu, écrit, journalisé (textes inventés).

Les tests de la base s'exécutent sur une base jetable (``PIPELINE_TEST_DB_URL``), sinon ils sont ignorés.
"""

from __future__ import annotations

import json
import os
import re
import threading
import uuid
from collections.abc import Callable, Iterator, Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import anthropic
import httpx
import psycopg
import pytest

from src import autonomous_runner, document_parcels_pass
from src.config import load_settings
from src.document_parcels_ai import READING_VERSION
from src.enrichment.anthropic_reader import HAIKU, AnthropicTextClient, ReaderOutputCut
from src.llm_requests import LLMRequestBudgetExhausted, LLMRequestTransportAmbiguous
from src.pipeline_usage import PipelineBudgetExhausted
from src.storage import supabase_client

MIGRATIONS = Path(__file__).resolve().parents[3] / "supabase" / "migrations"
TABLE_MIGRATION = MIGRATIONS / "20270106000100_sale_document_parcels.sql"
MIGRATION = MIGRATIONS / "20270107000100_document_parcels_ai_reading.sql"
CONFIRMED = {"rule_only": 0, "confirmed": 1, "ai_only": 0}
DESIGNATION = "Le bien mis en vente est une maison cadastrée section AB n° 12 pour 06 a 40 ca."


class Model:
    """Le modèle simulé : compte les demandes, rend le même verdict à chaque repère, ou lève ``error``."""

    def __init__(
        self, verdict: str = "oui", *, error: Exception | None = None, during: Callable[[], None] | None = None
    ):
        self.verdict = verdict
        self.error = error
        self.during = during
        self.prompts: list[str] = []

    def __call__(self, system_prompt: str, user_prompt: str) -> Mapping[str, object]:
        self.prompts.append(user_prompt)
        if self.during:
            self.during()
        if self.error:
            raise self.error
        marks = re.findall(r"⟦(P\d+)⟧", user_prompt)
        return {"parcelles": [{"repere": mark, "bien_vendu": self.verdict} for mark in marks], "autre_parcelle": "non"}


def _provider_error(status: int) -> anthropic.APIStatusError:
    response = httpx.Response(status, request=httpx.Request("POST", "https://api.example"))
    return anthropic.APIStatusError("AB 12", response=response, body=None)


def test_the_view_reads_the_version_of_the_pipeline():
    assert f"parcels.rule_version = '{READING_VERSION}'" in MIGRATION.read_text(encoding="utf-8")


def test_the_pass_is_off_by_default(monkeypatch, capsys):
    monkeypatch.delenv("DOCUMENT_PARCELS_ENABLED", raising=False)
    monkeypatch.setattr(supabase_client, "connect", lambda *_: pytest.fail("aucune connexion"))
    assert load_settings()["document_parcels_enabled"] is False
    assert document_parcels_pass.main([]) == 0
    assert json.loads(capsys.readouterr().out) == {"skipped": "DOCUMENT_PARCELS_ENABLED is off"}


def test_only_claude_haiku_reads_whatever_the_configured_model(monkeypatch):
    monkeypatch.setenv("ANTHROPIC_API_KEY", "test-key")
    monkeypatch.setenv("ANTHROPIC_TEXT_MODEL", "claude-sonnet-5-5")
    client = document_parcels_pass._haiku().__self__
    assert isinstance(client, AnthropicTextClient)
    assert (client.model, client.effort) == (HAIKU, "high") == ("claude-haiku-5-5", "high")
    monkeypatch.delenv("ANTHROPIC_API_KEY")
    assert document_parcels_pass._haiku() is None


def test_the_last_call_ends_before_the_runner_stops_the_pass():
    starts_in = 60
    assert document_parcels_pass.BUDGET_SECONDS < document_parcels_pass.LAST_CALL_ENDS_SECONDS
    assert autonomous_runner.DOCUMENT_PARCELS_BUDGET_SECONDS >= document_parcels_pass.LAST_CALL_ENDS_SECONDS + starts_in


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
                 source_name text not null default 'source-essai', observations jsonb, source_urls jsonb, city text, postal_code text, quality_flags jsonb, raw_payload jsonb, sale_date timestamptz,
                 status text not null default 'upcoming');
               create table public.auction_extractions(id uuid primary key default gen_random_uuid(), source_url text not null,
                 provider text not null, result jsonb, updated_at timestamptz not null default clock_timestamp());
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
            r"create or replace function public\.sales_excluded_from_document_reading\(.*?\n\$\$;", exclusion, re.S
        )
        assert function is not None
        self.execute(function.group())
        for migration in (TABLE_MIGRATION, MIGRATION):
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

    def run(self, model: Model | None = None, **options: Any) -> dict[str, Any]:
        with psycopg.connect(self.url) as db:
            return document_parcels_pass.run_pass(db, reader=model or Model(), **options)

    def retry_now(self) -> None:
        self.execute(
            "update public.auction_sale_document_parcels set ai_next_attempt_at = now() where ai_next_attempt_at is not null"
        )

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
    assert base.run() == {
        "due": 1, "read": 1, "outcomes": {"found": 1}, "references": CONFIRMED, "ai_calls": 1,
    }  # fmt: skip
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
    assert (base.outcomes(), base.served()) == ({"lue": "excluded"}, [])
    kept = "select parcel_refs, document_url, page_number, ai_input_key from public.auction_sale_document_parcels"
    assert base.execute(kept) == [(None, None, None, None)]
    # Exclusion levée : la vente est relue.
    base.execute("delete from public.document_reading_exclusions where source_url = 'lue'")
    assert base.run()["outcomes"] == {"found": 1}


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
    base.sale("a-lire", DESIGNATION)
    model = Model()
    counts = base.run(model, dry_run=True)
    assert counts == {
        "due": 3, "read": 3, "outcomes": {"found": 2, "no_reference": 1},
        "references": {"rule_only": 1, "confirmed": 1, "ai_only": 0}, "dry_run": True, "ai": counts["ai"],
    }  # fmt: skip
    assert (model.prompts, counts["ai"]["sales"]) == ([], 1)
    assert 0 < counts["ai"]["expected_eur"] < counts["ai"]["maximum_eur"] < 0.05
    assert counts["ai"]["excerpt_chars"] > 70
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
    monkeypatch.setattr(document_parcels_pass, "_haiku", lambda: Model())
    assert document_parcels_pass.main([]) == 1
    counts = {
        "due": 2, "read": 1, "outcomes": {"found": 1}, "references": CONFIRMED, "ai_calls": 1, "failed": {"ValueError": 1},
    }  # fmt: skip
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
    # La lecture refusée a été payée : son essai reste compté.
    assert base.outcomes() == {"refusee": "ai_failed", "suivante": "no_reference"}


def test_a_pass_is_bounded_and_resumes(base):
    for index in range(3):
        base.sale(f"vente-{index}", DESIGNATION, sale_date=f"2099-01-0{index + 1}")
    assert base.run(max_sales=1)["read"] == 1
    ticks = iter([0.0, 1.0, document_parcels_pass.BUDGET_SECONDS + 1])
    assert base.run(clock=lambda: next(ticks)) == {
        "due": 2, "read": 1, "outcomes": {"found": 1}, "references": CONFIRMED, "ai_calls": 1, "stopped": "budget",
    }  # fmt: skip
    assert set(base.outcomes()) == {"vente-0", "vente-1"}


# --- lecture par l'IA : jamais payée deux fois, arrêt propre ----------------------------------------------------------

ATTEMPTS = "select outcome, ai_attempts, ai_next_attempt_at is not null from public.auction_sale_document_parcels"


def test_the_rule_alone_is_never_served(base):
    base.sale("maison", DESIGNATION)
    assert base.run(Model("non"))["outcomes"] == {"ai_found_nothing": 1}
    assert base.served() == []


@pytest.mark.parametrize("model", [Model(), Model("non")])
def test_a_text_written_again_unchanged_is_not_paid_twice(base, model):
    base.sale("maison", DESIGNATION)
    base.run(model)
    asked = len(model.prompts)
    outcomes = base.outcomes()
    base.execute("update public.auction_extractions set updated_at = now() + interval '1 hour'")
    base.execute("update public.auction_sale_document_parcels set rule_version = 'masque'")
    assert "ai_calls" not in base.run(model)
    assert (len(model.prompts), base.outcomes(), base.run(model)["due"]) == (asked, outcomes, 0)


def test_a_changed_designation_is_read_again(base):
    base.sale("maison", DESIGNATION)
    base.run()
    base.text("maison", DESIGNATION.replace("n° 12", "n° 13"))
    assert base.run()["ai_calls"] == 1
    assert base.execute("select parcel_refs -> 0 ->> 'number' from public.auction_sale_document_parcels") == [("13",)]


def test_no_model_is_asked_when_the_rule_already_refuses_the_sale(base):
    base.sale("lots", "Premier lot : " + DESIGNATION)
    base.sale("sans-cadastre", "Le bien mis en vente est une maison avec un jardin clos de murs.")
    model = Model()
    base.run(model)
    assert (model.prompts, base.outcomes()) == ([], {"lots": "several_lots", "sans-cadastre": "no_reference"})


@pytest.mark.parametrize(
    "error",
    [ReaderOutputCut("max_tokens"), LLMRequestTransportAmbiguous("délai"), _provider_error(400), RuntimeError("x")],
)
def test_a_failed_call_is_tried_four_times_at_most_and_never_right_away(base, error):
    base.sale("maison", DESIGNATION)
    model = Model(error=error)
    for attempt in range(1, 5):
        assert base.run(model)["outcomes"] == {"ai_failed": 1}
        assert base.execute(ATTEMPTS) == [("ai_failed", attempt, attempt < 4)]
        assert base.run(model)["due"] == 0
        base.retry_now()
    base.execute("update public.auction_extractions set updated_at = now() + interval '1 hour'")
    base.run(model)
    assert len(model.prompts) == 4


def test_a_later_attempt_that_succeeds_clears_the_failures(base):
    base.sale("maison", DESIGNATION)
    base.run(Model(error=ReaderOutputCut("max_tokens")))
    base.retry_now()
    base.run()
    assert (base.execute(ATTEMPTS), base.served()) == ([("found", 0, False)], ["maison"])


def test_the_attempt_is_written_before_the_call(base):
    """Le processus arrêté pendant l'appel : l'essai compte déjà."""
    base.sale("maison", DESIGNATION)
    seen: list[tuple] = []
    base.run(Model(during=lambda: seen.extend(base.execute(ATTEMPTS))))
    assert seen == [("ai_failed", 1, True)]


@pytest.mark.parametrize(
    "error", [PipelineBudgetExhausted("Daily LLM budget exhausted"), LLMRequestBudgetExhausted("hourly")]
)
def test_a_budget_refusal_ends_the_calls_without_using_an_attempt(base, error):
    base.sale("gardee", DESIGNATION, sale_date="2099-01-01")
    base.run()
    base.sale("nouvelle", DESIGNATION, sale_date="2099-01-02")
    base.text("gardee", DESIGNATION + " Le jardin est clos.")
    model = Model(error=error)
    counts = base.run(model)
    assert (counts["stopped"], counts["outcomes"], len(model.prompts)) == ("ai_budget", {"ai_waiting": 2}, 1)
    assert base.served() == ["gardee"]
    assert base.run()["outcomes"] == {"found": 2}
    assert base.served() == ["gardee", "nouvelle"]


def test_a_budget_refusal_of_a_new_sale_leaves_it_due(base):
    base.sale("nouvelle", DESIGNATION)
    base.run(Model(error=PipelineBudgetExhausted("Daily")))
    assert base.execute(ATTEMPTS) == [("ai_waiting", 0, False)]
    assert base.run()["outcomes"] == {"found": 1}


def test_a_provider_outage_costs_one_attempt_and_ends_the_calls(base):
    for name in ("une", "deux"):
        base.sale(name, DESIGNATION)
    model = Model(error=_provider_error(529))
    counts = base.run(model)
    assert (counts["stopped"], counts["ai_calls"], len(model.prompts)) == ("ai_error", 1, 1)
    assert sorted(base.execute(ATTEMPTS)) == [("ai_failed", 1, True), ("ai_waiting", 0, False)]


def test_the_daily_cap_counts_every_call_of_the_day(base):
    for index in range(3):
        base.sale(f"vente-{index}", DESIGNATION, sale_date=f"2099-01-0{index + 1}")
    found = {"vente-0": "found", "vente-1": "found"}
    for counts in (base.run(max_ai_sales_per_day=2), base.run(max_ai_sales_per_day=2)):
        assert (counts["stopped"], base.outcomes()) == ("ai_daily_cap", {**found, "vente-2": "ai_waiting"})
    base.execute("update public.auction_sale_document_parcels set ai_called_at = now() - interval '1 day'")
    assert base.run(max_ai_sales_per_day=2)["outcomes"] == {"found": 1}


@pytest.mark.parametrize(
    "options", [{"max_ai_sales_per_day": 0}, {"model": Model(error=PipelineBudgetExhausted("Daily"))}]
)
def test_sales_that_need_no_call_are_read_without_budget(base, options):
    base.sale("attend", DESIGNATION, sale_date="2099-01-01")
    base.sale("lots", "Premier lot : " + DESIGNATION, sale_date="2099-01-02")
    base.run(**options)
    assert base.outcomes() == {"attend": "ai_waiting", "lots": "several_lots"}
    # Sans appel possible, une vente jamais lue passe avant celle qui attend.
    base.sale("nouvelle", "Premier lot : " + DESIGNATION, sale_date="2099-01-03")
    base.run(max_ai_sales_per_day=0, max_sales=1)
    assert base.outcomes()["nouvelle"] == "several_lots"


@pytest.mark.parametrize(
    "change,served",
    [
        ({"text": DESIGNATION + " Le jardin est clos."}, ["maison"]),
        ({"text": DESIGNATION.replace("n° 12", "n° 13")}, []),
        ({"text": DESIGNATION.replace("Le bien mis en vente est une maison", "Il est")}, ["maison"]),
        ({"sql": "update public.auction_sales set postal_code = '33998'"}, []),
        ({"text": "Premier lot : " + DESIGNATION}, []),
    ],
)
def test_a_waiting_sale_keeps_only_a_reference_the_rule_still_reads(base, change, served):
    base.sale("maison", DESIGNATION)
    base.run()
    if "text" in change:
        base.text("maison", change["text"])
    else:
        base.execute(change["sql"])
    base.run(max_ai_sales_per_day=0)
    assert base.served() == served


def test_references_are_counted_by_the_reading_that_gives_them(base):
    base.sale("les-deux", DESIGNATION)
    base.sale("ia-seule", "Le jardin est clos de murs et planté. Il est cadastré section AB n° 12.")
    assert base.run()["references"] == {"rule_only": 0, "confirmed": 1, "ai_only": 1}
    base.sale("regle-seule", DESIGNATION)
    assert base.run(Model("non"))["references"] == {"rule_only": 1, "confirmed": 0, "ai_only": 0}


def test_followed_and_unlocked_sales_come_first(base):
    for index, name in enumerate(("proche", "suivie", "debloquee")):
        base.sale(name, DESIGNATION, sale_date=f"2099-01-0{index + 1}")
    for table, name in (("user_favorites", "suivie"), ("user_sale_unlocks", "debloquee")):
        base.execute(f"insert into public.{table} select id from public.auction_sales where source_url = %s", (name,))
    base.run(max_sales=2)
    assert set(base.outcomes()) == {"suivie", "debloquee"}


def test_a_sale_excluded_while_the_model_reads_it_keeps_nothing(base):
    base.sale("maison", DESIGNATION)
    exclude = "insert into public.document_reading_exclusions(source_url) values ('maison')"
    base.run(Model(during=lambda: base.execute(exclude)))
    assert base.execute("select parcel_refs from public.auction_sale_document_parcels") == [(None,)]
    base.run()
    assert (base.outcomes(), base.served()) == ({"maison": "excluded"}, [])


@pytest.mark.parametrize("first", ["pass", "command"])
def test_the_exclusion_command_and_the_pass_follow_each_other(base, monkeypatch, first):
    """Chacun verrouille la vente avant d'écrire : quel que soit l'ordre, rien n'est gardé."""
    base.sale("maison", DESIGNATION)
    [(sale_id,)] = base.execute("select id from public.auction_sales")
    written = document_parcels_pass._Reading(
        READING_VERSION, "", datetime.now(UTC), "found", [{"prefix": "000", "section": "AB", "number": "12"}], None, "pv_huissier",
        "https://pieces.example/1.pdf", 1,
    )  # fmt: skip
    exclude = "insert into public.document_reading_exclusions(source_url) values ('maison')"

    def write(connection: Any) -> None:
        document_parcels_pass._Pass(connection, None, False, 1, 0.0).write(sale_id, written)

    def forget(connection: Any) -> None:
        connection.execute("set lock_timeout = '10s'")
        document_parcels_pass.forget_references_of_excluded_sales(connection)
        connection.commit()

    with psycopg.connect(base.url) as ahead, psycopg.connect(base.url) as behind:
        if first == "pass":
            # La passe a lu « non exclue » et n'a pas encore validé quand la commande efface.
            monkeypatch.setattr(ahead, "commit", lambda: base.execute(exclude))
            write(ahead)
            monkeypatch.undo()
            late = threading.Thread(target=forget, args=(behind,))
        else:
            ahead.execute(exclude)
            document_parcels_pass.forget_references_of_excluded_sales(ahead)
            late = threading.Thread(target=write, args=(behind,))
        late.start()
        late.join(0.5)
        assert late.is_alive()
        ahead.commit()
        late.join(10)
    assert (
        base.execute("select parcel_refs from public.auction_sale_document_parcels where parcel_refs is not null") == []
    )


def test_a_sale_excluded_just_before_the_call_is_never_sent(base, monkeypatch):
    base.sale("maison", DESIGNATION)
    build = document_parcels_pass.build_request

    def exclude_then_build(*arguments: Any) -> Any:
        base.execute("insert into public.document_reading_exclusions(source_url) values ('maison')")
        return build(*arguments)

    monkeypatch.setattr(document_parcels_pass, "build_request", exclude_then_build)
    model = Model()
    base.run(model)
    assert (model.prompts, base.outcomes()) == ([], {})


def test_a_sale_whose_sources_are_all_withdrawn_is_not_read(base):
    base.sale("retiree", DESIGNATION, source_name="source-retiree")
    assert base.run()["due"] == 0


def test_without_a_key_the_pass_says_so_and_the_sale_waits(base, monkeypatch, capsys):
    base.sale("maison", DESIGNATION)
    monkeypatch.setenv("DOCUMENT_PARCELS_ENABLED", "true")
    monkeypatch.setattr(supabase_client, "connect", lambda *_: psycopg.connect(base.url))
    monkeypatch.setattr(document_parcels_pass, "direct_database_url", lambda _: base.url)
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    assert document_parcels_pass.main([]) == 1
    assert json.loads(capsys.readouterr().out)["stopped"] == "ai_unavailable"
    assert base.outcomes() == {"maison": "ai_waiting"}

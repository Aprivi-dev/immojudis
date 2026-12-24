"""Reprise des textes déjà lus d'une pièce que robots.txt refuse (``src.restore_refused_texts``).

Banc de la file (``tests/pdf_queue_bench.py``) : la vente réparée est comparée à celle que la passe ordinaire laisse
après le même refus. Les requêtes SQL de la commande sont jouées sur une vraie base dans
``test_restore_refused_texts_postgres.py``.
"""

from __future__ import annotations

import copy
import json
import re
import shutil
from collections import Counter
from collections.abc import Callable
from contextlib import contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest

from src import llm_cache, pdf_enrichment, pdf_pass_outcomes, sale_finalization, source_withdrawal
from src import restore_refused_texts as command
from src.enrichment import extract_structured
from src.freshness import documents_are_current
from src.pdf_recorded_texts import KeptTexts
from src.sale_finalization import derive_sale_facts
from src.sale_procedure import classify_sale_procedure
from src.sources.robots_policy_copies import RobotsPolicyCopy, SharedPolicy, user_agent_digest
from src.storage import supabase_client
from tests.pdf_queue_bench import SALE_URL, SETTINGS, QueueBench, queued_runner

A, B, C = (f"{SALE_URL}/{name}.pdf" for name in ("a", "b", "c"))
SOURCE = command.SOURCE_NAME
REAL_LOAD, REAL_SAVE = extract_structured._load_durable_cache, extract_structured._save_durable_cache
IMAGE, OUTSIDE = f"{SALE_URL}/plan.png", "https://" + SALE_URL.split("/")[2] + "/consultation"
#: L'interdiction de tout le dossier des pièces, sauf ses images.
RULES = (("disallow", "/" + SALE_URL.split("/", 3)[3]), ("allow", "/" + SALE_URL.split("/", 3)[3] + "/*.png"))
DESCRIPTION = "Maison de ville élevée sur deux niveaux, avec cour et dépendance, vendue libre de toute occupation."


class _Rows(list):
    def fetchall(self):
        return list(self)

    def fetchone(self):
        return self[0] if self else None


class _Connection:
    """Répond aux lectures de la commande depuis le banc et note ses écritures."""

    def __init__(self, bench: QueueBench) -> None:
        self.bench, self.writes, self.candidates = bench, [], [SALE_URL]
        self.excluded, self.document_reading = False, None
        self.other_manifests: list[dict] = []  # ceux des autres ventes de la source
        self.visible = True

    def __enter__(self):
        return self

    def __exit__(self, *_exc) -> None:
        return None

    def commit(self) -> None:
        return None

    def execute(self, query: str, params: tuple = ()) -> _Rows:
        if query == command.CANDIDATES_SQL:
            failures = self.bench.manifest.get("permanent_document_failures") or []
            refused = any(item["reason"] == "robots_disallowed" for item in failures) or any(
                item["text_kept"] is not True for item in self.bench.manifest.get("robots_refused_documents") or []
            )
            return _Rows([(url,) for url in self.candidates if refused and self.bench.row["source_name"] == params[0]])
        if query == command.READINGS_SQL:
            rows = sorted(self.bench.extraction_rows, key=lambda row: str(row["updated_at"]), reverse=True)
            dates = [(row["updated_at"], row.get("created_at") or row["updated_at"]) for row in rows]
            return _Rows([
                (row["result"], *(datetime.fromisoformat(str(date)) for date in pair))
                for row, pair in zip(rows, dates, strict=True)
            ])
        if query == command.VISIBILITY_SQL:
            return _Rows([(self.bench.row["sale_date"] is None, self.visible)])
        if query == command.MANIFESTS_SQL:
            return _Rows([(analysis,) for analysis in (self.bench.manifest, *self.other_manifests)])
        if query == command.DOCUMENT_READING_SQL:
            return _Rows([self.document_reading] if self.document_reading else [])
        if query in (command.BACKUP_SQL, command.BACKUP_ROW_SQL, command.MARK_RESTORED_SQL):
            self.writes.append((query, copy.deepcopy(self.bench.row)))
        elif query != "set transaction read only":
            raise AssertionError(query)
        return _Rows()


class _FactClient:
    """Le modèle des faits, à la première lecture de la vente."""

    model = "banc"

    def __init__(self) -> None:
        self.calls = 0

    def is_available(self) -> bool:
        return True

    def generate_json(self, _system: str, _user: str) -> dict:
        self.calls += 1
        return {}


@pytest.fixture
def bench(monkeypatch, tmp_path):
    monkeypatch.setattr(pdf_pass_outcomes, "_READING_LOSSES", {"sales": 0, "documents": 0})
    bench = QueueBench(monkeypatch, tmp_path)
    durable: dict[tuple[str, str], dict] = {}
    monkeypatch.setattr(extract_structured, "load_settings", lambda: SETTINGS)
    monkeypatch.setattr(extract_structured, "PDF_TEXTS_DIR", bench.dirs["pdf-texts"])
    monkeypatch.setattr(extract_structured, "_load_durable_cache", lambda key, *, stage: durable.get((key, stage)))
    monkeypatch.setattr(
        extract_structured,
        "_save_durable_cache",
        lambda key, payload, *, stage, model: durable.update({(key, stage): copy.deepcopy(payload)}),
    )
    fact_dir = tmp_path / "facts"
    monkeypatch.setattr(command, "LLM_EXTRACTIONS_DIR", tmp_path / "extractions")
    monkeypatch.setattr(queued_runner, "derive_sale_facts", derive_sale_facts)  # la vraie étape, des deux côtés
    # La date de la procédure entre dans le contexte des faits du modèle : figée, le cache durable se retrouve.
    monkeypatch.setattr(
        sale_finalization,
        "classify_sale_procedure",
        lambda sale: classify_sale_procedure(sale, verified_at=bench.procedure_date or datetime.now(UTC).isoformat()),
    )
    bench.procedure_date = "2026-01-01T00:00:00+00:00"
    monkeypatch.setattr(command, "fetch_sale_for_data_refresh", lambda _url: bench.stored_sale())
    monkeypatch.setattr(command, "upsert_sales_to_supabase", bench._upsert)
    monkeypatch.setattr(command, "_load_pdf_texts", supabase_client._load_pdf_texts)
    monkeypatch.setattr(command, "known_withdrawn_sources", lambda: frozenset())
    monkeypatch.setattr(
        command, "is_sale_excluded_from_document_reading", lambda connection, _url: connection.excluded
    )
    # Le banc range toutes ses lignes d'extraction sous une seule clé : seules celles des pièces y vont.
    real_rows = supabase_client._extraction_rows_for_sale
    monkeypatch.setattr(
        supabase_client,
        "_extraction_rows_for_sale",
        lambda sale: [row for row in real_rows(sale) if row["provider"] == command.PDF_EXTRACTION_PROVIDER],
    )
    bench.connection = _Connection(bench)
    monkeypatch.setattr(command, "connect", lambda _db: bench.connection)
    bench.lock_labels = []

    @contextmanager
    def lock(_db, *, label):
        bench.lock_labels.append(label)
        yield type("Lock", (), {"ensure_held": staticmethod(lambda: None)})()

    monkeypatch.setattr(command, "catalogue_writer_lock", lock)
    monkeypatch.setattr(command, "COLLECTION_CACHE_DIR", tmp_path / "restored-cache")
    bench.policy = None
    monkeypatch.setattr(command.robots_policy_store, "load", lambda _origin: bench.policy)
    bench.durable, bench.fact_dir, bench.monkeypatch = durable, fact_dir, monkeypatch
    yield bench
    bench.close()


def _read_with_facts(bench: QueueBench, urls: list[str], *, source: str = SOURCE) -> None:
    """Première lecture, permise : textes, faits des pièces et faits du modèle."""
    bench.publish(urls, source=source)
    bench.row["raw_text"] = bench.row["description"] = DESCRIPTION
    bench.row["title"] = bench.row["raw_payload"]["title"] = "Maison de ville"
    bench.row["raw_payload"]["source_blocks"] = {"description": DESCRIPTION}
    assert bench.drain().error is None
    sale, client = bench.stored_sale(), _FactClient()
    extract_structured.enrich_sale_with_llm(sale, client, bench.fact_dir)
    assert client.calls == 1 and sale.raw_payload["llm_fact_coverage"]["complete"]
    bench._upsert([sale])


def _empty_by_a_refusal(bench: QueueBench, refused: set[str], *, refusals_recorded: bool = False) -> None:
    """L'état à réparer : la pièce refusée a perdu sa preuve, son texte et ses faits ; la dernière ligne est vide.

    ``refusals_recorded`` : le manifeste a déjà ``robots_refused_documents``, avec ``text_kept`` faux."""
    readings = copy.deepcopy(bench.extraction_rows)
    bench.forbidden = refused
    bench.age(25)
    bench.cold_runner()
    with bench.monkeypatch.context() as patch:
        patch.setattr(pdf_enrichment, "recorded_texts_to_keep", lambda *_args, **_kwargs: KeptTexts())
        assert bench.drain().error is None
    if not refusals_recorded:
        bench.manifest.pop("robots_refused_documents")
    emptied = {"input_hash": "vide", "result": [], "updated_at": datetime.now(UTC).isoformat()}
    bench.extraction_rows = [*readings, {**readings[-1], **emptied}]
    bench.cold_runner()


def _run(bench: QueueBench, *, apply: bool = True, accepted: int = 1) -> dict:
    return command.run("base-du-banc", apply=apply, accepted_paid_calls=accepted)[0]


def _latest_texts(bench: QueueBench) -> dict[str, str]:
    latest = max(bench.extraction_rows, key=lambda row: str(row["updated_at"]))
    return {item["url"]: item["text"] for item in latest["result"]}


def _refusals(bench: QueueBench) -> dict[str, bool]:
    return {item["url"]: item["text_kept"] for item in bench.manifest.get("robots_refused_documents") or []}


def _without_dates(value: object) -> object:
    """``value`` sans ses dates : les deux chronologies comparées ne sont pas jouées à la même heure."""
    if isinstance(value, dict):
        return {key: _without_dates(item) for key, item in value.items()}
    if isinstance(value, list):
        return [_without_dates(item) for item in value]
    if isinstance(value, str):
        try:
            datetime.fromisoformat(value)
        except ValueError:
            return value
        return "<date>"
    return value


def _state(bench: QueueBench) -> dict:
    """La vente enregistrée et ses textes, sans les traces du chemin suivi (cache du modèle, nombre de fichiers reçus,
    analyse en attente, valeur que l'absence de clé donne aussi)."""
    row = _without_dates(copy.deepcopy(bench.row))
    payload = row["raw_payload"]
    for key in ("llm_cache_hit", "llm_display_status"):
        payload.pop(key, None)
    payload["document_analysis"].pop("documents_downloaded")
    for item in payload["document_analysis"]["document_progress"]:
        item.pop("http_checked_at", None)
    payload["pdf_fact_provenance"].pop("surface_scope", None)  # même valeur, déduite de la surface au lieu de la pièce
    return {**row, "textes": _latest_texts(bench)}


@pytest.mark.parametrize("refused", [{A}, {A, B}, {A, B, C}])
def test_the_restored_sale_is_the_one_the_ordinary_pass_would_have_left(bench: QueueBench, refused: set[str]) -> None:
    _read_with_facts(bench, [A, B, C])
    row, rows, jobs = copy.deepcopy((bench.row, bench.extraction_rows, bench.jobs))
    bench.forbidden = refused
    bench.age(25)
    bench.cold_runner()
    bench.drain()
    expected = _state(bench)
    assert _refusals(bench) == dict.fromkeys(refused, True)

    bench.row, bench.extraction_rows, bench.jobs = row, rows, jobs
    _empty_by_a_refusal(bench, refused)
    assert not (refused & set(_latest_texts(bench)))
    requests = list(bench.requests)

    report = _run(bench)

    assert report["outcomes"] == {"written": 1} and report["texts_to_restore"] == len(refused)
    assert bench.requests == requests
    actual = _state(bench)
    assert actual == expected


@pytest.mark.parametrize("count", [3, 8])
def test_refusals_recorded_apart_are_restored_as_the_ordinary_pass_would_have_left_them(
    bench: QueueBench, count: int
) -> None:
    """Au-delà de six pièces, les refus du premier lot ne sont plus dans les échecs du manifeste.

    Une seule pièce porte une surface : si plusieurs se contredisent au-delà de six pièces, la même valeur est retenue
    mais sa source et sa confiance diffèrent de la passe ordinaire, où que le refus soit rangé."""
    serve = bench.serve
    bench.serve = lambda url, text: serve(url, text if "Pièce 0" in text else f"Règlement de la vente, {url[-5]}.")
    urls = [f"{SALE_URL}/piece-{index}.pdf" for index in range(count)]
    refused = set(urls[:-1])
    if count > 6:
        refused = set(urls[:5])  # le premier lot garde une pièce permise, sans quoi il n'enregistre rien
    _read_with_facts(bench, urls)
    row, rows, jobs = copy.deepcopy((bench.row, bench.extraction_rows, bench.jobs))
    bench.forbidden = refused
    bench.age(25)
    bench.cold_runner()
    bench.drain()
    expected = _state(bench)

    bench.row, bench.extraction_rows, bench.jobs = row, rows, jobs
    _empty_by_a_refusal(bench, refused, refusals_recorded=True)
    assert _refusals(bench) == dict.fromkeys(refused, False)
    assert len(bench.manifest["permanent_document_failures"]) == (0 if count > 6 else len(refused))
    checked_at = dict(bench.manifest["http_checked_at_by_url"])
    bench.policy = _policy([("disallow", "/" + url.split("/", 3)[3]) for url in refused])  # les autres restent permises

    report = _run(bench)

    assert report["texts_to_restore"] == len(refused) and report["outcomes"] == {"written": 1}
    assert _refusals(bench) == dict.fromkeys(refused, True)
    assert bench.manifest["http_checked_at_by_url"] == checked_at
    assert _state(bench) == expected
    assert _run(bench)["sales_examined"] == 0


def test_a_refusal_whose_text_is_kept_or_whose_document_is_gone_is_not_taken_up() -> None:
    def refusal(url: str, kept: bool) -> dict:
        return {"url": url, "refused_since": "2026-01-01T00:00:00+00:00", "text_kept": kept}

    analysis = {
        "permanent_document_failures": [
            {"url": A, "reason": "robots_disallowed"}, {"url": C, "reason": "not_found"}
        ],
        "robots_refused_documents": [refusal(A, False), refusal(B, True), refusal(C, False)],
    }
    assert command._refused_urls(analysis) == [A]


def test_the_next_passes_neither_ask_for_the_document_nor_erase_it(bench: QueueBench) -> None:
    _read_with_facts(bench, [A, B])
    _empty_by_a_refusal(bench, {A, B})
    checks, requests = list(bench.robots_checks), list(bench.requests)
    checked_at = dict(bench.manifest["http_checked_at_by_url"])
    _run(bench)
    assert bench.manifest["http_checked_at_by_url"] == checked_at  # le dernier contrôle réel, pas l'heure de la reprise
    assert documents_are_current(bench.stored_sale())
    since = {item["url"]: item["refused_since"] for item in bench.manifest["robots_refused_documents"]}

    for _ in range(5):
        bench.age(25)
        bench.cold_runner()
        bench.drain()
        assert set(_latest_texts(bench)) == {A, B} and _refusals(bench) == {A: True, B: True}
    assert (bench.robots_checks, bench.requests) == (checks, requests)

    bench.age(3 * 24)
    bench.cold_runner()
    bench.drain()  # l'interdiction est réexaminée une fois par semaine, sans requête vers la pièce
    assert bench.requests == requests and len(bench.robots_checks) == len(checks) + 2
    assert set(_latest_texts(bench)) == {A, B}
    assert {item["url"]: item["refused_since"] for item in bench.manifest["robots_refused_documents"]} == since


def test_the_count_writes_nothing_and_names_nothing(bench: QueueBench, monkeypatch, capsys) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    before = copy.deepcopy((bench.row, bench.extraction_rows, bench.jobs))
    monkeypatch.setattr(command, "direct_database_url", lambda _settings: "base-du-banc")
    monkeypatch.setattr(command.logging, "disable", lambda _level: None)

    assert command.main([]) == 0

    output = capsys.readouterr()
    report = json.loads(output.out)
    assert report["mode"] == "count-only"
    assert (report["sales_examined"], report["sales_to_restore"], report["texts_to_restore"]) == (1, 1, 1)
    # Au jour près : ni heure, ni longueur de texte dans un journal public.
    read_on = next(row["updated_at"][:10] for row in bench.extraction_rows if row["result"])
    refused_on = _checked_at(bench).date().isoformat()
    assert report["last_readings"] == {"oldest": read_on, "newest": read_on}
    assert report["first_refusals"] == {"oldest": refused_on, "newest": refused_on}
    assert "characters" not in output.out and not re.search(r"\d:\d\d", output.out)
    assert report["later_paid_calls"] == {"facts": 0, "document_readings": 1}
    assert "http" not in output.out + output.err and "Cahier" not in output.out
    assert (bench.row, bench.extraction_rows, bench.jobs) == before
    assert bench.connection.writes == [] and bench.lock_labels == []


def test_an_unexpected_stop_prints_only_the_kind_of_error(monkeypatch, capsys) -> None:
    def fail(*_args, **_kwargs):
        raise RuntimeError(f"échec sur {A}")

    monkeypatch.setattr(command, "direct_database_url", lambda _settings: "base")
    monkeypatch.setattr(command.logging, "disable", lambda _level: None)
    monkeypatch.setattr(command, "run", fail)
    assert command.main(["--apply"]) == 2
    output = capsys.readouterr()
    assert output.out == "" and output.err == "Stopped: RuntimeError\n"


def test_the_former_state_is_copied_before_the_write_and_a_second_run_does_nothing(bench: QueueBench) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    emptied = copy.deepcopy(bench.row)
    _run(bench)
    restored = copy.deepcopy(bench.row)
    assert bench.connection.writes == [
        (command.BACKUP_SQL, emptied), (command.BACKUP_ROW_SQL, emptied), (command.MARK_RESTORED_SQL, restored),
    ]
    assert bench.lock_labels == ["restore-refused-texts"]

    report = _run(bench)

    assert report["sales_examined"] == 0 and report["outcomes"] == {}
    assert bench.row == restored and len(bench.connection.writes) == 3


def test_an_interrupted_write_is_taken_up_again(bench: QueueBench) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    bench.discarded_writes = 1
    report, exit_code = command.run("base", apply=True, accepted_paid_calls=1)
    assert report["outcomes"] == {"discarded": 1} and exit_code == 1 and _refusals(bench) == {}
    assert command.MARK_RESTORED_SQL not in [query for query, _row in bench.connection.writes]
    assert _run(bench)["outcomes"] == {"written": 1} and _refusals(bench) == {A: True}


def test_a_sale_hidden_by_the_write_is_counted_apart(bench: QueueBench, monkeypatch) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})

    def hides(sales, **_kwargs) -> int:
        bench._upsert(sales)
        sales[0].status = "quarantined"
        return 0

    monkeypatch.setattr(command, "upsert_sales_to_supabase", hides)
    monkeypatch.setattr(command, "quarantine_reason", lambda _sale: "motif")
    report, exit_code = command.run("base", apply=True, accepted_paid_calls=1)
    assert report["sales_to_quarantine"] == 1 and report["outcomes"] == {"quarantined": 1} and exit_code == 0
    assert bench.connection.writes[-1][0] == command.MARK_RESTORED_SQL


def test_the_write_ends_with_the_date_the_copy_must_be_deleted_by(bench: QueueBench) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    assert "reminder" not in _run(bench, apply=False)
    delete_by = (datetime.now(UTC) + timedelta(days=7)).date().isoformat()
    assert _run(bench)["reminder"].startswith(f"drop table {command.BACKUP_TABLE} by {delete_by}")


def test_the_count_sends_only_reads(bench: QueueBench, monkeypatch) -> None:
    """Deux ventes au même contexte : l'extraction rendue par le cache pour l'une n'y est pas renvoyée par l'autre."""
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    cached = {key: payload for (key, stage), payload in bench.durable.items() if stage == "facts"}
    reads: list[str] = []

    def get(url: str, *, params: dict, **_kwargs) -> httpx.Response:
        key = params["cache_key"].removeprefix("eq.")
        reads.append(key)
        rows = [{"result": cached[key]}] if key in cached else []
        return httpx.Response(200, json=rows, request=httpx.Request("GET", url))

    def write(*_args, **_kwargs):
        raise AssertionError("requête d'écriture pendant un comptage")

    monkeypatch.setattr(extract_structured, "_load_durable_cache", REAL_LOAD)
    monkeypatch.setattr(extract_structured, "_save_durable_cache", REAL_SAVE)
    monkeypatch.setattr(llm_cache, "_cache_credentials", lambda: ("http://base.invalid", "banc"))
    monkeypatch.setattr(httpx, "get", get)
    for name in ("post", "put", "patch", "delete", "request", "stream"):
        monkeypatch.setattr(httpx, name, write)
    monkeypatch.setattr(httpx.Client, "send", write)
    bench.connection.candidates = [SALE_URL, SALE_URL]

    report = _run(bench, apply=False)

    assert report["errors"] == {} and report["sales_to_restore"] == 2 and report["later_paid_calls"]["facts"] == 0
    assert len([key for key in reads if key in cached]) == 2  # relu en base pour chaque vente, jamais du disque


# --- Appels payants -------------------------------------------------------------------------------------------------


def test_facts_missing_from_the_cache_are_counted_and_never_bought(bench: QueueBench) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    bench.durable.clear()
    before = copy.deepcopy(bench.row)

    report, exit_code = command.run("base", apply=True, accepted_paid_calls=1)

    assert report["later_paid_calls"] == {"facts": 1, "document_readings": 1}
    assert report["refused"] == "2 paid model calls would follow, 1 accepted" and exit_code == 1
    assert bench.row == before and bench.connection.writes == [] and bench.durable == {}

    assert _run(bench, accepted=2)["outcomes"] == {"written": 1}
    assert bench.durable == {} and extract_structured.needs_fact_extraction(bench.stored_sale())


def test_a_fact_context_dated_since_the_reading_needs_a_new_call(bench: QueueBench) -> None:
    """Cas courant : la date de la procédure a changé, l'extraction en cache ne répond plus au même contexte."""
    bench.procedure_date = None
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    assert _run(bench, apply=False)["later_paid_calls"]["facts"] == 1


def test_a_dossier_already_read_on_the_same_text_costs_nothing(bench: QueueBench) -> None:
    _read_with_facts(bench, [A])
    texts = copy.deepcopy(bench.extraction_rows[-1]["result"])
    _empty_by_a_refusal(bench, {A})
    fingerprint = command.input_fingerprint(texts, sold_lot=None)
    bench.connection.document_reading = (fingerprint, command.DOCUMENT_READING_VERSION, "completed")
    assert _run(bench, accepted=0)["outcomes"] == {"written": 1}


# --- Ce qui ne revient jamais ---------------------------------------------------------------------------------------


def _refused_reading(bench: QueueBench) -> dict:
    return next(item for row in bench.extraction_rows for item in row["result"] if item["url"] == A)


def _wrong_text(bench: QueueBench) -> None:
    _refused_reading(bench)["text"] += " ajout"


def _wrong_length(bench: QueueBench) -> None:
    _refused_reading(bench)["text_chars"] += 1


def _replaced(bench: QueueBench) -> None:
    bench.row["documents"][0]["sha256"] = "0" * 64
    _relist(bench)


def _relist(bench: QueueBench) -> None:
    bench.manifest["input_fingerprint"] = command.document_fingerprint(bench.stored_sale().documents)


def _delisted(bench: QueueBench) -> None:
    bench.row["documents"] = [item for item in bench.row["documents"] if item["url"] != A]
    _relist(bench)


def _moved(bench: QueueBench) -> None:
    bench.row["documents"][0]["url"] = f"{A}?v=2"
    _relist(bench)


def _removed_before(bench: QueueBench) -> None:
    bench.row["raw_payload"]["superseded_document_analysis"] = {
        "permanent_document_failures": [{"url": A, "reason": "not_found"}]
    }


def _set_aside(bench: QueueBench) -> None:
    bench.manifest["skipped_document_urls"] = [A]


def _read_later_without_it(bench: QueueBench) -> None:
    other = {**copy.deepcopy(_refused_reading(bench)), "url": B}
    bench.extraction_rows.append(
        {**bench.extraction_rows[-1], "input_hash": "b", "result": [other], "updated_at": datetime.now(UTC).isoformat()}
    )


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        (_wrong_text, "incoherent_reading"),
        (_wrong_length, "incoherent_reading"),
        (_replaced, "file_replaced"),
        (_delisted, "no_longer_listed"),
        (_moved, "no_longer_listed"),
        (_removed_before, "removed_before"),
        (_set_aside, "set_aside"),
        (_read_later_without_it, "absent_from_last_reading"),
    ],
)
def test_a_document_whose_reading_is_in_doubt_stays_without_text(bench: QueueBench, change, reason: str) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    change(bench)
    before = copy.deepcopy(bench.row)

    report = _run(bench)

    assert report["excluded_documents"] == {reason: 1} and report["excluded_sales"] == {"no_restorable_text": 1}
    assert report["sales_to_restore"] == 0 and bench.row == before and bench.connection.writes == []


def test_a_document_gone_from_the_site_stays_erased(bench: QueueBench) -> None:
    _read_with_facts(bench, [A, B])
    bench.gone = {B}
    _empty_by_a_refusal(bench, {A})
    # Contrôlée avant le refus : après lui, elle montrerait une interdiction partielle.
    bench.manifest["http_checked_at_by_url"][B] = (_checked_at(bench) - timedelta(hours=1)).isoformat()

    report = _run(bench, accepted=2)  # les faits avaient été tirés des deux pièces : la lecture de A seule manque

    assert report["later_paid_calls"]["facts"] == 1
    assert report["texts_to_restore"] == 1 and set(_latest_texts(bench)) == {A}
    assert bench.manifest["permanent_document_failures"] == [{"url": B, "reason": "not_found"}]
    assert "81 m2" not in bench.stored_sale().raw_text


def _read_again_without_text(bench: QueueBench) -> None:
    """Version suivante du fichier, sans texte exploitable, lue avant le refus."""
    empty = {**copy.deepcopy(_refused_reading(bench)), "sha256": "f" * 64, "text": "", "text_chars": 0, "pages": []}
    between = (datetime.now(UTC) - timedelta(minutes=1)).isoformat()
    bench.extraction_rows.insert(1, {**bench.extraction_rows[0], "input_hash": "v2", "result": [empty], "updated_at": between})


def test_a_version_replaced_by_a_file_without_text_does_not_come_back(bench: QueueBench) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    _read_again_without_text(bench)
    report = _run(bench)
    assert report["excluded_documents"] == {"file_replaced": 1} and report["sales_to_restore"] == 0


# La base ne dit pas pourquoi une lecture est vide : la date du premier refus sépare le refus de la suppression.


def _empty_row_created(bench: QueueBench, date: datetime) -> None:
    assert bench.extraction_rows[-1]["result"] == []
    bench.extraction_rows[-1]["created_at"] = date.isoformat()


def _checked_at(bench: QueueBench) -> datetime:
    return datetime.fromisoformat(bench.manifest["http_checked_at_by_url"][A])


def test_a_document_deleted_before_the_refusal_does_not_come_back(bench: QueueBench) -> None:
    _read_with_facts(bench, [A])
    reading = copy.deepcopy(bench.extraction_rows)
    bench.gone = {A}
    bench.age(25)
    bench.cold_runner()
    assert bench.drain().error is None
    assert bench.manifest["permanent_document_failures"] == [{"url": A, "reason": "not_found"}]
    deleted_at = datetime.now(UTC)
    bench.gone = set()
    _empty_by_a_refusal(bench, {A})
    # La ligne vide de la suppression a été réécrite par le refus : elle garde sa date de création.
    bench.extraction_rows = [*reading, bench.extraction_rows[-1]]
    _empty_row_created(bench, deleted_at)

    report = _run(bench)

    assert report["excluded_documents"] == {"emptied_before_refusal": 1} and report["sales_to_restore"] == 0
    emptied_by = bench.extraction_rows[-1]["updated_at"][:10]
    assert report["emptied_in_doubt"] == {f"vidée entre {deleted_at.date().isoformat()} et {emptied_by}": 1}


def test_a_row_emptied_in_place_shows_the_range_of_its_dates(bench: QueueBench) -> None:
    """Une ligne lue puis vidée sur place garde sa date de création : ce n'est pas celle de la disparition du texte."""
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    refused_at = _checked_at(bench)
    _empty_row_created(bench, refused_at - timedelta(days=10))
    report = _run(bench)
    created = (refused_at - timedelta(days=10)).date().isoformat()
    emptied = bench.extraction_rows[-1]["updated_at"][:10]
    assert report["excluded_documents"] == {"emptied_before_refusal": 1}
    assert report["emptied_in_doubt"] == {f"vidée entre {created} et {emptied}": 1}


def test_the_empty_reading_left_by_the_refusal_itself_excludes_nothing(bench: QueueBench) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    _empty_row_created(bench, _checked_at(bench) + timedelta(seconds=5))
    assert _run(bench)["outcomes"] == {"written": 1}


def test_a_refusal_checked_again_every_day_is_dated_by_the_other_sales_of_the_site(bench: QueueBench) -> None:
    """Le manifeste ne garde que le dernier contrôle : sans autre témoin, le doute l'emporte."""
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    _empty_row_created(bench, _checked_at(bench) - timedelta(hours=12))
    assert _run(bench)["excluded_documents"] == {"emptied_before_refusal": 1}

    def refused(url: str, hours: int) -> dict:
        date = (_checked_at(bench) - timedelta(hours=hours)).isoformat()
        return {"permanent_document_failures": [{"url": url, "reason": "robots_disallowed"}], "checked_at": date}

    bench.connection.other_manifests = [refused("https://ailleurs.test/x.pdf", 13)]
    assert _run(bench)["excluded_documents"] == {"emptied_before_refusal": 1}  # un autre site ne prouve rien
    bench.connection.other_manifests = [refused(C, 13)]
    assert _run(bench)["outcomes"] == {"written": 1}


# Une interdiction partielle laisse une pièce disparaître (404, fichier illisible) après le premier refus du site.


def _deleted_between_two_refusals(bench: QueueBench) -> datetime:
    """B refusée ; A, encore permise, supprimée du site ; A refusée ensuite. Rend la date du refus de B."""
    _read_with_facts(bench, [A])
    reading = copy.deepcopy(bench.extraction_rows)
    refused_at = datetime.now(UTC)
    bench.gone = {A}
    bench.age(25)
    bench.cold_runner()
    assert bench.drain().error is None
    deleted_at = datetime.now(UTC)
    bench.gone = set()
    _empty_by_a_refusal(bench, {A})
    bench.extraction_rows = [*reading, bench.extraction_rows[-1]]
    _empty_row_created(bench, deleted_at)
    bench.connection.other_manifests = [
        {"robots_refused_documents": [{"url": B, "refused_since": refused_at.isoformat(), "text_kept": False}]}
    ]
    return refused_at


def test_a_site_partly_open_after_its_first_refusal_gives_nothing_back(bench: QueueBench) -> None:
    refused_at = _deleted_between_two_refusals(bench)
    allowed = {"http_checked_at_by_url": {C: (refused_at + timedelta(seconds=1)).isoformat()}}
    bench.connection.other_manifests.append(allowed)
    report = _run(bench)
    assert report["excluded_documents"] == {"site_partly_open": 1}
    assert report["allowed_since_first_refusal"] == {"rules_unknown": 1}
    assert report["sales_to_restore"] == 0 and report["outcomes"] == {}


def _policy(rules=RULES, *, hours: float = 1, agent: str | None = None) -> SharedPolicy:
    verified_at = datetime.now(UTC) - timedelta(hours=hours)
    digest = user_agent_digest(agent or command.user_agent())
    return SharedPolicy(RobotsPolicyCopy(tuple(rules), None, verified_at, digest), None)


def _allowed_since(*urls: str) -> dict:
    return {"http_checked_at_by_url": dict.fromkeys(urls, "2100-01-01T00:00:00+00:00")}


@pytest.mark.parametrize(
    ("allowed", "counted"),
    [
        ([IMAGE], {"allowed_by_exception": 1}),
        ([OUTSIDE], {"outside_the_ban": 1}),
        ([IMAGE, OUTSIDE], {"allowed_by_exception": 1, "outside_the_ban": 1}),
    ],
    ids=["image", "outside-the-ban", "both"],
)
def test_an_allowed_check_the_rules_explain_does_not_open_the_site(
    bench: QueueBench, allowed: list[str], counted: dict
) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    bench.connection.other_manifests = [_allowed_since(*allowed)]
    bench.policy = _policy()
    report = _run(bench)
    assert report["allowed_since_first_refusal"] == counted
    assert report["excluded_documents"] == {} and report["outcomes"] == {"written": 1}


@pytest.mark.parametrize(
    ("policy", "allowed", "counted"),
    [
        (lambda: None, [IMAGE], {"rules_unknown": 1}),
        (lambda: _policy(hours=25), [IMAGE], {"rules_unknown": 1}),
        (lambda: _policy(agent="AutreRobot/1.0"), [IMAGE], {"rules_unknown": 1}),
        (_policy, [IMAGE, C], {"allowed_by_exception": 1, "forbidden": 1}),
        (_policy, [OUTSIDE, C], {"outside_the_ban": 1, "forbidden": 1}),
        (lambda: _policy(hours=25), [OUTSIDE], {"rules_unknown": 1}),
    ],
    ids=["no-rules", "old-rules", "rules-of-another-agent", "image-and-forbidden", "outside-and-forbidden", "outside-old-rules"],
)
def test_an_allowed_check_the_rules_do_not_explain_opens_the_site(
    bench: QueueBench, policy: Callable[[], SharedPolicy | None], allowed: list[str], counted: dict
) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    bench.connection.other_manifests = [_allowed_since(*allowed)]
    bench.policy = policy()
    report = _run(bench)
    assert report["allowed_since_first_refusal"] == counted
    assert report["excluded_documents"] == {"site_partly_open": 1} and report["sales_to_restore"] == 0


# Une pièce interdite contrôlée sans refus : seul un texte resté dans la dernière ligne écrite revient.


def _refused_without_a_new_row(bench: QueueBench) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    bench.extraction_rows = [row for row in bench.extraction_rows if row["result"]]
    bench.connection.other_manifests = [_allowed_since(C)]


def test_a_text_still_in_the_last_row_comes_back_from_a_site_partly_open(bench: QueueBench) -> None:
    _refused_without_a_new_row(bench)
    bench.policy = _policy()
    report = _run(bench)
    assert report["allowed_since_first_refusal"] == {"forbidden": 1}
    assert report["excluded_documents"] == {} and report["outcomes"] == {"written": 1}


@pytest.mark.parametrize(
    ("policy", "kind"),
    [
        (lambda: None, "rules_unknown"),
        (lambda: _policy([*RULES, ("allow", RULES[0][1] + "/a.pdf")]), "text_in_last_row"),
    ],
)
def test_a_text_still_in_the_last_row_needs_rules_that_forbid_it(bench: QueueBench, policy, kind: str) -> None:
    _refused_without_a_new_row(bench)
    bench.policy = policy()
    report = _run(bench)
    assert report["excluded_documents"] == {"site_partly_open": 1} and report["sales_to_restore"] == 0
    assert report["partly_open_texts"] == {kind: 1}


def test_a_removal_seen_by_the_pipeline_rewrites_the_last_row(bench: QueueBench) -> None:
    _read_with_facts(bench, [A])
    bench.gone = {A}
    bench.age(25)
    bench.cold_runner()
    bench.drain()
    assert _latest_texts(bench) == {}


@pytest.mark.parametrize(
    ("hours", "kind"), [(0.01, "emptied_after_last_allowed"), (24 * 365, "emptied_in_doubt")]
)
def test_a_document_removed_from_a_site_partly_open_never_comes_back(bench: QueueBench, hours: float, kind: str) -> None:
    """A est supprimée après le dernier contrôle permis que la base connaît : son propre contrôle, permis lui aussi, a
    été remplacé par son refus. La date de ce dernier contrôle ne suffit donc pas à reprendre un texte."""
    refused_at = _deleted_between_two_refusals(bench)
    allowed = {C: (refused_at + timedelta(hours=hours)).isoformat()}
    bench.connection.other_manifests.append({"http_checked_at_by_url": allowed})
    bench.policy = _policy()
    report = _run(bench)
    assert report["excluded_documents"] == {"site_partly_open": 1} and report["sales_to_restore"] == 0
    assert report["partly_open_texts"] == {kind: 1}


def test_the_checks_that_contradict_the_rules_are_described_by_day_and_outcome(bench: QueueBench) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    first = _checked_at(bench)
    received, failed, untraced = (f"{SALE_URL}/{name}.pdf" for name in ("recue", "disparue", "sans-trace"))

    def at(hours: float) -> str:
        return (first + timedelta(hours=hours)).isoformat()

    bench.connection.other_manifests = [
        {
            "http_checked_at_by_url": {received: at(30), failed: at(1), untraced: at(49.5), B: at(50)},
            "cache_proof": {"documents": [{"url": received}]},
            "permanent_document_failures": [
                {"url": failed, "reason": "not_found"}, {"url": B, "reason": "robots_disallowed"}
            ],
        }
    ]
    bench.policy = _policy()
    assert _run(bench)["allowed_while_forbidden"] == {
        "first_refusals": {"oldest": at(0)[:10], "newest": at(0)[:10]},
        "checks": {"oldest": at(1)[:10], "newest": at(49.5)[:10]},
        "near_a_refusal_of_the_sale": 1,
        "outcomes": {"failed": 1, "received": 1, "untraced": 1},
    }


def _erased_refusal(bench: QueueBench) -> dict:
    """Manifeste d'une autre vente : C, du premier lot, a perdu son refus ; B, du second, l'a gardé."""
    at = _checked_at(bench) + timedelta(minutes=10)
    bench.monkeypatch.setattr(command, "REFUSALS_KEPT_SINCE", at + timedelta(days=1))
    return {
        "http_checked_at_by_url": {C: at.isoformat(), B: (at + timedelta(minutes=2)).isoformat()},
        "permanent_document_failures": [{"url": B, "reason": "robots_disallowed"}],
        "documents_listed": 7,
    }


def test_a_refusal_the_manifest_lost_does_not_open_the_site(bench: QueueBench) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    bench.connection.other_manifests = [_erased_refusal(bench)]
    bench.policy = _policy()
    report = _run(bench)
    assert report["erased_refusals"] == 1 and report["allowed_since_first_refusal"] == {}
    assert report["excluded_documents"] == {} and report["outcomes"] == {"written": 1}


def _six_documents(bench: QueueBench, manifest: dict) -> None:
    manifest["documents_listed"] = 6


def _far_from_the_refusal(bench: QueueBench, manifest: dict) -> None:
    manifest["http_checked_at_by_url"][B] = (_checked_at(bench) + timedelta(hours=3)).isoformat()


def _refusal_of_another_site(bench: QueueBench, manifest: dict) -> None:
    other = "https://ailleurs.test/x.pdf"
    manifest["http_checked_at_by_url"][other] = manifest["http_checked_at_by_url"].pop(B)
    manifest["permanent_document_failures"][0]["url"] = other


def _since_refusals_are_kept(bench: QueueBench, manifest: dict) -> None:
    bench.monkeypatch.setattr(command, "REFUSALS_KEPT_SINCE", _checked_at(bench))


def _received(bench: QueueBench, manifest: dict) -> None:
    manifest["cache_proof"] = {"documents": [{"url": C}]}


def _failed_otherwise(bench: QueueBench, manifest: dict) -> None:
    manifest["permanent_document_failures"].append({"url": C, "reason": "not_found"})


def _received_by_another_sale(bench: QueueBench, manifest: dict) -> None:
    at = (_checked_at(bench) + timedelta(minutes=1)).isoformat()
    bench.connection.other_manifests.append(
        {"http_checked_at_by_url": {C: at}, "cache_proof": {"documents": [{"url": C}]}}
    )


def _rules_unknown(bench: QueueBench, manifest: dict) -> None:
    bench.policy = None


@pytest.mark.parametrize(
    "change",
    [
        _six_documents, _far_from_the_refusal, _refusal_of_another_site, _since_refusals_are_kept, _received,
        _failed_otherwise, _received_by_another_sale, _rules_unknown,
    ],
)  # fmt: skip
def test_a_check_that_misses_one_condition_still_opens_the_site(bench: QueueBench, change) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    manifest = _erased_refusal(bench)
    bench.connection.other_manifests = [manifest]
    bench.policy = _policy()
    change(bench, manifest)
    report = _run(bench)
    assert sum(report["allowed_since_first_refusal"].values()) == 1
    assert report["excluded_documents"] == {"site_partly_open": 1} and report["sales_to_restore"] == 0


def test_a_text_emptied_before_the_first_refusal_stays_excluded_whatever_the_erased_refusals(bench: QueueBench) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    _empty_row_created(bench, _checked_at(bench) - timedelta(days=10))
    bench.connection.other_manifests = [_erased_refusal(bench)]
    bench.policy = _policy()
    report = _run(bench)
    assert report["erased_refusals"] == 1 and report["excluded_documents"] == {"emptied_before_refusal": 1}


def test_an_erased_refusal_still_needs_rules_that_forbid_the_document(bench: QueueBench) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    bench.connection.other_manifests = [_erased_refusal(bench)]
    bench.policy = _policy([*RULES, ("allow", RULES[0][1] + "/a.pdf")])
    assert _run(bench)["excluded_documents"] == {"not_forbidden_by_stored_rules": 1}


@pytest.mark.parametrize("allowed", [IMAGE, OUTSIDE])
def test_a_document_the_stored_rules_no_longer_forbid_is_left_alone(bench: QueueBench, allowed: str) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    bench.connection.other_manifests = [_allowed_since(allowed)]
    bench.policy = _policy([*RULES, ("allow", RULES[0][1] + "/a.pdf")])
    report = _run(bench)
    assert report["excluded_documents"] == {"not_forbidden_by_stored_rules": 1} and report["sales_to_restore"] == 0


@pytest.mark.parametrize(
    "manifest",
    [
        {},  # aucun contrôle
        {"http_checked_at_by_url": {C: ""}, "checked_at": "2100-01-01T00:00:00+00:00"},  # contrôle sans date
        {"http_checked_at_by_url": {C: "2026-01-01T00:00:00+00:00"}},  # avant le premier refus
        {"http_checked_at_by_url": {"https://ailleurs.test/x.pdf": "2100-01-01T00:00:00+00:00"}},  # autre site
        {  # contrôlées, et refusées
            "http_checked_at_by_url": dict.fromkeys((B, C), "2100-01-01T00:00:00+00:00"),
            "robots_refused_documents": [{"url": B, "refused_since": "2100-01-01T00:00:00+00:00", "text_kept": True}],
            "permanent_document_failures": [{"url": C, "reason": "robots_disallowed"}],
        },
        {"http_checked_at_by_url": {C: "2100-01-01T00:00:00+00:00"}, "blocked_document_urls": [C]},
    ],
)
def test_a_check_that_does_not_show_an_allowed_document_proves_nothing(bench: QueueBench, manifest: dict) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    bench.connection.other_manifests = [manifest]
    assert _run(bench)["outcomes"] == {"written": 1}


def test_a_document_read_after_the_first_refusal_is_left_alone(bench: QueueBench) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    bench.connection.other_manifests = [
        {"robots_refused_documents": [{"url": C, "refused_since": "2026-01-01T00:00:00+00:00", "text_kept": False}]}
    ]
    report = _run(bench)
    assert report["excluded_documents"] == {"read_after_first_refusal": 1} and report["sales_to_restore"] == 0


def _expired(bench: QueueBench) -> None:
    bench.connection.visible = False


def _undated_and_hidden(bench: QueueBench) -> None:
    bench.row["sale_date"] = None
    bench.connection.visible = False


def _other_documents(bench: QueueBench) -> None:
    bench.row["documents"].append({"label": "Autre", "url": C, "document_type": "pdf"})


def _opposed(bench: QueueBench) -> None:
    bench.connection.excluded = True


def _withdrawn(bench: QueueBench) -> None:
    bench.monkeypatch.setattr(source_withdrawal, "withdrawn_sources", lambda db_url=None: frozenset({SOURCE}))


def _switch_unreadable(bench: QueueBench) -> None:
    bench.monkeypatch.setattr(command, "known_withdrawn_sources", lambda: None)


def _never_read(bench: QueueBench) -> None:
    bench.extraction_rows = []


def _first_read_after_the_refusal(bench: QueueBench) -> None:
    bench.extraction_rows = bench.extraction_rows[-1:]
    _empty_row_created(bench, _checked_at(bench) + timedelta(seconds=5))


def _emptied_in_place(bench: QueueBench) -> None:
    bench.extraction_rows = bench.extraction_rows[-1:]
    _empty_row_created(bench, _checked_at(bench) - timedelta(days=10))


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        (_expired, "expired"),
        (_undated_and_hidden, "undated_and_hidden"),
        (_other_documents, "documents_changed"),
        (_opposed, "document_reading_excluded"),
        (_withdrawn, "source_withdrawn"),
        (_switch_unreadable, "withdrawal_state_unknown"),
        (_never_read, "no_reading_recorded"),
        (_first_read_after_the_refusal, "empty_readings_since_refusal"),
        (_emptied_in_place, "empty_reading_before_refusal"),
    ],
)
def test_a_sale_outside_the_rule_is_left_alone(bench: QueueBench, change, reason: str) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    change(bench)
    before = copy.deepcopy(bench.row)
    report = _run(bench)
    assert report["excluded_sales"] == {reason: 1} and bench.row == before


def test_an_undated_sale_still_in_the_catalogue_is_restored(bench: QueueBench) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    bench.row["sale_date"] = None
    assert _run(bench)["outcomes"] == {"written": 1} and _refusals(bench) == {A: True}


def test_another_source_is_not_examined(bench: QueueBench) -> None:
    _read_with_facts(bench, [A], source="licitor")
    _empty_by_a_refusal(bench, {A})
    assert _run(bench)["sales_examined"] == 0


# --- Garde-fous de l'écriture ---------------------------------------------------------------------------------------


def _plan() -> command.SalePlan:
    return command.SalePlan(
        sale=None, texts=1, read_at=datetime.now(UTC), first_refused_at=datetime.now(UTC), fact_calls=0, reading_calls=0
    )


def test_too_many_sales_or_an_unreadable_one_stops_the_write() -> None:
    allowed = command.Report(plans=[_plan()] * command.MAX_SALES)
    assert command.refusal_to_write(allowed, accepted_paid_calls=0) is None
    too_many = command.Report(plans=[_plan()] * (command.MAX_SALES + 1))
    assert command.refusal_to_write(too_many, accepted_paid_calls=99) == "more than 15 sales to restore"
    unreadable = command.Report(plans=[_plan()], errors=Counter(ReadError=1))
    assert command.refusal_to_write(unreadable, accepted_paid_calls=99) == "some sales could not be read"


def test_an_unreadable_sale_is_counted_by_the_kind_of_error(bench: QueueBench, monkeypatch) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})

    def unreadable(_url: str):
        raise ConnectionError(A)

    monkeypatch.setattr(command, "fetch_sale_for_data_refresh", unreadable)
    report, exit_code = command.run("base", apply=True, accepted_paid_calls=9)
    assert report["errors"] == {"ConnectionError": 1} and report["refused"] and exit_code == 1
    assert bench.connection.writes == []


# --- Textes cherchés ailleurs, comptés seulement --------------------------------------------------------------------


def _cache_the_reading(bench: QueueBench) -> None:
    """Le cache de la collecte tel que la première lecture l'a laissé sur le disque."""
    root = command.COLLECTION_CACHE_DIR
    shutil.copytree(bench.dirs["documents"], root / "documents")
    shutil.copytree(bench.dirs["pdf-texts"], root / "pdf_texts")
    shutil.copytree(bench.dirs["document-texts"], root / "pdf_texts" / "documents")


def _metadata_files() -> list[Path]:
    files = list((command.COLLECTION_CACHE_DIR / "documents").rglob("*.http.json"))
    assert files
    return files


def _refused_metadata() -> None:
    for path in _metadata_files():
        path.write_text(json.dumps({"checked_at": datetime.now(UTC).isoformat(), "failure_class": "permanent"}))


def _checked_after_the_refusal() -> None:
    for path in _metadata_files():
        checked_at = (datetime.now(UTC) + timedelta(days=2)).isoformat()
        path.write_text(json.dumps({**json.loads(path.read_text()), "checked_at": checked_at}))


def _another_file_received() -> None:
    for path in _metadata_files():
        path.write_text(json.dumps({**json.loads(path.read_text()), "sha256": "0" * 64}))


def test_a_text_absent_from_the_last_reading_is_counted_in_an_older_row(bench: QueueBench) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    read_on = next(row["updated_at"][:10] for row in bench.extraction_rows if row["result"])
    _read_later_without_it(bench)

    report = _run(bench, apply=False)

    assert report["excluded_documents"] == {"absent_from_last_reading": 1} and report["sales_to_restore"] == 0
    other = report["other_texts"]
    assert other["searched"] == {"absent_from_last_reading": 1}
    assert other["older_rows"] == {
        "documents": {"found": 1},
        "found_by_reason": {"absent_from_last_reading": 1},
        "readings": {"oldest": read_on, "newest": read_on},
        "complete_sales": 1,
    }
    assert other["collection_cache"]["restored"] is False and other["collection_cache"]["documents"] == {"absent": 1}
    assert other["complete_sales"] == {"both_sources": 1, "both_sources_with_unknown_dates": 1}


@pytest.mark.parametrize(
    ("change", "outcome"),
    [
        (_wrong_text, "incoherent_or_replaced"),
        (_replaced, "incoherent_or_replaced"),
        (lambda bench: _refused_row(bench).update(updated_at="2099-01-01T00:00:00+00:00"), "written_after_first_refusal"),
    ],
)
def test_an_older_text_in_doubt_is_not_counted_as_found(bench: QueueBench, change, outcome: str) -> None:
    _read_with_facts(bench, [A])
    _empty_by_a_refusal(bench, {A})
    _read_later_without_it(bench)
    change(bench)
    rows = [
        (row["result"], *[datetime.fromisoformat(row["updated_at"])] * 2) for row in bench.extraction_rows
    ]
    listed = next(document["sha256"] for document in bench.row["documents"] if document["url"] == A)
    assert command._text_in_rows(A, listed, rows, _checked_at(bench))[0] == outcome


def _refused_row(bench: QueueBench) -> dict:
    return next(row for row in bench.extraction_rows if any(item["url"] == A for item in row["result"]))


@pytest.mark.parametrize(
    ("change", "outcome", "complete"),
    [
        (lambda: None, "found", {"both_sources": 1, "both_sources_with_unknown_dates": 1}),
        (_refused_metadata, "date_unknown", {"both_sources": 0, "both_sources_with_unknown_dates": 1}),
        (_checked_after_the_refusal, "date_unknown", {"both_sources": 0, "both_sources_with_unknown_dates": 1}),
        (_another_file_received, "date_unknown", {"both_sources": 0, "both_sources_with_unknown_dates": 1}),
    ],
)
def test_a_text_of_the_collection_cache_is_found_only_with_a_recorded_date(
    bench: QueueBench, change, outcome: str, complete: dict
) -> None:
    _read_with_facts(bench, [A])
    _cache_the_reading(bench)
    _empty_by_a_refusal(bench, {A})
    _emptied_in_place(bench)
    change()

    report = _run(bench, apply=False)

    assert report["excluded_sales"] == {"empty_reading_before_refusal": 1} and report["errors"] == {}
    cache = report["other_texts"]["collection_cache"]
    assert cache["restored"] is True and cache["documents_with_text"] == 1 and cache["documents"] == {outcome: 1}
    assert (cache["readings"] is None, cache["undated_files"] is None) == (outcome != "found", outcome == "found")
    assert report["other_texts"]["older_rows"]["documents"] == {"absent": 1}
    assert report["other_texts"]["complete_sales"] == complete
    assert "http" not in json.dumps(report) and not re.search(r"\d:\d\d", json.dumps(report))


def test_a_sale_is_complete_only_with_all_its_documents(bench: QueueBench) -> None:
    _read_with_facts(bench, [A, B])
    _cache_the_reading(bench)
    _empty_by_a_refusal(bench, {A, B})
    _emptied_in_place(bench)
    next(path for path in _metadata_files() if json.loads(path.read_text())).unlink()

    other = _run(bench, apply=False)["other_texts"]

    assert other["collection_cache"]["documents"] == {"date_unknown": 1, "found": 1}
    assert other["complete_sales"] == {"both_sources": 0, "both_sources_with_unknown_dates": 1}


def test_a_write_uses_neither_the_older_rows_nor_the_collection_cache(bench: QueueBench, monkeypatch) -> None:
    _read_with_facts(bench, [A])
    _cache_the_reading(bench)
    _empty_by_a_refusal(bench, {A})
    _read_later_without_it(bench)
    assert _run(bench, apply=False)["other_texts"]["complete_sales"]["both_sources"] == 1
    monkeypatch.setattr(command, "OtherTexts", None)  # la moindre lecture de ces sources échouerait
    before = copy.deepcopy((bench.row, bench.extraction_rows))

    report = _run(bench)

    assert "other_texts" not in report and report["outcomes"] == {} and report["errors"] == {}
    assert (bench.row, bench.extraction_rows) == before

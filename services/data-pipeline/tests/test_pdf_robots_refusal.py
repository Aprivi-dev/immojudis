"""robots.txt interdit une pièce : refus après une lecture permise (le texte et les faits restent), ou pièce jamais lue.

Banc de la file (``tests/pdf_queue_bench.py``) : vrai code du téléchargement au manifeste, faux réseau et fausse base.
"""

from __future__ import annotations

import copy
import json
import logging
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from src import document_backlog, pdf_enrichment, pdf_pass_outcomes, source_withdrawal
from src.document_politeness import DocumentRobotsUnavailable
from src.enrichment import extract_structured
from src.freshness import documents_are_current
from src.known_enrichment import preserve_known_enrichment_payloads
from src.main import _merge_pdf_stats
from src.normalize import normalize_sale
from src.pdf_document_selection import store_document_analysis_status
from src.pdf_progress import manifest_is_complete, persisted_revalidation_due_at, stale_complete_document_urls
from src.quality import build_quality_report, format_quality_report
from src.robots_refusals import recorded_readings
from src.sale_local_files import sale_storage_id
from src.storage import supabase_client
from src.storage.pdf_persistence_rows import _enrichment_revision_for_sale
from src.storage.postgrest_payload import _sanitize_postgrest_payload
from tests.pdf_queue_bench import SALE_URL, SETTINGS, QueueBench

A, B, C = (f"{SALE_URL}/{name}.pdf" for name in ("a", "b", "c"))


@pytest.fixture
def bench(monkeypatch, tmp_path):
    monkeypatch.setattr(pdf_pass_outcomes, "_READING_LOSSES", {"sales": 0, "documents": 0})
    bench = QueueBench(monkeypatch, tmp_path)
    yield bench
    bench.close()


def _latest_texts(bench: QueueBench) -> dict[str, str]:
    """Ce que rend la ligne d'extraction la plus récente : la seule que lisent les lecteurs du dossier."""
    if not bench.extraction_rows:
        return {}
    latest = max(bench.extraction_rows, key=lambda row: str(row["updated_at"]))
    return {item["url"]: item["text"] for item in latest["result"]}


def _refusals(bench: QueueBench) -> dict[str, bool]:
    return {item["url"]: item["text_kept"] for item in bench.manifest["robots_refused_documents"]}


def _assert_read(bench: QueueBench, *urls: str) -> None:
    """Chaque copie du texte et des faits, jusqu'aux lignes écrites en base."""
    sale, manifest = bench.stored_sale(), bench.manifest
    texts = _latest_texts(bench)
    assert manifest["documents_extracted"] == len(urls)
    proofs = {item["url"]: item for item in manifest["cache_proof"]["documents"]}
    rows = {row["document_url"]: row for row in supabase_client._document_rows_for_sale(sale)}
    for url in urls:
        assert "Surface habitable" in texts[url]
        assert texts[url] in sale.raw_text
        assert proofs[url]["text_present"] is True
        assert rows[url]["extraction_status"] == "extracted" and rows[url]["text_chars"] == len(texts[url])


def _pass_after_a_day(bench: QueueBench, *, cold: bool = True):
    bench.age(25)
    if cold:
        bench.cold_runner()
    return bench.drain()


@pytest.mark.parametrize("cold", [False, True])
def test_a_refusal_after_a_permitted_reading_erases_nothing(bench: QueueBench, cold: bool) -> None:
    bench.publish([A, B])
    bench.drain()
    before = bench.stored_sale()
    _assert_read(bench, A, B)
    requests = list(bench.requests)

    bench.forbidden = {A, B}
    outcome = _pass_after_a_day(bench, cold=cold)

    after = bench.stored_sale()
    assert outcome.error is None and bench.jobs[-1]["status"] == "completed"
    assert bench.requests == requests and sorted(bench.robots_checks) == [A, B]
    _assert_read(bench, A, B)
    assert after.raw_text == before.raw_text
    facts = ("surface_m2", "habitable_surface_m2", "surface_evidence", "occupancy_status", "rooms_count", "description")
    assert {name: getattr(after, name) for name in facts} == {name: getattr(before, name) for name in facts}
    assert after.raw_payload.get("pdf_fact_provenance") == before.raw_payload.get("pdf_fact_provenance")
    assert _refusals(bench) == {A: True, B: True}
    assert bench.manifest["terminal_document_urls"] == bench.manifest["blocked_document_urls"] == []
    assert bench.manifest["permanent_document_failures"] == []
    assert manifest_is_complete(bench.manifest, after.documents)
    assert outcome.documents_no_longer_read == 0


def test_the_text_survives_the_next_readings_and_the_refusal_is_checked_once_a_week(bench: QueueBench) -> None:
    bench.publish([A, B, C])
    bench.drain()
    bench.forbidden = {A, C}

    for day in range(1, 7):  # B reste permise : elle est revérifiée chaque jour, A et C ne sont plus redemandées
        assert _pass_after_a_day(bench).error is None, day
        _assert_read(bench, A, B, C)
        assert sorted(bench.robots_checks) == [A, C], day
    since = {item["url"]: item["refused_since"] for item in bench.manifest["robots_refused_documents"]}

    _pass_after_a_day(bench)
    _pass_after_a_day(bench)
    assert sorted(bench.robots_checks) == [A, A, C, C]
    _assert_read(bench, A, B, C)
    assert {item["url"]: item["refused_since"] for item in bench.manifest["robots_refused_documents"]} == since


def test_a_sale_entirely_refused_stays_current_until_the_weekly_check(bench: QueueBench) -> None:
    bench.publish([A])
    bench.drain()
    bench.forbidden = {A}
    _pass_after_a_day(bench)

    bench.age(6 * 24)
    sale = bench.stored_sale()
    assert documents_are_current(sale)
    assert stale_complete_document_urls(copy.deepcopy(bench.manifest), sale.documents) == set()
    assert persisted_revalidation_due_at(bench.manifest, sale.documents) is not None

    bench.age(25)
    assert not documents_are_current(sale)
    assert stale_complete_document_urls(copy.deepcopy(bench.manifest), sale.documents) == {A}


def test_a_lifted_refusal_downloads_the_document_again(bench: QueueBench) -> None:
    bench.publish([A])
    bench.drain()
    bench.forbidden = {A}
    _pass_after_a_day(bench)

    bench.forbidden = set()
    bench.serve(A, "Version remplacée. Surface habitable : 95 m2.")
    bench.age(8 * 24)
    bench.cold_runner()
    assert bench.drain().error is None

    assert bench.requests == [A, A] and _refusals(bench) == {}
    assert _latest_texts(bench)[A].startswith("Version remplacée") and "80 m2" not in bench.stored_sale().raw_text
    assert float(bench.stored_sale().surface_m2) == 95


@pytest.mark.parametrize("refused_first", [False, True])
def test_a_document_gone_from_its_source_is_still_erased(bench: QueueBench, refused_first: bool) -> None:
    bench.publish([A])
    bench.drain()
    if refused_first:
        bench.forbidden = {A}
        _pass_after_a_day(bench)
        bench.forbidden = set()
        bench.age(7 * 24)

    bench.gone = {A}
    outcome = _pass_after_a_day(bench)

    sale = bench.stored_sale()
    assert bench.manifest["permanent_document_failures"] == [{"url": A, "reason": "not_found"}]
    assert bench.manifest["cache_proof"]["documents"] == [] and _refusals(bench) == {}
    assert _latest_texts(bench) == {} and "Surface habitable" not in (sale.raw_text or "") and sale.surface_m2 is None
    assert outcome.documents_no_longer_read == 1
    assert pdf_pass_outcomes.reading_losses() == {"sales": 1, "documents": 1}

    # L'interdiction qui suit ne ranime pas la pièce disparue.
    bench.gone, bench.forbidden = set(), {A}
    _pass_after_a_day(bench)
    assert _refusals(bench) == {A: False} and bench.manifest["documents_extracted"] == 0


def test_a_gone_document_loses_its_text_while_a_refused_one_keeps_it(bench: QueueBench) -> None:
    bench.publish([A, B])
    bench.drain()
    bench.forbidden, bench.gone = {A}, {B}

    _pass_after_a_day(bench)

    _assert_read(bench, A)
    assert B not in _latest_texts(bench) and "81 m2" not in bench.stored_sale().raw_text


def test_a_document_never_read_stays_unread_and_costs_nothing_to_the_others(bench: QueueBench) -> None:
    bench.publish([A, B])
    bench.forbidden = {B}
    bench.drain()
    _assert_read(bench, A)
    assert _refusals(bench) == {B: False}
    assert bench.manifest["terminal_document_urls"] == [B]
    assert "81 m2" not in bench.stored_sale().raw_text
    bench.row["raw_payload"].update(llm_fact_extraction={"fait": 1}, investment_analysis={"analyse": 1})

    bench.forbidden = {A, B}
    _pass_after_a_day(bench)

    _assert_read(bench, A)
    assert _refusals(bench) == {A: True, B: False}
    payload = bench.stored_sale().raw_payload
    assert payload["llm_fact_extraction"] == {"fait": 1} and payload["investment_analysis"] == {"analyse": 1}


def test_a_refusal_never_writes_an_empty_reading_over_an_older_one(bench: QueueBench) -> None:
    """Vente dont le manifeste a déjà perdu la preuve : rien n'est ranimé, mais la ligne plus ancienne reste visible."""
    bench.publish([A])
    bench.drain()
    rows = copy.deepcopy(bench.extraction_rows)
    bench.row["raw_payload"].pop("document_analysis")
    bench.forbidden = {A}

    _pass_after_a_day(bench)

    assert bench.manifest["documents_extracted"] == 0 and _refusals(bench) == {A: False}
    assert bench.extraction_rows == rows


def test_the_text_survives_a_change_of_the_document_list(bench: QueueBench) -> None:
    bench.publish([A])
    bench.drain()
    bench.forbidden = {A}
    # La collecte trouve une pièce de plus : elle met l'analyse de côté (``known_enrichment``).
    bench.serve(B, "Pièce ajoutée. Surface habitable : 80 m2.")
    payload = bench.row["raw_payload"]
    payload["superseded_document_analysis"] = payload.pop("document_analysis")
    bench.row["documents"].append({"label": "Procès-verbal", "url": B, "document_type": "pdf"})

    outcome = _pass_after_a_day(bench)

    assert outcome.error is None
    _assert_read(bench, A, B)


def test_no_text_is_lost_beyond_the_limit_of_documents_per_pass(bench: QueueBench) -> None:
    urls = [f"{SALE_URL}/{index}.pdf" for index in range(8)]
    bench.publish(urls)
    assert bench.drain().error is None
    _assert_read(bench, *urls)

    bench.forbidden = set(urls)
    outcome = _pass_after_a_day(bench)

    assert outcome.error is None and sorted(bench.robots_checks) == urls
    _assert_read(bench, *urls)


def test_a_checkpoint_taken_during_the_pass_keeps_the_text(bench: QueueBench, monkeypatch) -> None:
    bench.publish([A, B])
    bench.drain()
    bench.forbidden = {A}
    bench.serve(B, "Nouvelle version longue. Surface habitable : 81 m2.")
    real_extract = pdf_enrichment.extract_attached_document
    interrupted = []

    def _interrupt_once(path, document=None):
        payload = real_extract(path, document=document)
        if not interrupted:
            interrupted.append(path)
            raise pdf_enrichment.PdfExtractionDeferred(
                "budget", checkpointed_pages=1, total_pages=1, new_progress_pages=1
            )
        return payload

    monkeypatch.setattr(pdf_enrichment, "extract_attached_document", _interrupt_once)
    bench.age(25)
    bench.cold_runner()
    bench.drain()

    assert interrupted
    _assert_read(bench, A, B)


def test_the_pass_stops_without_writing_when_the_database_does_not_answer(bench: QueueBench, monkeypatch) -> None:
    bench.publish([A])
    bench.drain()
    bench.forbidden = {A}
    stored, rows = copy.deepcopy(bench.row), copy.deepcopy(bench.extraction_rows)

    def _unreachable(*_args, **_kwargs):
        raise httpx.ConnectError("base injoignable")

    with monkeypatch.context() as outage:
        outage.setattr(supabase_client, "read_persisted_pdf_rows_rest", _unreachable)
        _pass_after_a_day(bench)

    job = bench.jobs[-1]
    assert job["last_error"].startswith("PDF pass stopped: recorded document texts unreadable in the database")
    assert job["status"] == "failed" and job["next_attempt_at"] - datetime.now(UTC) > timedelta(hours=5)
    assert bench.row["raw_payload"]["document_analysis"] == stored["raw_payload"]["document_analysis"]
    assert bench.row["raw_text"] == stored["raw_text"] and bench.extraction_rows == rows

    _pass_after_a_day(bench)
    _assert_read(bench, A)


def test_a_text_absent_from_the_database_ends_the_pass_and_the_other_documents_are_recorded(bench: QueueBench) -> None:
    bench.publish([A, B])
    bench.drain()
    for row in bench.extraction_rows:
        row["result"] = []
    bench.forbidden = {A}
    bench.serve(B, "Version remplacée. Surface habitable : 99 m2.")

    outcome = _pass_after_a_day(bench)

    assert outcome.error is None and bench.jobs[-1]["status"] == "completed"
    assert _refusals(bench) == {A: False} and bench.manifest["terminal_document_urls"] == [A]
    _assert_read(bench, B)
    assert float(bench.stored_sale().surface_m2) == 99
    assert outcome.documents_no_longer_read == 1
    assert pdf_pass_outcomes.reading_losses() == {"sales": 1, "documents": 1}


def test_a_text_lost_after_the_refusal_keeps_the_date_of_the_last_robots_check(bench: QueueBench) -> None:
    bench.publish([A, B])
    bench.drain()
    bench.forbidden = {A}
    _pass_after_a_day(bench)
    checked = bench.manifest["http_checked_at_by_url"][A]
    for row in bench.extraction_rows:
        row["result"] = []

    outcome = _pass_after_a_day(bench)

    assert outcome.error is None and bench.robots_checks == [A]
    assert _refusals(bench) == {A: False} and bench.manifest["http_checked_at_by_url"][A] == checked
    _assert_read(bench, B)


def test_a_text_older_than_the_last_rows_is_still_found(bench: QueueBench) -> None:
    bench.publish([A, B])
    bench.drain()
    for index in range(7):
        bench.extraction_rows.append(
            {**bench.extraction_rows[0], "input_hash": f"vide-{index}", "result": [], "updated_at": f"2099-01-0{index + 1}"}
        )
    bench.forbidden = {A, B}

    outcome = _pass_after_a_day(bench)

    assert outcome.error is None and _refusals(bench) == {A: True, B: True}
    assert bench.manifest["documents_extracted"] == 2 and "80 m2" in bench.stored_sale().raw_text


def test_the_rows_of_one_file_are_asked_with_a_bounded_filter(monkeypatch) -> None:
    asked = []

    def _get(_url, *, params, **_kwargs):
        asked.append(params)
        return httpx.Response(200, json=[])

    monkeypatch.setattr(supabase_client.httpx, "get", _get)
    supabase_client.read_persisted_pdf_rows_rest("https://base.invalid", "clé", [SALE_URL], file=(A, "a" * 64))
    supabase_client.read_persisted_pdf_rows_rest("https://base.invalid", "clé", [SALE_URL])

    assert json.loads(asked[0]["result"].removeprefix("cs.")) == [{"url": A, "sha256": "a" * 64}]
    assert SALE_URL in asked[0]["source_url"] and asked[0]["limit"] == "5"
    assert "result" not in asked[1]


def test_an_outdated_local_file_does_not_overwrite_the_recorded_text(bench: QueueBench) -> None:
    bench.publish([A])
    bench.drain()
    sale = bench.stored_sale()
    (bench.dirs["pdf-texts"] / f"{sale_storage_id(sale)}.json").write_text("[]", encoding="utf-8")

    bench._upsert([sale])  # une collecte réécrit la vente sur ce runner

    assert A in _latest_texts(bench)
    bench.forbidden = {A}
    _pass_after_a_day(bench)
    _assert_read(bench, A)


def test_a_text_whose_nul_characters_were_removed_by_the_database_is_kept(bench: QueueBench, monkeypatch) -> None:
    extract = pdf_enrichment.extract_attached_document

    def _with_nul(path, document=None):
        payload = extract(path, document=document)
        text = payload["text"] + " fin\x00ale"
        page = {**payload["pages"][0], "text": text, "chars": len(text)}
        return {**payload, "text": text, "text_chars": len(text), "pages": [page]}

    monkeypatch.setattr(pdf_enrichment, "extract_attached_document", _with_nul)
    bench.publish([A])
    bench.drain()
    bench.row = _sanitize_postgrest_payload(bench.row)
    bench.extraction_rows = _sanitize_postgrest_payload(bench.extraction_rows)
    bench.forbidden = {A}

    for _ in range(2):
        assert _pass_after_a_day(bench).error is None
        _assert_read(bench, A)


def test_a_truncated_text_that_still_carries_its_old_digest_is_refused(bench: QueueBench) -> None:
    bench.publish([A])
    bench.drain()
    payload, proof = bench.extraction_rows[-1]["result"][0], bench.manifest["cache_proof"]["documents"][0]

    def _found(**changes: object) -> bool:
        rows = [{"updated_at": "2026", "result": [{**payload, **changes}]}]
        return supabase_client._recorded_payload(rows, A, proof) is not None

    cut = payload["text"][:12]
    assert _found()
    assert not _found(text=cut)
    assert not _found(text=cut, text_chars=len(cut))
    assert not _found(text=cut, pages=[])
    assert not _found(text=cut, pages=[{**payload["pages"][0], "text": cut, "chars": len(cut)}])
    assert not _found(sha256="b" * 64)


def test_an_outage_does_not_stop_a_long_sale_without_any_refusal_nor_lose_its_proofs(
    bench: QueueBench, monkeypatch
) -> None:
    urls = [f"{SALE_URL}/{index}.pdf" for index in range(8)]
    bench.publish(urls)
    bench.drain()

    def _unreachable(*_args, **_kwargs):
        raise httpx.ConnectError("base injoignable")

    bench.age(25)
    bench.cold_runner()
    sale = bench.stored_sale()
    with monkeypatch.context() as outage:
        outage.setattr(supabase_client, "read_persisted_pdf_rows_rest", _unreachable)
        pdf_enrichment.enrich_sale_from_pdfs(sale)
    analysis = sale.raw_payload["document_analysis"]
    waiting = set(analysis["pending_document_urls"])
    assert len(waiting) == 2 and analysis["documents_extracted"] == 6
    assert set(recorded_readings(sale.raw_payload, sale.documents)) == set(urls)
    assert sale.raw_payload.get("superseded_document_analysis") is None
    # Le point d'étape ne porte que ``document_analysis`` : la preuve doit y être.
    assert supabase_client.persist_pdf_document_checkpoint_to_supabase(sale)

    bench.forbidden = waiting
    bench.cold_runner()
    assert bench.drain().error is None

    assert _refusals(bench) == dict.fromkeys(sorted(waiting), True)
    _assert_read(bench, *urls)
    assert bench.manifest["unrestored_readings"] == []


@pytest.mark.parametrize("cold", [False, True])
def test_a_network_failure_before_the_refusal_does_not_lose_the_text(
    bench: QueueBench, monkeypatch, cold: bool
) -> None:
    bench.publish([A, B])
    bench.drain()
    respond = pdf_enrichment._download_document_response

    def _b_times_out(url, **kwargs):
        if url == B:
            raise httpx.ReadTimeout("délai")
        return respond(url, **kwargs)

    with monkeypatch.context() as outage:
        outage.setattr(pdf_enrichment, "_download_document_response", _b_times_out)
        _pass_after_a_day(bench, cold=cold)
    assert bench.manifest["http_revalidation_pending_urls"] == [B]

    bench.forbidden = {B}
    _pass_after_a_day(bench, cold=cold)

    _assert_read(bench, A, B)
    assert pdf_pass_outcomes.reading_losses() == {"sales": 0, "documents": 0}


@pytest.mark.parametrize("other", ["lien mort", "jamais lue et refusée"])
def test_a_new_machine_does_not_replay_a_sale_that_has_nothing_due(
    bench: QueueBench, monkeypatch, other: str
) -> None:
    monkeypatch.setattr(pdf_pass_outcomes, "needs_fact_extraction", lambda _sale: False)
    bench.publish([A, B])
    if other == "lien mort":
        bench.gone = {B}
    else:
        bench.forbidden = {B}
    bench.drain()
    bench.forbidden |= {A}
    _pass_after_a_day(bench)
    _assert_read(bench, A)
    row, rows = copy.deepcopy(bench.row), copy.deepcopy(bench.extraction_rows)

    for _ in range(3):
        bench.age(1)
        bench.cold_runner()
        outcome = bench.drain()
        assert outcome.error is None and outcome.waiting_passes == 1
        assert bench.row == row and bench.extraction_rows == rows
    assert bench.jobs[-1]["last_error"] == pdf_pass_outcomes.NOTHING_DUE_DEFERRAL
    # La tâche de faits attend la tâche pdf : jamais plus d'un jour, même si tout est refusé pour une semaine.
    assert bench.jobs[-1]["next_attempt_at"] <= datetime.now(UTC) + timedelta(hours=24)

    if other == "jamais lue et refusée":  # au réveil quotidien, rien n'est dû : ni requête, ni écriture
        asked = (list(bench.requests), list(bench.robots_checks))
        for _ in range(3):
            outcome = _pass_after_a_day(bench)
            assert outcome.waiting_passes == 1 and (bench.row, bench.extraction_rows) == (row, rows)
        assert (bench.requests, bench.robots_checks) == asked

    # Des faits restent à extraire du texte gardé : la passe a lieu, elle seule le reprend de la base.
    monkeypatch.setattr(pdf_pass_outcomes, "needs_fact_extraction", lambda _sale: True)
    bench.cold_runner()
    assert bench.drain().waiting_passes == 0 and bench.jobs[-1]["status"] == "completed"


def test_documents_still_to_read_are_not_a_loss(bench: QueueBench) -> None:
    urls = [f"{SALE_URL}/{index}.pdf" for index in range(8)]
    bench.publish(urls)
    bench.drain()
    bench.serve(A, "Pièce ajoutée. Surface habitable : 80 m2.")
    payload = bench.row["raw_payload"]
    payload["superseded_document_analysis"] = payload.pop("document_analysis")
    bench.row["documents"].append({"label": "Procès-verbal", "url": A, "document_type": "pdf"})

    outcome = _pass_after_a_day(bench)

    assert outcome.passes == 2 and outcome.documents_no_longer_read == 0
    assert pdf_pass_outcomes.reading_losses() == {"sales": 0, "documents": 0}


def test_a_loss_established_by_a_partial_pass_is_counted_once(bench: QueueBench) -> None:
    urls = [f"{SALE_URL}/{index}.pdf" for index in range(8)]
    bench.publish(urls)
    bench.drain()
    bench.gone = {urls[0]}

    outcome = _pass_after_a_day(bench)

    assert outcome.passes == 2 and outcome.documents_no_longer_read == 1
    assert pdf_pass_outcomes.reading_losses() == {"sales": 1, "documents": 1}


def test_the_set_aside_reading_survives_every_collection_before_the_pass() -> None:
    known = {"documents": [{"url": A, "label": "a"}], "raw_payload": {"document_analysis": _analysis(A)}}

    def _collect(urls: list[str]) -> dict[str, object]:
        sale = {"source_url": SALE_URL, "documents": [{"url": url, "label": url[-5]} for url in urls]}
        preserve_known_enrichment_payloads([sale], {SALE_URL: known})
        return sale

    for urls in ([A, B], [A, B], [A, B, C]):
        sale = _collect(urls)
        assert "document_analysis" not in sale
        assert set(recorded_readings(sale, sale["documents"])) == {A}, urls
        known = {"documents": sale["documents"], "raw_payload": sale}

    # La passe a rendu son propre manifeste : l'ancienne analyse ne revient pas.
    known["raw_payload"] = {**sale, "document_analysis": _analysis(B)}
    assert "superseded_document_analysis" not in _collect([A, B, C])


def test_an_unreachable_robots_file_is_not_a_refusal(bench: QueueBench, monkeypatch) -> None:
    bench.publish([A])
    bench.drain()
    stored = copy.deepcopy(bench.manifest)

    def _unavailable(url, **_kwargs):
        raise DocumentRobotsUnavailable("robots.txt could not be verified", failure_class="timeout", origin=url)

    monkeypatch.setattr(pdf_enrichment, "_download_document_response", _unavailable)
    _pass_after_a_day(bench)

    # La passe attend : le texte et sa preuve restent, la pièce reste à revérifier, et rien ne la dit refusée.
    assert bench.manifest["cache_proof"]["documents"] == stored["cache_proof"]["documents"]
    assert bench.manifest["http_revalidation_pending_urls"] == [A] and _refusals(bench) == {}
    assert "80 m2" in bench.stored_sale().raw_text and A in _latest_texts(bench)
    assert "robots.txt timeout" in bench.jobs[-1]["last_error"]


def test_a_failed_weekly_check_keeps_the_text(bench: QueueBench, monkeypatch) -> None:
    bench.publish([A, B])
    bench.drain()
    bench.forbidden = {A}
    _pass_after_a_day(bench)
    respond = pdf_enrichment._download_document_response

    def _a_unreachable(url, **kwargs):
        if url == A:
            raise DocumentRobotsUnavailable("robots.txt could not be verified", failure_class="timeout", origin=url)
        return respond(url, **kwargs)

    monkeypatch.setattr(pdf_enrichment, "_download_document_response", _a_unreachable)
    bench.age(7 * 24)
    _pass_after_a_day(bench)  # B est lue, le point d'étape est écrit sans que A ait pu être réexaminée
    assert bench.manifest["http_revalidation_pending_urls"] == [A]
    _assert_read(bench, A, B)

    monkeypatch.setattr(pdf_enrichment, "_download_document_response", respond)
    _pass_after_a_day(bench)
    _assert_read(bench, A, B)
    assert manifest_is_complete(bench.manifest, bench.stored_sale().documents)


def test_the_summary_of_the_visit_counts_the_documents_no_longer_read(monkeypatch, tmp_path) -> None:
    outcomes = [
        document_backlog.SaleOutcome(SALE_URL, "licitor", "processed", documents_no_longer_read=lost) for lost in (4, 0, 1)
    ]
    summary = document_backlog.BacklogReport(outcomes=outcomes).as_dict()
    assert (summary["documents_no_longer_read"], summary["sales_with_fewer_documents_read"]) == (5, 2)

    path = tmp_path / "summary.md"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(path))
    document_backlog._write_step_summary(summary)
    text = path.read_text(encoding="utf-8")
    assert "Pièces lues en moins après relecture : 5 sur 2 ventes" in text and SALE_URL not in text


def test_a_refused_document_of_a_withdrawn_source_is_still_erased(bench: QueueBench, monkeypatch) -> None:
    hosted = "https://documents.vench.example/docs/1.pdf"
    bench.publish([A, hosted])
    bench.drain()
    _assert_read(bench, A, hosted)
    bench.forbidden = {A, hosted}
    _pass_after_a_day(bench)
    _assert_read(bench, A, hosted)

    monkeypatch.setitem(source_withdrawal.SOURCE_HOSTS, "vench", ("vench.example",))
    monkeypatch.setattr(source_withdrawal, "withdrawn_sources", lambda db_url=None: frozenset({"vench"}))
    _pass_after_a_day(bench)

    _assert_read(bench, A)
    assert hosted not in _latest_texts(bench) and _refusals(bench) == {A: True}


def test_no_paid_reading_is_asked_again_when_the_text_is_kept(bench: QueueBench, monkeypatch) -> None:
    monkeypatch.setattr(extract_structured, "load_settings", lambda: SETTINGS)
    monkeypatch.setattr(extract_structured, "PDF_TEXTS_DIR", bench.dirs["pdf-texts"])
    bench.publish([A, B])
    bench.drain()
    sale = bench.stored_sale()
    manifest = extract_structured._fact_context_manifest(sale)
    assert extract_structured._manifest_matches_current(sale, manifest, settings=SETTINGS)
    revision = _enrichment_revision_for_sale(sale, SETTINGS, documents_current=documents_are_current(sale))
    bench.row["raw_payload"].update(llm_fact_extraction={"fait": 1}, llm_fact_context_manifest=manifest)

    bench.forbidden = {A, B}
    for _ in range(3):
        _pass_after_a_day(bench)
        sale = bench.stored_sale()
        assert extract_structured._fact_context_manifest(sale) == manifest
        assert extract_structured._manifest_matches_current(sale, manifest, settings=SETTINGS)
        assert sale.raw_payload["llm_fact_extraction"] == {"fait": 1}
        assert not sale.raw_payload.get("source_content_changed")
        if documents_are_current(sale):
            assert _enrichment_revision_for_sale(sale, SETTINGS, documents_current=True) == revision


def test_a_partly_read_document_keeps_its_pages_without_blocking_the_sale(bench: QueueBench) -> None:
    sale = normalize_sale(
        {"source_name": "licitor", "source_url": SALE_URL, "documents": [{"label": "PV", "url": A, "type": "pdf"}]}
    )
    partial = {
        "url": A, "label": "PV", "type": "pdf", "document_type": "pdf", "cache_version": "pdf_text_v4_mixed_image_ocr",
        "text": "Page lue", "text_chars": 8, "sha256": "a" * 64, "complete": False, "extraction_status": "incomplete",
        "failed_pages": [2], "page_count": 2, "pages": [],
        "text_sha256": "", "http_checked_at": "2026-01-01T00:00:00+00:00",
    }  # fmt: skip

    store_document_analysis_status(sale, [], [partial], merged_pdf_texts=[partial], robots_refused_urls={A})

    analysis = sale.raw_payload["document_analysis"]
    assert analysis["terminal_document_urls"] == [A] and analysis["pending_document_urls"] == []
    assert analysis["failed_documents"] == 0 and analysis["cache_proof"]["documents"][0]["text_present"] is True


def _analysis(url: str, **lists: object) -> dict[str, object]:
    proof = {"url": url, "sha256": "a" * 64, "text_sha256": "b" * 64, "text_present": True}
    return {"cache_proof": {"documents": [proof]}, **lists}


@pytest.mark.parametrize(
    ("current", "document", "read"),
    [
        (None, {"url": A}, True),
        ({"pending_document_urls": [A]}, {"url": A}, True),
        ({"terminal_document_urls": [A]}, {"url": A}, False),
        ({"skipped_document_urls": [A]}, {"url": A}, False),
        ({"failed_document_urls": [A]}, {"url": A}, False),
        (_analysis(A, skipped_document_urls=[A]), {"url": A}, False),
        (None, {"url": A, "sha256": "c" * 64}, False),
        (None, {"url": B}, False),
    ],
)
def test_only_a_reading_still_in_force_can_be_kept(current, document, read: bool) -> None:
    payload = {"superseded_document_analysis": _analysis(A)}
    if current is not None:
        payload["document_analysis"] = current
    assert (A in recorded_readings(payload, [document])) is read


@pytest.mark.parametrize("refused_spelling", [0, 1])
def test_a_document_refused_under_one_spelling_is_not_asked_under_another(
    monkeypatch, tmp_path, refused_spelling: int
) -> None:
    url = "https://source.example/pi%C3%A8ce.pdf"
    sale = normalize_sale(
        {"source_name": "licitor", "source_url": SALE_URL, "documents": [{"label": "PV", "url": url, "type": "pdf"}]}
    )
    monkeypatch.setattr(pdf_enrichment, "load_settings", lambda: SETTINGS)
    spellings = ["un", "deux", "trois"]
    monkeypatch.setattr(pdf_enrichment, "_document_url_variants", lambda _url: spellings)
    asked = []

    def _respond(spelling, **_kwargs):
        asked.append(spelling)
        raise pdf_enrichment.PermanentDocumentFailure(
            "robots_disallowed" if spelling == spellings[refused_spelling] else "not_found"
        )

    monkeypatch.setattr(pdf_enrichment, "_download_document_response", _respond)
    stats = pdf_enrichment.PdfEnrichmentStats()
    pdf_enrichment.download_documents(sale, output_root=tmp_path, stats=stats)
    assert asked == spellings[: refused_spelling + 1]
    assert stats.permanent_document_failures == [{"url": url, "reason": "robots_disallowed"}]


def test_a_loss_is_reported_in_numbers_only(bench: QueueBench, caplog) -> None:
    bench.publish([A, B])
    bench.drain()
    bench.gone = {A}
    with caplog.at_level(logging.WARNING, logger="src.pdf_pass_outcomes"):
        _pass_after_a_day(bench)
    messages = [record.getMessage() for record in caplog.records if record.name == "src.pdf_pass_outcomes"]
    assert messages == ["PDF pass recorded fewer documents read than before for one sale: 1 no longer read"]

    total = pdf_enrichment.PdfEnrichmentStats()
    for lost in (2, 0, 1):
        _merge_pdf_stats(total, pdf_enrichment.PdfEnrichmentStats(
            documents_no_longer_read=lost, sales_with_fewer_documents_read=int(lost > 0)
        ))
    lines = format_quality_report(build_quality_report([], pdf_stats=total))
    assert "- quality_pdf_documents_no_longer_read: 3" in lines
    assert "- quality_pdf_sales_with_fewer_documents_read: 2" in lines

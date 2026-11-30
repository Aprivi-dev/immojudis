"""Filtre des pages d'une pièce avant sa lecture par l'IA (``information_agent_evidence_page_filter``) : signaux d'une
page, pages retenues (fonction pure), lecture déclarée, et le vrai worker avec le filtre allumé ou éteint."""

from __future__ import annotations

from datetime import date

import pytest

import src.information_agent_evidence as evidence
from src.information_agent_evidence_page_filter import (
    FILTER_SCOPE,
    SAMPLE_UNTIL,
    filter_model_pages,
    page_signals,
    select_pages,
)
from src.information_agent_evidence_progress import EvidenceAnalysis
from src.information_agent_semantic import SELECTION_NOTE
from tests.test_information_agent_evidence import (
    FILLER,
    SEMANTIC_SETTINGS,
    _long_pdf,
    _prompt_pages,
    _semantic_queue,
    _WindowClient,
)

BEFORE_SAMPLE_END = date(2026, 12, 1)
AFTER_SAMPLE_END = date(2027, 1, 1)
FILTER_SETTINGS = {**SEMANTIC_SETTINGS, "information_agent_page_filter_enabled": True}
NO_ANNEX = {"first_annex_page": None, "pv_or_lease_pages": [], "named_occupant_pages": []}


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        (
            "DÉSIGNATION DES BIENS. Un appartement de type T3 comprenant entrée, séjour, deux chambres, d'une "
            "superficie de 64,35 m² (loi Carrez).",
            ["surface", "rooms", "designation"],
        ),
        ("Les biens seront adjugés sur la mise à prix de 85 000 € outre les charges.", ["price"]),
        ("L'ensemble est cadastré section ZC numéro 45 pour une contenance de 00 ha 12 a 30 ca.", ["land"]),
        ("Le bien est actuellement libre de toute occupation.", ["occupancy"]),
        # Page scannée : titre aux lettres espacées, O lus 0, accents perdus.
        ("0 C C U P A T I 0 N\nLe bien est libre.", ["occupancy"]),
        ("Surface du lot : 120m2 environ.", ["surface"]),
        # Clauses types : jamais un signal de champ, la page est marquée clause type.
        (
            "Article 24 – Entrée en jouissance. L'acquéreur entrera en jouissance si l'immeuble est loué, par la "
            "perception des loyers.",
            ["standard_clause"],
        ),
        (
            "Article 9 – Garantie. L'avocat se fait remettre par son mandant une caution bancaire irrévocable de 10 % "
            "du montant de la mise à prix, avec un minimum de 3 000 euros.",
            ["standard_clause"],
        ),
        (
            "Article 12 – Désignation du séquestre. Les fonds seront séquestrés entre les mains du bâtonnier.",
            [],
        ),
        ("Les pièces annexées au présent cahier sont listées ci-après.", []),
        ("", []),
    ],
)
def test_page_signals_read_the_fields_outside_the_standard_clauses(text: str, expected: list[str]) -> None:
    assert page_signals(text) == expected


def _pages(signals: dict[int, list[str] | None], *, empty: frozenset[int] = frozenset()) -> list[dict[str, object]]:
    pages = []
    for number, found in signals.items():
        page: dict[str, object] = {"page": number, "chars": 0 if number in empty else 1_000}
        if found is not None:
            page["signals"] = found
        pages.append(page)
    return pages


def test_annex_pages_report_pages_named_occupants_and_empty_pages_are_excluded_first() -> None:
    signals = {number: ["surface"] for number in range(1, 21)}
    annexes = {"first_annex_page": 15, "pv_or_lease_pages": [12, 16], "named_occupant_pages": [6]}
    selection = select_pages(_pages(signals, empty=frozenset({8})), annexes, sample_seed="a", today=AFTER_SAMPLE_END)

    assert selection.retained == (1, 2, 3, 4, 5, 7, 9, 10, 11)
    assert selection.annex_bound == 12
    assert selection.excluded["annex"] == (15, 16, 17, 18, 19, 20)
    assert selection.excluded["pv_or_lease"] == (12, 13, 14)
    assert selection.excluded["named_occupant"] == (6,)
    assert selection.excluded["no_text"] == (8,)
    assert selection.sample == () and selection.fallback is False


def test_field_pages_the_first_three_pages_and_their_neighbours_are_retained_clauses_are_not() -> None:
    signals: dict[int, list[str] | None] = {number: ["standard_clause"] for number in range(1, 31)}
    signals[4] = []
    signals[10] = ["designation", "surface", "standard_clause"]
    signals[20] = ["occupancy"]
    annexes = {**NO_ANNEX, "named_occupant_pages": [21]}
    selection = select_pages(_pages(signals), annexes, sample_seed="a", today=AFTER_SAMPLE_END)

    # Voisines de 20 : 19 seulement, 21 étant exclue (occupant nommé).
    assert selection.retained == (1, 2, 3, 4, 9, 10, 11, 19, 20)
    assert selection.excluded["standard_clause"] == tuple(
        number for number in range(5, 31) if number not in {9, 10, 11, 19, 20, 21}
    )
    assert selection.excluded["no_signal"] == ()


def test_without_any_page_retained_the_first_twelve_readable_pages_before_the_annex_are() -> None:
    # Pages 1 à 3 sans texte (scan illisible), aucun signal : repli sur les 12 premières pages lisibles.
    signals: dict[int, list[str] | None] = {number: [] for number in range(1, 41)}
    annexes = {**NO_ANNEX, "first_annex_page": 30}
    selection = select_pages(
        _pages(signals, empty=frozenset({1, 2, 3})), annexes, sample_seed="a", today=AFTER_SAMPLE_END
    )

    assert selection.fallback is True
    assert selection.retained == tuple(range(4, 16))
    assert selection.excluded["no_signal"] == tuple(range(16, 30))


def test_a_page_without_signals_read_before_the_filter_is_retained() -> None:
    signals: dict[int, list[str] | None] = {number: [] for number in range(1, 11)}
    signals[7] = None  # ligne lue avant le filtre, reprise après
    selection = select_pages(_pages(signals), NO_ANNEX, sample_seed="a", today=AFTER_SAMPLE_END)

    assert selection.retained == (1, 2, 3, 4, 6, 7, 8)


def test_the_control_sample_is_reproducible_and_ends_after_its_date() -> None:
    assert SAMPLE_UNTIL == date(2026, 12, 31)
    pages = _pages({number: [] for number in range(1, 60)})
    first = select_pages(pages, NO_ANNEX, sample_seed="asset-a", today=BEFORE_SAMPLE_END)
    again = select_pages(pages, NO_ANNEX, sample_seed="asset-a", today=SAMPLE_UNTIL)
    other = select_pages(pages, NO_ANNEX, sample_seed="asset-b", today=BEFORE_SAMPLE_END)

    assert len(first.sample) == 3 and first.sample == again.sample
    assert set(first.sample) <= set(range(5, 60)) and not set(first.sample) & set(first.retained)
    assert other.sample != first.sample
    # L'échantillon n'est ni « écarté » ni « retenu » : il est lu par l'IA et compté à part.
    assert not set(first.sample) & set(first.excluded["no_signal"])
    assert select_pages(pages, NO_ANNEX, sample_seed="asset-a", today=AFTER_SAMPLE_END).sample == ()


def _analysis(reading: dict[str, object]) -> EvidenceAnalysis:
    return EvidenceAnalysis(
        status="completed",
        detected_mime_type="application/pdf",
        document_kind="cahier_conditions_vente",
        page_count=5,
        is_encrypted=False,
        summary="Cahier.",
        extracted_text=None,
        pages=_pages({number: [] for number in range(1, 6)}),
        facts=[],
        reading=reading,
    )


def test_a_reading_without_annex_indicators_is_not_filtered() -> None:
    # Lecture commencée avant le contrôle des annexes : la publication refuse déjà tout, l'IA lit tout, comme avant.
    analysis = _analysis({"pages_total": 5, "complete": True})
    assert filter_model_pages(analysis, sample_seed="a", today=AFTER_SAMPLE_END) is analysis

    filtered = filter_model_pages(_analysis({"complete": True, **NO_ANNEX}), sample_seed="a", today=AFTER_SAMPLE_END)
    assert filtered.reading is not None and filtered.reading["scope"] == FILTER_SCOPE
    assert filtered.reading["page_filter"]["retained"] == [1, 2, 3, 4]


# --- Le vrai worker ----------------------------------------------------------------------------------------------

DESIGNATION = (
    "DESIGNATION DES BIENS. Un appartement de type T3 comprenant entree, sejour et deux chambres, d'une superficie "
    "privative de 64,35 m2 selon le certificat de mesurage. "
)
CLAUSE = (
    "Article 24 - Entree en jouissance. L'acquereur entrera en jouissance si l'immeuble est loue, par la perception "
    "des loyers. L'avocat se fait remettre par son mandant une caution bancaire irrevocable. "
)


def _cahier(pages: int = 40) -> bytes:
    texts = {
        1: "CAHIER DES CONDITIONS DE VENTE. Saisie immobiliere. " + FILLER * 2,
        12: DESIGNATION + FILLER * 2,
        30: "ANNEXES\n" + FILLER * 2,
    }
    texts.update({number: CLAUSE * 3 for number in range(13, 30) if number != 20})
    return _long_pdf(pages, texts=texts)


def test_the_worker_sends_only_the_retained_pages_with_their_real_numbers(monkeypatch) -> None:
    monkeypatch.setattr("src.information_agent_evidence_page_filter._today", lambda: AFTER_SAMPLE_END)
    model = _WindowClient()
    queue = _semantic_queue(monkeypatch, [_cahier()], model)

    queue.run_pass(monkeypatch, settings=FILTER_SETTINGS)

    row = queue.row()
    reading = row["metadata"]["reading"]
    sent = [page for prompt in model.prompts for page in _prompt_pages(prompt)]
    # Pages 1 à 3 et leur voisine, la désignation et ses voisines ; ni clauses types ni annexes.
    assert reading["scope"] == FILTER_SCOPE
    assert reading["page_filter"]["retained"] == [1, 2, 3, 4, 11, 12, 13]
    assert reading["page_filter"]["annex_bound"] == 30
    assert reading["page_filter"]["excluded"]["annex"] == list(range(30, 41))
    assert 20 in reading["page_filter"]["excluded"]["no_signal"]
    assert 14 in reading["page_filter"]["excluded"]["standard_clause"]
    assert sent == [1, 2, 3, 4, 11, 12, 13]
    assert all(SELECTION_NOTE in prompt for prompt in model.prompts)
    assert reading["model_pages"] == sent and reading["complete"] is True
    assert "Lecture par l’IA ciblée : seules 7 page(s) retenue(s) sur 40 page(s) de texte" in row["summary"]
    # Les règles ont lu toutes les pages.
    assert reading["pages_read"] == 40 and [page["page"] for page in row["pages"]] == list(range(1, 41))
    assert all(isinstance(page["signals"], list) for page in row["pages"])


def test_the_control_sample_is_read_and_declared(monkeypatch) -> None:
    monkeypatch.setattr("src.information_agent_evidence_page_filter._today", lambda: BEFORE_SAMPLE_END)
    model = _WindowClient()
    queue = _semantic_queue(monkeypatch, [_cahier()], model)

    queue.run_pass(monkeypatch, settings=FILTER_SETTINGS)

    reading = queue.row()["metadata"]["reading"]
    sample = reading["page_filter"]["sample"]
    assert len(sample) == 3 and all(5 <= page < 30 for page in sample)
    assert reading["model_pages"] == sorted([1, 2, 3, 4, 11, 12, 13, *sample]) and reading["complete"] is True
    assert "(dont 3 de contrôle)" in queue.row()["summary"]


def test_with_the_filter_switched_off_the_model_reads_every_page_as_before(monkeypatch) -> None:
    model = _WindowClient()
    queue = _semantic_queue(monkeypatch, [_cahier()], model)

    queue.run_pass(monkeypatch, settings={**SEMANTIC_SETTINGS, "information_agent_page_filter_enabled": False})

    reading = queue.row()["metadata"]["reading"]
    assert "scope" not in reading and "page_filter" not in reading
    assert reading["model_pages"] == list(range(1, 41)) and reading["complete"] is True
    assert not any(SELECTION_NOTE in prompt for prompt in model.prompts)
    assert "Lecture par l’IA ciblée" not in queue.row()["summary"]


def test_a_retained_page_left_unread_by_the_model_leaves_the_reading_partial(monkeypatch) -> None:
    monkeypatch.setattr("src.information_agent_evidence_page_filter._today", lambda: AFTER_SAMPLE_END)
    model = _WindowClient(fail_from=1)
    queue = _semantic_queue(monkeypatch, [_cahier()], model)

    queue.run_pass(monkeypatch, settings=FILTER_SETTINGS)

    row = queue.row()
    assert row["metadata"]["reading"]["complete"] is False
    assert "Lecture par l’IA non faite : aucune des 7 page(s) retenue(s) n’a été lue par l’IA" in row["summary"]


def test_an_old_finished_row_without_page_signals_is_read_again_from_the_private_bucket(monkeypatch) -> None:
    # Ligne remise en file par la migration 20261212100300 : lue avant le filtre (pages sans signaux, lecture par
    # l'IA incomplète). Le worker relit le PDF depuis le bucket privé, calcule les signaux, puis filtre.
    monkeypatch.setattr("src.information_agent_evidence_page_filter._today", lambda: AFTER_SAMPLE_END)
    model = _WindowClient()
    queue = _semantic_queue(monkeypatch, [_cahier()], model)
    queue.run_pass(monkeypatch, settings=SEMANTIC_SETTINGS)
    row = queue.row()
    for page in row["pages"]:
        page.pop("signals")
    row["metadata"]["reading"]["complete"] = False
    row.update(status="queued", attempts=0)
    model.prompts.clear()

    queue.run_pass(monkeypatch, settings=FILTER_SETTINGS)

    reading = row["metadata"]["reading"]
    assert row["status"] == "completed" and all(isinstance(page["signals"], list) for page in row["pages"])
    assert reading["scope"] == FILTER_SCOPE and reading["complete"] is True
    assert [page for prompt in model.prompts for page in _prompt_pages(prompt)] == [1, 2, 3, 4, 11, 12, 13]


def test_a_reading_resumed_without_page_signals_keeps_those_pages_for_the_model(monkeypatch) -> None:
    # Lecture des pages commencée avant le filtre (deux passages) : les pages du premier passage n'ont pas de signaux,
    # elles restent lues par l'IA ; celles du second passage sont filtrées.
    monkeypatch.setattr("src.information_agent_evidence_page_filter._today", lambda: AFTER_SAMPLE_END)
    monkeypatch.setattr(evidence, "PDF_TEXT_READ_SECONDS", 120)
    model = _WindowClient()
    queue = _semantic_queue(monkeypatch, [_cahier()], model)
    real_read = evidence._read_pdf_native_text

    def first_twenty_pages(path, first, last, *, timeout_seconds):
        pages, _timed_out, failed = real_read(path, first, min(last, 20), timeout_seconds=timeout_seconds)
        return pages, last > 20, failed

    monkeypatch.setattr(evidence, "_read_pdf_native_text", first_twenty_pages)
    queue.run_pass(monkeypatch, settings=FILTER_SETTINGS)
    row = queue.row()
    assert row["status"] == "queued" and row["metadata"]["reading"]["next_page"] == 21
    for page in row["pages"]:
        page.pop("signals")
    monkeypatch.setattr(evidence, "_read_pdf_native_text", real_read)

    queue.run_pass(monkeypatch, settings=FILTER_SETTINGS)

    reading = row["metadata"]["reading"]
    assert row["status"] == "completed" and reading["scope"] == FILTER_SCOPE
    # Pages 1 à 20 sans signaux : retenues, et la 21 avec elles (voisine) ; les clauses types de 22 à 29 ne le sont pas.
    assert reading["page_filter"]["retained"] == list(range(1, 22))
    assert reading["model_pages"] == list(range(1, 22)) and reading["complete"] is True


def test_a_model_reading_started_before_the_filter_goes_on_over_every_page(monkeypatch) -> None:
    # Lecture par l'IA déjà commencée (pages entières attendues) : la reprise ne la filtre pas.
    model = _WindowClient()
    queue = _semantic_queue(monkeypatch, [_long_pdf(80)], model)
    queue.run_pass(monkeypatch, settings=SEMANTIC_SETTINGS)
    row = queue.row()
    assert row["status"] == "queued" and row["metadata"]["reading"]["model_next_page"] is not None

    while row["status"] == "queued":
        queue.run_pass(monkeypatch, settings=FILTER_SETTINGS)

    reading = row["metadata"]["reading"]
    assert "scope" not in reading
    assert reading["model_pages"] == list(range(1, 81)) and reading["complete"] is True

"""Les essais sur de vraies ventes ne publient aucun contenu lu : journal, résumé d'étape et artefacts sont publics.

Chaque ``main`` tourne sur une base, un modèle et un téléchargement factices dont tous les textes portent un repère ;
tout ce que l'essai écrit est ensuite relu.
"""

from __future__ import annotations

import logging
import re
import threading
import warnings
from collections.abc import Callable, Iterator, Mapping
from pathlib import Path
from typing import Any

import pymupdf
import pytest

from scripts import compare_document_vision, document_reading_trial, fact_chunk_trial
from src.document_vision import OCCUPANCY, ROOMS
from src.llm_requests import LLMRequestTransportAmbiguous
from src.public_log import public_log
from src.storage import supabase_client
from tests import test_compare_document_vision as vision_case
from tests import test_document_reading_trial as reading_case
from tests import test_fact_chunk_trial as fact_case

MARK = "Zyxomarque"
SALE_ID = "5a1e0000-0000-4000-8000-000000000001"
SALE_URL = f"https://{MARK}.example.test/vente"
# Valeurs lues, reconnaissables entre toutes.
STORED_SURFACE, READ_SURFACE = 6137.41, 7253.86
# Citations du banc « pages », retrouvées telles quelles dans son PDF factice : elles ne peuvent pas porter le repère.
ROOMS_QUOTE, OCCUPANCY_QUOTE = "3 pieces principales", "actuellement loue par bail"
FORBIDDEN = (
    MARK, "example.test", SALE_ID, SALE_ID[:8], str(STORED_SURFACE), str(READ_SURFACE), "apartment", "rented",
    ROOMS_QUOTE, OCCUPANCY_QUOTE,
)  # fmt: skip

WORKFLOWS = Path(__file__).resolve().parents[3] / ".github" / "workflows"


class LoggingConnection:
    """La base factice d'un essai ; chaque requête journalise aussi un texte lu, comme un module appelé le ferait."""

    def __init__(self, connection: Any, failure: Exception | None) -> None:
        self._connection = connection
        self._failure = failure

    def __getattr__(self, name: str) -> Any:
        return getattr(self._connection, name)

    def execute(self, *args: Any) -> Any:
        logger = logging.getLogger("src.pdf_enrichment")
        logger.warning("PDF download failed for %s", SALE_URL)
        try:
            raise ValueError(MARK)
        except ValueError:
            logger.exception("lecture de %s", MARK)
        if self._failure is not None:
            raise self._failure
        return self._connection.execute(*args)

    def close(self) -> None:
        return None


def _fact_trial(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Any, Any, list[str]]:
    (row,) = fact_case._stored_rows(tmp_path, monkeypatch, (SALE_ID,)).values()
    values = dict(zip((*fact_chunk_trial.SALE_COLUMNS, "pdf_result"), row, strict=True))
    values.update(title=MARK, address=MARK, city=MARK, source_url=SALE_URL)
    facts = {"property_type": "apartment", "surface_m2": STORED_SURFACE, "legal_risks": [MARK]}
    values["raw_payload"] = {**values["raw_payload"], "llm_fact_extraction": facts}
    second = "5a1e0000-0000-4000-8000-000000000002"
    connection = fact_case.FakeConnection(
        {SALE_ID: tuple(values.values()), second: tuple({**values, "id": second}.values())}
    )
    answer = {"property_type": "house", "surface_m2": READ_SURFACE, "legal_risks": [MARK, f"{MARK} bis"]}
    refused, lost = ValueError(f"valeur refusée : {MARK}"), LLMRequestTransportAmbiguous(MARK)
    client = fact_case.FakeTrialClient([answer, {}, refused, lost])
    monkeypatch.setattr(fact_chunk_trial, "metered_client", lambda *_a, **_kw: client)
    return fact_chunk_trial.main, connection, ["--sales", "2"]


def _reading_trial(_tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Any, Any, list[str]]:
    row = list(reading_case._row(SALE_ID))
    quote = f"{MARK} : {reading_case.ASBESTOS}"
    row[1], row[3] = SALE_URL, MARK
    row[5] = {"physical_risks": [MARK]}
    row[6] = [{"label": MARK, "url": f"{SALE_URL}.pdf", "document_type": "pv_huissier",
               "pages": [{"page": 1, "text": quote + reading_case.FILLER}]}]
    row[7] = [{"theme": "occupation", "title": MARK, "quote": MARK}]
    second = "5a1e0000-0000-4000-8000-000000000002"
    point = {"theme": "diagnostics", "importance": "alerte", "title": MARK, "document": "D1", "page": 1}
    client = reading_case.FakeClient(
        [{"points": [{**point, "quote": quote}, {**point, "quote": f"{MARK} absent"}]}, RuntimeError(MARK)]
    )
    client.is_available = lambda: True  # type: ignore[attr-defined]
    monkeypatch.setattr(document_reading_trial, "metered_client", lambda *_a, **_kw: client)
    connection = reading_case.FakeConnection({SALE_ID: tuple(row), second: (second, *row[1:])})
    return document_reading_trial.main, connection, ["--profiles", "production"]


def _read_a_malformed_pdf() -> None:
    """MuPDF signale les opérateurs inconnus d'une page en les citant."""
    with pymupdf.open() as document:
        page = document.new_page()
        page.insert_text((72, 72), "texte")
        document.update_stream(page.get_contents()[0], f"Q Q {MARK}".encode())
        content = document.tobytes()
    with pymupdf.open(stream=content, filetype="pdf") as document:
        document[0].get_text()


@pytest.fixture
def _mupdf_speaks(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """MuPDF parle au début de l'essai, quoi qu'un autre test ait réglé : c'est à l'essai de le faire taire."""
    # pymupdf garde la sortie standard de son import, que pytest ne relit pas : ses messages vont sur le descripteur 2.
    monkeypatch.setattr(pymupdf, "_g_out_message", pymupdf._g_out_message)
    pymupdf.set_messages(fd=2)
    tools = pymupdf.TOOLS
    previous = tools.mupdf_display_errors(), tools.mupdf_display_warnings()
    tools.mupdf_display_errors(True)
    tools.mupdf_display_warnings(True)
    yield
    tools.mupdf_display_errors(previous[0])
    tools.mupdf_display_warnings(previous[1])


def _vision_bench(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Any, Any, list[str]]:
    row = vision_case._row(source_url=SALE_URL, title=MARK, address=MARK, city=MARK, rooms_count=4)
    answers = {ROOMS: (3, ROOMS_QUOTE), OCCUPANCY: ("rented", OCCUPANCY_QUOTE)}
    models = {"principal": vision_case.FakeModel(answers), "second": vision_case.FakeModel(answers)}
    monkeypatch.setattr(
        compare_document_vision, "anthropic_reader", lambda role, *_a: vision_case._reader(role, models[role])
    )

    def fetch(row: Mapping[str, Any], urls: Any) -> Any:
        _read_a_malformed_pdf()
        return vision_case._fetch(row, urls)

    monkeypatch.setattr(compare_document_vision, "download_row_pdfs", fetch)
    connection = vision_case.FakeConnection({SALE_ID: row})
    return compare_document_vision.main, connection, ["--sample", "1", "--output", str(tmp_path / "public" / "report.md")]


Prepare = Callable[[Path, pytest.MonkeyPatch], tuple[Any, Any, list[str]]]
TRIALS: Mapping[str, tuple[Prepare, str]] = {
    "faits": (_fact_trial, "comparées (extraction complète) : 1"),
    "lectures": (_reading_trial, "1 lecture(s) sur 2 ; 1 points gardés sur 2 rendus"),
    "pages": (_vision_bench, "| rooms_count | 1 | 0 | 0 | 0 | 0 | 1 | 0 |"),
}


def _published(
    prepare: Prepare, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capfd: pytest.CaptureFixture[str],
    failure: Exception | None = None,
) -> tuple[int, str]:
    """Code de sortie de l'essai et tout ce qu'il a rendu public."""
    public = tmp_path / "public"
    public.mkdir()
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(public / "summary.md"))
    main, connection, argv = prepare(tmp_path, monkeypatch)
    monkeypatch.setenv("SUPABASE_DB_URL", "postgresql://example.invalid/db")
    monkeypatch.setenv("ANTHROPIC_API_KEY", "cle-de-test")
    for module in (fact_chunk_trial, document_reading_trial):
        monkeypatch.setattr(module, "is_reading_refused", lambda *_urls: False)
    monkeypatch.setattr(supabase_client, "connect", lambda *_a, **_kw: LoggingConnection(connection, failure))
    capfd.readouterr()
    code = main(argv)
    streams = capfd.readouterr()
    files = "".join(path.read_text(encoding="utf-8") for path in sorted(public.iterdir()))
    return code, streams.out + streams.err + files


@pytest.mark.usefixtures("_mupdf_speaks")
@pytest.mark.parametrize("name", TRIALS)
def test_a_trial_publishes_numbers_and_never_what_it_read(
    name: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capfd: pytest.CaptureFixture[str]
) -> None:
    prepare, measured = TRIALS[name]
    code, text = _published(prepare, tmp_path, monkeypatch, capfd)

    assert code == 0 and text.count(measured) >= 2  # journal et résumé : la vente a bien été lue et comptée
    assert re.search(r"WARNING src\.pdf_enrichment:\d+\n", text)
    assert re.search(r"ERROR src\.pdf_enrichment:\d+ ValueError\n", text)
    assert "MuPDF" not in text
    assert [part for part in FORBIDDEN if part in text] == []


@pytest.mark.parametrize("name", TRIALS)
def test_a_trial_that_fails_publishes_the_type_of_the_error_only(
    name: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capfd: pytest.CaptureFixture[str]
) -> None:
    code, text = _published(TRIALS[name][0], tmp_path, monkeypatch, capfd, RuntimeError(f"{MARK} {SALE_URL}"))

    assert code == 1
    assert re.search(r"Passage arrêté : RuntimeError \(\w+\.py:\d+\)\.", text)
    assert "Traceback" not in text
    assert [part for part in FORBIDDEN if part in text] == []


def test_a_warning_and_a_failed_thread_publish_their_place_only(capfd: pytest.CaptureFixture[str]) -> None:
    def fail() -> None:
        raise ValueError(f"{MARK} {SALE_URL}")

    def main(_argv: object) -> int:
        warnings.warn(f"{MARK} {SALE_URL}", stacklevel=1)
        thread = threading.Thread(target=fail)
        thread.start()
        thread.join()
        return 0

    before = threading.excepthook, warnings.showwarning, logging.getLogger().handlers
    with warnings.catch_warnings():
        warnings.simplefilter("always")
        shown = warnings.showwarning
        assert public_log(main)() == 0
        assert warnings.showwarning is shown
    assert (threading.excepthook, warnings.showwarning, logging.getLogger().handlers) == before

    text = "".join(capfd.readouterr())
    assert re.search(r"^WARNING py\.warnings:\d+$", text, re.M)
    assert re.search(r"^Fil secondaire arrêté : ValueError \(\w+\.py:\d+\)\.$", text, re.M)
    assert [part for part in FORBIDDEN if part in text] == []


def test_an_interruption_while_an_error_is_handled_publishes_its_place_only(capfd: pytest.CaptureFixture[str]) -> None:
    def main(_argv: object) -> int:
        try:
            raise ValueError(f"{MARK} {SALE_URL}")
        except ValueError:
            raise KeyboardInterrupt  # noqa: B904 - the interruption keeps the handled error as its context

    try:
        code = public_log(main)()
    except KeyboardInterrupt:  # would stop the whole pytest run instead of failing this test
        pytest.fail("interruption non réduite : Python en afficherait la trace")
    assert code == 130

    text = "".join(capfd.readouterr())
    assert re.fullmatch(r"Passage arrêté : KeyboardInterrupt \(\w+\.py:\d+\)\.\n", text)


def test_the_trial_workflows_publish_the_aggregated_report_only() -> None:
    texts = {
        name: (WORKFLOWS / f"{name}.yml").read_text(encoding="utf-8")
        for name in ("fact-chunk-trial", "document-reading-trial", "document-vision-comparison")
    }
    uploaded = [path for text in texts.values() for path in re.findall(r"^          path: (.+)$", text, re.M)]
    assert uploaded == ["${{ runner.temp }}/document-vision-report.md"]
    options = {option for text in texts.values() for option in re.findall(r"^          --([a-z-]+)", text, re.M)}
    assert not options & {"details", "differences", "private-review", "sale-prefixes"}

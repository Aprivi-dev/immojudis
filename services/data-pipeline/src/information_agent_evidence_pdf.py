"""Lecture des pages d'un PDF reçu : texte natif et OCR, chacun dans un processus enfant borné.

Sorti de ``information_agent_evidence`` (limite de taille des sources) : le côté parent de chaque lecture (lancement,
délai, sortie lue) et le côté enfant (``_run_pdf_text_child``, ``_run_pdf_ocr_child``), qui changent ensemble. Les
enfants sont lancés par ``python -m src.information_agent_evidence``, dont le point d'entrée appelle ces fonctions. Le
passage de lecture (pages à lire, délais du passage) reste dans ``information_agent_evidence``.
"""

from __future__ import annotations

import json
import math
import subprocess
import sys
import tempfile
from pathlib import Path

import pymupdf as fitz

from src.information_agent_evidence_analysis import MAX_PAGE_TEXT_CHARS
from src.information_agent_evidence_child import (
    child_popen_kwargs,
    kill_and_collect,
    limit_child_memory,
    terminate_process_group,
)
from src.information_agent_evidence_images import _image_limit_error
from src.normalize import clean_text
from src.pdf_ocr_child_output import parse_ocr_child_output

PDF_OCR_DPI = 300
PDF_OCR_MAX_PIXELS = 16_000_000
PDF_OCR_MAX_DIMENSION = 5_000
PDF_OCR_PAGE_TIMEOUT_SECONDS = 10
PDF_OCR_LANGUAGE = "fra+eng"
# Texte natif d'une page, au plus, renvoyé par le processus enfant (le texte gardé est borné à MAX_PAGE_TEXT_CHARS
# après nettoyage) : une page hostile ne remplit pas la mémoire du worker.
MAX_NATIVE_PAGE_TEXT_CHARS = 4 * MAX_PAGE_TEXT_CHARS


def _read_pdf_native_text(
    source_path: Path,
    first_page: int,
    last_page: int,
    *,
    timeout_seconds: float,
) -> tuple[dict[int, dict[str, object]], bool, bool]:
    """Texte natif des pages ``first_page`` à ``last_page`` (numérotées dès 1), lu dans un processus enfant tué au délai.

    Rend les pages lues avant le délai (``text`` et ``clipped``, ou ``error`` pour une page illisible), si le délai a
    coupé la lecture, et si l'enfant s'est terminé en erreur sans délai dépassé. L'enfant écrit une ligne JSON par page
    dès qu'elle est lue : une page interminable n'arrête que la lecture, jamais le worker.
    """
    if first_page > last_page:
        return {}, False, False
    command = [
        sys.executable,
        "-m",
        "src.information_agent_evidence",
        "--read-pdf-text",
        str(source_path),
        str(first_page),
        str(last_page),
    ]
    process = subprocess.Popen(command, **child_popen_kwargs())
    timed_out = False
    try:
        stdout, _stderr = process.communicate(timeout=max(float(timeout_seconds), 0.01))
    except subprocess.TimeoutExpired:
        timed_out = True
        # Les lignes écrites avant le délai : communicate() les a gardées et rend la sortie entière.
        stdout = kill_and_collect(process)
    except BaseException:
        terminate_process_group(process)
        raise
    return _parse_native_text_output(stdout, first_page, last_page), timed_out, (
        not timed_out and process.returncode != 0
    )


def _parse_native_text_output(stdout: str, first_page: int, last_page: int) -> dict[int, dict[str, object]]:
    """Pages lues par l'enfant, une ligne JSON chacune (ASCII : seul ``\\n`` sépare deux lignes)."""
    pages: dict[int, dict[str, object]] = {}
    for line in stdout.split("\n"):
        try:
            payload = json.loads(line)
        except json.JSONDecodeError:
            # Avertissement de MuPDF, ou dernière ligne coupée par l'arrêt de l'enfant : pas une page lue.
            continue
        if not isinstance(payload, dict):
            continue
        number = payload.get("page")
        if isinstance(number, int) and first_page <= number <= last_page:
            pages[number] = payload
    return pages


def _read_pdf_native_text_in_process(source_path: str, first_page: int, last_page: int) -> None:
    with fitz.open(source_path) as document:
        for number in range(first_page, last_page + 1):
            try:
                raw_text = document.load_page(number - 1).get_text("text") or ""
                payload: dict[str, object] = {
                    "page": number,
                    "text": raw_text[:MAX_NATIVE_PAGE_TEXT_CHARS],
                    "clipped": len(raw_text) > MAX_NATIVE_PAGE_TEXT_CHARS,
                }
            except Exception as exc:  # page illisible : notée pour le parent, les suivantes sont lues
                payload = {"page": number, "error": str(exc)[:300]}
            # ASCII : un U+2028 ou U+0085 du texte reste échappé et ne coupe pas la ligne.
            print(json.dumps(payload, ensure_ascii=True), flush=True)


def _pdf_page_ocr_allowed(page: fitz.Page) -> bool:
    """Check page and embedded image sizes before PyMuPDF can rasterize them."""
    try:
        rectangle = page.rect
        width_px = math.ceil(float(rectangle.width) * PDF_OCR_DPI / 72)
        height_px = math.ceil(float(rectangle.height) * PDF_OCR_DPI / 72)
        page_pixels = width_px * height_px if width_px > 0 and height_px > 0 else 0
        if (
            not math.isfinite(float(rectangle.width))
            or not math.isfinite(float(rectangle.height))
            or width_px <= 0
            or height_px <= 0
            or width_px > PDF_OCR_MAX_DIMENSION
            or height_px > PDF_OCR_MAX_DIMENSION
            or page_pixels > PDF_OCR_MAX_PIXELS
        ):
            return False
        for image in page.get_images(full=True):
            if len(image) < 4:
                return False
            image_width = int(image[2])
            image_height = int(image[3])
            if _image_limit_error((image_width, image_height), 1) is not None:
                return False
        return True
    except Exception:
        # A malformed resource must not reach the OCR decoder.
        return False


def _ocr_pdf_page(
    page: fitz.Page,
    fallback: str,
    *,
    source_path: Path | None = None,
    timeout_seconds: float = PDF_OCR_PAGE_TIMEOUT_SECONDS,
) -> tuple[str, str, float]:
    """OCR one page in a killable child process with a hard wall-clock limit."""
    temporary_source: tempfile.TemporaryDirectory[str] | None = None
    process: subprocess.Popen | None = None
    try:
        if source_path is None:
            parent = page.parent
            if parent is None:
                return _ocr_fallback(fallback, "ocr_failed")
            temporary_source = tempfile.TemporaryDirectory(prefix="immojudis-evidence-pdf-")
            source_path = Path(temporary_source.name) / "evidence.pdf"
            source_path.write_bytes(parent.tobytes())
        command = [
            sys.executable,
            "-m",
            "src.information_agent_evidence",
            "--ocr-pdf-page",
            str(source_path),
            str(page.number),
        ]
        process = subprocess.Popen(command, **child_popen_kwargs())
        try:
            stdout, _stderr = process.communicate(timeout=max(float(timeout_seconds), 0.01))
        except subprocess.TimeoutExpired:
            terminate_process_group(process)
            return _ocr_fallback(fallback, "ocr_timeout")
        if process.returncode != 0:
            return _ocr_fallback(fallback, "ocr_failed")
        payload = parse_ocr_child_output(stdout)
        text = payload.get("text")
        if isinstance(text, str) and clean_text(text):
            return text, "ocr_pymupdf", 0.74
        if not isinstance(text, str):  # the child reported an error (no OCR engine, unreadable page)
            return _ocr_fallback(fallback, "ocr_failed")
        # OCR ran and found no text: the page is read (« fallback_text » keeps its native text).
        return _ocr_fallback(fallback, "fallback_text")
    except Exception:
        # The page keeps its native text, unread by OCR; no OCR child is left running.
        if process is not None:
            terminate_process_group(process)
    finally:
        if temporary_source is not None:
            temporary_source.cleanup()
    return _ocr_fallback(fallback, "ocr_failed")


def _ocr_pdf_page_in_process(source_path: str, page_number: int) -> dict[str, str]:
    with fitz.open(source_path) as document:
        page = document.load_page(page_number)
        text_page = page.get_textpage_ocr(language=PDF_OCR_LANGUAGE, full=True)
        return {"text": page.get_text("text", textpage=text_page) or ""}


def _ocr_fallback(fallback: str, method: str) -> tuple[str, str, float]:
    return fallback, method, 0.45 if clean_text(fallback) else 0.0


def _run_pdf_ocr_child(argv: list[str]) -> int:
    if len(argv) != 3 or argv[0] != "--ocr-pdf-page":
        return 2
    limit_child_memory()
    try:
        payload = _ocr_pdf_page_in_process(argv[1], int(argv[2]))
    except Exception as exc:
        payload = {"error": str(exc)[:300]}
    print(json.dumps(payload, ensure_ascii=True), flush=True)
    return 0


def _run_pdf_text_child(argv: list[str]) -> int:
    if len(argv) != 4 or argv[0] != "--read-pdf-text":
        return 2
    limit_child_memory()
    _read_pdf_native_text_in_process(argv[1], int(argv[2]), int(argv[3]))
    return 0

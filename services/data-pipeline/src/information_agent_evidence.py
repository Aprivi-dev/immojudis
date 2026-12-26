from __future__ import annotations

import json
import sys
import tempfile
import unicodedata
from collections import Counter
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pymupdf as fitz

from src import information_agent_evidence_page_filter as page_filter
from src.config import is_true_value, llm_provider, load_settings
from src.information_agent_auto_publication_arbiter import run_arbitration_pass
from src.information_agent_evidence_analysis import (
    MAX_ATTACHMENT_BYTES,
    MAX_EXTRACTED_TEXT_CHARS,
    MAX_PAGES,
    READING_IN_PROGRESS,
    UNREAD_PAGE_METHODS,
    _completed_analysis,
    _page_reading,
)
from src.information_agent_evidence_annexes import page_indicators
from src.information_agent_evidence_images import (
    _image_limit_error,
    _ocr_image_bytes,
    _prepare_heif_for_processing,
    _prepare_image_for_vision,
    _read_image_dimensions,
)
from src.information_agent_evidence_model import (
    MAX_MODEL_READING_PASSES,
    declare_model_reading,
    merge_semantic_facts,
    select_model_pages,
)
from src.information_agent_evidence_pdf import (
    PDF_OCR_PAGE_TIMEOUT_SECONDS,
    _ocr_fallback,
    _ocr_pdf_page,
    _pdf_page_ocr_allowed,
    _read_pdf_native_text,
    _run_pdf_ocr_child,
    _run_pdf_text_child,
)
from src.information_agent_evidence_progress import (
    EvidenceAnalysis,
    ReadingProgress,
    analysis_columns,
    continue_model_reading_later,
    model_reading_after,
    model_reading_progress,
    reading_progress,
    stored_analysis,
)
from src.information_agent_evidence_rows import (
    MAX_ATTEMPTS,
    attachment_reading_excluded,
    claim_jobs,
    download_asset,
    fail_job,
    fetch_asset,
    fetch_case_status,
    fetch_footer_ai_provider,
    fetch_sale,
    fetch_sale_lot_context,
    footer_allows_provider,
    mark_case_for_review,
    processing_lease_params,
    release_job,
    require_readable_exclusions,
    retry_schedule,
)
from src.information_agent_fact_candidates import (
    fetch_existing_message_fact_values,
    flag_signature_photo,
    insert_fact_candidates,
)
from src.information_agent_semantic import (
    MAX_SEMANTIC_WINDOWS,
    PhotoSemanticAnalysis,
    SemanticAnalysis,
    WindowRefused,
    pages_contain_prompt_injection,
    prompt_injection_skip,
    run_configured_photo_analysis,
    run_configured_semantic_analysis,
)
from src.information_agent_signature_images import is_signature_image
from src.normalize import clean_text
from src.pdf_document_types import classify_document_type
from src.storage.postgrest_helpers import rest_headers

# Le pied du message envoyé au professionnel nomme un autre prestataire d'IA que celui qui lirait sa réponse : ni
# lecture du texte ni lecture de la photo par l'IA, relecture humaine.
AI_PROVIDER_MISMATCH = "AI_PROVIDER_MISMATCH"
# Pièce jointe d'une vente exclue de la lecture automatique (opposition, demande de correction…) : ni texte lu, ni IA,
# ni fait proposé. La pièce reste consultable par un administrateur ; ce message lui est affiché.
READING_EXCLUDED = "READING_EXCLUDED"
READING_EXCLUDED_MESSAGE = (
    "Cette vente est exclue de la lecture automatique des pièces : la pièce n'est pas lue et aucune information n'en "
    "est tirée. Elle reste à consulter à la main."
)


class SaleReadingExcluded(WindowRefused):
    """La vente est exclue de la lecture automatique des pièces."""


class ExclusionsUnreadable(WindowRefused):
    """La liste des ventes exclues ne se lit pas : rien n'est lu ni envoyé."""


VISION_MIME_TYPES = frozenset({"image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"})
# Lecture d'un long PDF en plusieurs passages du workflow (``information-agent-evidence.yml`` : 25 minutes, runner
# éphémère, d'où la progression rangée dans la ligne d'extraction). Un passage d'une pièce lit jusqu'à
# PDF_READ_PASS_SECONDS après sa prise en charge : une page n'est passée à l'OCR que si son délai entier
# (PDF_OCR_PAGE_TIMEOUT_SECONDS) y tient encore, sinon la lecture reprend à cette page au passage suivant. OCR mesuré
# à 2,7 s par page à 300 dpi : environ 85 pages par passage, un scan de 300 pages en 4 passages.
PDF_READ_PASS_SECONDS = 240
# Texte natif des pages d'un passage, lu dans un processus enfant tué au-delà : un PDF hostile (flux partagé et très
# compressé) coûte plusieurs secondes par page. La lecture reprend à la première page non atteinte au passage suivant ;
# au dernier passage, les pages non atteintes sont « text_timeout », non lues.
PDF_TEXT_READ_SECONDS = 120
# Un lot ne prend une pièce que si un passage entier tient avant cette durée (12 min, plus la fin du dernier passage :
# IA, écritures ; l'installation du workflow prend quelques minutes sur les 25). Les pièces non prises restent en
# file sans perdre d'essai.
EVIDENCE_BATCH_SECONDS = 12 * 60
# À partir de ce passage, chaque passage est un dernier passage (``_is_last_pass``) : 10 passages couvrent 300 pages
# jusqu'à 7 s d'OCR par page. Une pièce dont une page a été lue s'arrête là en partielle déclarée ; une pièce dont rien
# n'a jamais été lu passe en échec et réessaie, jusqu'à 12 passages (les 2 essais restants de ``MAX_ATTEMPTS``). Le
# dernier essai est aussi le dernier passage.
MAX_READING_PASSES = 10
# Lecture par l'IA d'un passage (fenêtres de ``information_agent_semantic``) : une fenêtre ne part que si son délai
# entier tient avant la fin de la lecture du passage (``read_deadline``) plus ce temps ; la suite est lue au passage
# suivant. Le dernier passage d'un lot finit ainsi au plus 12 + 4 minutes après le début du lot, avant l'arbitre (4 min) :
# 20 minutes au plus sur les 25 du workflow. Deux appels « xhigh » de 120 s y tiennent au pire, quatre quand les pages
# sont lues vite (texte natif).
MODEL_READING_PASS_SECONDS = 240
FACT_CANDIDATE_CASE_STATUSES = frozenset({"sending", "sent", "replied", "review"})
SUPPORTED_MIME_TYPES = {
    "application/pdf",
    "image/jpeg",
    "image/png",
    "image/webp",
    "image/heic",
    "image/heif",
    "text/plain",
}


def run_information_agent_evidence_batch(*, limit: int = 5) -> int:
    settings = load_settings()
    supabase_url = str(settings.get("supabase_url") or "").rstrip("/")
    service_key = str(settings.get("supabase_service_role_key") or "")
    if not supabase_url or not service_key:
        return 0

    bounded_limit = max(1, min(10, int(limit)))
    batch_deadline = _monotonic() + EVIDENCE_BATCH_SECONDS
    # Aucune pièce remise en file pendant le lot n'est reprise avant sa fin : un passage par pièce et par lot. La RPC
    # sert la plus ancienne pièce d'abord ; sans cela, une lecture en reprise repasserait aussitôt devant les pièces
    # arrivées après elle.
    batch_end = datetime.now(UTC) + timedelta(seconds=EVIDENCE_BATCH_SECONDS)
    processed = 0
    samples: Counter[str] = Counter()  # faits de l'échantillon de contrôle du filtre des pages, par champ
    with httpx.Client(timeout=httpx.Timeout(120.0, connect=30.0), trust_env=False) as client:
        # Une pièce à la fois, prise seulement si un passage entier de lecture tient avant la fin du lot : le lot tient
        # dans le délai du workflow même si toutes ses pièces sont de longs scans, et une pièce non prise ne perd pas
        # d'essai.
        while processed < bounded_limit:
            read_deadline = _monotonic() + PDF_READ_PASS_SECONDS
            if read_deadline > batch_deadline:
                break
            require_readable_exclusions(client, supabase_url, service_key)
            jobs = claim_jobs(client, supabase_url, service_key, 1)
            if not jobs:
                break
            samples += page_filter.sample_fact_counts(
                _process_job(
                    client, supabase_url, service_key, jobs[0], read_deadline=read_deadline, requeue_not_before=batch_end
                )
            )
            processed += 1
        # Publication automatique (étape 6) : verdict de Claude Haiku sur les informations du corps des réponses, après
        # le lot (les faits des règles et la lecture du corps sont alors écrits). Un échec n'annule pas le lot (déjà
        # écrit) : il est annoncé dans le workflow (annotation d'erreur), puis relevé à la fin pour que l'exécution
        # échoue visiblement. Un fait sans verdict reste en relecture humaine.
        arbitration_error: Exception | None = None
        try:
            run_arbitration_pass(client, supabase_url, service_key, settings)
        except Exception as exc:
            arbitration_error = exc
            print(
                "::error title=Arbitre de la publication automatique::passe en échec "
                f"({type(exc).__name__}) ; les faits sans verdict restent en relecture humaine.",
                flush=True,
            )
    page_filter.write_sample_summary(samples)
    if arbitration_error is not None:
        raise AutoPublicationArbitrationFailed(type(arbitration_error).__name__) from arbitration_error
    return processed


class AutoPublicationArbitrationFailed(RuntimeError):
    """La passe de l'arbitre a échoué après le lot des pièces (le lot, lui, est écrit)."""


def analyze_evidence_bytes(
    content: bytes,
    *,
    filename: str,
    declared_mime_type: str,
    ocr_enabled: bool = True,
    email_body: bool = False,
    resume: ReadingProgress | None = None,
    read_deadline: float | None = None,
    final_attempt: bool = False,
) -> EvidenceAnalysis:
    """``email_body`` : le corps du message (``metadata.evidence_kind``), un texte qui n'est pas une pièce de la vente.

    Un PDF est lu par passages : ``resume`` reprend la lecture d'un passage précédent, ``read_deadline`` (horloge
    ``_monotonic``) borne l'OCR de ce passage, ``PDF_READ_PASS_SECONDS`` après l'appel par défaut. Une lecture à
    poursuivre rend le statut ``READING_IN_PROGRESS``. ``final_attempt`` : dernier essai de la pièce, donc son dernier
    passage (``_is_last_pass``).
    """
    if read_deadline is None:
        read_deadline = _monotonic() + PDF_READ_PASS_SECONDS
    if not content or len(content) > MAX_ATTACHMENT_BYTES:
        return _unsupported("FILE_SIZE_INVALID", "La taille du fichier est invalide.")

    detected = detect_mime_type(content)
    if detected not in SUPPORTED_MIME_TYPES:
        return _unsupported("UNSUPPORTED_FILE_SIGNATURE", "La signature du fichier n’est pas prise en charge.", detected)
    if not _mime_types_compatible(declared_mime_type, detected):
        return _unsupported(
            "MIME_MISMATCH",
            "Le contenu réel du fichier ne correspond pas au type annoncé.",
            detected,
        )

    if resume is not None and detected != "application/pdf":
        raise ValueError("Only a PDF reading can be resumed")
    if detected == "application/pdf":
        return _analyze_pdf(
            content,
            filename=filename,
            detected_mime_type=detected,
            ocr_enabled=ocr_enabled,
            resume=resume,
            read_deadline=read_deadline,
            final_attempt=final_attempt,
        )
    if detected == "text/plain":
        return _analyze_text(content, filename=filename, detected_mime_type=detected, email_body=email_body)
    dimensions = _read_image_dimensions(content, detected)
    image_limit = _image_limit_error(dimensions, len(content))
    if image_limit is not None:
        return _unsupported(image_limit[0], image_limit[1], detected)
    return _analyze_image(
        content,
        filename=filename,
        detected_mime_type=detected,
        ocr_enabled=ocr_enabled,
    )


def detect_mime_type(content: bytes) -> str | None:
    if content.startswith(b"%PDF-"):
        return "application/pdf"
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if content.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if len(content) >= 12 and content[:4] == b"RIFF" and content[8:12] == b"WEBP":
        return "image/webp"
    if len(content) >= 12 and content[4:8] == b"ftyp":
        brand = content[8:12]
        if brand in {b"heic", b"heix", b"hevc", b"hevx", b"mif1", b"msf1"}:
            return "image/heic"
    if b"\x00" not in content[:4096] and _looks_like_text(content[:8192]):
        return "text/plain"
    return None


def _looks_like_text(sample: bytes) -> bool:
    """Accept UTF-8 text while rejecting arbitrary binary bytes.

    The previous latin-1 fallback classified every byte sequence without a
    NUL byte as ``text/plain`` because latin-1 can decode all byte values. A
    corrupt or executable attachment could therefore reach the text parser
    and be stored as if it were a professional reply. Email text is UTF-8 in
    the inbound contract, so require valid UTF-8 and reject control characters
    other than normal whitespace.
    """
    if not sample:
        return False
    try:
        text = sample.decode("utf-8")
    except UnicodeDecodeError:
        return False
    if not text:
        return False
    return not any(
        unicodedata.category(character) == "Cc" and character not in "\t\n\r\f"
        for character in text
    )


def _analyze_pdf(
    content: bytes,
    *,
    filename: str,
    detected_mime_type: str,
    ocr_enabled: bool,
    resume: ReadingProgress | None,
    read_deadline: float,
    final_attempt: bool,
) -> EvidenceAnalysis:
    """Un passage de lecture : les pages depuis ``resume.next_page`` (ou la première), dans l'ordre.

    Le texte natif est lu dans un processus enfant borné (``PDF_TEXT_READ_SECONDS``). Une page de moins de 80
    caractères passe à l'OCR si son délai entier tient avant ``read_deadline``. Une page que le passage n'a plus le temps
    de lire (OCR, ou texte natif non atteint) arrête la lecture, qui reprend à cette page au passage suivant. Au dernier
    passage (``_is_last_pass``), dès qu'une page a été lue, les pages restantes sont déclarées non lues
    (« ocr_total_timeout », « text_timeout ») et la lecture se termine, partielle ; une lecture dont aucune page n'a été
    lue reste à poursuivre et passe en échec (``_continue_reading_later``). La lecture s'arrête aussi dès qu'une
    consigne adressée à une IA est lue : aucun fait ne sera proposé, la suite est du temps perdu.
    """
    try:
        document = fitz.open(stream=content, filetype="pdf")
    except Exception as exc:
        return _unsupported("INVALID_PDF", f"PDF illisible : {str(exc)[:300]}", detected_mime_type)

    with document:
        if document.needs_pass:
            return EvidenceAnalysis(
                status="needs_password",
                detected_mime_type=detected_mime_type,
                document_kind=classify_document_type(filename),
                page_count=document.page_count,
                is_encrypted=True,
                summary="PDF protégé par mot de passe : une intervention est nécessaire.",
                extracted_text=None,
                pages=[],
                facts=[],
                error_code="PDF_PASSWORD_REQUIRED",
                error_message="Le document est chiffré. Aucun contournement ou essai de mot de passe n’a été effectué.",
            )
        total_pages = document.page_count
        if resume is not None and resume.pages_total != total_pages:
            raise RuntimeError("Evidence reading progress does not match the document")
        first_page = resume.next_page if resume is not None else 1
        last_page = min(total_pages, MAX_PAGES)
        passes = (resume.passes if resume is not None else 0) + 1
        last_pass = _is_last_pass(passes, final_attempt=final_attempt)
        pages_read = _pages_read(resume.pages) if resume is not None else 0
        pages: list[dict[str, object]] = []
        next_page: int | None = None
        previous_text_page: dict[str, object] | None = None
        with tempfile.TemporaryDirectory(prefix="immojudis-evidence-pdf-") as temp_dir:
            source_path = Path(temp_dir) / "evidence.pdf"
            source_path.write_bytes(content)
            native_pages, native_timed_out, native_failed = _read_pdf_native_text(
                source_path, first_page, last_page, timeout_seconds=PDF_TEXT_READ_SECONDS
            )
            if native_failed and not (last_pass and pages_read):
                # Enfant mort sans délai dépassé (mémoire, import, encodage) : un nouvel essai, pas des pages
                # déclarées non lues pour de bon. Au dernier passage, ce qui a été lu avant est gardé.
                raise RuntimeError("PDF native text process failed")
            for index in range(first_page, last_page + 1):
                native = native_pages.get(index)
                if native is None and native_timed_out and not (last_pass and pages_read):
                    next_page = index  # page non atteinte avant le délai du texte natif : lue au passage suivant
                    break
                if native is None or native.get("error") is not None:
                    # Page non atteinte au dernier passage, illisible, ou laissée par un enfant mort : non lue.
                    unread = "text_timeout" if native is None and native_timed_out else "text_failed"
                    pages.append({"page": index, "text": "", "chars": 0, "method": unread, "confidence": 0.0})
                    continue
                raw_text = str(native.get("text") or "")
                text, method, confidence = raw_text, "pymupdf_text", 0.92 if raw_text else 0.0
                if len(clean_text(raw_text) or "") < 80:
                    if not ocr_enabled:
                        text, method, confidence = _ocr_fallback(raw_text, "ocr_not_run")
                    else:
                        page = document.load_page(index - 1)
                        if not _pdf_page_ocr_allowed(page):
                            text, method, confidence = raw_text, "ocr_skipped_dimensions", 0.2 if raw_text else 0.0
                        elif read_deadline - _monotonic() >= PDF_OCR_PAGE_TIMEOUT_SECONDS:
                            text, method, confidence = _ocr_pdf_page(
                                page,
                                raw_text,
                                source_path=source_path,
                                timeout_seconds=PDF_OCR_PAGE_TIMEOUT_SECONDS,
                            )
                        elif last_pass and pages_read:
                            text, method, confidence = _ocr_fallback(raw_text, "ocr_total_timeout")
                        else:
                            next_page = index
                            break
                examined = _page_reading(index, text, method, confidence, clipped=native.get("clipped") is True)
                pages.append(examined)
                if method not in UNREAD_PAGE_METHODS:
                    pages_read += 1
                if not examined["text"]:
                    continue
                # Avec la page précédente : une consigne coupée par la limite de page est lue d'un seul tenant.
                if pages_contain_prompt_injection([item for item in (previous_text_page, examined) if item]):
                    break
                previous_text_page = examined

    return _completed_analysis(
        filename=filename,
        detected_mime_type=detected_mime_type,
        pages=pages,
        is_encrypted=False,
        total_pages=total_pages,
        previous=resume,
        next_page=next_page,
        passes=passes,
    )


def _is_last_pass(passes: int, *, final_attempt: bool) -> bool:
    """Le passage ``passes`` (compté dès 1) termine la lecture : nombre de passages atteint, ou dernier essai."""
    return passes >= MAX_READING_PASSES or final_attempt


def _analyze_text(content: bytes, *, filename: str, detected_mime_type: str, email_body: bool) -> EvidenceAnalysis:
    decoded = content.decode("utf-8", errors="replace")
    cleaned = clean_text(decoded[:MAX_EXTRACTED_TEXT_CHARS]) or ""
    page: dict[str, object] = {
        "page": 1,
        "text": cleaned,
        "chars": len(cleaned),
        "method": "plain_text",
        "confidence": 0.98,
        **page_indicators(decoded[:MAX_EXTRACTED_TEXT_CHARS]),
        "signals": page_filter.page_signals(cleaned),
    }
    if len(decoded) > MAX_EXTRACTED_TEXT_CHARS:
        page["text_truncated"] = True
    pages = [page]
    return _completed_analysis(
        filename=filename,
        detected_mime_type=detected_mime_type,
        pages=pages,
        is_encrypted=False,
        email_body=email_body,
    )


def _analyze_image(
    content: bytes,
    *,
    filename: str,
    detected_mime_type: str,
    ocr_enabled: bool,
) -> EvidenceAnalysis:
    processing_content = content
    processing_mime_type = detected_mime_type
    if detected_mime_type in {"image/heic", "image/heif"}:
        prepared = _prepare_heif_for_processing(content, detected_mime_type)
        if prepared is None:
            return _unsupported(
                "IMAGE_FORMAT_UNSUPPORTED",
                "Le format HEIC/HEIF est accepté à la réception mais aucun décodeur local sécurisé n’est disponible.",
                detected_mime_type,
            )
        processing_content, processing_mime_type = prepared
    text = ""
    method = "image_metadata"
    confidence = 0.0
    metadata: dict[str, object] = {}
    try:
        with fitz.open(stream=processing_content, filetype=processing_mime_type.split("/")[-1]) as image_document:
            if image_document.page_count != 1:
                return _unsupported(
                    "INVALID_IMAGE",
                    "L’image ne contient pas exactement une page décodable.",
                    detected_mime_type,
                )
            rectangle = image_document[0].rect
            metadata = {"width": round(rectangle.width), "height": round(rectangle.height)}
    except Exception:
        return _unsupported(
            "INVALID_IMAGE",
            "La signature est reconnue mais l’image ne peut pas être décodée.",
            detected_mime_type,
        )
    if ocr_enabled:
        text = _ocr_image_bytes(processing_content, processing_mime_type)
        if text:
            method = "ocr_tesseract"
            confidence = 0.7
    page = _page_reading(1, text, method, confidence)
    cleaned = str(page["text"])
    pages = [{**page, "confidence": confidence, "processing_mime_type": processing_mime_type, **metadata}]
    analysis = _completed_analysis(
        filename=filename,
        detected_mime_type=detected_mime_type,
        pages=pages,
        is_encrypted=False,
    )
    if not cleaned:
        return EvidenceAnalysis(
            **{
                **analysis.__dict__,
                "summary": "Photographie reçue et contrôlée. Aucun texte exploitable n’a été détecté ; la publication reste soumise à vérification des droits.",
            }
        )
    return analysis


def reread_pdf_pages(
    content: bytes,
    pages: list[dict[str, object]],
    numbers: list[int],
    *,
    ocr_enabled: bool,
    read_deadline: float,
    text_timeout_seconds: float = PDF_TEXT_READ_SECONDS,
    raw_lines: bool = False,
) -> dict[int, str]:
    """Texte de pages d'un PDF relu dans la pièce (bucket privé), comme à la première lecture (``pages`` : les pages
    examinées de l'analyse, pour la méthode de chacune) : texte natif, ou OCR pour une page lue par OCR, si son délai
    tient avant ``read_deadline`` ; une page non relue manque. Nettoyé (worker, arbitre), ou brut (``raw_lines``)."""
    if not numbers:
        return {}
    methods = {int(str(page["page"])): str(page.get("method") or "") for page in pages if "page" in page}
    texts: dict[int, str] = {}
    with tempfile.TemporaryDirectory(prefix="immojudis-evidence-pdf-") as temp_dir:
        source_path = Path(temp_dir) / "evidence.pdf"
        source_path.write_bytes(content)
        native, _timed_out, _failed = _read_pdf_native_text(
            source_path, min(numbers), max(numbers), timeout_seconds=text_timeout_seconds
        )
        with fitz.open(source_path) as document:
            for number in numbers:
                raw = str((native.get(number) or {}).get("text") or "")
                method = methods.get(number, "")
                if method.startswith("ocr_pymupdf"):
                    if not ocr_enabled or read_deadline - _monotonic() < PDF_OCR_PAGE_TIMEOUT_SECONDS:
                        break
                    raw, method, _confidence = _ocr_pdf_page(
                        document.load_page(number - 1), raw, source_path=source_path
                    )
                elif native.get(number) is None or native[number].get("error") is not None:
                    break
                texts[number] = raw if raw_lines else str(_page_reading(number, raw, method, 0.0)["text"])
    return texts


def _append_photo_summary(
    analysis: EvidenceAnalysis,
    photo_analysis: PhotoSemanticAnalysis,
) -> EvidenceAnalysis:
    """Expose a bounded visual description while keeping it review-only."""
    if photo_analysis.status in {"unavailable", "invalid_output"}:
        base = analysis.summary or "Photographie reçue."
        suffix = " Analyse visuelle indisponible : vérification manuelle nécessaire."
        return replace(analysis, summary=(base + suffix)[:4_000])
    if photo_analysis.status != "completed" or not photo_analysis.description:
        return analysis
    base = analysis.summary or "Photographie reçue."
    suffix = f" Observation visuelle à revoir : {photo_analysis.description[:800]}"
    return replace(analysis, summary=(base + suffix)[:4_000])


def _withhold_facts_for_prompt_injection(analysis: EvidenceAnalysis) -> EvidenceAnalysis:
    """Retire tous les faits d'une pièce dont le texte s'adresse à un modèle et le dit dans le résumé."""
    base = analysis.summary or "Pièce jointe reçue."
    suffix = (
        " Consignes adressées à une IA repérées dans le texte : aucune information extraite, "
        "vérification manuelle nécessaire."
    )
    return replace(analysis, facts=[], summary=(base + suffix)[:4_000])


def _append_semantic_failure_summary(
    analysis: EvidenceAnalysis,
    semantic_analysis: SemanticAnalysis,
) -> EvidenceAnalysis:
    """Make an optional provider failure visible without exposing its error."""
    if semantic_analysis.status not in {"unavailable", "invalid_output"}:
        return analysis
    base = analysis.summary or "Pièce jointe reçue."
    suffix = " Analyse sémantique indisponible : vérification manuelle nécessaire."
    return replace(analysis, summary=(base + suffix)[:4_000])


def _monotonic() -> float:
    # Kept behind a helper so timeout behavior can be deterministic in tests.
    import time

    return time.monotonic()


def _mime_types_compatible(declared: str, detected: str) -> bool:
    if declared == detected:
        return True
    return {declared, detected} <= {"image/heic", "image/heif"}


def _unsupported(code: str, message: str, detected: str | None = None) -> EvidenceAnalysis:
    return EvidenceAnalysis(
        status="unsupported",
        detected_mime_type=detected,
        document_kind=None,
        page_count=None,
        is_encrypted=False,
        summary=None,
        extracted_text=None,
        pages=[],
        facts=[],
        error_code=code,
        error_message=message,
    )


def _process_job(
    client: httpx.Client,
    base_url: str,
    key: str,
    job: dict[str, Any],
    *,
    read_deadline: float | None = None,
    requeue_not_before: datetime | None = None,
) -> EvidenceAnalysis | None:
    """Un passage de la pièce prise par la RPC (``job`` : la ligne d'extraction entière) ; rend l'analyse finie.

    ``read_deadline`` borne la lecture de ce passage (``analyze_evidence_bytes``). Une lecture à poursuivre est rangée
    dans la ligne, qui revient en file (``_continue_reading_later``) : ni fait proposé, ni dossier remis en relecture,
    tant que la lecture n'est pas terminée. ``requeue_not_before`` : fin du lot, avant laquelle une pièce remise en
    file (lecture à poursuivre ou échec) n'est pas reprise ; nul hors d'un lot.
    """
    extraction_id = str(job.get("id") or "")
    asset_id = str(job.get("asset_id") or "")
    attempts = int(job.get("attempts") or 1)
    locked_at = str(job.get("locked_at") or "") or None
    if not extraction_id or not asset_id:
        return
    try:
        asset = fetch_asset(client, base_url, key, asset_id)
        if any(
            not job.get(field)
            or not asset.get(field)
            or str(asset[field]) != str(job[field])
            for field in ("case_id", "message_id", "sale_id")
        ):
            raise RuntimeError("Evidence asset association mismatch")
        asset_metadata = asset.get("metadata")
        email_body = isinstance(asset_metadata, dict) and asset_metadata.get("evidence_kind") == "email_body"

        def stop_if_excluded() -> None:
            """Relu avant le téléchargement, avant chaque envoi au modèle et avant l'écriture des faits : une exclusion peut
            arriver pendant la lecture. Le corps du message n'est pas une pièce : il reste lu."""
            if email_body:
                return
            try:
                excluded = attachment_reading_excluded(client, base_url, key, str(job["sale_id"]))
            except Exception as exc:
                raise ExclusionsUnreadable(type(exc).__name__) from exc
            if excluded:
                raise SaleReadingExcluded

        stop_if_excluded()
        content = download_asset(client, base_url, key, asset)
        settings = load_settings()
        if read_deadline is None:
            read_deadline = _monotonic() + PDF_READ_PASS_SECONDS
        # Lecture par l'IA à poursuivre (passage précédent arrêté par le plafond, le budget, l'échéance ou la borne des
        # fenêtres du passage) : les pages sont déjà lues, l'analyse est relue de la ligne.
        model_resume = model_reading_progress(job)
        if model_resume is not None:
            analysis = stored_analysis(job)
        else:
            resume = reading_progress(job)
            analysis = analyze_evidence_bytes(
                content,
                filename=str(asset.get("original_filename") or "piece-jointe"),
                declared_mime_type=str(asset.get("mime_type") or ""),
                ocr_enabled=bool(settings.get("information_agent_evidence_ocr_enabled", True)),
                email_body=email_body,
                resume=resume,
                read_deadline=read_deadline,
                final_attempt=attempts >= MAX_ATTEMPTS,
            )
            if analysis.status == READING_IN_PROGRESS:
                _continue_reading_later(
                    client,
                    base_url,
                    key,
                    extraction_id,
                    analysis,
                    attempts=attempts,
                    locked_at=locked_at,
                    pages_examined_before=len(resume.pages) if resume is not None else 0,
                    not_before=requeue_not_before,
                )
                return
            # Filtre des pages (INFORMATION_AGENT_PAGE_FILTER), jamais sur le corps du message ni une lecture IA reprise.
            if not email_body and is_true_value(settings.get("information_agent_page_filter_enabled")):
                analysis = page_filter.filter_model_pages(analysis, sample_seed=asset_id)
        # Consigne adressée à un modèle dans le texte lu, tous passages confondus : aucun fait (ni règle ni IA),
        # aucun texte de la pièce envoyé au modèle, relecture.
        prompt_injection = analysis.reading is not None and analysis.reading["prompt_injection_seen"] is True
        is_photo = analysis.status == "completed" and analysis.detected_mime_type in VISION_MIME_TYPES
        # Prestataire du pied du message envoyé, lu si un appel est possible : règle de footer_allows_provider.
        ai_call_possible = not prompt_injection and (
            bool(settings.get("information_agent_evidence_semantic_enabled"))
            or (is_photo and bool(settings.get("information_agent_evidence_vision_enabled")))
        )
        provider_mismatch = ai_call_possible and not footer_allows_provider(
            fetch_footer_ai_provider(client, base_url, key, str(job.get("case_id") or "")), llm_provider()
        )
        ocr_enabled = bool(settings.get("information_agent_evidence_ocr_enabled", True))
        if prompt_injection:
            analysis = _withhold_facts_for_prompt_injection(analysis)
            semantic_analysis = prompt_injection_skip()
        elif provider_mismatch:
            semantic_analysis = SemanticAnalysis("unavailable", [], error_code=AI_PROVIDER_MISMATCH)
        start_page = (model_resume.next_page or 1) if model_resume is not None else 1
        windows_before = model_resume.windows if model_resume is not None else 0
        pending: int | None = None
        if not prompt_injection and not provider_mismatch:
            # Pages de ce passage : texte en mémoire, ou relu dans la pièce au-delà du texte conservé (jamais quand la
            # lecture par l'IA est fermée : elle ne lit rien).
            model_pages: list[dict[str, object]] = []
            if is_true_value(settings.get("information_agent_evidence_semantic_enabled")):
                model_pages, pending = select_model_pages(
                    analysis,
                    start_page=start_page,
                    reread=lambda numbers: reread_pdf_pages(
                        content, analysis.pages, numbers, ocr_enabled=ocr_enabled, read_deadline=read_deadline
                    )
                    if analysis.detected_mime_type == "application/pdf"
                    else {},
                )
            sale_id = str(job.get("sale_id") or "")
            semantic_analysis = run_configured_semantic_analysis(
                model_pages,
                settings,
                lot_context_loader=lambda: fetch_sale_lot_context(client, base_url, key, sale_id),
                start_page=start_page,
                start_part=model_resume.next_part if model_resume is not None else 0,
                max_windows=MAX_SEMANTIC_WINDOWS - windows_before,
                deadline=read_deadline + MODEL_READING_PASS_SECONDS,
                clock=_monotonic,
                selection=page_filter.is_selection(analysis),
                before_window=stop_if_excluded,
            )
        if semantic_analysis.error_code == "PROMPT_INJECTION_SUSPECTED" and not prompt_injection:
            # Consigne repérée à ce passage seulement (texte relu, partie de page) : comme à la lecture, plus aucun
            # fait de la pièce, ni des fenêtres déjà lues.
            analysis = _withhold_facts_for_prompt_injection(
                replace(analysis, reading={**(analysis.reading or {}), "prompt_injection_seen": True})
            )
        analysis = merge_semantic_facts(analysis, semantic_analysis.facts)
        next_page, next_part, truncated = (
            semantic_analysis.next_page,
            semantic_analysis.next_part,
            semantic_analysis.input_truncated,
        )
        if (
            next_page is None
            and pending is not None
            and semantic_analysis.status in {"completed", "skipped"}
            and semantic_analysis.error_code is None
        ):
            # Pages laissées pour un passage suivant (fenêtres du passage remplies, ou page pas encore relue).
            if windows_before + semantic_analysis.windows_read >= MAX_SEMANTIC_WINDOWS:
                truncated = True
            else:
                next_page, next_part = pending, 0
        model_reading = model_reading_after(
            model_resume, semantic_analysis, next_page=next_page, next_part=next_part, truncated=truncated
        )
        if (
            model_reading.next_page is not None
            and analysis.reading is not None
            and model_reading.passes < MAX_MODEL_READING_PASSES
            and attempts < MAX_ATTEMPTS
        ):
            # Ni fait proposé ni dossier remis en relecture tant que l'IA n'a pas tout lu (ou que les passages
            # permis ne sont pas épuisés : la lecture est alors déclarée partielle).
            continue_model_reading_later(
                client,
                base_url,
                key,
                extraction_id,
                analysis,
                model_reading,
                semantic_analysis,
                attempts=attempts,
                locked_at=locked_at,
                not_before=requeue_not_before,
            )
            return
        analysis = _append_semantic_failure_summary(analysis, semantic_analysis)
        # Le corps du message garde la règle d'avant (décision du 29/11/2026) : la lecture par l'IA n'y est pas exigée.
        analysis = declare_model_reading(analysis, model_reading, requires_model=not email_body)
        photo_analysis = PhotoSemanticAnalysis("not_run", error_code="EVIDENCE_NOT_IMAGE")
        if is_photo:
            if prompt_injection:
                # Le texte lu sur la photo s'adresse à un modèle : il n'est pas envoyé au modèle de vision.
                photo_analysis = PhotoSemanticAnalysis("skipped", error_code="PROMPT_INJECTION_SUSPECTED")
            elif provider_mismatch and settings.get("information_agent_evidence_vision_enabled"):
                photo_analysis = PhotoSemanticAnalysis("unavailable", error_code=AI_PROVIDER_MISMATCH)
            elif settings.get("information_agent_evidence_vision_enabled"):
                prepared = _prepare_image_for_vision(content, analysis.detected_mime_type)
                if prepared is None:
                    photo_analysis = PhotoSemanticAnalysis(
                        "unavailable",
                        error_code="VISION_IMAGE_NORMALIZATION_FAILED",
                    )
                else:
                    stop_if_excluded()
                    vision_content, vision_mime_type = prepared
                    photo_analysis = run_configured_photo_analysis(
                        vision_content,
                        vision_mime_type,
                        settings,
                        ocr_text=analysis.extracted_text,
                        deadline=read_deadline + MODEL_READING_PASS_SECONDS,
                    )
            else:
                photo_analysis = PhotoSemanticAnalysis("disabled")
            analysis = _append_photo_summary(analysis, photo_analysis)
            if is_signature_image(asset_metadata, photo_analysis):
                flag_signature_photo(client, base_url, key, asset_id)
                note = " Probablement une image de signature (portrait, logo ou bandeau), à vérifier."
                analysis = replace(analysis, summary=((analysis.summary or "") + note)[:4_000])
        stop_if_excluded()
        if analysis.status == "completed" and analysis.facts:
            case_status = fetch_case_status(client, base_url, key, str(job.get("case_id") or ""))
            if case_status in FACT_CANDIDATE_CASE_STATUSES:
                sale = fetch_sale(client, base_url, key, str(job.get("sale_id") or ""))
                existing_body_values: dict[tuple[str, str], dict[str, Any]] = {}
                if email_body:
                    existing_body_values = fetch_existing_message_fact_values(
                        client,
                        base_url,
                        key,
                        str(job.get("message_id") or ""),
                    )
                insert_fact_candidates(
                    client,
                    base_url,
                    key,
                    job,
                    analysis.facts,
                    sale,
                    skip_values=existing_body_values,
                )
        _finish_job(
            client,
            base_url,
            key,
            extraction_id,
            analysis,
            attempts=attempts,
            locked_at=locked_at,
            semantic_metadata=semantic_analysis.metadata(),
            photo_metadata=photo_analysis.metadata(),
        )
        mark_case_for_review(client, base_url, key, str(job.get("case_id") or ""))
        return analysis
    except SaleReadingExcluded:
        # Lecture close sans texte ni fait : ceux d'un passage précédent sont effacés de la ligne.
        excluded = _unsupported(READING_EXCLUDED, READING_EXCLUDED_MESSAGE)
        _finish_job(client, base_url, key, extraction_id, excluded, attempts=attempts, locked_at=locked_at)
        mark_case_for_review(client, base_url, key, str(job["case_id"]))
        return excluded
    except ExclusionsUnreadable:
        # La pièce n'y est pour rien : essai rendu, et le lot s'arrête en erreur.
        release_job(
            client, base_url, key, extraction_id, attempts, locked_at=locked_at, not_before=requeue_not_before
        )
        raise
    except Exception as exc:
        fail_job(
            client,
            base_url,
            key,
            extraction_id,
            attempts,
            str(exc),
            locked_at=locked_at,
            not_before=requeue_not_before,
        )


def _finish_job(
    client: httpx.Client,
    base_url: str,
    key: str,
    extraction_id: str,
    analysis: EvidenceAnalysis,
    *,
    attempts: int | None = None,
    locked_at: str | None = None,
    semantic_metadata: dict[str, object] | None = None,
    photo_metadata: dict[str, object] | None = None,
) -> None:
    now = datetime.now(UTC).isoformat()
    payload = {
        **analysis_columns(
            analysis,
            semantic=semantic_metadata or {"status": "not_run", "review_required": True},
            photo_semantic=photo_metadata or {"status": "not_run", "review_required": True},
        ),
        "status": analysis.status,
        "locked_at": None,
        "completed_at": now,
    }
    response = client.patch(
        f"{base_url}/rest/v1/information_agent_evidence_extractions",
        headers=rest_headers(key, prefer="return=minimal"),
        params=processing_lease_params(extraction_id, attempts=attempts, locked_at=locked_at),
        json=payload,
    )
    response.raise_for_status()


def _pages_read(pages: list[dict[str, object]]) -> int:
    return sum(1 for page in pages if page.get("method") not in UNREAD_PAGE_METHODS)


def _continue_reading_later(
    client: httpx.Client,
    base_url: str,
    key: str,
    extraction_id: str,
    analysis: EvidenceAnalysis,
    *,
    attempts: int,
    locked_at: str | None,
    pages_examined_before: int,
    not_before: datetime | None,
) -> None:
    """Range la progression d'une lecture à poursuivre dans la ligne, qui revient en file pour le passage suivant.

    Écrit sous le bail du passage (``_processing_lease_params``), comme la fin d'une analyse. Le progrès se compte en
    pages examinées, lues ou déclarées non lues : un passage qui en a examiné au moins une rend l'essai compté par la
    RPC à la prise (``attempts`` redescend de un) et revient en file ; ``MAX_READING_PASSES`` borne les passages. Un
    passage sans page examinée (vrai blocage) garde son essai et passe en échec avec le délai d'une erreur du worker.
    Au dernier passage (``_is_last_pass``), une lecture n'est encore à poursuivre que si aucune page n'a jamais été lue
    (``_analyze_pdf``) : c'est aussi un échec, définitif au dernier essai.
    """
    if analysis.reading is None:
        raise RuntimeError("Evidence reading progress is missing")
    pages_read = int(analysis.reading["pages_read"])
    pages_total = int(analysis.reading["pages_total"])
    last_pass = _is_last_pass(int(analysis.reading["passes"]), final_attempt=attempts >= MAX_ATTEMPTS)
    now = datetime.now(UTC)
    payload: dict[str, object] = {**analysis_columns(analysis), "locked_at": None}
    if len(analysis.pages) > pages_examined_before and not last_pass:
        payload.update(
            {
                "status": "queued",
                "attempts": attempts - 1,
                "available_at": max(now, not_before or now).isoformat(),
                "completed_at": None,
            }
        )
    else:
        payload.update(
            {
                "status": "failed",
                "error_code": "OCR_NO_PROGRESS",
                "error_message": (
                    f"Aucune page lue au dernier passage permis : {pages_read} page(s) lue(s) sur {pages_total}."
                    if last_pass
                    else f"Aucune page examinée à ce passage : {pages_read} page(s) lue(s) sur {pages_total}."
                ),
                **retry_schedule(attempts, now, not_before),
            }
        )
        if attempts >= MAX_ATTEMPTS:
            payload["summary"] = (
                f"Lecture interrompue : {pages_read} page(s) lue(s) sur {pages_total} en {MAX_ATTEMPTS} essais. "
                "Aucune information proposée : vérification manuelle nécessaire."
            )
    response = client.patch(
        f"{base_url}/rest/v1/information_agent_evidence_extractions",
        headers=rest_headers(key, prefer="return=minimal"),
        params=processing_lease_params(extraction_id, attempts=attempts, locked_at=locked_at),
        json=payload,
    )
    response.raise_for_status()


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--ocr-pdf-page":
        raise SystemExit(_run_pdf_ocr_child(sys.argv[1:]))
    if len(sys.argv) > 1 and sys.argv[1] == "--read-pdf-text":
        raise SystemExit(_run_pdf_text_child(sys.argv[1:]))
    batch_limit = int(load_settings()["information_agent_evidence_batch_size"])
    print(json.dumps({"processed": run_information_agent_evidence_batch(limit=batch_limit)}))

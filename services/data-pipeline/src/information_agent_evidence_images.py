"""Images reçues : contrôle des dimensions avant tout décodeur, conversion HEIF, OCR, préparation pour la vision.

Sorti de ``information_agent_evidence`` (limite de taille des sources). Les outils externes (``heif-convert``,
``tesseract``) tournent dans un processus enfant sans aucune clé (``information_agent_evidence_child``).
"""

from __future__ import annotations

import math
import shutil
import subprocess
import tempfile
from pathlib import Path

import pymupdf as fitz

from src.image_dimensions import _isobmff_dimensions, _jpeg_dimensions, _webp_dimensions
from src.information_agent_evidence_analysis import MAX_ATTACHMENT_BYTES
from src.information_agent_evidence_child import child_popen_kwargs, terminate_process_group
from src.information_agent_semantic import MAX_VISION_IMAGE_BYTES

# Image decoders expand compressed input before OCR. Keep both the dimensions
# and the estimated RGBA allocation bounded; the latter catches tiny highly
# compressible PNG/WebP payloads without rejecting normal property photos.
MAX_IMAGE_DIMENSION = 10_000
MAX_IMAGE_PIXELS = 20_000_000
MAX_DECODED_IMAGE_BYTES = 64 * 1024 * 1024
IMAGE_OCR_TIMEOUT_SECONDS = 20
HEIF_CONVERT_TIMEOUT_SECONDS = 20


def _prepare_heif_for_processing(
    content: bytes,
    mime_type: str,
) -> tuple[bytes, str] | None:
    """Return HEIF bytes in a decoder-supported format, or fail visibly.

    PyMuPDF builds used by the worker do not consistently include an HEIF
    decoder. If one is present, retain the original bytes; otherwise use the
    optional ``heif-convert`` executable already provided by some runtimes to
    produce a bounded PNG. A missing converter is reported by the caller as
    ``IMAGE_FORMAT_UNSUPPORTED`` rather than silently claiming OCR succeeded.
    """
    try:
        with fitz.open(stream=content, filetype=mime_type.split("/")[-1]) as document:
            if document.page_count:
                return content, mime_type
    except Exception:  # this PyMuPDF has no HEIF decoder or refuses the image: try the external converter
        pass

    executable = shutil.which("heif-convert")
    if not executable:
        return None
    suffix = ".heif" if mime_type == "image/heif" else ".heic"
    process: subprocess.Popen | None = None
    try:
        with tempfile.TemporaryDirectory(prefix="immojudis-evidence-heif-") as temp_dir:
            source_path = Path(temp_dir) / f"evidence{suffix}"
            output_path = Path(temp_dir) / "evidence.png"
            source_path.write_bytes(content)
            # Environnement réduit, sans aucune clé (``child_popen_kwargs``) : le convertisseur ouvre un fichier reçu
            # d'un tiers.
            process = subprocess.Popen(
                [executable, str(source_path), str(output_path)],
                **{**child_popen_kwargs(), "stdout": subprocess.DEVNULL},
            )
            try:
                process.communicate(timeout=HEIF_CONVERT_TIMEOUT_SECONDS)
            except subprocess.TimeoutExpired:
                terminate_process_group(process)
                return None
            if process.returncode != 0 or not output_path.is_file():
                return None
            converted = output_path.read_bytes()
            dimensions = _read_image_dimensions(converted, "image/png")
            if len(converted) > MAX_ATTACHMENT_BYTES or _image_limit_error(dimensions, len(converted)) is not None:
                return None
            return converted, "image/png"
    except Exception:
        # Untrusted attachment that cannot be converted: the caller reports the format as unsupported.
        if process is not None:
            terminate_process_group(process)
        return None


def _prepare_image_for_vision(
    content: bytes,
    mime_type: str,
) -> tuple[bytes, str] | None:
    """Normalize one photo to a small EXIF-free JPEG for the vision API."""
    processing_content = content
    processing_mime_type = mime_type
    if mime_type in {"image/heic", "image/heif"}:
        prepared = _prepare_heif_for_processing(content, mime_type)
        if prepared is None:
            return None
        processing_content, processing_mime_type = prepared
    if processing_mime_type not in {"image/jpeg", "image/png", "image/webp"}:
        return None
    try:
        with fitz.open(
            stream=processing_content,
            filetype=processing_mime_type.split("/")[-1],
        ) as image_document:
            if image_document.page_count != 1:
                return None
            page = image_document[0]
            width = float(page.rect.width)
            height = float(page.rect.height)
            largest_dimension = max(width, height)
            if not math.isfinite(largest_dimension) or largest_dimension <= 0:
                return None
            scale = min(1.0, 1_600 / largest_dimension)
            pixmap = page.get_pixmap(
                matrix=fitz.Matrix(scale, scale),
                colorspace=fitz.csRGB,
                alpha=False,
            )
            for quality in (82, 70, 55, 40):
                normalized = pixmap.tobytes("jpeg", jpg_quality=quality)
                if len(normalized) <= MAX_VISION_IMAGE_BYTES:
                    return normalized, "image/jpeg"
    except Exception:  # undecodable photo: the caller records VISION_IMAGE_NORMALIZATION_FAILED
        return None
    return None


def _read_image_dimensions(content: bytes, mime_type: str) -> tuple[int, int] | None:
    if mime_type == "image/png":
        if len(content) < 24 or content[12:16] != b"IHDR":
            return None
        return int.from_bytes(content[16:20], "big"), int.from_bytes(content[20:24], "big")
    if mime_type == "image/jpeg":
        return _jpeg_dimensions(content)
    if mime_type == "image/webp":
        return _webp_dimensions(content)
    if mime_type in {"image/heic", "image/heif"}:
        return _isobmff_dimensions(content)
    return None


def _image_limit_error(
    dimensions: tuple[int, int] | None,
    compressed_size: int,
) -> tuple[str, str] | None:
    if dimensions is None:
        return "IMAGE_DIMENSIONS_UNREADABLE", "Les dimensions de l’image ne peuvent pas être contrôlées."
    width, height = dimensions
    pixels = width * height if width > 0 and height > 0 else 0
    if (
        width <= 0
        or height <= 0
        or width > MAX_IMAGE_DIMENSION
        or height > MAX_IMAGE_DIMENSION
        or pixels > MAX_IMAGE_PIXELS
    ):
        return "IMAGE_DIMENSIONS_EXCEEDED", "Les dimensions de l’image dépassent la limite autorisée."
    estimated_decoded_bytes = pixels * 4
    if estimated_decoded_bytes > MAX_DECODED_IMAGE_BYTES:
        return "IMAGE_DECOMPRESSION_LIMIT", "La décompression de l’image dépasserait la limite mémoire."
    if compressed_size <= 0:
        return "IMAGE_SIZE_INVALID", "La taille de l’image est invalide."
    return None


def _ocr_image_bytes(content: bytes, mime_type: str) -> str:
    executable = shutil.which("tesseract")
    if not executable:
        return ""
    suffix = {
        "image/jpeg": ".jpg",
        "image/png": ".png",
        "image/webp": ".webp",
        "image/heic": ".heic",
        "image/heif": ".heif",
    }.get(mime_type, ".img")
    process: subprocess.Popen | None = None
    try:
        with tempfile.TemporaryDirectory(prefix="immojudis-evidence-") as temp_dir:
            path = Path(temp_dir) / f"evidence{suffix}"
            path.write_bytes(content)
            # Environnement réduit, sans aucune clé (``child_popen_kwargs``) : Tesseract ouvre un fichier reçu d'un tiers.
            process = subprocess.Popen(
                [executable, str(path), "stdout", "-l", "fra+eng"],
                **child_popen_kwargs(),
            )
            try:
                stdout, _stderr = process.communicate(timeout=IMAGE_OCR_TIMEOUT_SECONDS)
            except subprocess.TimeoutExpired:
                terminate_process_group(process)
                return ""
            return stdout if process.returncode == 0 else ""
    except Exception:
        # No OCR text for this image: the analysis goes on without it; no child is left running.
        if process is not None:
            terminate_process_group(process)
        return ""

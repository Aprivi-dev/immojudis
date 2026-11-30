"""Aperçu du filtre des pages sur une pièce réelle, sans IA (30/11/2026) : ``information-agent-evidence.yml``, entrée
``filter_preview_asset_id`` du lancement manuel.

La pièce est lue depuis le bucket privé (lectures seules : ligne de la pièce, fichier), ses pages lues comme par le
worker (texte natif, OCR), puis ses signaux et le filtre calculés. Le résumé du job ne reçoit que des numéros de page,
des nombres et des codes (``preview_lines``) : aucun texte, aucun nom, aucun nom de fichier. Aucun appel à l'IA,
aucune écriture en base.

Usage : ``python -m src.information_agent_evidence_page_filter_preview <identifiant de la pièce>``.
"""

from __future__ import annotations

import os
import re
import sys
import time

import httpx

from src.config import load_settings
from src.information_agent_evidence import analyze_evidence_bytes
from src.information_agent_evidence_model import text_pages
from src.information_agent_evidence_page_filter import EXCLUSION_REASONS, filter_model_pages, filtered_model_pages
from src.information_agent_evidence_progress import EvidenceAnalysis
from src.information_agent_evidence_rows import download_asset, fetch_asset
from src.information_agent_semantic import semantic_windows

_ASSET_ID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
# Lecture des pages en un seul passage, toutes pages comprises (le worker en fait plusieurs ; l'aperçu n'a pas de
# ligne où ranger sa progression). Sous les 25 minutes du workflow, installation comprise.
PREVIEW_READ_SECONDS = 15 * 60
# Ce que le résumé peut contenir : des codes (minuscules, chiffres, soulignés) et des listes de nombres.
_CODE_RE = re.compile(r"^[a-z0-9_]+$")


def _code(value: object) -> str:
    text = str(value) if value is not None else "null"
    return text if _CODE_RE.match(text) else "invalid"


def _pages(value: object) -> str:
    pages = value if isinstance(value, list) else []
    return "[" + ", ".join(str(page) for page in pages if isinstance(page, int) and not isinstance(page, bool)) + "]"


def _number(value: object) -> str:
    return str(value) if isinstance(value, int) and not isinstance(value, bool) else "null"


def preview_lines(analysis: EvidenceAnalysis) -> list[str]:
    """Le résumé de l'aperçu : des codes et des nombres seulement (testé)."""
    reading = analysis.reading or {}
    page_filter = reading.get("page_filter") if isinstance(reading.get("page_filter"), dict) else {}
    expected = filtered_model_pages(reading) or []
    texts = {int(str(item["page"])): str(item["text"]) for item in text_pages(analysis.read_text or "")}
    windows = semantic_windows([{"page": page, "text": texts.get(page, "")} for page in expected])
    excluded = page_filter.get("excluded") if isinstance(page_filter.get("excluded"), dict) else {}
    lines = [
        "## page_filter_preview",
        f"- status: {_code(analysis.status)}",
        f"- error_code: {_code((analysis.error_code or '').lower() or None)}",
        f"- document_kind: {_code(analysis.document_kind)}",
        f"- scope: {_code(reading.get('scope'))}",
        f"- pages_total: {_number(reading.get('pages_total'))}",
        f"- pages_read: {_number(reading.get('pages_read'))}",
        f"- first_annex_page: {_number(reading.get('first_annex_page'))}",
        f"- annex_bound: {_number(page_filter.get('annex_bound'))}",
        f"- pv_or_lease_pages: {_pages(reading.get('pv_or_lease_pages'))}",
        f"- named_occupant_pages: {_pages(reading.get('named_occupant_pages'))}",
        f"- retained_pages: {_pages(page_filter.get('retained'))}",
        f"- sample_pages: {_pages(page_filter.get('sample'))}",
        f"- fallback: {_code(str(page_filter.get('fallback')).lower() if page_filter else None)}",
    ]
    lines += [f"- excluded_{reason}: {_pages(excluded.get(reason))}" for reason in EXCLUSION_REASONS]
    lines.append(f"- model_windows: {len(windows)}")
    return lines


def run_preview(asset_id: str, *, client: httpx.Client, base_url: str, key: str, ocr_enabled: bool) -> list[str]:
    """Lit la pièce (lectures seules), calcule le filtre et rend le résumé."""
    asset = fetch_asset(client, base_url, key, asset_id)
    content = download_asset(client, base_url, key, asset)
    analysis = analyze_evidence_bytes(
        content,
        filename=str(asset.get("original_filename") or "piece-jointe"),
        declared_mime_type=str(asset.get("mime_type") or ""),
        ocr_enabled=ocr_enabled,
        read_deadline=time.monotonic() + PREVIEW_READ_SECONDS,
        final_attempt=True,
    )
    return preview_lines(filter_model_pages(analysis, sample_seed=asset_id))


def main(argv: list[str]) -> int:
    if len(argv) != 1 or not _ASSET_ID_RE.match(argv[0]):
        print("Identifiant de pièce invalide (UUID attendu).", file=sys.stderr)
        return 2
    settings = load_settings()
    base_url = str(settings.get("supabase_url") or "").rstrip("/")
    key = str(settings.get("supabase_service_role_key") or "")
    if not base_url or not key:
        print("SUPABASE_URL et SUPABASE_SERVICE_ROLE_KEY sont requis.", file=sys.stderr)
        return 2
    try:
        with httpx.Client(timeout=httpx.Timeout(120.0, connect=30.0), trust_env=False) as client:
            lines = run_preview(
                argv[0],
                client=client,
                base_url=base_url,
                key=key,
                ocr_enabled=bool(settings.get("information_agent_evidence_ocr_enabled", True)),
            )
    except Exception as exc:
        # Le message d'une erreur peut porter une URL, le chemin du fichier dans le bucket ou son nom : seul le type
        # de l'erreur est écrit, ni trace ni message.
        print(f"Aperçu en échec : {type(exc).__name__}", file=sys.stderr)
        return 1
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary_path:
        with open(summary_path, "a", encoding="utf-8") as summary:
            summary.write("\n".join(lines) + "\n")
    print("\n".join(lines))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

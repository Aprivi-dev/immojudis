"""Aperçu du filtre des pages sur une pièce réelle, sans IA (30/11/2026) : ``information-agent-evidence.yml``, entrée
``filter_preview_asset_id`` du lancement manuel.

La pièce est lue depuis le bucket privé (lectures seules : exclusion de la vente, ligne de la pièce, fichier), ses pages lues comme par le
worker (texte natif, OCR), puis ses signaux et le filtre calculés. Le résumé du job ne reçoit que des numéros de page,
des nombres et des codes (``preview_lines``) : aucun texte, aucun nom, aucun nom de fichier. Aucun appel à l'IA,
aucune écriture en base.

Indicateurs (``indicator_lines``, 30/11/2026) : pour les pages 1 à ``INDICATOR_HEAD_PAGES`` et chaque page qui ouvre
une exclusion (première page d'annexes, pages de procès-verbal ou de bail), le texte brut de la page est relu (PDF
seulement) et le résumé reçoit les codes des marqueurs qui ont rendu vrai un indicateur (``page_indicator_codes``,
``occupancy_context_codes``, ``weak_formula_context_codes``), le rang de leur ligne et si elle est en tête de page :
des codes, des entiers et des booléens seulement.

Signaux de champ (``signal_lines``, 30/11/2026) : pour chaque signal (``FIELD_SIGNALS``, ``standard_clause``), les pages
1 à ``SIGNAL_HEAD_PAGES`` qui le portent (``analysis.pages[].signals``) : des codes et des numéros de page seulement.

Usage : ``python -m src.information_agent_evidence_page_filter_preview <identifiant de la pièce>``.
"""

from __future__ import annotations

import os
import re
import sys
import time
from collections.abc import Mapping

import httpx

from src.config import load_settings
from src.information_agent_evidence import analyze_evidence_bytes, reread_pdf_pages
from src.information_agent_evidence_annexes import (
    PAGE_INDICATOR_KEYS,
    occupancy_context_codes,
    page_indicator_codes,
    page_indicators,
    weak_formula_context_codes,
)
from src.information_agent_evidence_model import text_pages
from src.information_agent_evidence_page_filter import (
    EXCLUSION_REASONS,
    FIELD_SIGNALS,
    STANDARD_CLAUSE,
    filter_model_pages,
    filtered_model_pages,
)
from src.information_agent_evidence_progress import EvidenceAnalysis
from src.information_agent_evidence_rows import attachment_reading_excluded, download_asset, fetch_asset
from src.information_agent_semantic import semantic_windows

_ASSET_ID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$")
# Lecture des pages en un seul passage, toutes pages comprises (le worker en fait plusieurs ; l'aperçu n'a pas de
# ligne où ranger sa progression). Sous les 25 minutes du workflow, installation comprise.
PREVIEW_READ_SECONDS = 15 * 60
# Relecture du texte brut des pages dont les indicateurs sont écrits (texte natif, OCR d'une page lue par OCR).
PREVIEW_REREAD_SECONDS = 3 * 60
# Pages de tête dont les indicateurs sont toujours écrits.
INDICATOR_HEAD_PAGES = 10
# Pages de tête dont les signaux de champ sont écrits.
SIGNAL_HEAD_PAGES = 20
# Ce que le résumé peut contenir : des codes (minuscules, chiffres, soulignés) et des listes de nombres.
_CODE_RE = re.compile(r"^[a-z0-9_]+$")
# Code d'un marqueur : un code, éventuellement précisé après « : » (``lease_body:bailleur``).
_INDICATOR_CODE_RE = re.compile(r"^[a-z0-9_]+(?::[a-z0-9_]+)?$")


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


def _page_list(value: object) -> list[int]:
    pages = value if isinstance(value, list) else []
    return [page for page in pages if isinstance(page, int) and not isinstance(page, bool)]


def indicator_pages(analysis: EvidenceAnalysis) -> list[int]:
    """Pages dont les indicateurs sont écrits : 1 à ``INDICATOR_HEAD_PAGES``, la première page d'annexes et chaque
    page de procès-verbal ou de bail (dont la première, qui ouvre l'exclusion), parmi les pages examinées."""
    reading = analysis.reading or {}
    examined = {page.get("page") for page in analysis.pages}
    wanted = {*range(1, INDICATOR_HEAD_PAGES + 1), *_page_list(reading.get("pv_or_lease_pages"))}
    wanted.update(_page_list([reading.get("first_annex_page")]))
    return sorted(page for page in wanted if page in examined)


def _roles(number: int, reading: Mapping[str, object]) -> list[str]:
    pv_or_lease = _page_list(reading.get("pv_or_lease_pages"))
    roles = ["head_page"] if number <= INDICATOR_HEAD_PAGES else []
    if number == reading.get("first_annex_page"):
        roles.append("first_annex_page")
    if pv_or_lease and number == pv_or_lease[0]:
        roles.append("first_pv_or_lease_page")
    if number in pv_or_lease:
        roles.append("pv_or_lease_page")
    return roles


def _hit(hit: Mapping[str, object]) -> str:
    code = hit.get("code")
    line = hit.get("line")
    head = hit.get("head")
    return (
        f"{code if isinstance(code, str) and _INDICATOR_CODE_RE.match(code) else 'invalid'}"
        f" line={_number(line)} head={'true' if head is True else 'false'}"
    )


def indicator_lines(analysis: EvidenceAnalysis, raw_pages: Mapping[int, str] | None) -> list[str]:
    """Le résumé des indicateurs (testé) : par page, ses rôles, si les indicateurs recalculés sur le texte relu sont
    ceux de la lecture (``consistent``), puis chaque marqueur (code, rang de la ligne, tête de page). ``raw_pages`` :
    texte brut relu par page ; nul quand la pièce n'est pas un PDF."""
    lines = ["## page_filter_indicators"]
    if raw_pages is None:
        return [*lines, "- reread: not_pdf"]
    reading = analysis.reading or {}
    stored = {page.get("page"): page for page in analysis.pages}
    for number in indicator_pages(analysis):
        roles = ",".join(_roles(number, reading)) or "none"
        raw = raw_pages.get(number)
        if raw is None:
            lines.append(f"- page_{number}: roles={roles} reread=missing")
            continue
        page = stored.get(number) or {}
        computed = page_indicators(raw)
        consistent = all(page.get(key) is computed[key] for key in PAGE_INDICATOR_KEYS)
        hits = page_indicator_codes(raw)
        # Contexte de « les lieux sont occupés par » (page précédente comprise) : à la ligne de la formule.
        formula = next((hit for hit in hits if hit["code"] == "occupancy_formula"), {"line": None, "head": False})
        hits += [{**formula, "code": code} for code in occupancy_context_codes(analysis.pages, number)]
        # Contexte d'une formule faible (page précédente retenue) : à la ligne de sa première formule faible.
        weak = next((hit for hit in hits if str(hit["code"]).startswith("weak:")), {"line": None, "head": False})
        hits += [{**weak, "code": code} for code in weak_formula_context_codes(analysis.pages, number)]
        markers = "; ".join(_hit(hit) for hit in hits) or "none"
        lines.append(
            f"- page_{number}: roles={roles} consistent={'true' if consistent else 'false'} markers={markers}"
        )
    return lines


def signal_lines(analysis: EvidenceAnalysis) -> list[str]:
    """Le résumé des signaux de champ (testé) : pour chaque signal, les pages 1 à ``SIGNAL_HEAD_PAGES`` qui le portent ;
    des codes et des numéros de page seulement."""
    head = [page for page in analysis.pages if page.get("page") in range(1, SIGNAL_HEAD_PAGES + 1)]
    lines = ["## page_filter_signals", f"- signal_head_pages: {SIGNAL_HEAD_PAGES}"]
    for name in (*FIELD_SIGNALS, STANDARD_CLAUSE):
        pages = sorted(page["page"] for page in head if name in (page.get("signals") or []))
        lines.append(f"- signal_{name}: {_pages(pages)}")
    return lines


def run_preview(asset_id: str, *, client: httpx.Client, base_url: str, key: str, ocr_enabled: bool) -> list[str]:
    """Lit la pièce (lectures seules), calcule le filtre et rend le résumé."""
    asset = fetch_asset(client, base_url, key, asset_id)
    if attachment_reading_excluded(client, base_url, key, str(asset["sale_id"])):
        return ["## page_filter_preview", "- status: reading_excluded"]
    content = download_asset(client, base_url, key, asset)
    analysis = analyze_evidence_bytes(
        content,
        filename=str(asset.get("original_filename") or "piece-jointe"),
        declared_mime_type=str(asset.get("mime_type") or ""),
        ocr_enabled=ocr_enabled,
        read_deadline=time.monotonic() + PREVIEW_READ_SECONDS,
        final_attempt=True,
    )
    filtered = filter_model_pages(analysis, sample_seed=asset_id)
    raw_pages = None
    if filtered.detected_mime_type == "application/pdf":
        raw_pages = reread_pdf_pages(
            content,
            filtered.pages,
            indicator_pages(filtered),
            ocr_enabled=ocr_enabled,
            read_deadline=time.monotonic() + PREVIEW_REREAD_SECONDS,
            raw_lines=True,
        )
    return [*preview_lines(filtered), *signal_lines(filtered), *indicator_lines(filtered, raw_pages)]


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

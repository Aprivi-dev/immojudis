from __future__ import annotations

import hashlib
import logging
import re
from collections import Counter
from datetime import UTC, datetime
from pathlib import Path
from urllib.parse import unquote, urlsplit

from src.config import load_settings
from src.document_facts_version import DOCUMENT_FACTS_VERSION
from src.extraction_profiles import build_procedure_profile
from src.freshness import document_fingerprint, timestamp_is_fresh
from src.models import AuctionSale
from src.normalize import clean_text
from src.pdf_document_types import (
    DEFAULT_DOCUMENT_GROUPS,
    PDF_ANNOUNCE_GROUP,
    PDF_BAIL_GROUP,
    PDF_CONDITIONS_GROUP,
    PDF_DESCRIPTION_GROUP,
    PDF_DIAGNOSTICS_GROUP,
    canonical_document_type,
    normalize_document_classifier_text,
)
from src.pdf_failure_diagnostics import format_pdf_failure_diagnostics, summarize_pdf_failure
from src.pdf_page_analysis import profile_pdf_for_docling
from src.pdf_partial_tolerance import tolerated_partial_documents
from src.pdf_progress import (
    PDF_PROGRESS_SCHEMA_VERSION,
    complete_or_terminal_urls,
    document_url,
    progress_entry,
)
from src.robots_refusals import HTTP_CHECK_HOURS, ROBOTS_RECHECK_HOURS, refused_documents_by_url
from src.source_withdrawal import (
    WITHDRAWN_DOCUMENT_REASON,
    known_withdrawn_sources,
    recorded_withdrawn_skips,
    withdrawn_source_of_url,
)

LOGGER = logging.getLogger(__name__)

# These hosts are useful when a person is sharing an auction listing, but they
# never contain an official sale attachment. Keeping them out of the PDF
# candidate set prevents a social preview or redirect page from becoming a
# document retry.
SOCIAL_DOCUMENT_HOSTS = frozenset(
    {
        "facebook.com",
        "fb.com",
        "instagram.com",
        "linkedin.com",
        "pinterest.com",
        "snapchat.com",
        "tiktok.com",
        "twitter.com",
        "x.com",
        "youtube.com",
        "youtu.be",
    }
)

DOCUMENT_SUFFIXES = frozenset({".pdf", ".doc", ".docx"})
NON_DOCUMENT_SUFFIXES = frozenset(
    {
        ".avif",
        ".bmp",
        ".css",
        ".gif",
        ".ico",
        ".jpeg",
        ".jpg",
        ".js",
        ".m4a",
        ".mp3",
        ".mp4",
        ".mpeg",
        ".png",
        ".svg",
        ".webm",
        ".webp",
        ".woff",
        ".woff2",
        ".zip",
    }
)
NON_DOCUMENT_PATH_MARKERS = (
    "/avatars/",
    "/favicon",
    "/gallery/",
    "/media/icons/",
    "/pix/",
    "/squelettes/",
    "/themes/",
)
NON_DOCUMENT_LABEL_RE = re.compile(
    r"\b(?:avatar|facebook|favicon|galerie|gallery|image|instagram|linkedin|logo|photo|"
    r"pinterest|snapchat|tiktok|twitter|youtube)\b",
    re.I,
)


def select_documents_for_extraction(
    documents: list[dict[str, str]],
    *,
    sale: AuctionSale | None = None,
    revalidate_urls: set[str] | None = None,
) -> list[dict[str, str]]:
    documents = [
        document
        for document in documents
        if _document_candidate_rejection_reason(document) is None
    ]
    settings = load_settings()
    configured_max_documents = max(1, int(settings["pdf_max_documents_per_sale"]))
    required_groups = _required_document_groups_for_sale(sale)
    # Required evidence families may use the small policy expansion retained
    # by the existing selector tests, but a production pass is hard-bounded
    # at the configured six-document budget. Progress filtering happens before
    # this ordering so a later pass advances to the next URLs.
    max_documents = min(
        6,
        max(configured_max_documents, _available_document_group_count(documents, required_groups)),
    )
    if sale is not None:
        analysis = sale.raw_payload.get("document_analysis")
        completed_urls = complete_or_terminal_urls(analysis, sale.documents)
        completed_urls -= revalidate_urls or set()
        # Une pièce écartée pour sa source retirée n'est pas réglée : le filtre ci-dessus rejuge le retrait à
        # chaque passe, et la pièce est lue à la première passe qui suit la levée du retrait.
        completed_urls -= set(recorded_withdrawn_skips(analysis))
        if completed_urls:
            documents = [document for document in documents if document_url(document) not in completed_urls]
    priority = {
        "pv_huissier": 0,
        "pv_notaire": 1,
        "proces_verbal": 2,
        "diagnostics_techniques": 3,
        "cahier_conditions_vente": 4,
        "conditions_vente": 5,
        "annonce_vente": 6,
        "bail": 7,
        "titre_propriete": 8,
        "copropriete": 8,
        "pdf": 8,
        "other": 9,
    }
    groups = _document_group_order(required_groups)
    sorted_documents = sorted(
        documents,
        key=lambda item: (
            priority.get(
                canonical_document_type(
                    item.get("document_type") or item.get("type"),
                    label=item.get("label"),
                    url=item.get("url"),
                ),
                9,
            ),
            str(item.get("label") or ""),
            str(item.get("url") or ""),
        ),
    )
    selected: list[dict[str, str]] = []
    selected_urls: set[str] = set()
    for group in groups:
        candidate = next(
            (
                item
                for item in sorted_documents
                if canonical_document_type(
                    item.get("document_type") or item.get("type"),
                    label=item.get("label"),
                    url=item.get("url"),
                )
                in group
                and _document_identity(item) not in selected_urls
            ),
            None,
        )
        if candidate is not None:
            selected.append(candidate)
            selected_urls.add(_document_identity(candidate))
            if len(selected) >= max_documents:
                return selected
    for item in sorted_documents:
        identity = _document_identity(item)
        if identity in selected_urls:
            continue
        selected.append(item)
        selected_urls.add(identity)
        if len(selected) >= max_documents:
            break
    return selected


def _document_candidate_rejection_reason(document: dict[str, str]) -> str | None:
    rejection = _document_candidate_rejection(document)
    return rejection["reason"] if rejection is not None else None


def _document_candidate_rejection(document: dict[str, str]) -> dict[str, str] | None:
    """Return the reason (and, for a withdrawn source, its name) for excluding a candidate before any request.

    This is intentionally a conservative, URL-only prefilter. A signed or
    extensionless download endpoint is retained for the network/content
    checks in ``pdf_enrichment``; only evidence that the candidate is a media
    asset, social page, or unsupported file is rejected here. The one reason
    that is not deterministic is a host owned by a source withdrawn from the
    catalogue (``source_withdrawal``): it is judged again at each pass.
    """

    raw_url = clean_text(document.get("url"))
    label = clean_text(document.get("label")) or ""
    if not raw_url:
        # Keep legacy in-memory candidates without a URL in the selector. The
        # download layer already ignores them, and this avoids changing the
        # ordering contract for callers that add the URL later.
        return None
    try:
        parsed = urlsplit(raw_url)
        hostname = parsed.hostname
    except ValueError:
        return {"reason": "invalid_url"}
    if parsed.scheme not in {"http", "https"} or not hostname:
        return {"reason": "invalid_url"}
    # Source lue une seule fois : le motif et la source enregistrée ne peuvent pas diverger si le retrait change.
    if (source := withdrawn_source_of_url(document.get("url"), str(load_settings().get("supabase_db_url") or ""))):
        # Pièce hébergée par une source retirée (vente fusionnée) : aucune requête vers elle, la pièce est
        # écartée comme un lien non documentaire, même lue avant le retrait (son texte et ses faits ne servent plus
        # tant que dure le retrait). La source nommée permet au vidage (document_backlog.CANDIDATES_SQL) et à
        # ``freshness.documents_are_current`` de voir la levée du retrait.
        return {"reason": WITHDRAWN_DOCUMENT_REASON, "source": source}

    hostname = hostname.rstrip(".").lower()
    if any(hostname == host or hostname.endswith(f".{host}") for host in SOCIAL_DOCUMENT_HOSTS):
        return {"reason": "social_url"}

    path = unquote(parsed.path or "").lower()
    suffix = Path(path).suffix
    # Official attachments frequently use signed or PHP download URLs. Keep
    # recognized document suffixes even when their path includes an asset-like
    # directory name.
    if suffix in DOCUMENT_SUFFIXES:
        return None
    if suffix in NON_DOCUMENT_SUFFIXES:
        return {"reason": "non_document_asset"}
    if any(marker in path for marker in NON_DOCUMENT_PATH_MARKERS):
        return {"reason": "non_document_asset"}
    if NON_DOCUMENT_LABEL_RE.search(label):
        return {"reason": "non_document_label"}
    return None


def _document_candidate_rejections(
    documents: list[dict[str, str]],
    withdrawn_documents: list[dict[str, str]] | None = None,
) -> list[dict[str, str]]:
    """Pièces écartées : par leur URL, puis celles dont une redirection menait à une source retirée
    (``withdrawn_documents`` de ``PdfEnrichmentStats``, déjà sous la forme ``{"url", "reason", "source"}``)."""
    rejections: list[dict[str, str]] = []
    seen: set[str] = set()
    for document in documents:
        rejection = _document_candidate_rejection(document)
        if rejection is None:
            continue
        url = clean_text(document.get("url")) or ""
        identity = url or str(document.get("label") or "")
        if identity in seen:
            continue
        seen.add(identity)
        rejections.append({"url": url, **rejection})
    listed = {document_url(document) for document in documents}
    for item in withdrawn_documents or []:
        url = document_url(item)
        if url and url in listed and url not in seen:
            seen.add(url)
            rejections.append({"url": url, "reason": WITHDRAWN_DOCUMENT_REASON, "source": str(item.get("source") or "")})
    return rejections


def withdrawn_document_urls(
    documents: list[dict[str, str]],
    withdrawn_documents: list[dict[str, str]] | None = None,
) -> set[str]:
    """URL (nettoyées) des pièces écartées parce que leur source est retirée."""
    return {
        item["url"]
        for item in _document_candidate_rejections(documents, withdrawn_documents)
        if item["reason"] == WITHDRAWN_DOCUMENT_REASON and item["url"]
    }


def withdrawals_are_recorded(analysis: object, documents: list[dict[str, str]]) -> bool:
    """Le manifeste ``analysis`` a écarté toute pièce que la sélection écarte aujourd'hui pour retrait, et ne garde
    écartée pour retrait aucune pièce dont la source a été réintégrée.

    Faux dès qu'un retrait est posé ou levé après la dernière passe : la vente n'est plus à jour et la passe suivante
    écarte la pièce (son texte et ses faits ne servent plus) ou la relit, sans attendre la revalidation de 24 h.
    Chaque pièce est jugée par ``_document_candidate_rejection``, la règle de la sélection, et une pièce déjà écartée
    pour un autre motif est réglée : ``ftp://`` ou ``//`` sur l'hôte retiré, écartés ``invalid_url``, ne rendaient
    plus jamais la vente à jour. État du retrait inconnu (``known_withdrawn_sources``) : rien n'a changé (aucune pièce
    n'est alors jugée écartée pour retrait, et un écart enregistré n'est pas tenu pour levé).
    """
    recorded = recorded_withdrawn_skips(analysis)
    if recorded:
        withdrawn = known_withdrawn_sources(str(load_settings().get("supabase_db_url") or ""))
        if withdrawn is None:
            return True
        if any(source not in withdrawn for source in set(recorded.values())):
            return False
    reasons = analysis.get("skipped_document_reasons") if isinstance(analysis, dict) else None
    settled = {
        url
        for item in (reasons if isinstance(reasons, list) else [])
        if isinstance(item, dict) and (url := clean_text(item.get("url")))
    }
    return all(
        clean_text(document.get("url")) in settled
        for document in documents
        if (rejection := _document_candidate_rejection(document)) is not None
        and rejection["reason"] == WITHDRAWN_DOCUMENT_REASON
    )


def _required_document_groups_for_sale(sale: AuctionSale | None) -> tuple[frozenset[str], ...]:
    if sale is None:
        return ()
    groups: list[frozenset[str]] = []
    has_surface = any(
        value is not None
        for value in (
            sale.surface_m2,
            sale.habitable_surface_m2,
            sale.carrez_surface_m2,
            sale.land_surface_m2,
            sale.app_surface_m2,
        )
    )
    if not has_surface:
        groups.extend((PDF_DESCRIPTION_GROUP, PDF_DIAGNOSTICS_GROUP, PDF_CONDITIONS_GROUP))
    if sale.property_type in {"house", "apartment", "building"} and sale.rooms_count is None:
        groups.extend((PDF_DESCRIPTION_GROUP, PDF_CONDITIONS_GROUP, PDF_ANNOUNCE_GROUP))
    if not sale.occupancy_status or sale.occupancy_status == "unknown":
        groups.extend((PDF_DESCRIPTION_GROUP, PDF_CONDITIONS_GROUP, PDF_BAIL_GROUP))
    if _needs_energy_diagnostics(sale):
        groups.append(PDF_DIAGNOSTICS_GROUP)
    if sale.raw_payload.get("document_facts_version") != DOCUMENT_FACTS_VERSION:
        groups.append(PDF_CONDITIONS_GROUP)
    return _unique_document_groups(groups)


def _needs_energy_diagnostics(sale: AuctionSale) -> bool:
    if sale.property_type in {"land", "parking"}:
        return False
    if sale.raw_payload.get("source_energy_diagnostics") or sale.raw_payload.get("pdf_energy_diagnostics"):
        return False
    risk_notes = normalize_document_classifier_text(sale.risk_notes)
    if "dpe non soumis" in risk_notes:
        return False
    return sale.property_type in {"house", "apartment", "building", "commercial", "mixed"}


def _core_document_profile_for_sale(sale: AuctionSale) -> tuple[str, dict[str, set[str]]]:
    """Keep dossier families consistent with the verified sale procedure.

    This describes available documentary families, not legal sufficiency or
    factual completeness. Land/parking still have their risk and cadastral
    criteria in the listing checklist; they do not require a housing DPE.
    """
    view = dict(sale.raw_payload) if isinstance(sale.raw_payload, dict) else {}
    for field in ("sale_procedure", "sale_venue_type", "sale_legal_framework", "sale_verification_status"):
        value = getattr(sale, field)
        if value and value not in ("unknown", "pending"):
            view[field] = value
    view.setdefault("title", sale.title)
    view.setdefault("raw_text", sale.raw_text)
    family = str(build_procedure_profile(view)["family"])
    groups = {"conditions_vente": {"cahier_conditions_vente", "conditions_vente"}}
    if family not in {"state", "notarial"}:
        groups["pv_descriptif"] = {"pv_huissier", "pv_notaire", "proces_verbal"}
    if sale.property_type not in {"land", "parking"}:
        groups["diagnostics"] = {"diagnostics_techniques"}
    return family, groups


def _document_group_order(required_groups: tuple[frozenset[str], ...]) -> tuple[frozenset[str], ...]:
    return _unique_document_groups((*required_groups, *DEFAULT_DOCUMENT_GROUPS))


def _available_document_group_count(
    documents: list[dict[str, str]],
    groups: tuple[frozenset[str], ...],
) -> int:
    available_types = {
        canonical_document_type(
            document.get("document_type") or document.get("type"),
            label=document.get("label"),
            url=document.get("url"),
        )
        for document in documents
    }
    return sum(1 for group in groups if available_types & group)


def _unique_document_groups(groups: tuple[frozenset[str], ...] | list[frozenset[str]]) -> tuple[frozenset[str], ...]:
    unique: list[frozenset[str]] = []
    seen: set[frozenset[str]] = set()
    for group in groups:
        if group in seen:
            continue
        seen.add(group)
        unique.append(group)
    return tuple(unique)


def _document_identity(document: dict[str, str]) -> str:
    return str(document.get("url") or document.get("file_path") or document.get("label") or id(document))


def store_document_analysis_status(
    sale: AuctionSale,
    documents: list[dict[str, str]],
    pdf_texts: list[dict[str, object]],
    *,
    merged_pdf_texts: list[dict[str, object]] | None = None,
    blocked_document_urls: list[str] | None = None,
    permanent_document_failures: list[dict[str, str]] | None = None,
    failed_document_diagnostics: list[dict[str, object]] | None = None,
    withdrawn_documents: list[dict[str, str]] | None = None,
    robots_refused_urls: set[str] | None = None,
    unrestored_readings: dict[str, dict[str, object]] | None = None,
) -> None:
    raw_payload = sale.raw_payload if isinstance(sale.raw_payload, dict) else {}
    if not isinstance(sale.raw_payload, dict):
        sale.raw_payload = raw_payload
    sale_documents = sale.documents
    malformed_input = (
        not isinstance(sale_documents, list)
        or any(not isinstance(document, dict) or not clean_text(document.get("url")) for document in sale_documents)
        or not isinstance(documents, list)
        or any(not isinstance(document, dict) for document in documents)
        or not isinstance(pdf_texts, list)
        or any(not isinstance(payload, dict) for payload in pdf_texts)
        or (blocked_document_urls is not None and not isinstance(blocked_document_urls, list))
        or (permanent_document_failures is not None and not isinstance(permanent_document_failures, list))
        or (failed_document_diagnostics is not None and not isinstance(failed_document_diagnostics, list))
    )
    if malformed_input:
        checked_at = datetime.now(UTC).isoformat()
        try:
            input_fingerprint = document_fingerprint(sale_documents if isinstance(sale_documents, list) else [])
        except (TypeError, ValueError):
            input_fingerprint = ""
        raw_payload["document_analysis"] = {
            "last_successful_check_at": raw_payload.get("document_analysis", {}).get("last_successful_check_at")
            if isinstance(raw_payload.get("document_analysis"), dict)
            else None,
            "checked_at": checked_at,
            "input_fingerprint": input_fingerprint,
            "failed_documents": 1,
            "failed_document_urls": [],
            "blocked_documents": 0,
            "blocked_document_urls": [],
            "permanent_document_failures": [],
            "skipped_documents": 0,
            "skipped_document_urls": [],
            "coverage_status": "documents_not_extracted",
            "warning": "Le manifeste ou le cache PDF est malformé ; aucune preuve documentaire n'est certifiée.",
            "documents_listed": len(sale_documents) if isinstance(sale_documents, list) else 0,
            "documents_downloaded": len(documents) if isinstance(documents, list) else 0,
            "documents_extracted": 0,
            "profiles": [],
            "failed_document_diagnostics": [],
            "http_checked_at_by_url": {},
            "cache_proof": {
                "version": 1,
                "verified_at": checked_at,
                "input_fingerprint": input_fingerprint,
                "documents": [],
            },
        }
        return

    if not isinstance(raw_payload.get("document_analysis"), dict):
        raw_payload["document_analysis"] = {}
    candidate_rejections = _document_candidate_rejections(sale_documents, withdrawn_documents)
    skipped_urls = {item["url"] for item in candidate_rejections if item.get("url")}
    withdrawn_urls = {
        item["url"] for item in candidate_rejections if item["reason"] == WITHDRAWN_DOCUMENT_REASON and item["url"]
    }
    # Une pièce écartée pour retrait de sa source n'a ni texte, ni preuve, ni progression dans le manifeste, même lue
    # avant le retrait : son texte ne sert plus, et aucune entrée restante ne la fait passer pour lue ou à revalider
    # (``freshness.documents_are_current`` refusait une preuve d'URL écartée). Les autres motifs d'écart gardent leur
    # comportement d'avant le retrait.
    pdf_texts = [payload for payload in pdf_texts if document_url(payload) not in withdrawn_urls]
    evidence_texts = [
        payload
        for payload in (merged_pdf_texts if merged_pdf_texts is not None else pdf_texts)
        if document_url(payload) not in withdrawn_urls
    ]
    profile_documents = sale_documents if sale_documents else documents
    current_manifest_fingerprint = document_fingerprint(sale_documents)
    typed_documents = [_document_profile(document) for document in profile_documents]
    evidence_by_url = {
        document_url(payload): payload
        for payload in evidence_texts
        if isinstance(payload, dict) and document_url(payload)
    }
    extracted_profiles = [_extracted_document_profile(payload) for payload in evidence_texts]
    extracted_profile_by_url = {
        document_url(profile): profile
        for profile in extracted_profiles
        if document_url(profile)
    }
    profiles = []
    for document in profile_documents:
        url = document_url(document)
        profile = extracted_profile_by_url.get(url)
        profiles.append(profile if profile is not None else _document_profile(document))
    profile_urls = {document_url(profile) for profile in profiles if document_url(profile)}
    for profile in extracted_profiles:
        if document_url(profile) and document_url(profile) not in profile_urls:
            profiles.append(profile)
    modern_progress = [
        entry
        for payload in evidence_texts
        if (entry := progress_entry(payload)) is not None
    ]
    text_profiles = [profile for profile in extracted_profiles if profile["extraction_status"] == "extracted"]
    visual_blank_documents = sum(bool(profile["visual_blank_pages"]) for profile in text_profiles)
    type_counts = Counter(profile["document_type"] for profile in typed_documents)
    extracted_type_counts = Counter(profile["document_type"] for profile in text_profiles)

    procedure_family, required_groups = _core_document_profile_for_sale(sale)
    extracted_types = set(extracted_type_counts)
    available_types = set(type_counts)
    missing_core_documents = [
        group for group, aliases in required_groups.items() if not (aliases & extracted_types)
    ]

    selected_documents = select_documents_for_extraction(sale_documents, sale=sale)
    selected_urls = {
        str(document.get("url"))
        for document in selected_documents
        if document.get("url")
    }
    processed_urls = {
        document_url(document)
        for document in documents
        if document_url(document)
    }
    selected_urls.update(processed_urls)
    selected_urls.update(
        str(url)
        for url in (blocked_document_urls or [])
        if str(url)
    )
    selected_urls.update(
        str(item.get("url"))
        for item in (permanent_document_failures or [])
        if isinstance(item, dict) and item.get("url")
    )
    diagnostics_by_url: dict[str, dict[str, object]] = {}
    for payload in pdf_texts:
        profile = _extracted_document_profile(payload)
        url = str(profile.get("url") or "")
        diagnostic = summarize_pdf_failure(payload)
        if url and diagnostic["status"] in {"incomplete", "failed"}:
            diagnostics_by_url[url] = diagnostic
            LOGGER.warning(
                "PDF document extraction incomplete (%s): %s",
                profile.get("document_type") or "unknown",
                format_pdf_failure_diagnostics(diagnostic),
            )
    for marker in failed_document_diagnostics or []:
        if not isinstance(marker, dict):
            continue
        url = str(marker.get("url") or "")
        if not url or url not in selected_urls:
            continue
        diagnostic = summarize_pdf_failure(marker)
        if diagnostic["status"] in {"incomplete", "failed"}:
            diagnostics_by_url.setdefault(url, diagnostic)
    previous_candidate = raw_payload.get("document_analysis") or {}
    previous_analysis = (
        previous_candidate
        if isinstance(previous_candidate, dict)
        and previous_candidate.get("input_fingerprint") == current_manifest_fingerprint
        else {}
    )
    current_attempt_urls = set(processed_urls)
    current_attempt_urls.update(evidence_by_url)
    current_attempt_urls.update(
        str(url)
        for url in (blocked_document_urls or [])
        if str(url)
    )
    current_attempt_urls.update(
        str(item.get("url"))
        for item in (permanent_document_failures or [])
        if isinstance(item, dict) and item.get("url")
    )
    # Refus de robots.txt encore valables : ceux de la passe, et ceux d'avant tant qu'aucune requête n'a rien établi
    # d'autre sur la pièce. Une pièce déjà lue y garde son texte (``evidence_by_url``) : elle n'est ni en échec, ni
    # bloquée, ni terminale, sauf si sa lecture était partielle (plus rien ne la complétera d'ici la levée du refus).
    refused_now = robots_refused_urls or set()
    previous_refusals = refused_documents_by_url(previous_analysis)
    settled_otherwise = processed_urls | {
        document_url(item) for item in (permanent_document_failures or []) if isinstance(item, dict)
    }
    refused_urls = {
        url
        for document in profile_documents
        if (url := document_url(document)) not in withdrawn_urls
        and (url in refused_now or (url in previous_refusals and url not in settled_otherwise))
    }
    kept_partial_urls = sorted(
        url for url in refused_urls if (entry := evidence_by_url.get(url)) and entry.get("complete") is not True
    )
    previous_blocked = previous_analysis.get("blocked_document_urls", []) if isinstance(previous_analysis, dict) else []
    blocked_urls = list(dict.fromkeys(
        str(url)
        for url in [
            *(previous_blocked if isinstance(previous_blocked, list) else []),
            *(blocked_document_urls or []),
        ]
        if str(url) not in current_attempt_urls or str(url) in {str(item) for item in (blocked_document_urls or [])}
        if str(url) in {document_url(document) for document in profile_documents}
        if str(url) not in withdrawn_urls
    ))
    blocked_url_set = set(blocked_urls)
    previous_permanent = previous_analysis.get("permanent_document_failures", []) if isinstance(previous_analysis, dict) else []
    permanent_failures = [
        {
            "url": str(item.get("url")),
            "reason": str(item.get("reason") or "permanent_document_failure"),
        }
        for item in [
            *(previous_permanent if isinstance(previous_permanent, list) else []),
            *(permanent_document_failures or []),
        ]
        if isinstance(item, dict)
        and item.get("url")
        and (
            str(item.get("url")) not in current_attempt_urls
            or any(
                isinstance(current, dict) and str(current.get("url")) == str(item.get("url"))
                for current in (permanent_document_failures or [])
            )
        )
        and str(item.get("url")) in selected_urls
        and str(item.get("url")) not in withdrawn_urls
    ]
    permanent_failures = list({item["url"]: item for item in permanent_failures}.values())
    permanent_url_set = {item["url"] for item in permanent_failures}
    empty_document_urls = list(dict.fromkeys(
        str(profile.get("url"))
        for payload, profile in zip(evidence_texts, extracted_profiles, strict=False)
        if isinstance(payload, dict)
        and profile.get("url")
        and str(profile.get("url")) in {document_url(document) for document in profile_documents}
        and profile.get("extraction_status") == "empty"
        and payload.get("complete") is True
        and not payload.get("failed_pages")
    ))
    # Read except for a few pages that a retry did not recover: settled like an
    # empty document, never promoted to a complete extraction.
    tolerated_partials = [
        item
        for item in tolerated_partial_documents(
            [payload for payload in evidence_texts if isinstance(payload, dict)], previous_analysis
        )
        if item["url"] in {document_url(document) for document in profile_documents}
        and item["url"] not in blocked_url_set
        and item["url"] not in permanent_url_set
    ]
    tolerated_partial_urls = [item["url"] for item in tolerated_partials]
    previous_terminal = previous_analysis.get("terminal_document_urls", []) if isinstance(previous_analysis, dict) else []
    terminal_document_urls = list(dict.fromkeys(
        [
            *(
                str(url)
                for url in previous_terminal
                if str(url) in {document_url(document) for document in profile_documents}
                and str(url) not in current_attempt_urls
                and str(url) not in withdrawn_urls
            ),
            *empty_document_urls,
            *(item["url"] for item in permanent_failures),
            *tolerated_partial_urls,
            *kept_partial_urls,
        ]
    ))

    if blocked_urls:
        coverage_status = "partial"
        warning = (
            "Certaines pièces sont bloquées par la politique robots.txt et restent indisponibles pour l'analyse."
        )
    elif permanent_failures:
        coverage_status = "partial"
        warning = (
            "Certaines URL de pièces sont durablement indisponibles ou ne renvoient pas un document exploitable."
        )
    elif not documents and not sale_documents:
        coverage_status = "source_only"
        warning = "Aucun PDF officiel exploitable n'a été trouvé : l'analyse reste un pré-tri."
    elif empty_document_urls and not text_profiles:
        coverage_status = "partial"
        warning = (
            "Certaines pièces PDF sont vides après une extraction complète ; elles restent indisponibles "
            "pour l'analyse et ne seront pas certifiées comme des faits documentaires."
        )
    elif not text_profiles and not tolerated_partials:
        coverage_status = "documents_not_extracted"
        warning = "Des documents sont listés, mais aucun texte PDF n'a encore été extrait."
        rejection_reasons = {item["reason"] for item in candidate_rejections}
        if rejection_reasons - {WITHDRAWN_DOCUMENT_REASON}:
            warning += " Certaines URL sociales ou de médias ont été écartées automatiquement."
        if WITHDRAWN_DOCUMENT_REASON in rejection_reasons:
            warning += (
                " Les pièces hébergées par une source retirée du catalogue n'ont pas été téléchargées ; "
                "elles le seront si cette source est rétablie."
            )
    elif missing_core_documents:
        coverage_status = "partial"
        warning = "Certaines pièces clés manquent ou n'ont pas été extraites."
    else:
        coverage_status = "rich"
        warning = "Les principales familles de documents sont disponibles pour l'analyse."
    if empty_document_urls and text_profiles:
        if coverage_status == "rich":
            coverage_status = "partial"
        warning += (
            " Certaines pièces PDF sont vides après une extraction complète ; "
            "elles restent indisponibles pour l'analyse."
        )
    if visual_blank_documents:
        if coverage_status == "rich":
            coverage_status = "partial"
        warning += (
            " Certaines pages presque vides ont été écartées après échec OCR ; "
            "leurs originaux restent disponibles pour vérification."
        )
    if tolerated_partials:
        if coverage_status == "rich":
            coverage_status = "partial"
        warning += (
            " Quelques pages de certaines pièces sont restées illisibles après une nouvelle tentative ; "
            "le reste de ces pièces est lu et leurs originaux restent disponibles pour vérification."
        )

    current_profiles = [_extracted_document_profile(payload) for payload in pdf_texts]
    current_extracted_urls = {
        str(profile.get("url") or "")
        for profile in current_profiles
        if profile.get("extraction_status") == "extracted"
    }
    current_failed_urls = {
        str(profile.get("url") or "")
        for profile in current_profiles
        if profile.get("extraction_status") in {"incomplete", "failed"}
    }
    diagnostics_urls = {
        str(marker.get("url"))
        for marker in (failed_document_diagnostics or [])
        if isinstance(marker, dict) and marker.get("url")
    }
    failed_document_urls = list(dict.fromkeys(
        str(document.get("url")) for document in selected_documents
        if document.get("url")
        and str(document["url"]) not in current_extracted_urls
        and str(document["url"]) not in blocked_url_set
        and str(document["url"]) not in permanent_url_set
        and str(document["url"]) not in set(empty_document_urls)
        and str(document["url"]) not in set(tolerated_partial_urls)
        and document_url(document) not in withdrawn_urls
        and document_url(document) not in kept_partial_urls
        and (
            str(document["url"]) in current_failed_urls
            or str(document["url"]) in diagnostics_urls
            or str(document["url"]) in processed_urls and str(document["url"]) not in evidence_by_url
            or not documents and not pdf_texts
        )
    ))
    failed_documents = len(failed_document_urls)
    safe_failure_diagnostics = [
        {"url": url, **diagnostics_by_url[url]}
        for url in failed_document_urls
        if url in diagnostics_by_url
    ]
    checked_at = datetime.now(UTC).isoformat()
    previous_proof = previous_analysis.get("cache_proof")
    previous_proof_documents = previous_proof.get("documents", []) if isinstance(previous_proof, dict) else []
    previous_proof_by_url = {
        document_url(item): item
        for item in (previous_proof_documents if isinstance(previous_proof_documents, list) else [])
        if isinstance(item, dict) and document_url(item)
    }
    checked_at_by_url = {
        document_url(document): clean_text(document.get("http_checked_at"))
        for document in documents
        if document_url(document) and clean_text(document.get("http_checked_at"))
    }
    cache_proof_documents = []
    for payload, profile in zip(evidence_texts, extracted_profiles, strict=False):
        if not isinstance(payload, dict):
            continue
        url = document_url(profile)
        text = clean_text(payload.get("text")) or ""
        http_checked_at = checked_at_by_url.get(url) or clean_text(payload.get("http_checked_at"))
        if not http_checked_at and url in processed_urls:
            # Direct callers of this storage function provide already fetched
            # documents without the HTTP sidecar. The production downloader
            # always sets the explicit marker; this fallback preserves the
            # function's existing in-memory contract for those callers.
            http_checked_at = checked_at
        if not http_checked_at:
            previous_proof = previous_proof_by_url.get(url)
            http_checked_at = clean_text(previous_proof.get("http_checked_at")) if isinstance(previous_proof, dict) else ""
        proof_item = {
            "url": profile.get("url"),
            "sha256": str(payload.get("sha256") or ""),
            "text_sha256": hashlib.sha256(text.encode("utf-8")).hexdigest() if text else "",
            "text_chars": len(text),
            "text_present": bool(text),
            "extraction_status": profile.get("extraction_status"),
            "complete": payload.get("complete") is True,
            "failed_pages": payload.get("failed_pages") or [],
        }
        if http_checked_at:
            proof_item["http_checked_at"] = http_checked_at
        cache_proof_documents.append(proof_item)
    document_urls = {
        document_url(document)
        for document in sale_documents
        if document_url(document)
    }
    previous_http_checked_at = previous_analysis.get("http_checked_at_by_url", {})
    http_checked_at_by_url: dict[str, str] = {}
    if isinstance(previous_http_checked_at, dict):
        http_checked_at_by_url.update({
            document_url(url): clean_text(value)
            for url, value in previous_http_checked_at.items()
            if document_url(url) and clean_text(value)
        })
    http_checked_at_by_url.update({
        document_url(document): clean_text(document.get("http_checked_at"))
        for document in documents
        if document_url(document) and clean_text(document.get("http_checked_at"))
    })
    for item in cache_proof_documents:
        url = document_url(item)
        checked = clean_text(item.get("http_checked_at"))
        if url and checked:
            http_checked_at_by_url[url] = checked
    # These outcomes are HTTP/policy observations even when no bytes or text
    # were produced. Keep their real check time so the next pass can apply the
    # same 24-hour TTL per URL instead of refreshing a global timestamp.
    for url in blocked_document_urls or []:
        if clean_text(url):
            http_checked_at_by_url[clean_text(url)] = checked_at
    for item in permanent_document_failures or []:
        if isinstance(item, dict) and clean_text(item.get("url")):
            http_checked_at_by_url[clean_text(item.get("url"))] = clean_text(item.get("http_checked_at")) or checked_at
    http_checked_at_by_url = {
        url: value
        for url, value in http_checked_at_by_url.items()
        if url in document_urls - withdrawn_urls
    }
    modern_progress_by_url = {
        str(entry.get("url")): entry
        for entry in modern_progress
        if entry.get("url")
    }
    complete_progress_urls = {
        url
        for url, entry in modern_progress_by_url.items()
        if entry.get("complete") is True and entry.get("extraction_status") in {"extracted", "empty"}
    }
    excluded_urls = set(blocked_urls) | set(terminal_document_urls)
    pending_urls = document_urls - complete_progress_urls - excluded_urls - skipped_urls
    proof_http_checked_at = {
        document_url(item): item.get("http_checked_at")
        for item in cache_proof_documents
        if isinstance(item, dict) and document_url(item)
    }
    http_revalidation_pending_urls = {
        url
        for url in (complete_progress_urls | excluded_urls) - skipped_urls
        if not timestamp_is_fresh(
            proof_http_checked_at.get(url) or http_checked_at_by_url.get(url),
            hours=ROBOTS_RECHECK_HOURS if url in refused_urls else HTTP_CHECK_HOURS,
            now=datetime.now(UTC),
        )
    }
    previous_http_pending = previous_analysis.get("http_revalidation_pending_urls", [])
    if isinstance(previous_http_pending, list):
        http_revalidation_pending_urls.update(
            url for url in previous_http_pending
            if url in document_urls - skipped_urls and url not in {
                *processed_urls,
                *refused_now,
                *(str(url) for url in (blocked_document_urls or []) if str(url)),
                *(str(item.get("url")) for item in (permanent_document_failures or []) if isinstance(item, dict) and item.get("url")),
            }
        )
    manifest_complete = not pending_urls and not failed_documents and not http_revalidation_pending_urls
    if pending_urls:
        if coverage_status == "rich":
            coverage_status = "partial"
        warning += " Certaines pièces restent à traiter dans un prochain passage PDF."
    last_successful_check_at = (
        checked_at if manifest_complete else previous_analysis.get("last_successful_check_at")
    )
    sale.raw_payload["document_analysis"] = {
        "last_successful_check_at": last_successful_check_at,
        "checked_at": checked_at,
        "input_fingerprint": current_manifest_fingerprint,
        "failed_documents": failed_documents,
        "failed_document_urls": failed_document_urls,
        "failed_document_diagnostics": safe_failure_diagnostics,
        "empty_document_urls": empty_document_urls,
        "tolerated_partial_documents": tolerated_partials,
        "terminal_document_urls": terminal_document_urls,
        "blocked_documents": len(blocked_urls),
        "blocked_document_urls": blocked_urls,
        "blocked_document_reasons": [
            {
                "url": url,
                "reason": "robots.txt disallows fetching this Licitor document",
            }
            for url in blocked_urls
        ],
        "permanent_document_failures": permanent_failures,
        "robots_refused_documents": [
            {
                "url": url,
                "refused_since": previous_refusals.get(url, {}).get("refused_since") or checked_at,
                "text_kept": url in evidence_by_url,
            }
            for url in sorted(refused_urls)
        ],
        "unrestored_readings": [
            {**proof, "url": url} for url, proof in sorted((unrestored_readings or {}).items()) if url in pending_urls
        ],
        "skipped_documents": len(candidate_rejections),
        "skipped_document_urls": [item["url"] for item in candidate_rejections if item["url"]],
        "skipped_document_reasons": candidate_rejections,
        "coverage_status": coverage_status,
        "warning": warning,
        "documents_listed": len(sale_documents or []),
        "documents_downloaded": len(documents),
        "documents_extracted": len(text_profiles),
        "progress_schema_version": PDF_PROGRESS_SCHEMA_VERSION,
        "manifest_complete": manifest_complete,
        "pending_document_urls": sorted(pending_urls),
        "http_revalidation_pending_urls": sorted(http_revalidation_pending_urls),
        "http_checked_at_by_url": http_checked_at_by_url,
        "document_progress": modern_progress,
        "visual_blank_documents": visual_blank_documents,
        "document_types": dict(type_counts),
        "extracted_document_types": dict(extracted_type_counts),
        "missing_core_documents": missing_core_documents,
        "procedure_family": procedure_family,
        "required_core_document_groups": sorted(required_groups),
        # This is deliberately derived from the current PDF payloads, never
        # copied from an older ``profiles`` manifest.  The text itself stays
        # in the local cache; the persisted marker records enough provenance
        # for freshness gates to prove that text and bytes were both present.
        "cache_proof": {
            "version": 1,
            "verified_at": checked_at,
            "input_fingerprint": current_manifest_fingerprint,
            "documents": cache_proof_documents,
        },
        "official_documents_found": bool(
            {
                "pv_huissier",
                "pv_notaire",
                "proces_verbal",
                "cahier_conditions_vente",
                "conditions_vente",
                "diagnostics_techniques",
            }
            & (available_types | extracted_types)
        ),
        "profiles": profiles or typed_documents,
    }


def _document_profile(document: dict[str, str]) -> dict[str, object]:
    label = str(document.get("label") or "")
    url = str(document.get("url") or "")
    document_type = canonical_document_type(
        document.get("document_type") or document.get("type"), label=label, url=url
    )
    return {
        "label": label or None,
        "url": url or None,
        "document_type": document_type,
        "family": _document_family(document_type),
        "extraction_status": "pending",
    }


def _extracted_document_profile(payload: dict[str, object]) -> dict[str, object]:
    if not isinstance(payload, dict):
        return {
            "label": None,
            "url": None,
            "document_type": "other",
            "family": "autre",
            "extraction_status": "failed",
            "sha256": None,
            "text_chars": 0,
            "page_count": 0,
            "ocr_pages": 0,
            "confidence": 0.0,
            "method": None,
            "complete": False,
            "failed_pages": [],
            "failure_reasons": ["unknown"],
            "blank_pages": [],
            "visual_blank_pages": [],
        }
    document_type = canonical_document_type(
        payload.get("document_type") or payload.get("type"),
        label=payload.get("label"),
        url=payload.get("url"),
    )
    extraction_status = str(payload.get("extraction_status") or "").strip().lower()
    if payload.get("complete") is False or payload.get("failed_pages"):
        extraction_status = "incomplete"
    if extraction_status not in {"extracted", "incomplete", "failed", "empty"}:
        extraction_status = "extracted" if clean_text(payload.get("text")) else "empty"
    if extraction_status == "extracted" and not clean_text(payload.get("text")):
        extraction_status = "empty"
    diagnostics = summarize_pdf_failure(payload)
    if diagnostics["status"] in {"incomplete", "failed"}:
        extraction_status = str(diagnostics["status"])
    try:
        text_chars = int(payload.get("text_chars") or len(str(payload.get("text") or "")))
    except (OverflowError, TypeError, ValueError):
        text_chars = 0
    try:
        page_count = int(payload.get("page_count") or 0)
    except (OverflowError, TypeError, ValueError):
        page_count = 0
    try:
        ocr_pages = int(payload.get("ocr_pages") or 0)
    except (OverflowError, TypeError, ValueError):
        ocr_pages = 0
    try:
        confidence = float(payload.get("confidence") or 0)
    except (OverflowError, TypeError, ValueError):
        confidence = 0.0
    return {
        "label": payload.get("label") or None,
        "url": payload.get("url") or None,
        "document_type": document_type,
        "family": _document_family(document_type),
        "extraction_status": extraction_status,
        "sha256": payload.get("sha256"),
        "text_chars": text_chars,
        "page_count": page_count,
        "ocr_pages": ocr_pages,
        "confidence": confidence,
        "method": payload.get("extraction_method") or None,
        # Missing completion metadata is not proof of a complete document;
        # old profiles remain useful for diagnostics but cannot satisfy a
        # current PDF/fact gate.
        "complete": payload.get("complete") is True and extraction_status == "extracted",
        "failed_pages": diagnostics["failed_pages"],
        "failure_reasons": diagnostics["failure_reasons"],
        "blank_pages": payload.get("blank_pages") or [],
        "visual_blank_pages": payload.get("visual_blank_pages") or [],
    }


def _document_family(document_type: str) -> str:
    if document_type in {"pv_huissier", "pv_notaire", "proces_verbal"}:
        return "constat_et_description"
    if document_type in {"cahier_conditions_vente", "conditions_vente"}:
        return "conditions_de_vente"
    if document_type == "diagnostics_techniques":
        return "diagnostics"
    if document_type == "bail":
        return "occupation"
    if document_type == "annonce_vente":
        return "annonce"
    if document_type in {"procedure_saisie", "cadastre"}:
        return "juridique_et_perimetre"
    return "autre"


def adaptive_docling_timeout(
    path: Path,
    document: dict[str, str] | None,
    settings: dict[str, object],
) -> float:
    default_timeout = float(settings["pdf_docling_timeout_seconds"] or 0)
    fast_timeout = float(settings["pdf_docling_fast_timeout_seconds"] or default_timeout)
    if default_timeout <= 0:
        return default_timeout

    text = f"{document.get('label', '') if document else ''} {document.get('url', '') if document else ''}".lower()
    document_type = canonical_document_type(
        (document.get("document_type") or document.get("type")) if document else None,
        label=document.get("label") if document else None,
        url=document.get("url") if document else None,
    )
    if re.search(r"sign|sign[ée]e?|anonymis|saisie-immobiliere|saisie\s+immobili[eè]re", text, re.I):
        return min(default_timeout, fast_timeout)
    profile = profile_pdf_for_docling(path)
    if document_type in {"cahier_conditions", "cahier_conditions_vente", "conditions_vente"} and (
        profile["page_count"] >= 15 or profile["first_pages_text_chars"] < int(settings["pdf_docling_threshold_chars"])
    ):
        return min(default_timeout, fast_timeout)
    return default_timeout

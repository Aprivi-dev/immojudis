"""Bornes de lecture d'une pièce reçue et analyse tirée de ses pages examinées.

Sorti de ``information_agent_evidence`` (limite de taille des sources) : une page examinée (``_page_reading``) et
l'analyse d'un passage de lecture (``_completed_analysis`` : faits des règles, type de document, déclaration de la
lecture, résumé), communes aux PDF, aux textes et aux images.
"""

from __future__ import annotations

from src import information_agent_evidence_page_filter as page_filter
from src.information_agent_evidence_annexes import annex_reading, page_indicators
from src.information_agent_evidence_facts import (
    deduplicate_facts,
    extract_evidence_facts,
    page_texts,
)
from src.information_agent_evidence_model import text_pages
from src.information_agent_evidence_progress import EvidenceAnalysis, ReadingProgress
from src.information_agent_land_reading import sold_plot
from src.information_agent_semantic import pages_contain_prompt_injection
from src.normalize import clean_text
from src.pdf_document_types import classify_document_type

MAX_ATTACHMENT_BYTES = 20 * 1024 * 1024
# Pages lues d'un PDF ; au-delà, les premières pages sont lues et la lecture est déclarée partielle. 300 comme la
# valeur par défaut des annonces (``pdf_max_total_pages``), sans en dépendre, sous les bornes de la table
# (``page_count`` et ``source_page`` au plus 1 000). La durée de lecture ne dépend pas de ce plafond : elle est bornée
# par passage (``PDF_READ_PASS_SECONDS``, ``PDF_TEXT_READ_SECONDS``) et par nombre de passages (``MAX_READING_PASSES``).
MAX_PAGES = 300
# ``extracted_text`` est borné à 250 000 caractères en base : le texte lu au-delà sert aux faits et au détecteur de
# consignes, mais n'est pas conservé (``stored_text_truncated`` dans ``metadata.reading``).
MAX_EXTRACTED_TEXT_CHARS = 240_000
MAX_PAGE_TEXT_CHARS = 30_000
# Pages examinées dont le texte n'a pas été lu : texte natif hors délai ou illisible, OCR hors budget, en échec,
# refusé pour la taille de la page, ou désactivé pour une page sans texte natif suffisant.
UNREAD_PAGE_METHODS = frozenset(
    {
        "text_timeout",
        "text_failed",
        "ocr_total_timeout",
        "ocr_timeout",
        "ocr_failed",
        "ocr_skipped_dimensions",
        "ocr_not_run",
    }
)
# Statut d'une analyse dont la lecture continue au passage suivant (jamais écrit : la ligne repart ``queued``).
READING_IN_PROGRESS = "reading"
# Cahier des conditions de vente : ses clauses types (« libre de toute occupation », « l'immeuble », « le local »)
# font produire aux règles par motifs des types de bien et des occupations contradictoires. Pour ces deux clés, seule
# la valeur lue par l'IA, citation retrouvée sur la page, est proposée (décision du propriétaire du 29/11/2026).
CONDITIONS_OF_SALE_KINDS = frozenset({"cahier_conditions_vente", "conditions_vente"})
KEYS_READ_BY_AI_ONLY_IN_CONDITIONS = frozenset({"property_type", "occupancy_status"})


def _page_reading(
    page_number: int, text: str, method: str, confidence: float, *, clipped: bool = False
) -> dict[str, object]:
    """Une page examinée : texte nettoyé et borné, ``text_truncated`` quand sa fin n'a pas été gardée, ses indicateurs
    d'annexe, lus sur le texte brut (``page_indicators``), et ses signaux pour le filtre des pages (``page_signals``)."""
    cleaned = clean_text(text) or ""
    kept = cleaned[:MAX_PAGE_TEXT_CHARS]
    page: dict[str, object] = {
        "page": page_number,
        "text": kept,
        "chars": len(kept),
        "method": method,
        "confidence": confidence if kept else 0.0,
        **page_indicators(text),
        "signals": page_filter.page_signals(kept),
    }
    if clipped or len(kept) < len(cleaned):
        page["text_truncated"] = True
    return page


def _completed_analysis(
    *,
    filename: str,
    detected_mime_type: str,
    pages: list[dict[str, object]],
    is_encrypted: bool,
    total_pages: int | None = None,
    email_body: bool = False,
    previous: ReadingProgress | None = None,
    next_page: int | None = None,
    passes: int = 1,
) -> EvidenceAnalysis:
    """Analyse des pages examinées à ce passage (avec leur texte), après celles des passages précédents (``previous``).

    ``total_pages`` : pages du document quand seules les ``MAX_PAGES`` premières sont lisibles ; ``next_page`` : page
    où la lecture reprendra au passage suivant (nul : lecture terminée).
    """
    pass_text = "\n\n".join(
        f"--- page {page['page']} ---\n{page.get('text') or ''}" for page in pages if page.get("text")
    )
    read_text = "\n\n".join(part for part in (previous.stored_text if previous else "", pass_text) if part)
    combined = read_text[:MAX_EXTRACTED_TEXT_CHARS]
    # Le corps du message n'est pas une pièce de la vente : aucun type de document tiré des mots de son texte.
    kind = None if email_body else classify_document_type(filename, combined[:4000])
    # Terrain tiré des contenances : relu à chaque passage sur tout le texte connu, même résultat qu'en un seul passage.
    known_pages = [*(text_pages(previous.stored_text) if previous else []), *pages]
    land, contenance_opposed = sold_plot(page_texts(known_pages))
    if previous is not None and previous.stored_text_truncated and previous.contenance_opposed:
        land, contenance_opposed = None, True  # la page qui s'y oppose n'est peut-être plus dans le texte conservé
    rule_facts = [
        *(fact for fact in (previous.facts if previous else []) if not fact.from_contenances),
        *extract_evidence_facts(pages, land=land),
    ]
    held_back = [
        fact
        for fact in [*(previous.rule_signals if previous else []), *rule_facts]
        if kind in CONDITIONS_OF_SALE_KINDS and fact.fact_key in KEYS_READ_BY_AI_ONLY_IN_CONDITIONS
    ]
    facts = deduplicate_facts([fact for fact in rule_facts if fact not in held_back])
    stored_text_truncated = (previous is not None and previous.stored_text_truncated) or len(read_text) > len(
        combined
    )
    # Le texte des passages précédents au-delà du texte conservé n'est plus là : leur verdict est gardé. Le texte lu est
    # celui que la lecture sémantique peut envoyer au modèle (``text_pages``).
    prompt_injection = (previous is not None and previous.prompt_injection) or pages_contain_prompt_injection(
        text_pages(read_text)
    )
    if prompt_injection:
        next_page = None  # aucun fait ne sera proposé : la suite du document ne sera pas lue
    label = "Corps du message" if email_body else _document_kind_label(kind)
    examined = [
        *(previous.pages if previous else []),
        *({key: value for key, value in page.items() if key != "text"} for page in pages),
    ]
    text_chars = sum(int(page.get("chars") or 0) for page in examined)
    pages_total = len(examined) if total_pages is None else total_pages
    unread_pages = [page["page"] for page in examined if page.get("method") in UNREAD_PAGE_METHODS]
    truncated_pages = [page["page"] for page in examined if page.get("text_truncated") is True]
    pages_read = len(examined) - len(unread_pages)
    # Jamais proposées, mais lues par la publication (une valeur contraire bloque) : clé, valeur et page, toutes
    # gardées ; la publication décide de la page (une occupation bloque quelle que soit sa page).
    rule_signals = list({(fact.fact_key, str(fact.value), fact.source_page): fact for fact in held_back}.values())
    reading: dict[str, object] = {
        "pages_total": pages_total,
        "pages_read": pages_read,
        # Complète : toutes les pages lues, aucun texte de page coupé (lecture par l'IA : ``declare_model_reading``,
        # qui relit dans la pièce le texte au-delà du texte conservé).
        "complete": pages_read == pages_total and not truncated_pages,
        "unread_pages": unread_pages,
        "truncated_pages": truncated_pages,
        "pages_beyond_limit": max(0, pages_total - MAX_PAGES),
        "stored_text_truncated": stored_text_truncated,
        "passes": passes,
        "next_page": next_page,
        "prompt_injection_seen": prompt_injection,
        # Annexes procès-verbal ou bail, tirées des indicateurs de chaque page (``information_agent_evidence_annexes``).
        **annex_reading(examined),
        **({"contenance_opposed": True} if contenance_opposed else {}),
    }
    if next_page is not None:
        status = READING_IN_PROGRESS
        summary = (
            f"Lecture en cours : {pages_read} page(s) lue(s) sur {pages_total}, la suite au prochain passage. "
            "Les informations seront proposées à la fin de la lecture."
        )
    else:
        status = "completed"
        notes: list[str] = []
        if pages_read < pages_total:
            notes.append(
                f"Lecture partielle : {pages_read} page(s) lue(s) sur {pages_total}, "
                "les autres sont à vérifier manuellement."
            )
        if truncated_pages:
            notes.append(f"Texte trop long coupé, fin non lue : {_pages_label(truncated_pages)}.")
        if stored_text_truncated:
            notes.append(
                f"Seuls les {_number(MAX_EXTRACTED_TEXT_CHARS)} premiers caractères du texte sont conservés ; les "
                "règles ont lu tout le texte, et la lecture par l’IA relit la suite dans la pièce."
            )
        notes.append(
            f"{label} · {len(examined)} page(s) · "
            f"{text_chars} caractère(s) extrait(s) · {len(facts)} information(s) candidate(s)."
        )
        summary = " ".join(notes)
    return EvidenceAnalysis(
        status=status,
        detected_mime_type=detected_mime_type,
        document_kind=kind,
        page_count=len(examined),
        is_encrypted=is_encrypted,
        summary=summary,
        extracted_text=combined or None,
        pages=examined,
        facts=facts,
        read_text=read_text or None,
        reading=reading,
        rule_signals=rule_signals,
    )


def _number(value: int) -> str:
    return f"{value:,}".replace(",", " ")


def _pages_label(pages: list[object]) -> str:
    """« page 3 », « pages 3, 7 » ; au-delà de dix pages, les dix premières et le nombre total."""
    shown = ", ".join(str(page) for page in pages[:10])
    more = f"… ({len(pages)} au total)" if len(pages) > 10 else ""
    return f"page {shown}" if len(pages) == 1 else f"pages {shown}{more}"


def _document_kind_label(kind: str | None) -> str:
    labels = {
        "diagnostics_techniques": "Diagnostics techniques",
        "cahier_conditions_vente": "Cahier des conditions de vente",
        "conditions_vente": "Conditions de vente",
        "pv_huissier": "Procès-verbal descriptif",
        "pv_notaire": "Procès-verbal notarié",
        "annonce_vente": "Annonce de vente",
        "bail": "Bail / document locatif",
        "cadastre": "Document cadastral",
    }
    return labels.get(kind or "", "Pièce jointe")

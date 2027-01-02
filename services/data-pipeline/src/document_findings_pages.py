"""Les pages qu'un modèle lit pour dire ce que les pièces établissent, et leur découpage en paquets.

Les pages entières sont lues, sans choix par mots. Un paquet trop long fait perdre des phrases au modèle :
:data:`MAX_PACKET_CHARS` ne doit pas être dépassé. Les noms sont retirés par des filtres automatiques, qui peuvent en laisser
passer ; une page qui s'adresse à un modèle n'est pas envoyée.
"""

from __future__ import annotations

import re
from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from datetime import date
from itertools import pairwise

from src.document_findings import (
    CONDITIONS,
    DIAGNOSTICS,
    LEASE,
    LETTER,
    LISTING,
    LISTING_INDEX,
    MEETING,
    ORDER,
    OTHER,
    RISK_REPORT,
    SITE_REPORT,
    Page,
    Piece,
    folded,
)
from src.document_findings_dates import piece_date
from src.document_model_exchange import speaks_to_a_model, without_names
from src.document_reading import ReadingDocument

MAX_PACKET_CHARS = 14_000
MAX_PACKETS = 20
# Texte repris d'une partie à la suivante quand une page est coupée.
OVERLAP_CHARS = 300
# Sous ce remplissage, la pièce suivante entre dans le même paquet.
_FILLED = 0.6
_READING_ORDER = (
    DIAGNOSTICS, RISK_REPORT, SITE_REPORT, ORDER, LETTER, MEETING, LEASE, CONDITIONS, OTHER, LISTING,
)  # fmt: skip

# Types de la collecte (``src.pdf_document_types``) dont la nature est sûre.
_KIND_OF_TYPE = {
    "diagnostics_techniques": DIAGNOSTICS,
    "dpe": DIAGNOSTICS,
    "pv_huissier": SITE_REPORT,
    "proces_verbal": SITE_REPORT,
    "proces_verbal_ag": MEETING,
    "bail": LEASE,
    "cahier_conditions_vente": CONDITIONS,
    "conditions_vente": CONDITIONS,
    "pv_notaire": CONDITIONS,
    "annonce_vente": LISTING,
}
# La collecte range les états des risques avec les diagnostics, et n'a pas de type pour les autres.
_RISK_REPORT_TITLE = re.compile(r"\betat des (?:risques|servitudes)|\berps?\b|\bernmt\b|\besris\b")
_DIAGNOSTICS_TITLE = re.compile(r"diagnosti|\bddt\b|\bdpe\b|amiante|plomb|termite|electri|\bgaz\b")
_OTHER_TITLES = (
    (RISK_REPORT, _RISK_REPORT_TITLE),
    (MEETING, re.compile(r"\bassemblee generale\b|\b(?:pv|proces[- ]verbal) (?:d'|de l')?ag\b")),
    (ORDER, re.compile(r"\barrete (?:du maire|municipal|prefectoral|n°|de (?:peril|mise en securite)|d'insalubrite)")),
    (LETTER, re.compile(r"\b(?:courrier|lettre)s?\b|^objet :|\n\s*objet\s*:")),
)
_TITLE_CHARS = 300
# Comme une page de pièce (``src.document_reading.documents_from_manifest``).
_MIN_LISTING_CHARS = 40

# Fin de phrase, de ligne de tableau ou de paragraphe, sur le texte d'origine.
SENTENCE_BREAK = re.compile(r"(?<=[.!?;])\s+(?=[A-ZÀ-Ý0-9«•\-–□\[<{])|\n{2,}|\s(?=[•□])|\s(?=\[ ?[xX ]? ?\])")
# Le texte d'un tiers ne ferme pas nos balises ; les positions ne changent pas.
NEUTRAL_SIGNS = str.maketrans("<>", "‹›")


@dataclass(frozen=True)
class PagesToRead:
    """Les pages dans l'ordre de lecture, et celles qui ne partent pas parce qu'elles s'adressent à un modèle."""

    pages: tuple[Page, ...]
    withheld: tuple[Page, ...]


@dataclass(frozen=True)
class Packets:
    sent: tuple[tuple[Page, ...], ...]
    # Une page n'est pas lue, et rien ne dit que les diagnostics l'ont été en entier : une absence n'est pas prouvée.
    is_partial: bool


def pages_to_read(documents: Sequence[ReadingDocument], *, listing: str = "", not_after: date) -> PagesToRead:
    """Les pages, noms retirés : l'annonce (``listing``, titre et description de la vente), puis les pièces, diagnostics
    d'abord. ``not_after`` : aucune pièce n'est datée d'après ce jour."""
    pages: list[Page] = []
    withheld: list[Page] = []
    pieces = [(_piece(document, not_after), document) for document in documents]
    pieces.sort(key=lambda item: (_READING_ORDER.index(item[0].kind), item[0].index))
    if len(listing.strip()) >= _MIN_LISTING_CHARS:
        sale = ReadingDocument(LISTING_INDEX, "Annonce", None, "annonce_vente", {1: listing})
        pieces.insert(0, (Piece(sale.index, LISTING, document_type=sale.document_type, label=sale.label), sale))
    for piece, document in pieces:
        refused = _pages_speaking_to_a_model(document)
        for number, raw in sorted(document.pages.items()):
            text = without_names(raw).translate(NEUTRAL_SIGNS).strip()
            if text:
                (withheld if number in refused else pages).append(Page(piece, number, text))
    return PagesToRead(tuple(pages), tuple(withheld))


def _piece(document: ReadingDocument, not_after: date) -> Piece:
    texts = [text for _, text in sorted(document.pages.items())]
    kind = piece_kind(document.document_type, document.label, texts[0] if texts else "")
    return Piece(
        index=document.index,
        kind=kind,
        date=piece_date(kind, texts, not_after=not_after),
        document_type=document.document_type,
        label=document.label,
        url=document.url,
    )


def piece_kind(document_type: str, label: str, first_page: str) -> str:
    title = folded(label)
    kind = _KIND_OF_TYPE.get(document_type)
    if kind == DIAGNOSTICS:
        return RISK_REPORT if _RISK_REPORT_TITLE.search(title) and not _DIAGNOSTICS_TITLE.search(title) else kind
    if kind:
        return kind
    for text in (title, folded(first_page[:_TITLE_CHARS])):
        for other, pattern in _OTHER_TITLES:
            if pattern.search(text):
                return other
    return OTHER


def _pages_speaking_to_a_model(document: ReadingDocument) -> frozenset[int]:
    """Les pages qui contiennent une consigne, et les deux voisines quand elle est à cheval."""
    pages = sorted(document.pages.items())
    alone = {number for number, text in pages if speaks_to_a_model([text])}
    straddling = {
        number
        for (first, text), (second, following) in pairwise(pages)
        if not {first, second} & alone and speaks_to_a_model([text, following])
        for number in (first, second)
    }
    return frozenset(alone | straddling)


def packets_to_send(reading: PagesToRead) -> Packets:
    """Les paquets envoyés, au plus :data:`MAX_PACKETS`."""
    every = packets(reading.pages)
    sent = every[:MAX_PACKETS]
    unread = [*(page for packet in every[MAX_PACKETS:] for page in packet), *reading.withheld]
    kinds_read = {page.piece.kind for packet in sent for page in packet}
    diagnostics_are_read = DIAGNOSTICS in kinds_read and not any(
        page.piece.kind in (DIAGNOSTICS, RISK_REPORT) for page in unread
    )
    return Packets(tuple(sent), bool(unread) and not diagnostics_are_read)


def packets(pages: Sequence[Page], limit: int = MAX_PACKET_CHARS) -> list[tuple[Page, ...]]:
    """Pages entières, dans l'ordre. Un paquet ne mélange deux pièces que s'il reste de la place à la fin de la première."""
    done: list[tuple[Page, ...]] = []
    current: list[Page] = []
    size = 0
    for page in (part for whole in pages for part in _parts(whole, limit)):
        another_piece = bool(current) and current[-1].piece.index != page.piece.index
        if current and (size + len(page.text) > limit or (another_piece and size > limit * _FILLED)):
            done.append(tuple(current))
            current, size = [], 0
        current.append(page)
        size += len(page.text)
    return [*done, tuple(current)] if current else done


def _parts(page: Page, limit: int) -> Iterator[Page]:
    """La page, coupée à une fin de phrase quand elle ne tient pas dans un paquet."""
    text, start = page.text, 0
    while len(text) - start > limit:
        end = _cut(text, start + limit // 2, start + limit)
        yield Page(page.piece, page.number, text[start:end].strip())
        # Jamais au milieu d'un mot.
        start = text.find(" ", end - OVERLAP_CHARS, end) + 1 or end
    yield page if start == 0 else Page(page.piece, page.number, text[start:].strip())


def _cut(text: str, earliest: int, latest: int) -> int:
    breaks = [match.start() for match in SENTENCE_BREAK.finditer(text, earliest, latest)]
    if breaks:
        return breaks[-1]
    space = text.rfind(" ", earliest, latest)
    return space if space > 0 else latest

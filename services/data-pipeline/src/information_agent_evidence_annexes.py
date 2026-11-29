"""Annexes d'un cahier des conditions de vente : procès-verbal descriptif et bail (revue juridique du 29/11/2026).

Le procès-verbal de description est annexé au cahier (CPCE, art. R. 322-10 et R. 322-2) : il nomme les occupants, le
débiteur ou le preneur. Une valeur lue dans une annexe n'est jamais publiée automatiquement. Trois garde-fous, tous
exigés pour la page source d'un fait :

  a. position : seules les pages AVANT le premier titre d'annexes du document (« ANNEXE », « ANNEXES », « PIÈCES
     ANNEXÉES », « Annexe n° … » en début de ligne) sont publiables (``reading.first_annex_page``, nul sans titre) ;
  b. titre d'un procès-verbal ou d'un bail sur la page, reconnu par sa forme (début de ligne avec une majuscule, ou
     ligne en capitales), après correction des défauts d'OCR (lettres espacées, 0 pour O) ; le texte courant qui cite
     « le procès-verbal de description annexé » n'en est pas un ;
  c. vocabulaire du corps d'un procès-verbal (« nous sommes transportés », « requérant », « les lieux sont occupés
     par »…).

Une page qui porte (b) ou (c) est exclue avec toutes les suivantes (``reading.pv_or_lease_pages``). Un occupant nommé
sur la page, lu sur le texte brut de la page (jamais expurgé), exclut cette page (``reading.named_occupant_pages`` ;
le nom n'est jamais gardé). Les indicateurs sont calculés à la lecture de chaque page, sur son texte brut, et gardés
avec la page (``analysis.pages``) ; ``annex_reading`` en tire la lecture. Mêmes règles que
``app_private.information_agent_auto_publication_outside_annexes`` (base) et ``sourcePageInPvOrLease`` (moteur
TypeScript), mêmes cas de test.
"""

from __future__ import annotations

import re
from collections.abc import Mapping, Sequence

from src.normalize import clean_text
from src.text_folding import strip_accents

PAGE_INDICATOR_KEYS = ("annex_heading", "pv_or_lease", "named_occupant")

# Titre d'annexes en début de ligne, lettres espacées recollées (« A N N E X E S ») : capitales, ou « Annexe » suivi
# d'un numéro (« n° 3 », « 3 », « I », « II »…) ou de deux-points.
_ANNEX_HEADING_RE = re.compile(
    r"^[\s\W\d]{0,6}(?:ANNEXES?\b|PI[ÈE]CES\s+ANNEX[ÉE]ES\b|Annexes?\s+n\s*[°ºo]|Annexes?\s+\d+\b"
    r"|Annexes?\s+[IVXLC]+\b|Annexes?\s*:)",
    re.MULTILINE,
)
# Ce qui peut précéder un titre de procès-verbal ou de bail sur sa ligne : rien, ou l'étiquette d'une annexe ou d'une
# pièce (« Annexe : », « Annexe 3 – », « Pièce n° 4 : »).
_TITLE_PREFIX_RE = re.compile(r"^[\W\d]*(?:(?:annexe|pi[eè]ce)s?\b[^:–—-]{0,20}[:–—-])?[\W\d]*$", re.IGNORECASE)
# Une ligne courte (titre sur deux lignes : « PROCÈS-VERBAL » puis « DE DESCRIPTION »).
_SHORT_LINE_CHARS = 60
# Titres d'un procès-verbal ou d'un bail, sur le texte normalisé (minuscules, sans accents, mots).
_PV_OR_LEASE_TITLE_RE = re.compile(
    r"\b(?:proces verbal|pv) (?:de |d )?(?:description|descriptif|constat)\b"
    r"|\bconstat (?:descriptif|d huissier|de commissaire de justice|d etat des lieux)\b"
    r"|\betat descriptif et d occupation\b"
    r"|\b(?:contrat|acte) de (?:bail|location)\b"
    r"|\bbail (?:d habitation|a usage d habitation|a usage mixte|a usage professionnel|mixte|commercial"
    r"|professionnel|rural)\b"
    r"|\battestation (?:de |d )?(?:bail|loyer|location|occupation|hebergement)\b"
)
# Vocabulaire du corps d'un procès-verbal, sur le texte normalisé de toute la page.
_PV_BODY_RE = re.compile(
    r"\b(?:nous nous sommes|nous sommes|je me suis) transporte(?:e|s|es)?\b|\bje me suis rendue?\b|\bou etant\b"
    r"|\brequerante?s?\b|\bassiste(?:e)? de\b"
    r"|\bles lieux sont (?:[a-z0-9]+ ){0,2}occupes par\b|\bdeclarant occuper\b"
)
_LEASE_PARTY_RE = re.compile(r"\b(?:preneur|bailleur)s?\b", re.IGNORECASE)
_NAMED_OCCUPANT_RE = re.compile(
    r"(?:[Ll]ocataire|[Oo]ccupant|[Oo]ccupée?|[Ll]ouée?)s?[^.;]{0,40}?"
    r"(?:M\.|Mme|Mlle|Monsieur|Madame|Mademoiselle)\s+[A-ZÀ-ÖØ-Ý]"
)


# Titre d'un procès-verbal dont toutes les lettres sont espacées d'une seule espace (OCR) : mots recollés.
_COMPACT_PV_TITLE_RE = re.compile(r"(?:procesverbal|pv)(?:de|d)?(?:description|descriptif|constat)")


def _ocr_fixed(line: str) -> str:
    """Défauts d'OCR corrigés, casse gardée : 0 pris pour O, lettres espacées (« P R O C È S ») et « P.V. » recollés."""
    text = re.sub(r"(?<=[A-Za-zÀ-ÿ])0|0(?=[A-Za-zÀ-ÿ])", "o", line)
    text = re.sub(r"(?<=\b\w) (?=\w\b)", "", text)
    return re.sub(r"\b([Pp])\s*\.\s*([Vv])\b\.?", r"\1\2", text)


def _normalized_line(line: str) -> str:
    """Ligne en mots minuscules sans accents, défauts d'OCR corrigés."""
    words = " ".join(re.findall(r"[a-z0-9]+", strip_accents(_ocr_fixed(line)).lower()))
    return re.sub(r"\b([a-z]) (?=[a-z]\b)", r"\1", words)


def _is_capitalised(line: str) -> bool:
    letters = [char for char in line if char.isalpha()]
    return len(letters) >= 6 and sum(char.isupper() for char in letters) >= 0.8 * len(letters)


def _is_title_line(line: str) -> bool:
    """Un titre de procès-verbal ou de bail par sa forme : ligne en capitales, ou titre dont le premier mot porte une
    majuscule, seul en début de ligne ou après l'étiquette d'une annexe (« Annexe : Procès-verbal de description »).
    Le texte courant en minuscules qui en cite un n'est pas un titre."""
    fixed = _ocr_fixed(line.strip())
    words = list(re.finditer(r"[^\W_]+", fixed))
    normalized = " ".join(strip_accents(word.group()).lower() for word in words)
    match = _PV_OR_LEASE_TITLE_RE.search(normalized)
    if match is None:
        if _COMPACT_PV_TITLE_RE.search(normalized.replace(" ", "")) is None:
            return False
        return _is_capitalised(fixed)
    if _is_capitalised(fixed):
        return True
    first = words[normalized[: match.start()].count(" ")]
    return first.group()[:1].isupper() and _TITLE_PREFIX_RE.match(fixed[: first.start()]) is not None


def _candidate_lines(lines: Sequence[str]) -> list[str]:
    """Lignes de la page, plus chaque paire de lignes courtes consécutives commençant par une majuscule (titre sur deux
    lignes)."""
    stripped = [line.strip() for line in lines]
    pairs = [
        f"{first} {second}"
        for first, second in zip(stripped, stripped[1:], strict=False)
        if first[:1].isupper() and second[:1].isupper()
        and 0 < len(first) <= _SHORT_LINE_CHARS and 0 < len(second) <= _SHORT_LINE_CHARS
    ]
    return [*stripped, *pairs]


def page_indicators(raw_text: object) -> dict[str, bool]:
    """Indicateurs d'annexe d'une page, sur son texte brut (lignes gardées, jamais expurgé). Aucun nom n'est gardé."""
    text = raw_text if isinstance(raw_text, str) else ""
    lines = text.splitlines()
    return {
        "annex_heading": _ANNEX_HEADING_RE.search("\n".join(_ocr_fixed(line) for line in lines)) is not None,
        "pv_or_lease": any(_is_title_line(line) for line in _candidate_lines(lines))
        or _PV_BODY_RE.search(_normalized_line(text)) is not None,
        "named_occupant": _NAMED_OCCUPANT_RE.search(clean_text(text) or "") is not None,
    }


def annex_reading(examined: Sequence[Mapping[str, object]]) -> dict[str, object]:
    """Lecture des annexes tirée des pages examinées (tous passages) ; vide si une page de texte n'a pas ses
    indicateurs (lecture commencée avant ce contrôle) : la publication refuse alors par défaut."""
    pages = [page for page in examined if int(str(page.get("chars") or 0)) > 0]
    if any(not all(isinstance(page.get(key), bool) for key in PAGE_INDICATOR_KEYS) for page in pages):
        return {}
    numbers = {key: sorted(int(str(page["page"])) for page in pages if page[key] is True) for key in PAGE_INDICATOR_KEYS}
    return {
        "first_annex_page": numbers["annex_heading"][0] if numbers["annex_heading"] else None,
        "pv_or_lease_pages": numbers["pv_or_lease"],
        "named_occupant_pages": numbers["named_occupant"],
    }


def _page_list(value: object) -> list[int] | None:
    if not isinstance(value, list) or any(isinstance(page, bool) or not isinstance(page, int) for page in value):
        return None
    return value


def source_page_in_pv_or_lease(reading: object, source_page: object, quote: object) -> bool:
    """La valeur vient-elle d'une annexe procès-verbal ou bail, ou dans le doute ? Page source inconnue, lecture des
    annexes absente ou illisible : oui (refus par défaut)."""
    if isinstance(source_page, bool) or not isinstance(source_page, int) or not isinstance(reading, Mapping):
        return True
    first = reading.get("first_annex_page", False)
    if first is not None and (isinstance(first, bool) or not isinstance(first, int) or first <= source_page):
        return True
    annexes = _page_list(reading.get("pv_or_lease_pages"))
    named = _page_list(reading.get("named_occupant_pages"))
    if annexes is None or named is None or any(page <= source_page for page in annexes) or source_page in named:
        return True
    text = quote if isinstance(quote, str) else ""
    return _LEASE_PARTY_RE.search(text) is not None or _NAMED_OCCUPANT_RE.search(text) is not None

"""Annexes d'un cahier des conditions de vente : procès-verbal descriptif et bail (revue juridique du 29/11/2026).

Le procès-verbal de description est annexé au cahier (CPCE, art. R. 322-10 et R. 322-2) : il nomme les occupants, le
débiteur ou le preneur. Une valeur lue dans une annexe n'est jamais publiée automatiquement. Trois garde-fous, tous
exigés pour la page source d'un fait :

  a. position : seules les pages AVANT le premier titre d'annexes du document (« ANNEXE », « ANNEXES », « PIÈCES
     ANNEXÉES », « Annexe n° … » en début de ligne) sont publiables (``reading.first_annex_page``, nul sans titre).
     Une page de sommaire des pages 1 à 3 n'ouvre pas d'annexe (30/11/2026) : page intitulée « SOMMAIRE » ou « TABLE
     DES MATIÈRES », ou faite d'entrées « titre … numéro de page » où le titre d'annexes est une entrée ou vient après
     elles ; un titre qui les précède reste un titre (intercalaire). À partir de la page 4, un titre compte toujours ;
     « ANNEXE 1 … 12 » n'est une entrée que sur une page de sommaire ;
  b. titre d'un procès-verbal ou d'un bail sur la page, reconnu par sa forme (début de ligne avec une majuscule, ou
     ligne en capitales), après correction des défauts d'OCR (lettres espacées, 0 pour O) ; le texte courant qui cite
     « le procès-verbal de description annexé » n'en est pas un ;
  c. vocabulaire du corps d'un procès-verbal : une formule de constat (« nous sommes transportés », « je me suis
     rendu », « où étant », « déclarant occuper ») ; « requérant » et « assisté de » ne comptent que sur une page qui
     suit une page de procès-verbal ou de bail (30/11/2026 : seuls, ils désignent couramment le créancier poursuivant au
     début du cahier ; avec une formule de constat sur la même page, celle-ci suffit). Ou vocabulaire du corps
     d'un bail (« entre les soussignés », « le bailleur », « le preneur », ou deux formules avec « loyer mensuel » et
     « dépôt de garantie ») ; en tête de page, un titre de procès-verbal ou de bail après l'étiquette d'une annexe
     (« Annexe au cahier des charges – Bail d'habitation », « Pièce n° 3 … : procès-verbal de description »), quelle
     que soit sa casse. « Les lieux
     sont occupés par » n'en est que dans le contexte d'un procès-verbal (30/11/2026) : la même page ou la précédente
     porte (c) ou « commissaire de justice » ; seule dans le corps du cahier, c'est sa clause d'occupation (un occupant
     nommé bloque toujours la page).

Une page qui porte (b) ou (c) est exclue avec toutes les suivantes (``reading.pv_or_lease_pages``). Un occupant nommé
sur la page, lu sur le texte brut de la page (jamais expurgé), exclut cette page (``reading.named_occupant_pages`` ;
le nom n'est jamais gardé). Les indicateurs sont calculés à la lecture de chaque page, sur son texte brut, et gardés
avec la page (``analysis.pages``) ; ``annex_reading`` en tire la lecture. Mêmes règles que
``app_private.information_agent_auto_publication_outside_annexes`` (base) et ``sourcePageInPvOrLease`` (moteur
TypeScript), mêmes cas de test.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping, Sequence

from src.normalize import clean_text
from src.text_folding import strip_accents

PAGE_INDICATOR_KEYS = (
    "annex_heading",
    "table_of_contents",
    "pv_or_lease",
    "named_occupant",
    "occupancy_formula",
    "bailiff_mention",
    "pv_weak_formula",
)
# Pages où un sommaire peut neutraliser un titre d'annexes (avant la page 4) : plus loin, un titre compte toujours.
TABLE_OF_CONTENTS_PAGES = 3

# Titre d'annexes en début de ligne, lettres espacées recollées (« A N N E X E S ») : capitales, ou « Annexe » suivi
# d'un numéro (« n° 3 », « 3 », « I », « II »…) ou de deux-points.
_ANNEX_HEADING_RE = re.compile(
    r"^[\s\W\d]{0,6}(?:ANNEXES?\b|PI[ÈE]CES\s+ANNEX[ÉE]ES\b|Annexes?\s+n\s*[°ºo]|Annexes?\s+\d+\b"
    r"|Annexes?\s+[IVXLC]+\b|Annexes?\s*:)",
    re.MULTILINE,
)
# Sommaire : intitulé seul sur sa ligne, ou entrée « titre … numéro de page » (points de conduite, tabulation ou
# grand blanc, « p. 12 », « page 12 »).
_TOC_TITLE_RE = re.compile(r"^\W*(?:sommaire|table des mati[eè]res)\W*$", re.IGNORECASE)
_TOC_ENTRY_RE = re.compile(r"\S(?:\s*(?:\.\s*){3,}|\s*…+|\s*_{3,}|\t|\s{3,}|\s(?:p\.?|page)\s?)\s*\d{1,3}$", re.IGNORECASE)
# Une entrée de sommaire tient sur une ligne courte (borne aussi le coût de l'expression sur une page sans lignes).
_TOC_ENTRY_CHARS = 160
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
# Vocabulaire du corps d'un procès-verbal, sur le texte normalisé de toute la page : formules de constat, suffisantes
# seules.
_PV_BODY_RE = re.compile(
    r"\b(?:nous nous sommes|nous sommes|je me suis) transporte(?:e|s|es)?\b|\bje me suis rendue?\b|\bou etant\b"
    r"|\bdeclarant occuper\b"
)
# Formules faibles : jamais suffisantes seules (le « requérant » d'un cahier est le créancier poursuivant) ; une page
# de procès-verbal si la page précédente en est une (``annex_reading``).
_PV_WEAK_RE = re.compile(r"\brequerante?s?\b|\bassiste(?:e)? de\b")
# Corps d'un bail (contre-revue de sécurité du 30/11/2026) : une page qui porte l'une des trois premières formules, ou
# au moins deux d'entre toutes, est une page de bail ; la clause d'occupation du cahier (« loué suivant bail ») n'en
# porte aucune.
_LEASE_BODY_STRONG = ("entre les soussignes", "le bailleur", "le preneur")
_LEASE_BODY_WEAK = ("loyer mensuel", "depot de garantie")
# Pièce annexée en tête de page : « Annexe au cahier … – Bail d'habitation », « Pièce n° 3 du cahier … : procès-verbal
# de description » ; le titre après le séparateur compte quelle que soit sa casse.
_ANNEX_LABEL_RE = re.compile(r"^[\W\d]*(?:annexe|pi[eè]ce)s?\b", re.IGNORECASE)
_LABEL_SEPARATOR_RE = re.compile(r"\s[–—-]\s|:")
# Clause d'occupation d'un procès-verbal, dans son contexte seulement (``annex_reading``).
_OCCUPANCY_FORMULA_RE = re.compile(r"\bles lieux sont (?:[a-z0-9]+ ){0,2}occupes par\b")
_BAILIFF_RE = re.compile(r"\bcommissaire de justice\b")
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


def normalized_line(line: str) -> str:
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


def _numbered_candidate_lines(lines: Sequence[str]) -> list[tuple[int, str]]:
    """Lignes de la page, plus chaque paire de lignes courtes consécutives commençant par une majuscule (titre sur deux
    lignes), chacune avec l'indice de sa (première) ligne dans ``lines``."""
    stripped = [line.strip() for line in lines]
    pairs = [
        (index, f"{first} {second}")
        for index, (first, second) in enumerate(zip(stripped, stripped[1:], strict=False))
        if first[:1].isupper() and second[:1].isupper()
        and 0 < len(first) <= _SHORT_LINE_CHARS and 0 < len(second) <= _SHORT_LINE_CHARS
    ]
    return [*enumerate(stripped), *pairs]


def _annex_heading(lines: Sequence[str]) -> tuple[bool, bool]:
    """Un titre d'annexes sur la page, et si la page est un sommaire qui le neutralise (voir a.) : intitulé
    « SOMMAIRE » ou « TABLE DES MATIÈRES », ou page faite d'entrées « … numéro » où chaque titre d'annexes est une
    entrée ou vient après elles. Un titre placé avant les entrées les introduit (intercalaire) : il compte. La
    neutralisation ne vaut qu'en tête du document (``annex_reading``)."""
    fixed = [_ocr_fixed(line).strip() for line in lines if line.strip()]
    entries = [
        index for index, line in enumerate(fixed) if len(line) <= _TOC_ENTRY_CHARS and _TOC_ENTRY_RE.search(line)
    ]
    headings = [index for index, line in enumerate(fixed) if _ANNEX_HEADING_RE.match(line)]
    toc_title = any(_TOC_TITLE_RE.match(line) for line in fixed)
    neutralized = toc_title or (
        len(entries) >= 2 and all(index in entries or index > entries[0] for index in headings)
    )
    return bool(headings), bool(headings) and neutralized


def _lease_body(words: str) -> bool:
    """Le corps d'un bail : l'une des formules fortes, ou deux formules au moins (sur les mots de la page)."""
    found = [marker for marker in (*_LEASE_BODY_STRONG, *_LEASE_BODY_WEAK) if re.search(rf"\b{marker}\b", words)]
    return any(marker in _LEASE_BODY_STRONG for marker in found) or len(found) >= 2


def _labelled_title(lines: Sequence[str]) -> bool:
    """Première ligne de la page : étiquette d'une annexe ou d'une pièce, puis, après « – » ou « : », le titre d'un
    procès-verbal ou d'un bail, en majuscules ou non."""
    first = next((_ocr_fixed(line).strip() for line in lines if line.strip()), "")
    separator = _LABEL_SEPARATOR_RE.search(first)
    if not _ANNEX_LABEL_RE.match(first) or separator is None:
        return False
    rest = " ".join(strip_accents(word).lower() for word in re.findall(r"[^\W_]+", first[separator.end() :]))
    return _PV_OR_LEASE_TITLE_RE.search(rest) is not None


def page_indicators(raw_text: object) -> dict[str, bool]:
    """Indicateurs d'annexe d'une page, sur son texte brut (lignes gardées, jamais expurgé). Aucun nom n'est gardé."""
    text = raw_text if isinstance(raw_text, str) else ""
    lines = text.splitlines()
    words = normalized_line(text)
    annex_heading, table_of_contents = _annex_heading(lines)
    return {
        "annex_heading": annex_heading,
        "table_of_contents": table_of_contents,
        "pv_or_lease": any(_is_title_line(line) for _index, line in _numbered_candidate_lines(lines))
        or _labelled_title(lines)
        or _PV_BODY_RE.search(words) is not None
        or _lease_body(words),
        "named_occupant": _NAMED_OCCUPANT_RE.search(clean_text(text) or "") is not None,
        "occupancy_formula": _OCCUPANCY_FORMULA_RE.search(words) is not None,
        "bailiff_mention": _BAILIFF_RE.search(words) is not None,
        "pv_weak_formula": _PV_WEAK_RE.search(words) is not None,
    }


# Lignes de tête d'une page (aperçu du filtre, ``page_indicator_codes``).
HEAD_LINES = 3
# Formule du corps d'un procès-verbal (``_PV_BODY_RE``) : code de la formule, d'après le début du passage reconnu.
_PV_BODY_CODES = (
    ("nous nous sommes transporte", "transporte"),
    ("nous sommes transporte", "transporte"),
    ("je me suis transporte", "transporte"),
    ("je me suis rendu", "rendu"),
    ("ou etant", "ou_etant"),
    ("declarant occuper", "declarant_occuper"),
)
# Formule faible (``_PV_WEAK_RE``) : code d'information (``weak:…``), qui ne rend vrai aucun indicateur seul.
_PV_WEAK_CODES = (("requerant", "requerant"), ("assiste", "assiste_de"))
# Début d'un titre de procès-verbal dans ``_PV_OR_LEASE_TITLE_RE`` ; les autres titres sont ceux d'un bail.
_PV_TITLE_START_RE = re.compile(r"^(?:proces verbal|pv|constat|etat descriptif)\b")


def _title_code(line: str) -> str:
    """Code d'une ligne reconnue comme titre par ``_is_title_line`` : ``pv_title`` ou ``lease_title``."""
    normalized = " ".join(strip_accents(word).lower() for word in re.findall(r"[^\W_]+", _ocr_fixed(line.strip())))
    match = _PV_OR_LEASE_TITLE_RE.search(normalized)
    return "lease_title" if match is not None and _PV_TITLE_START_RE.match(match.group()) is None else "pv_title"


def _formula_code(passage: str, codes: Sequence[tuple[str, str]]) -> str:
    return next((code for start, code in codes if passage.startswith(start)), "other")


def _first_line(text: str, found: Callable[[str], object]) -> int | None:
    """Rang (dès 1, parmi les lignes non vides) de la ligne où le marqueur s'achève : la plus petite ligne dont le
    début de page, jusqu'à elle, fait vrai ``found`` (recherche par dichotomie : une page peut être longue)."""
    ends: list[int] = []
    end = 0
    for line in text.splitlines(keepends=True):
        end += len(line)
        if line.strip():
            ends.append(end)
    if not ends or not found(text[: ends[-1]]):
        return None
    low, high = 0, len(ends) - 1
    while low < high:
        middle = (low + high) // 2
        if found(text[: ends[middle]]):
            high = middle
        else:
            low = middle + 1
    return low + 1


def page_indicator_codes(raw_text: object) -> list[dict[str, object]]:
    """Ce qui rend vrai chaque indicateur de ``page_indicators``, pour l'aperçu du filtre : un code par marqueur, le
    rang de sa ligne (dès 1, parmi les lignes non vides de la page ; nul si introuvable) et si elle est en tête de page
    (lignes 1 à ``HEAD_LINES``). Jamais de texte ni de nom. Ne décide rien : ``page_indicators`` reste la seule
    détection, et chacun de ses indicateurs vrais a ici au moins un code (testé). Une formule faible (« requérant »,
    « assisté de ») a un code d'information ``weak:…``. Les codes du contexte de « les lieux sont occupés par » et d'une
    formule faible, qui dépendent de la page précédente, viennent de ``occupancy_context_codes`` et
    ``weak_formula_context_codes``."""
    text = raw_text if isinstance(raw_text, str) else ""
    lines = text.splitlines()
    ranks: dict[int, int] = {}
    for index, line in enumerate(lines):
        if line.strip():
            ranks[index] = len(ranks) + 1
    words = normalized_line(text)
    hits: list[tuple[str, int | None]] = []

    titles = sorted(
        (ranks.get(index, 0), _title_code(line))
        for index, line in _numbered_candidate_lines(lines)
        if _is_title_line(line)
    )
    for code in ("pv_title", "lease_title"):
        hits += [(code, rank or None) for rank, found in titles if found == code][:1]
    if _labelled_title(lines):
        hits.append(("title_after_colon", 1))
    for family, pattern, codes in (
        ("pv_body_formula", _PV_BODY_RE, _PV_BODY_CODES),
        ("weak", _PV_WEAK_RE, _PV_WEAK_CODES),
    ):
        for code in sorted({_formula_code(match.group(), codes) for match in pattern.finditer(words)}):
            hits.append(
                (
                    f"{family}:{code}",
                    _first_line(
                        text,
                        lambda prefix, code=code, pattern=pattern, codes=codes: any(
                            _formula_code(match.group(), codes) == code
                            for match in pattern.finditer(normalized_line(prefix))
                        ),
                    ),
                )
            )
    if _lease_body(words):
        for marker in (*_LEASE_BODY_STRONG, *_LEASE_BODY_WEAK):
            pattern = re.compile(rf"\b{marker}\b")
            if pattern.search(words):
                line = _first_line(text, lambda prefix, pattern=pattern: pattern.search(normalized_line(prefix)))
                hits.append((f"lease_body:{marker.removeprefix('le ').replace(' ', '_')}", line))
    annex_heading, table_of_contents = _annex_heading(lines)
    fixed = [_ocr_fixed(line).strip() for line in lines if line.strip()]
    if annex_heading:
        heading = next(rank for rank, line in enumerate(fixed, 1) if _ANNEX_HEADING_RE.match(line))
        hits.append(("annex_heading", heading))
    if table_of_contents:
        toc = [rank for rank, line in enumerate(fixed, 1) if _TOC_TITLE_RE.match(line)] or [
            rank for rank, line in enumerate(fixed, 1) if len(line) <= _TOC_ENTRY_CHARS and _TOC_ENTRY_RE.search(line)
        ]
        hits.append(("table_of_contents", toc[0] if toc else None))
    if _NAMED_OCCUPANT_RE.search(clean_text(text) or "") is not None:
        line = _first_line(text, lambda prefix: _NAMED_OCCUPANT_RE.search(clean_text(prefix) or ""))
        hits.append(("named_occupant", line))
    for code, pattern in (("occupancy_formula", _OCCUPANCY_FORMULA_RE), ("bailiff_mention", _BAILIFF_RE)):
        if pattern.search(words) is not None:
            line = _first_line(text, lambda prefix, pattern=pattern: pattern.search(normalized_line(prefix)))
            hits.append((code, line))
    return [{"code": code, "line": line, "head": line is not None and line <= HEAD_LINES} for code, line in hits]


def _text_pages(examined: Sequence[Mapping[str, object]]) -> list[Mapping[str, object]] | None:
    """Pages de texte examinées ; nul si l'une n'a pas ses indicateurs (lecture commencée avant ce contrôle)."""
    pages = [page for page in examined if int(str(page.get("chars") or 0)) > 0]
    if any(not all(isinstance(page.get(key), bool) for key in PAGE_INDICATOR_KEYS) for page in pages):
        return None
    return pages


def _report_contexts(by_number: Mapping[int, Mapping[str, object]], number: int) -> list[str]:
    """Contexte d'un procès-verbal pour « les lieux sont occupés par » sur la page ``number`` : (b, c) ou « commissaire
    de justice » sur elle ou sur la page précédente. Un code par contexte trouvé ; vide hors contexte."""
    contexts: list[str] = []
    for context_number, suffix in ((number, ""), (number - 1, ":previous_page")):
        page = by_number.get(context_number)
        if page is None:
            continue
        if page["pv_or_lease"] is True:
            contexts.append(f"occupancy_formula_with_report{suffix}")
        if page["bailiff_mention"] is True:
            contexts.append(f"occupancy_formula_with_bailiff{suffix}")
    return contexts


def occupancy_context_codes(examined: Sequence[Mapping[str, object]], number: int) -> list[str]:
    """Codes du contexte qui fait de « les lieux sont occupés par » sur la page ``number`` une page de procès-verbal
    (``annex_reading``) ; vide si la page ne porte pas la formule, hors contexte, ou sans indicateurs."""
    pages = _text_pages(examined)
    by_number = {int(str(page["page"])): page for page in pages or []}
    page = by_number.get(number)
    if page is None or page["occupancy_formula"] is not True:
        return []
    return _report_contexts(by_number, number)


def _pv_or_lease_numbers(by_number: Mapping[int, Mapping[str, object]]) -> list[int]:
    """Pages d'un procès-verbal ou d'un bail, dans l'ordre : titre ou corps (b, c) ; « les lieux sont occupés par » dans
    le contexte d'un procès-verbal ; formule faible (« requérant », « assisté de ») après une page ainsi retenue."""
    found: list[int] = []
    for number in sorted(by_number):
        page = by_number[number]
        if (
            page["pv_or_lease"] is True
            or (page["occupancy_formula"] is True and bool(_report_contexts(by_number, number)))
            or (page["pv_weak_formula"] is True and found[-1:] == [number - 1])
        ):
            found.append(number)
    return found


def weak_formula_context_codes(examined: Sequence[Mapping[str, object]], number: int) -> list[str]:
    """Code du contexte qui fait d'une formule faible sur la page ``number`` une page de procès-verbal (page précédente
    retenue, ``annex_reading``) ; vide si la page ne porte pas de formule faible, hors contexte, ou sans indicateurs."""
    pages = _text_pages(examined)
    by_number = {int(str(page["page"])): page for page in pages or []}
    page = by_number.get(number)
    if page is None or page["pv_weak_formula"] is not True or number - 1 not in _pv_or_lease_numbers(by_number):
        return []
    return ["weak_formula_with_report:previous_page"]


def annex_reading(examined: Sequence[Mapping[str, object]]) -> dict[str, object]:
    """Lecture des annexes tirée des pages examinées (tous passages) ; vide si une page de texte n'a pas ses
    indicateurs (lecture commencée avant ce contrôle) : la publication refuse alors par défaut. Une page porte un
    procès-verbal ou un bail par son titre ou son corps (b, c), par « les lieux sont occupés par » dans le contexte
    d'un procès-verbal (c ou « commissaire de justice » sur elle ou sur la page précédente), ou par une formule faible
    (« requérant », « assisté de ») quand la page précédente en porte un."""
    pages = _text_pages(examined)
    if pages is None:
        return {}
    by_number = {int(str(page["page"])): page for page in pages}
    numbers = {key: sorted(int(str(page["page"])) for page in pages if page[key] is True) for key in PAGE_INDICATOR_KEYS}
    pv_or_lease = _pv_or_lease_numbers(by_number)
    headings = [
        number
        for number in numbers["annex_heading"]
        if not (by_number[number]["table_of_contents"] is True and number <= TABLE_OF_CONTENTS_PAGES)
    ]
    return {
        "first_annex_page": headings[0] if headings else None,
        "pv_or_lease_pages": pv_or_lease,
        "named_occupant_pages": numbers["named_occupant"],
    }


def page_number(value: object) -> int | None:
    """Numéro de page lu dans une lecture JSON : un entier, « 2.0 » compris (le moteur TypeScript ne peut pas le
    distinguer de « 2 » et la base le lit comme 2 : mêmes cas des trois côtés), jamais un booléen ni « 2.5 »."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if isinstance(value, float) and not value.is_integer():
        return None
    return int(value)


def _page_list(value: object) -> list[int] | None:
    if not isinstance(value, list):
        return None
    pages = [page_number(page) for page in value]
    return None if any(page is None for page in pages) else [page for page in pages if page is not None]


def source_page_in_pv_or_lease(reading: object, source_page: object, quote: object) -> bool:
    """La valeur vient-elle d'une annexe procès-verbal ou bail, ou dans le doute ? Page source inconnue, lecture des
    annexes absente ou illisible : oui (refus par défaut)."""
    page = page_number(source_page)
    if page is None or not isinstance(reading, Mapping):
        return True
    first = reading.get("first_annex_page", False)
    if first is not None:
        first_page = page_number(first)
        if first_page is None or first_page <= page:
            return True
    annexes = _page_list(reading.get("pv_or_lease_pages"))
    named = _page_list(reading.get("named_occupant_pages"))
    if annexes is None or named is None or any(item <= page for item in annexes) or page in named:
        return True
    text = quote if isinstance(quote, str) else ""
    return _LEASE_PARTY_RE.search(text) is not None or _NAMED_OCCUPANT_RE.search(text) is not None


# Champs dont une autre valeur lue sur une page de procès-verbal, de bail ou d'occupant nommé ne bloque pas une valeur
# de la même pièce ; jamais l'occupation (revue de sécurité du 30/11/2026 : toute valeur d'occupation de la pièce
# bloque, quelle que soit sa page).
OTHER_VALUE_PAGE_FIELDS = ("surface_m2", "land_surface_m2", "rooms_count", "starting_price_eur")


def page_excluded_from_piece(reading: object, page: object, fact_key: object) -> bool:
    """Une autre valeur de ce champ lue sur cette page de la pièce ne contredit pas une valeur de la même pièce
    (« autre valeur dans la pièce », « autre fait du message ») : champ numérique (``OTHER_VALUE_PAGE_FIELDS``, jamais
    l'occupation), lecture des annexes présente et lisible, et page d'un procès-verbal ou d'un bail
    (``pv_or_lease_pages``) ou d'un occupant nommé (``named_occupant_pages``). Une autre page d'annexe (attestation
    Carrez des diagnostics) compte toujours. Même règle que
    ``app_private.information_agent_auto_publication_excluded_page`` (base) et ``pageExcludedFromPiece`` (moteur
    TypeScript), mêmes cas de test."""
    number = page_number(page)
    if fact_key not in OTHER_VALUE_PAGE_FIELDS or number is None or not 1 <= number <= 1000:
        return False
    if not isinstance(reading, Mapping) or "first_annex_page" not in reading:
        return False
    annexes = _page_list(reading.get("pv_or_lease_pages"))
    named = _page_list(reading.get("named_occupant_pages"))
    if annexes is None or named is None:
        return False
    return number in annexes or number in named

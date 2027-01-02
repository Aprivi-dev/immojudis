"""Référence cadastrale du bien vendu, lue dans le texte déjà enregistré des pièces de la vente : règles pures.

Une parcelle fausse est pire qu'une parcelle absente : au moindre doute, :func:`read_document_parcels` ne rend aucune
référence, seulement le code du motif. Une désignation est retenue quand :

1. elle est écrite dans une pièce qui décrit le bien vendu (:data:`READ_DOCUMENT_TYPES`) ;
2. elle suit « cadastré », « au cadastre » ou « références cadastrales », ou s'écrit « section … n° … » (« sect. » aussi) ;
3. un signe positif dit qu'elle est celle du bien vendu (``src.sold_property_designation``) : la phrase a un bien pour sujet,
   et se trouve dans une rubrique de désignation, nomme la vente, ou se retrouve dans deux pièces de types différents ;
4. ni la phrase ni les 250 caractères qui précèdent ne parlent d'une origine de propriété, d'une ancienne référence, d'une
   division, d'un voisin ou d'une servitude (elle est alors laissée de côté, sans empêcher d'en retenir une autre).

Une référence sans signe positif, « la parcelle AC 5 » ou « la parcelle n° 13 » ne prouvent rien : elles contredisent
seulement une désignation qui ne les contient pas.

Une seule des situations suivantes, n'importe où dans ces pièces, et la vente n'a aucune référence : plusieurs lots de vente,
une partie de parcelle, une référence illisible ou coupée, une autre commune à côté, un nombre de parcelles annoncé
différent du nombre lu, plus de douze parcelles, deux désignations ou deux contenances totales différentes.

La grammaire des numéros (listes, suites « 12 à 15 », préfixe de commune fusionnée) est celle de
``src.cadastre_references`` et les contenances celles de ``src.land_parcels`` : ce module borne seulement le passage à leur
donner.

Cette lecture est sans IA. ``src.document_parcels_ai`` demande ensuite à un modèle si chaque désignation lue ici est celle du
bien vendu ; le seul motif qu'il peut lever est :data:`UNPROVEN`. Il porte la version commune : changer une règle ici, c'est
changer ``READING_VERSION`` là-bas et dans la vue de la base (test ``tests/test_document_parcels_pass.py``).
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Iterator, Sequence
from dataclasses import dataclass, field, replace
from itertools import pairwise
from typing import TYPE_CHECKING, Literal

from src.cadastre_references import ParcelRef, parse_cadastral_references
from src.commune_insee import arrondissement_from_postal_code
from src.land_parcels import COPROPERTY_RE, PARTIAL_REFERENCE_RE, CadastralAmount, cadastral_amounts
from src.occupancy_statements import fold
from src.pdf_document_types import (
    PDF_ANNOUNCE_GROUP,
    PDF_CONDITIONS_GROUP,
    PDF_DESCRIPTION_GROUP,
    canonical_document_type,
)
from src.position_quality import starts_with_a_street
from src.reference_data.names import arrondissement_number, commune_lookup_name, normalize_commune_name
from src.sold_lot import (
    MOST_LOTS_OF_A_SALE,
    sale_lot_letters_named,
    sale_lot_numbers_named,
    sale_lot_ordinals_named,
)
from src.sold_property_designation import (
    NEUTRAL,
    OTHER_MATTER,
    SOLD_PROPERTY,
    Rubric,
    Title,
    describes_a_property,
    names_the_sale,
    rubric_after,
    titles,
)

if TYPE_CHECKING:
    from src.document_reading import ReadingDocument

MAX_PARCELS = 12
FOUND = "found"
# Des références sont lues, rien ne dit qu'elles sont celles du bien vendu.
UNPROVEN = "unproven_reference"

# Exclus : bail, diagnostics, titre de propriété, copropriété, procédure, et « cadastre » (un relevé de propriété liste
# les autres biens d'une personne).
READ_DOCUMENT_TYPES = PDF_DESCRIPTION_GROUP | PDF_CONDITIONS_GROUP | PDF_ANNOUNCE_GROUP

SEGMENT_CHARS = 400
CONTEXT_CHARS = 250
_LONGEST_SENTENCE_CHARS = 600
_LONGEST_DETAIL_CHARS = 90
_PAGE_FOOT_CHARS = 40


@dataclass(frozen=True)
class SaleContext:
    """Ce que la règle lit sur la vente. ``multi_lot`` : l'annonce a plusieurs lots, même si celui de la vente est connu."""

    city: str | None
    postal_code: str | None
    multi_lot: bool


@dataclass(frozen=True)
class DocumentParcels:
    """Les parcelles retenues et la page qui les prouve ; jamais la phrase, qui peut contenir un nom."""

    refs: tuple[ParcelRef, ...]
    total_area_m2: int | None
    document_type: str
    document_url: str
    page_number: int


@dataclass(frozen=True)
class ReadDesignation:
    """Une désignation lue dans une pièce, et ce qu'elle peut prouver."""

    parcels: DocumentParcels
    document_index: int
    # Position dans le texte de la page.
    start: int
    # Un bien est le sujet de la phrase, et (``sold``) la pièce dit à cet endroit qu'il s'agit du bien vendu.
    proves: bool = False
    sold: bool = False
    # Il ne manque que ce lien : rien dans la rubrique ne parle d'un autre bien, d'une ancienne référence ou d'une partie.
    provable: bool = False
    # Elle ne touche pas le bord d'une page sans texte (blanche, photo, illisible), où elle pourrait se poursuivre.
    complete: bool = True
    areas_contradict: bool = False


@dataclass(frozen=True)
class RuleReading:
    """Le résultat de la règle, et toutes les désignations lues, celles d'un voisin ou d'une ancienne référence comprises."""

    outcome: str
    parcels: DocumentParcels | None = None
    designations: tuple[ReadDesignation, ...] = ()

    @property
    def is_open(self) -> bool:
        """La règle a retenu une référence, ou n'a pas su la prouver ; tout autre motif est définitif."""
        return self.outcome == FOUND or (self.outcome == UNPROVEN and any(read.provable for read in self.designations))


@dataclass
class _Designation:
    """Une désignation lue d'un trait : ses parcelles, leurs contenances, et le motif qui la rend douteuse."""

    start: int
    end: int
    refs: list[ParcelRef] = field(default_factory=list)
    areas: list[int] = field(default_factory=list)
    written_total: int | None = None
    # Faux : « parcelle AC 5 », écrite sans « cadastré » ni « section ». Elle ne prouve rien, mais contredit les autres si
    # elle cite une parcelle de plus.
    proves: bool = True
    problem: str | None = None

    def total_area(self) -> int | None:
        """Le total écrit, sinon la somme quand chaque parcelle a sa contenance."""
        if self.written_total is not None:
            return self.written_total
        return sum(self.areas) if len(self.areas) == len(self.refs) else None

    def areas_contradict(self) -> bool:
        return (
            self.written_total is not None
            and len(self.refs) > 1
            and len(self.areas) == len(self.refs)
            and sum(self.areas) != self.written_total
        )


def read_document_parcels(sale: SaleContext, documents: Sequence[ReadingDocument]) -> RuleReading:
    """Les parcelles du bien vendu, ou le motif pour lequel aucune référence n'est retenue."""
    described = described_documents(documents)
    if not described:
        return RuleReading("no_document")
    if sale.multi_lot or _names_several_sale_lots(
        text for _, document in described for text in document.pages.values()
    ):
        return RuleReading("several_lots")

    kept: list[ReadDesignation] = []
    refused: list[ReadDesignation] = []
    for document_type, document in described:
        for page in _pages(document_type, document):
            for found in (*_designations(page.text), *_parcels_without_section(page.text)):
                before, after = page.around(found)
                sentence = before + page.text[found.start : found.end] + after
                read = ReadDesignation(
                    DocumentParcels(
                        tuple(sorted(found.refs)), found.total_area(), document_type, str(document.url), page.number
                    ),
                    document.index,
                    found.start,
                )
                replaced = bool(_REPLACED_AFTER.match(fold(after)))
                # Illisible, même à côté d'un voisin : la référence du bien est peut-être celle-là.
                unreadable = found.problem == "unreadable_reference"
                if replaced or (not unreadable and _is_refused(page, found, before, after)):
                    refused.append(read)
                    continue
                problem = found.problem or _problem_around(sale, page, found, before, sentence)
                if problem:
                    return RuleReading(problem)
                kept.append(_with_what_it_proves(sale, page, found, before, sentence, read))
    designations = (*kept, *refused)
    proofs = _proofs(kept)
    if not proofs:
        outcome = UNPROVEN if kept else "refused_context" if refused else "no_reference"
        return RuleReading(outcome, designations=designations)
    outcome, parcels = retained_parcels(proofs, kept)
    return RuleReading(outcome, parcels, designations)


def retained_parcels(
    proofs: Sequence[ReadDesignation], others: Iterable[ReadDesignation]
) -> tuple[str, DocumentParcels | None]:
    """Les parcelles que toutes les preuves donnent et qu'aucune autre désignation ne complète, ou le motif du refus."""
    retained = proofs[0].parcels.refs
    if any(proof.parcels.refs != retained for proof in proofs) or any(
        not is_among(ref, retained) for other in others for ref in other.parcels.refs
    ):
        return "references_disagree", None
    totals = {proof.parcels.total_area_m2 for proof in proofs} - {None}
    if len(totals) > 1 or any(proof.areas_contradict for proof in proofs):
        return "areas_disagree", None
    # La page qui écrit aussi la contenance prouve davantage ; à égalité, la première lue.
    return FOUND, max((proof.parcels for proof in proofs), key=lambda parcels: parcels.total_area_m2 is not None)


def _proofs(kept: Sequence[ReadDesignation]) -> list[ReadDesignation]:
    """Les désignations du bien vendu ; à défaut, celles que deux pièces de types différents écrivent."""
    candidates = [read for read in kept if read.proves]
    sold = [read for read in candidates if read.sold]
    return sold or (candidates if len({read.parcels.document_type for read in candidates}) > 1 else [])


def described_documents(documents: Sequence[ReadingDocument]) -> list[tuple[str, ReadingDocument]]:
    """Les pièces qui décrivent le bien vendu, avec leur type ; les autres ne sont jamais lues."""
    return [
        (document_type, document)
        for document in documents
        if (document_type := canonical_document_type(document.document_type, label=document.label, url=document.url))
        in READ_DOCUMENT_TYPES
        and (document.url or "").startswith(("http://", "https://"))
    ]


# --- pages et rubriques ----------------------------------------------------------------------------------------------


@dataclass(frozen=True)
class _Page:
    number: int
    text: str
    previous: str
    is_last: bool
    following: str
    titles: Sequence[Title]
    opening: Rubric

    def rubric(self, position: int) -> Rubric:
        rubric = self.opening
        for title in self.titles:
            if title.end <= position:
                rubric = rubric_after(rubric, title)
        return rubric

    def scope(self, position: int) -> str:
        """Le texte avant ``position`` depuis la dernière désignation ouverte, fin de la page précédente comprise."""
        opened = [title.end for title in self.titles if title.end <= position and title.rubric == SOLD_PROPERTY]
        return self.text[opened[-1] : position] if opened else f"{self.previous} {self.text[:position]}"

    def is_whole(self, found: _Designation) -> bool:
        """Faux quand la désignation touche un bord de la page et que la page de ce côté n'a pas de texte."""
        before = _PAGE_HEAD.sub("", self.text[: found.start], count=1)
        after = _PAGE_FOOT.sub("", self.text[found.end :])
        starts_here = bool(_sentence_start(before)) or any(title.end <= found.start for title in self.titles)
        ends_here = (
            found.written_total is not None
            or bool(_SENTENCE_FINISHED.search(after))
            or any(title.start >= found.end for title in self.titles)
        )
        return (starts_here or self.number == 1 or bool(self.previous)) and (
            ends_here or self.is_last or bool(self.following)
        )

    def around(self, found: _Designation) -> tuple[str, str]:
        """La phrase avant (250 caractères au moins) et la phrase après."""
        before = self.scope(found.start)[-_LONGEST_SENTENCE_CHARS:]
        before = before[min(_sentence_start(before), max(0, len(before) - CONTEXT_CHARS)) :]
        after = self.text[found.end : found.end + CONTEXT_CHARS]
        if _FORMER_REFERENCE_AFTER.match(after):
            return before, ""
        sentence_end = _SENTENCE_END.search(after)
        return before, after[: sentence_end.start() + 1] if sentence_end else after

    def said_next(self, found: _Designation) -> str:
        """Les phrases suivantes qui parlent encore de la désignation (« Cette parcelle… »), page suivante comprise."""
        text = f"{_PAGE_FOOT.sub('', self.text[found.end :])} {_PAGE_HEAD.sub('', self.following)}"
        _, *sentences = _SENTENCE_END.split(text[:_LONGEST_SENTENCE_CHARS])
        said, another_opened = [], False
        for sentence in sentences:
            speaks = _SPEAKS_OF_THE_SAME.match(fold(sentence))
            # Après une autre désignation, « cette parcelle » est l'autre ; « ces parcelles » les reprend toutes.
            if speaks and (speaks["several"] or not another_opened):
                said.append(sentence)
            another_opened = another_opened or bool(_ANCHOR.search(sentence) or _SECTION.search(sentence))
        return ". ".join(said)


def _pages(document_type: str, document: ReadingDocument) -> Iterator[_Page]:
    # Une annonce ne décrit que le bien vendu.
    rubric = SOLD_PROPERTY if document_type in PDF_ANNOUNCE_GROUP else NEUTRAL
    previous_number = None
    for number, text in sorted(document.pages.items()):
        if previous_number is not None and number != previous_number + 1 and rubric == SOLD_PROPERTY:
            rubric = NEUTRAL  # un titre manque peut-être avec la page
        page = _Page(
            number,
            text,
            document.pages.get(number - 1, ""),
            number == max(document.pages),
            document.pages.get(number + 1, ""),
            titles(text),
            rubric,
        )
        yield page
        rubric, previous_number = page.rubric(len(text)), number


_PAGE_NUMBER = r"(?:page\s*)?\d{1,4}(?:\s*(?:/|sur)\s*\d{1,4})?"
_PAGE_HEAD = re.compile(rf"^\W*{_PAGE_NUMBER}\W+", re.I)
_PAGE_FOOT = re.compile(rf"(?:^|\s)[-–—\s]*{_PAGE_NUMBER}\W*$", re.I)
# Après la désignation : des mots puis un point, ou un point puis une autre phrase. « n° 12. » seul peut se poursuivre.
_SENTENCE_FINISHED = re.compile(r"[^\W\d_]{2}[^.;!?]*[.;!?]|[.;!?]\s+[A-ZÀ-Ý«]")
_ABBREVIATION = re.compile(r"\b(?:av|bd|bld|st|ste|m|mme|me|n|art|ch|rte|pl|imp|all|r|sect)$", re.I)  # « 3 av. Foch »


def _sentence_start(before: str) -> int:
    ends = [
        match.end() for match in _SENTENCE_END.finditer(before) if not _ABBREVIATION.search(before[: match.start()])
    ]
    return ends[-1] if ends else 0


def _with_what_it_proves(
    sale: SaleContext, page: _Page, found: _Designation, before: str, sentence: str, read: ReadDesignation
) -> ReadDesignation:
    """``read``, avec ce que la phrase et la rubrique disent du bien désigné."""
    lead = before[_sentence_start(before) :]
    rubric = page.rubric(found.start)
    whole = found.proves and rubric != OTHER_MATTER and not (page.following and _reaches_the_bottom(page, found))
    return replace(
        read,
        proves=whole and describes_a_property(lead, commune_lookup_name(sale.city)),
        sold=rubric == SOLD_PROPERTY or names_the_sale(lead),
        provable=whole and not _rubric_speaks_of_another_matter(sale, page.scope(found.start), sentence),
        complete=page.is_whole(found),
        areas_contradict=found.areas_contradict(),
    )


# --- lots de la vente ------------------------------------------------------------------------------------------------

_COUNT = r"(?:deux|trois|quatre|cinq|six|sept|huit|neuf|dix|[2-9]|1\d)"
_SOLD_IN_LOTS = re.compile(
    r"\b(?:vente|vendue?s?|adjudication|encheres|adjugee?s?)\b(?:(?!divis)[^.;]){0,80}"
    rf"\ben {_COUNT} lots\b|\b{_COUNT} lots (?:distincts|separes|de vente)\b"
)
_LOT_IN_WORDS = re.compile(r"\blots? (?:n[°o]? ?|numero )?(un|deux|trois|quatre|cinq|i{1,3}|iv|v)\b(?! lots?\b)")
_WORDS_OF_LOTS = {"un": "i", "deux": "ii", "trois": "iii", "quatre": "iv", "cinq": "v"}
_LOT_HEADING = re.compile(r"\blot\s+(?:n\s*[°ºo]\s*|num[ée]ro\s+)?(?P<number>\d{1,3})\s*[:–—-]\s*", re.I)
# Une maison ou une référence propre : le lot est un bien de la vente, pas un lot de copropriété.
_A_PROPERTY_OF_ITS_OWN = re.compile(
    r"\W*(?:une?\s+)?(?:maison|villa|pavillon|terrain|immeuble|parcelle)|.*\bcadastr", re.I | re.S
)
_IN_CO_OWNERSHIP = re.compile(
    r"copropriete|etat descriptif|tantiemes|milliemes|parties communes|ensemble immobilier|volume"
)


def _names_several_sale_lots(pages: Iterable[str]) -> bool:
    numbers: set[int] = set()
    letters: set[str] = set()
    words: set[str] = set()
    headed: set[int] = set()
    co_ownership = False
    for text in pages:
        folded = fold(text)
        if sale_lot_ordinals_named(text) or _SOLD_IN_LOTS.search(folded) or _heads_a_lot_with_its_own_property(text):
            return True
        letters |= sale_lot_letters_named(text)
        words |= {_WORDS_OF_LOTS.get(word, word) for word in _LOT_IN_WORDS.findall(folded)}
        headed |= {int(match["number"]) for match in _LOT_HEADING.finditer(text)}
        co_ownership = co_ownership or bool(_IN_CO_OWNERSHIP.search(folded))
        # « Lot n° 1 : un appartement, lot n° 2 : une cave » dans une page de copropriété : des lots de copropriété.
        if not COPROPERTY_RE.search(text):
            numbers |= {number for number in sale_lot_numbers_named(text) if number <= MOST_LOTS_OF_A_SALE}
    return any(len(named) > 1 for named in (numbers, letters, words)) or (len(headed) > 1 and not co_ownership)


def _heads_a_lot_with_its_own_property(text: str) -> bool:
    """« Lot n° 1 : maison cadastrée… Lot n° 2 : » : deux biens, même si la page parle aussi de tantièmes."""
    headings = list(_LOT_HEADING.finditer(text))
    return any(
        heading["number"] != following["number"]
        and _A_PROPERTY_OF_ITS_OWN.match(text[heading.end() : following.start()])
        for heading, following in pairwise(headings)
    )


# --- où commence une désignation -------------------------------------------------------------------------------------

_NUMBER_WORD = r"(?i:\bn\s*[°ºo*]\s*(?:s(?!\d))?(?![a-zà-ÿ])|\bnum[ée]ros?\b|\bnos\b)\s*[.:]?\s*"
# Abréviations et mots de deux lettres qu'un numéro suit sans désigner une parcelle (« RD 12 », « ET 14 »).
_NOT_A_BARE_SECTION = r"(?!(?:ET|DE|DU|LA|LE|EN|AU|OU|UN|IL|SA|SE|CE|N|M|NO|RN|RD|CD|CR|VC|RC|RG|PV|CC|BP|CS|TF|TJ|TGI|KM|EP|DP|PC)(?![A-Za-z]))"
# « section », ou « sect. » ; « secton » et « secteur » n'en sont pas.
_SECTION_WORD = r"(?i:\b(?:sections?|sect(?![a-zà-ÿ])\.?))"
_GROUP = (
    r"(?:(?i:parcelles?|cadastr[ée]e?s?)\s+){0,3}(?:(?i:pr[ée]fixe)\s*:?\s*)?(?:(?P<prefix>\d{3})\s+)?"
    rf"(?P<word>{_SECTION_WORD}\s*:?\s*)?(?:(?P<inner_prefix>\d{{3}})\s*)?"
    rf"(?P<code>(?(word)(?:0?[A-Za-z]|[A-Za-z]{{2}})|{_NOT_A_BARE_SECTION}(?:0?[A-Z]|[A-Z]{{2}})))(?![A-Za-zÀ-ÿ'’])"
    rf"\s*[,:.\-–]?\s*(?:(?i:parcelles?|sous\s+les?)\s*)?(?P<number_word>{_NUMBER_WORD})?(?=\d)"
)
_GROUP_HERE = re.compile(_GROUP)
_GROUP_ANYWHERE = re.compile(rf"(?<![A-Za-zÀ-ÿ0-9'’]){_GROUP}")
_ANCHOR = re.compile(r"(?i:\bcadastr[ée]e?s?\b|\bau\s+cadastre\b|\br[ée]f[ée]rences?\s+cadastrales?\b)")
# « Bâtiment A 12 », « zone UB 3 » : la lettre n'est pas une section.
_OTHER_LETTER_BEFORE = re.compile(
    r"\b(?:b[âa]t(?:iment)?|esc(?:alier)?|porte|lots?|hall|zone|type|classe|article|annexe|page|appartement)\.?\s*$",
    re.I,
)
# Sans le mot « section », seuls ces mots séparent « cadastré » de la lettre : une liaison ou un en-tête de tableau.
_CADASTRE_TO_LETTER = re.compile(
    r"[\s:,(–-]*(?:(?:de\s+la\s+(?:mani[èe]re|fa[çc]on)\s+suivante|(?:ainsi|comme)\s+(?:suit|qu'il\s+suit)|sous|les?|la|et"
    r"|(?:de\s+)?ladite\s+commune|r[ée]f[ée]rences?|pr[ée]fixe|sections?|sect|parcelles?|n\s*[°º]|nos?|num[ée]ros?"
    r"|lieu[x]?-?\s?dits?|adresse|nature|surface|superficie|contenance|ha|a|ca|m²)(?![a-zà-ÿ])[\s:,;()/|.–-]*)*",
    re.I,
)
# Un numéro mal reconnu : « n" 12 », « l2 », « I3 », « 1O2 », « 12' ».
_GARBLED_NUMBER = (
    r"(?:(?i:n)\s?[°º]\s?[A-Z]\s?\d{1,3}(?!\d)|(?i:n)\s?(?![°ºo*]\s*\d)[^\sA-Za-zÀ-ÿ0-9.,;:)]{1,2}\s*\w{0,3}\d"
    rf"|(?:{_NUMBER_WORD})?(?:[lIiOo|!]{{1,2}}\s?\d{{1,3}}|\d{{1,3}}[lIOo|!]\d{{0,2}}|\d{{1,4}}['’\"])(?![A-Za-zÀ-ÿ]))"
)
_CODE = r"(?:0?[A-Z]{1,2}|[A-Z]\s[A-Z]|[A-Z]\d)"
_GARBLED_DESIGNATION = re.compile(
    rf"{_SECTION_WORD}\s*:?\s*(?:\d{{3}}\s*)?{_CODE}\s*[,:.–-]?\s*(?:(?i:parcelles?|sous\s+les?)\s*)?{_GARBLED_NUMBER}"
)
# « cadastrée secton AB » : le mot « section » mal écrit.
_GARBLED_AFTER_CADASTRE = re.compile(
    rf"\W*(?!(?i:sections?\b|sect\b))(?i:sec?[a-zé]{{0,6}})\W*{_CODE}\b|[\s:,]*(?:{_CODE}\s*)?{_GARBLED_NUMBER}"
)
_GARBLED_IN_LIST = re.compile(rf"[\s,;.]*(?:\bet\b\s*)?(?:(?i:parcelles?)\s+)?(?:{_CODE}\s+)?{_GARBLED_NUMBER}")
# Désignations que la grammaire ne lit pas : numéro avant la section, section en chiffres, « section AB et AC n° 12 ».
_UNREAD_DESIGNATION = re.compile(
    rf"\W*(?:(?i:sous\s+les?\s+)?{_NUMBER_WORD}\d|{_SECTION_WORD}\s*(?:{_NUMBER_WORD})?(?!\d{{3}}\s*[A-Z]|0[A-Z])\d"
    rf"|{_SECTION_WORD}\s+[A-Z]{{1,2}}\s*(?:,|(?i:et)\b)\s*[A-Z]{{1,2}}\b)"
)
# « même section, numéro 13 », « section AB numéro treize ».
_NUMBER_LEFT_OUT = re.compile(
    rf"(?i:\bm[êe]mes?\s+sections?)\W{{0,3}}(?:(?i:sous\s+les?)\s+)?(?:{_NUMBER_WORD}|\d)"
    rf"|{_SECTION_WORD}\s*:?\s*[A-Z]{{1,2}}\W{{0,3}}(?:(?i:sous\s+les?)\s+)?{_NUMBER_WORD}"
    r"(?i:un|deux|trois|quatre|cinq|six|sept|huit|neuf|dix|onze|douze|treize|quatorze|quinze|seize|vingt|trente|quarante"
    r"|cinquante|soixante|cent|mille)\b"
)
# « Section AB : 12. Section AC : 7. » : la liste continue après le point.
_NEXT_LISTED_SECTION = re.compile(
    rf"\s*\.\s*(?=(?P<word>{_SECTION_WORD}\s*)?[A-Z]{{1,2}}\s*:\s*\d{{1,4}}\s*(?:[.,;]|$|et\b|pour\b))"
)
_SECTION_WITHOUT_NUMBER = re.compile(rf"{_SECTION_WORD}\s+{_NOT_A_BARE_SECTION}[A-Z]{{1,2}}\b(?!\s*[°º])")


def _designations(text: str) -> Iterator[_Designation]:
    amounts = cadastral_amounts(text)
    position = 0
    for start, kind in sorted(_designation_starts(text).items()):
        if kind == "unreadable":
            yield _Designation(start, start, problem="unreadable_reference")
        if kind == "unreadable" or start < position:
            continue
        found = _read_designation(text, start, amounts)
        position = max(found.end, start + 1)
        found.proves = kind == "designation"
        yield found


def _parcels_without_section(text: str) -> Iterator[_Designation]:
    """« La parcelle n° 13 est vendue avec » : ne prouve rien, mais dit qu'une autre parcelle est en cause."""
    for match in _PARCEL_WITHOUT_SECTION.finditer(text):
        yield _Designation(match.start(), match.end(), [ParcelRef("", str(int(match["number"])))], proves=False)


def is_among(ref: ParcelRef, retained: Sequence[ParcelRef]) -> bool:
    return ref in retained or (not ref.section and ref.number in {other.number for other in retained})


def _designation_starts(text: str) -> dict[int, Literal["designation", "mention", "unreadable"]]:
    """Où une parcelle est citée : désignation au cadastre, simple mention (« parcelle AC 5 »), ou désignation illisible."""
    starts: dict[int, Literal["designation", "mention", "unreadable"]] = {}
    for match in _GROUP_ANYWHERE.finditer(text):
        if match["word"] and match["number_word"]:
            starts[match.start()] = "designation"
        elif _CADASTERED.search(match.group()) and match["code"].isupper():
            starts[match.start()] = "designation"
        elif _PARCEL_WORD.match(match.group()) or (match["word"] and match["code"].isupper()):
            starts[match.start()] = "mention"
    for match in _NUMBER_LEFT_OUT.finditer(text):
        starts[match.start()] = "unreadable"
    for match in _GARBLED_DESIGNATION.finditer(text):
        starts[match.start()] = "unreadable"
    for anchor in _ANCHOR.finditer(text):
        group = _first_group(text, anchor.end())
        unread = _UNREAD_DESIGNATION.match(text[anchor.end() : anchor.end() + SEGMENT_CHARS])
        garbled = _GARBLED_AFTER_CADASTRE.match(text, anchor.end())
        if unread or garbled or (group is not None and _SECTION_WITHOUT_NUMBER.search(text[anchor.end() : group])):
            starts.setdefault(anchor.end(), "unreadable")
        elif group is not None:
            starts.setdefault(group, "designation")
            if starts[group] == "mention":
                starts[group] = "designation"
    return starts


def _first_group(text: str, start: int) -> int | None:
    for match in _GROUP_ANYWHERE.finditer(text, start, start + SEGMENT_CHARS):
        if match["word"]:
            if match["number_word"] or match["code"].isupper():
                return match.start()
            continue
        if _CADASTRE_TO_LETTER.fullmatch(text, start, match.start()):
            return match.start()
    return None


_PARCEL_WITHOUT_SECTION = re.compile(rf"(?i:\bparcelles?)\s+{_NUMBER_WORD}(?P<number>\d{{1,4}})(?![\d/])")
# « AA n° 12, anciennement section E n° 717 » : l'ancienne référence est lue à part, et refusée.
_FORMER_REFERENCE_AFTER = re.compile(
    rf"\s*[,(]?\s*(?:anciennement|ex)[\s-]+(?:cadastr[ée]e?s?\s+)?(?=(?:{_SECTION_WORD}\s+)?[A-Z]{{1,2}}\s*(?:{_NUMBER_WORD})?\d)"
)
_CADASTERED = re.compile(r"cadastr", re.I)
_PARCEL_WORD = re.compile(r"parcelles?\b", re.I)
_SECTION = re.compile(_SECTION_WORD)
_LOT_OR_DEED = re.compile(r"\b(?:lots?|volume)\b", re.I)
_SENTENCE_END = re.compile(r"(?<!\b[Ss]ect)[.!?;]\s+(?=[A-ZÀ-Ý«])")


# --- lecture d'une désignation ---------------------------------------------------------------------------------------

_PARCEL_NUMBER = re.compile(
    rf"(?P<number_word>{_NUMBER_WORD})?(?P<number>\d{{1,4}})(?!\d|[./]\d|,\d{{1,2}}\s*(?:m|%|€))"
    r"(?!\s*(?:m²|m2\b|m\b|€|%|euros?\b|h\b|er\b|[èe]re\b|e\b|[èe]me\b|nde?\b|bis\b|ter\b|quater\b))",
    re.I,
)
_RANGE = re.compile(r"\s+(?:à|À|au)\s+(?=\d|n\s*[°º])")
_SEPARATOR = re.compile(r"\s*(?P<mark>[,;|•&+]|[-–—]|\bet\b|\bainsi\s+que\b)?\s*(?:\bet\b\s*)?", re.I)
_MONTH = r"(?:janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[ûu]t|septembre|octobre|novembre|d[ée]cembre)"
_DATE = re.compile(rf"\d{{1,2}}\s*(?:{_MONTH}\b|/\d{{1,2}}/\d{{2}}|\.\d{{1,2}}\.\d{{2}})", re.I)
_YEAR = re.compile(r"(?:19|20)\d\d")  # « n° 12, 2026 » : une année plutôt qu'une parcelle
# Ce qui peut suivre le dernier numéro d'une liste sans « n° » : sinon « 12 et 3 caves » donnerait la parcelle 3.
_AFTER_LISTED_NUMBER = re.compile(
    r"\s*(?:$|[,;:.()«»\"|•]|[-–—]\s*\D|(?:et|à|au|pour|d['’]une|de\s+la|du\s+plan|lieu|contenance|surface|superficie|sections?|sect|total"
    r"|soit|formant|sise?s?|situ[ée]e?s?|le\s+tout|ainsi|sur|dudit|ladite)(?![a-zà-ÿ]))",
    re.I,
)
_PARTIAL_AFTER = re.compile(r"^[\s,;(]*(?:pour|en)\s+partie\b", re.I)
_M2 = r"(?P<area>\d[\d .]{0,8}?)\s*m(?:²|2\b)"
_LAND_M2 = re.compile(rf"[^\d;]{{0,60}}\b(?:contenance|pour)(?:\s+(?:cadastrale|totale))*\s*(?:de|:)?\s*{_M2}", re.I)
_SAME_IN_M2 = re.compile(rf"\s*,?\s*\(?\s*(?:soit\s+)?{_M2}\s*\)?", re.I)
_SECTION_FOLLOWS = re.compile(
    rf"\s*(?:[,;]|\bet\b)?\s*(?:et\s+)?(?:(?:sous[- ]?)?total\s+)?(?:de\s+la\s+)?{_SECTION_WORD}(?![a-zà-ÿ])", re.I
)
_LIST_AFTER_PERIOD = re.compile(
    r"\s*\.\s*\d{1,4}\s*(?:,|\bet\b)\s*\d{1,4}\b", re.I
)  # « 12. 13 et 14 » : virgule mal lue
_ONE_DIGIT_AND_COMMA = re.compile(r"(?<!\d)\d,\d(?!\d)")  # « n° 1,2 » : 1 et 2, ou 12 mal lu
# « et n° 13 », « et dépendances situées sur la 13 »
_ANOTHER_NUMBER = re.compile(rf"(?:{_NUMBER_WORD}|\b(?:la|les)\s+)\d{{1,4}}(?![\d/])(?=\s*(?:\W|$|et\b|lieu|pour\b))")
_STARTS_WITH_A_NUMBER = re.compile(rf"\W*(?:et\s+)?(?:{_NUMBER_WORD})?\d", re.I)
_SAME_DESIGNATION_CHARS = 150


def _read_designation(text: str, start: int, amounts: Sequence[CadastralAmount]) -> _Designation:
    found = _Designation(start, start)
    position, separated = start, True
    prefixes: set[str] = set()
    while group := _GROUP_HERE.match(text, position):
        if not (separated or group["word"]) or not (group["code"].isupper() or group["number_word"]):
            break
        if not found.refs:
            # « Une partie de la parcelle cadastrée section AB… » : ces mots appartiennent à ce qui précède.
            found.start = min(group.start(name) for name in ("prefix", "word", "inner_prefix", "code") if group[name])
        after_two_letters = bool(found.refs) and len(found.refs[-1].section) == 2
        if not group["word"] and (group["code"] in {"I", "O"} or (after_two_letters and len(group["code"]) == 1)):
            found.problem = "unreadable_reference"  # « AB n° 12, I3 et B4 » : un chiffre mal reconnu
            break
        prefix = group["prefix"] or group["inner_prefix"] or "000"
        prefixes.add(prefix)
        numbers, position, separated = _read_numbers(text, group.end(), amounts, found)
        if not numbers:
            found.problem = "unreadable_reference"
            break
        refs = parse_cadastral_references(f"{prefix}{group['code'].upper()}{' '.join(numbers)}")
        found.refs += [ref for ref in map(_normalized, refs) if ref not in found.refs]
        found.end = position
        if found.problem or found.written_total is not None:
            break
        mark = _SEPARATOR.match(text, position)
        if mark and _GROUP_HERE.match(text, mark.end()):
            separated = separated or bool(mark["mark"])
            position = mark.end()
        elif (listed := _NEXT_LISTED_SECTION.match(text, position)) and ":" in group.group():
            if not listed["word"]:
                found.problem = "unreadable_reference"
                break
            position = listed.end()
    if found.problem is None:
        found.problem = _problem_at_the_end(text, found, prefixes, amounts)
    return found


def _normalized(ref: ParcelRef) -> ParcelRef:
    """« 0A » et « A » sont la même section."""
    return ParcelRef(ref.section.removeprefix("0"), ref.number, ref.prefix)


def _read_numbers(
    text: str, position: int, amounts: Sequence[CadastralAmount], found: _Designation
) -> tuple[list[str], int, bool]:
    """Les numéros d'une section à partir de ``position`` : leurs écritures, la fin, et si une contenance la termine."""
    numbers: list[str] = []
    detailed = False
    mark: str | None = None
    while number := _PARCEL_NUMBER.match(text, position):
        if any(amount.start <= number.start("number") < amount.end for amount in amounts) or int(number["number"]) == 0:
            break  # « 12 a 40 ca » : une contenance, pas un numéro
        detail = _written_area(text, number.end(), amounts)
        if numbers and not _continues_the_list(text, number, numbers[-1], mark, detailed, detail is not None):
            break
        numbers.append(number["number"])
        found.end = number.end()
        if _is_partial(text, found.end):
            found.problem = "partial_parcel"
            break
        upper = _RANGE.match(text, found.end)
        last = _PARCEL_NUMBER.match(text, upper.end()) if upper else None
        if last and not _names_something_else(text, last):
            if not 0 < int(last["number"]) - int(number["number"]) < MAX_PARCELS:
                found.problem = "unreadable_reference"
                break
            numbers += ["à", last["number"]]
            found.end = last.end()
            detail = _written_area(text, found.end, amounts)
        detailed = detail is not None
        if detail is not None:
            _record_area(text, detail, amounts, found)
            if found.problem or found.written_total is not None:
                break
        separator = _SEPARATOR.match(text, found.end)
        mark = separator["mark"] if separator else None
        position = separator.end() if separator else found.end
    return numbers, found.end, detailed


def _continues_the_list(
    text: str, number: re.Match[str], previous: str, mark: str | None, after_an_area: bool, has_area: bool
) -> bool:
    """Le nombre qui suit ``previous`` est un numéro de parcelle de la même section, sans doute possible."""
    if _GROUP_HERE.match(text, number.start()) or _names_something_else(text, number):
        return False  # « 12, 123 AC 45 » : le préfixe de la section suivante
    if number["number_word"]:
        return bool(mark) or after_an_area
    if after_an_area and has_area:
        return True  # ligne de tableau
    a_year = _YEAR.fullmatch(number["number"]) and len(previous) < 4
    return bool(mark) and mark not in "-–—" and not a_year and bool(_AFTER_LISTED_NUMBER.match(text, number.end()))


def _is_partial(text: str, position: int) -> bool:
    after = text[position : position + 40]
    return bool(PARTIAL_REFERENCE_RE.match(after) or _PARTIAL_AFTER.match(after))


def _names_something_else(text: str, number: re.Match[str]) -> bool:
    """« 12, 14 rue des Lilas », « 12, 14 mars 2026 » : un numéro de voie ou une date, pas une parcelle."""
    return starts_with_a_street(text[number.end() : number.end() + 40]) or bool(
        _DATE.match(text, number.start("number"))
    )


def _next_amount(text: str, position: int, amounts: Sequence[CadastralAmount]) -> CadastralAmount | None:
    """La contenance qui suit ``position``, séparée par un lieu-dit ou une adresse au plus."""
    amount = next((amount for amount in amounts if amount.start >= position), None)
    if amount is None or amount.start - position > _LONGEST_DETAIL_CHARS:
        return None
    gap = text[position : amount.start]
    address = re.match(r"\s*[,«\"(]?\s*\d{1,4}\s*(?:bis|ter|quater)?\s*,?(?=\s)", gap, re.I)
    if address and starts_with_a_street(gap[address.end() :]):
        gap = gap[address.end() :]
    if re.search(r"[\d;]|cadastr|\bsection", gap, re.I) or re.search(
        r"\.\s+(?!(?i:d['’]une|contenance|sur|total|soit))[A-ZÀ-Ý]", gap
    ):
        return None
    return amount


@dataclass(frozen=True)
class _WrittenArea:
    m2: int
    is_total: bool
    end: int


def _written_area(text: str, position: int, amounts: Sequence[CadastralAmount]) -> _WrittenArea | None:
    """La contenance écrite pour la parcelle ou la liste qui finit à ``position``."""
    amount = _next_amount(text, position, amounts)
    if amount is not None:
        same = _SAME_IN_M2.match(text, amount.end)
        return _WrittenArea(int(amount.value), amount.is_total, same.end() if same else amount.end)
    square_metres = _LAND_M2.match(text, position)
    if square_metres is None:
        return None
    area = int(re.sub(r"\D", "", square_metres["area"]))
    is_total = bool(re.search(r"\btotale?\b|\bensemble\b", square_metres.group(), re.I))
    return _WrittenArea(area, is_total, square_metres.end()) if area else None


def _record_area(text: str, area: _WrittenArea, amounts: Sequence[CadastralAmount], found: _Designation) -> None:
    """Range la contenance lue, et le total de la liste quand il la suit."""
    found.end = area.end
    if area.is_total:
        found.written_total = area.m2
    else:
        found.areas.append(area.m2)
        total = _next_amount(text, area.end, amounts)
        if total is not None and total.is_total:
            found.written_total, found.end = int(total.value), total.end
    if _is_partial(text, found.end):
        found.problem = "partial_parcel"


def _problem_at_the_end(
    text: str, found: _Designation, prefixes: set[str], amounts: Sequence[CadastralAmount]
) -> str | None:
    if len(prefixes) > 1:
        return "unreadable_reference"  # « 123 AB 45 et AC 12 » : la seconde a-t-elle le même préfixe ?
    if len(found.refs) > MAX_PARCELS:
        return "too_many_parcels"
    separator = _SEPARATOR.match(text, found.end)
    following = separator.end() if separator else found.end
    number = _PARCEL_NUMBER.match(text, following)
    if (number and not _names_something_else(text, number)) or _GROUP_HERE.match(text, following):
        return "unreadable_reference"  # la liste continue sous une forme qui n'est pas lue
    if (
        _LIST_AFTER_PERIOD.match(text, found.end)
        or _GARBLED_IN_LIST.match(text, found.end)
        or _ONE_DIGIT_AND_COMMA.search(text[found.start : found.end])
        or _SECTION_FOLLOWS.match(text, found.end)
        or _another_parcel_follows(text, found, amounts)
    ):
        return "unreadable_reference"
    return None


def _another_parcel_follows(text: str, found: _Designation, amounts: Sequence[CadastralAmount]) -> bool:
    """« AB n° 12 lieudit Le Bourg et n° 13 » : la même phrase cite encore un numéro ou une contenance qui n'est pas lu."""
    if _FORMER_REFERENCE_AFTER.match(text, found.end):
        return False
    rest = text[found.end : found.end + _SAME_DESIGNATION_CHARS]
    # Une autre désignation est lue à part ; après « lot » ou « volume », les numéros sont ceux des lots ou d'un acte publié.
    stops = [match.start() for pattern in (_SENTENCE_END, _ANCHOR, _LOT_OR_DEED) if (match := pattern.search(rest))]
    rest = rest[: min(stops, default=len(rest))]
    if any(found.end <= amount.start < found.end + len(rest) for amount in amounts):
        return True
    others = (*_ANOTHER_NUMBER.finditer(rest), *_GROUP_ANYWHERE.finditer(rest))
    return any(not _OTHER_LETTER_BEFORE.search(rest[: match.start()]) for match in others)


def _reaches_the_bottom(page: _Page, found: _Designation) -> bool:
    """La liste peut se poursuivre page suivante, même après un point quand celle-ci commence par un nombre."""
    rest = page.text[found.end :]
    if found.written_total is not None or len(rest) > _PAGE_FOOT_CHARS:
        return False
    return not re.match(r"\s*[.;)»]", rest) or bool(_STARTS_WITH_A_NUMBER.match(page.following))


# --- ce qui entoure une désignation ----------------------------------------------------------------------------------

# Sur le texte replié (``fold``).
_REFUSED_CONTEXT = re.compile(
    r"origine de (?:la )?propriete|anciennement|\bancien(?:ne)?s? (?:cadastre|section|numero|parcelle|reference)"
    r"|\bex[- ](?:parcelle|section|cadastre|numero|n\b|[a-z]{1,2} ?\d)|\bprovenan(?:t|ce)\b|\bissue?s? d"
    r"|(?<!descriptif de )\bdivision\b(?! en (?:lots|volumes))|\bl'avoir (?:acquis|recueilli|recue?)"
    r"|voisin|limitrophe|confront|\btenants?\b(?! compte)|aboutissant|riverain"
    r"|servitude|\bfonds (?:servant|dominant)|releve de propriete|matrice cadastrale"
)
# Dans la même phrase seulement : ces mots sont courants ailleurs dans la description d'un bien.
_REFUSED_IN_SENTENCE = re.compile(
    r"\bjouxt|contigu|mitoyen|\bborde|\blonge|\bdroits? (?:de passage|d'acces)|\baccede|empiet|canalisation|\bexclu|\bhors "
    r"|non compris|pas comprise?|pas saisi|a l'exception|\bexcepte|\bsauf\b|\bappartenant (?:a (?:la commune|la ville|l'etat|un tiers"
    r"|des tiers|autrui)|au )|\blouee?s? par|\bexploit|detache|\b(?:depend|apparten|figur|form|compren|proven|et|av)ai(?:t|ent)\b"
    r"|reunion|autrefois|\balors\b|\bjadis|precedemment|initialement|\bavant (?:le )?(?:reman|renov|divis)|remani|arpentage"
    r"|\bappartien|\best la propriete|\bconserve"
    r"|donne naissance|nouveaux? numero|egalement proprietaire|\bacqui(?:s|t|ert|se|ses|sition)\b|\bcopropriete horizontale"
    r"|\b(?:a|ont) ete (?:vendu|cede|acqui|partage|donne|rattache|reuni|apporte|divise|expropri)"
)
# L'assiette d'un lotissement n'est pas le lot vendu ; vrai dans toute la rubrique.
_REFUSED_IN_RUBRIC = re.compile(r"lotissement", re.I)
_REPLACED_AFTER = re.compile(
    r"^[\s,;(]*(?:et )?(?:devenue?s?\b|remplacee?s?\b|divisee?s?\b"
    r"|(?:actuellement|aujourd'hui|desormais|nouvellement) (?:cadastre|section))"
)
_COUNT_WORDS = {"deux": 2, "trois": 3, "quatre": 4, "cinq": 5, "six": 6, "sept": 7, "huit": 8, "neuf": 9, "dix": 10}
_ANNOUNCED_COUNT = re.compile(rf"\b(\d{{1,2}}|{'|'.join(_COUNT_WORDS)}) parcelles\b")
_SEVERAL_BEFORE = re.compile(r"\bparcelles\b[^.;\d]{0,60}$")
_PART_BEFORE = re.compile(r"\b(?:partie|portion|fraction|emprise) (?:de la parcelle|d'une parcelle|de parcelle)\b")
# « Une partie du terrain » : suspect quand l'IA décide seule, refusé partout quand la même phrase parle de vente.
_PART_OF_THE_PROPERTY = (
    r"\b(?:partie|portion|fraction|emprise) (?:seulement )?(?:du |des |de la |de l'|d'une? |de ce |de cette |de )"
    r"(?:terrain|parcelle|propriete|bien|immeuble|jardin|fonds|unite fonciere)|\bpartie seulement\b"
)
_PART_SOLD = re.compile(
    rf"(?:{_PART_OF_THE_PROPERTY})[^.;]{{0,60}}\b(?:vend|vente|saisi|adjug|cede)"
    rf"|\b(?:vend|vente|saisi|adjug|cede)[^.;]{{0,40}}(?:{_PART_OF_THE_PROPERTY})"
)
# Une « section » de syndicat, de tribunal, de copropriété, de plan d'urbanisme ou de publication n'est pas au cadastre.
_OTHER_SECTION = (
    r"(?:syndica\w*|tribuna(?:l|ux)|\d ?(?:e|re|ere|eme) chambre|chambre (?:\d|civile|commerciale|correctionnelle|des |du |de l')"
    r"|role\b|copropriete\b|plu\b|plan local d'urbanisme|zones?\b|zonage|reglement\b|publicite fonciere|hypotheques\b"
    r"|publiee?s?\b|volume\b)"
)
_ANOTHER_SECTION_NAMED = re.compile(rf"\b{_OTHER_SECTION}")
_ANOTHER_SECTION_AFTER = re.compile(
    rf"\s*(?:du |de la |de l'|au |aux |des )(?:service (?:de la |des ))?{_OTHER_SECTION}"
)
_SPEAKS_OF_THE_SAME = re.compile(
    r"\W*(?:(?P<several>(?:ces|lesdites|lesdits|les) (?:parcelles|references|sections|biens|terrains)|elles\b|ils\b|celles-ci)"
    r"|(?:cette|ladite|la) (?:parcelle|reference|section|maison|propriete)|(?:ce|cet|ledit|le) (?:bien|terrain|immeuble|fonds)"
    r"|celle-ci|celui-ci|cette derniere|ce dernier|elle\b|il\b|le cadastre|la numerotation)"
    r"(?! (?:voisin|contigu|limitrophe|mitoyen|attenant|cadastre))"  # « la parcelle voisine » est une autre
)
_REFUSED_NEXT = re.compile(
    r"\bvoisin|(?:^|[.;,])(?:(?!\boccup|\blou|\bbail)[^.;,])*\b(?:tiers|autrui)\b"
    r"|\b(?:appartien\w*|propriete|est) (?:a|de) (?:la commune|la ville|l'etat|une autre)"
    r"|\bretiree?s?\b|\bexclue?s?\b|\bhors (?:de la )?vente|\b(?:pas|non) (?:comprise?|vendue?|saisie?|mise? en vente|partie)"
    r"|renumerot|remani|remembr|n'existe plus|\bdevenue?s? (?:la |les )?(?:section|parcelle|cadastr|[a-z]{1,2} ?\d)"
    r"|\b(?:est|sont|ete) (?:remplace|supprime|reuni)|\bdivisee?s? en (?:\w+ )?parcelles"
    r"|\b(?:desormais|aujourd'hui|actuellement|anciennement|nouvellement|maintenant)\b[^.;]{0,30}\b(?:cadastr|section|numero)"
    r"|\b(?:a|ont) ete (?:vendu|cede|donne|partage|expropri)"
)
_SITUATED = re.compile(r"\b(?:situee?s?|sise?s?|se trouven?t?|depend|territoire|commune)\b")


def _is_refused(page: _Page, found: _Designation, before: str, after: str) -> bool:
    lead = before[_sentence_start(before) :]
    designation = page.text[found.start : found.end]
    own_sentence = lead + designation + after
    return bool(
        _REFUSED_CONTEXT.search(fold(before + designation + after))
        or _REFUSED_IN_SENTENCE.search(fold(own_sentence))
        or _REFUSED_IN_RUBRIC.search(page.scope(found.start) + own_sentence)
        or _is_another_section(fold(lead), fold(after))
        or _REFUSED_NEXT.search(fold(page.said_next(found)))
    )


def _is_another_section(lead: str, after: str) -> bool:
    """« copropriété cadastrée section AB n° 12 » est au cadastre ; « section A n° 12 de la copropriété » ne l'est pas."""
    named = [match.end() for match in _ANOTHER_SECTION_NAMED.finditer(lead)]
    carried = _CADASTERED.search(lead, named[-1] if named else 0)
    return bool(
        _ANOTHER_SECTION_AFTER.match(after) or (not carried and (named or _ANOTHER_SECTION_NAMED.search(after)))
    )


def _problem_around(sale: SaleContext, page: _Page, found: _Designation, before: str, sentence: str) -> str | None:
    count = len(found.refs)
    scope = page.scope(found.start)
    if _PART_BEFORE.search(fold(before)[-120:]) or _PART_SOLD.search(fold(f"{scope} {sentence}")):
        return "partial_parcel"
    if _announced_counts(sentence) - {count} or (count == 1 and _SEVERAL_BEFORE.search(fold(before))):
        return "parcel_count_mismatch"
    if not commune_lookup_name(sale.city):
        return "commune_unknown"
    # Le dernier « commune de … » de la rubrique vaut pour les phrases qui suivent.
    communes = [match.start() for match in _COMMUNE_NAMED.finditer(scope)]
    last_commune = scope[communes[-1] :][:80] if communes else ""
    said_next = page.said_next(found)
    situated_next = said_next if _SITUATED.search(fold(said_next)) else ""
    named = any(_names_another_commune(sale, text) for text in (last_commune, sentence, situated_next))
    return "other_commune" if named else None


# La parcelle où passe ou se trouve autre chose que le bien, ce qui l'entoure, ou un autre bien de la même personne.
_SOMETHING_ELSE_STANDS_THERE = re.compile(
    r"\b(?:implante|pose|installe)e?s? sur|\bse trouven?t? sur|\bacces par|(?<!\d )(?<!\d, )\bchemin\b|\bclotures?\b|\bcompteurs?\b"
    r"|\bfosses?\b|\b(?:au (?:nord|sud)|a l'(?:est|ouest)|nord|sud|ouest) ?:|(?:^|[.;,] )est ?:|\bpossede (?:aussi|egalement)"
)


def _rubric_speaks_of_another_matter(sale: SaleContext, scope: str, sentence: str) -> bool:
    """Un voisin, une servitude, une ancienne référence, une partie vendue ou une autre commune, dans toute la rubrique."""
    folded = fold(f"{scope} {sentence}")
    return bool(
        _REFUSED_CONTEXT.search(folded)
        or re.search(_PART_OF_THE_PROPERTY, folded)
        or _SOMETHING_ELSE_STANDS_THERE.search(fold(sentence))
    ) or _names_another_commune(sale, scope[-_LONGEST_SENTENCE_CHARS:])


def _announced_counts(sentence: str) -> set[int]:
    return {_COUNT_WORDS.get(value) or int(value) for value in _ANNOUNCED_COUNT.findall(fold(sentence))}


_COMMUNE_NAMED = re.compile(r"(?i:\bcommunes?\s*(?::\s*|(?:de\s+la\s+|de\s+|du\s+|des\s+|d['’]\s*)))(?=[A-ZÀ-Ý])")
_COMMUNE_AFTER = re.compile(
    rf"(?:{_COMMUNE_NAMED.pattern}|(?i:\bterritoire\s+d(?:e\s+|u\s+|['’]\s*))"
    r"|(?<![\w'’])(?<!ection )[àÀA]\s+(?!(?i:l['’]|(?:la|usage|b[âa]tir|vendre|r[ée]nover|restaurer|r[ée]habiliter|titre|proximit[ée]|c[ôo]t[ée]"
    r"|environ|destination|article|un|une|deux|trois|savoir|prendre|construire|ossature|toiture|droite|gauche)\b))(?=[A-ZÀ-Ý]{3}|[A-ZÀ-Ý][a-zà-ÿ])"
    r"|(?i:\bsise?s?)\s+(?!(?i:rue|avenue|boulevard|place|chemin|route|impasse|all[ée]e|quai|cours|r[ée]sidence|immeuble|lieu(?:-?dit)?|hameau|zone|sur|dans|commune)\b)(?=[A-ZÀ-Ý]{3})"
    r"|\b(?P<postal>\d{5})\s+)(?=[A-ZÀ-Ý])"
)
# « lieudit La Lande, AUTREVILLE, » : un nom seul en capitales dans une phrase qui n'en est pas.
_NAME_IN_CAPITALS = re.compile(
    r"(?:(?<=, )|(?<=[a-zà-ÿ] ))(?P<name>[A-ZÀ-Ý][A-ZÀ-Ý'’ -]{3,40})(?=(?<=[^ ])(?:\s*(?:,|$)|\s+(?i:cadastr)))"
)
_COMMUNE_BEFORE = re.compile(r"(?P<name>[A-ZÀ-Ý][A-Za-zÀ-ÿ0-9'’ -]{1,60})\s*\(\s*(?P<postal>\d{5}|\d{2}|2[AB])\s*\)")
_ARTICLE = re.compile(r"^(?:le|la|les|l) ")
_INSEE_OF_ARRONDISSEMENTS = {"paris": "75056", "lyon": "69123", "marseille": "13055"}


def _names_another_commune(sale: SaleContext, sentence: str) -> bool:
    city = _ARTICLE.sub("", commune_lookup_name(sale.city))
    for match in _COMMUNE_AFTER.finditer(sentence):
        name = sentence[match.end() : match.end() + 60]
        if not _starts_with_commune(name, city) or _other_arrondissement(
            sale, city, name[: len(city) + 8], match["postal"]
        ):
            return True
    if not sentence.isupper():
        for match in _NAME_IN_CAPITALS.finditer(sentence):
            if _ARTICLE.sub("", commune_lookup_name(match["name"])) != city:
                return True
    for match in _COMMUNE_BEFORE.finditer(sentence):
        name = commune_lookup_name(match["name"])
        if not f" {name}".endswith(f" {city}") or _other_arrondissement(sale, city, match["name"], match["postal"]):
            return True
    return False


def _starts_with_commune(text: str, city: str) -> bool:
    """« SAINT-MARTIN, section… » nomme Saint-Martin ; « Saint-Martin-de-Ré » n'est pas Saint-Martin."""
    for end in (match.start() for match in re.finditer(r"(?![A-Za-zÀ-ÿ0-9])", text)):
        if _ARTICLE.sub("", normalize_commune_name(text[:end])) == city:
            return not re.match(r"-[A-Za-zÀ-ÿ]", text[end:])
    return False


def _other_arrondissement(sale: SaleContext, city: str, name: str, postal: str | None) -> bool:
    insee = _INSEE_OF_ARRONDISSEMENTS.get(city)
    if insee is None:
        return False

    def arrondissement(postal_code: str | None, label: str | None) -> int | None:
        code = arrondissement_from_postal_code(insee, postal_code)
        return int(code[-2:]) % 80 if code else arrondissement_number(label)

    sold, written = arrondissement(sale.postal_code, sale.city), arrondissement(postal, name)
    return sold is not None and written is not None and sold != written

"""Terrain du bien lu dans les contenances cadastrales d'une pièce reçue (« 00 ha 04 a 20 ca » : 420 m²).

La lecture des parcelles est celle des annonces (``land_parcels``). Une pièce parle aussi d'autres parcelles : une
contenance n'est le terrain entier que si le compte y est (``_whole_plot``). La lecture par l'IA garde les autres en
relecture (``information_agent_semantic``) ; les règles (``information_agent_evidence_facts``) ne les proposent pas, et
demandent en plus que la phrase décrive le bien.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass

from src.information_agent_review_signals import LOT_MENTION_RE, split_sentences
from src.land_parcels import cadastral_amounts, read_parcel_land_surface
from src.occupancy_statements import fold

# La phrase parle d'un autre terrain que celui du bien, ou d'un bien qui n'a qu'une part de ce terrain.
_NOT_THE_PLOT_RE = re.compile(
    r"\b(?:appartements?|copropri[ée]t[ée]s?|volumes?|jouissance|usage\s+exclusif|indivise?s?|indivision|moiti[ée]"
    r"|voisine?s?|limitrophes?|riveraine?s?|contigu[ëe]?s?|servitudes?|fonds\s+(?:servant|dominant)|au\s+profit"
    r"|(?:a|ont|avait)\s+vendu|vendue?s?\s+(?:à|par|en)|plus\s+grande\s+(?:contenance|[ée]tendue|superficie))\b",
    re.IGNORECASE,
)
_CADASTRAL_SENTENCE_RE = re.compile(r"\bcadastr|\bparcelles?\b|\bsections?\b", re.IGNORECASE)
# Pour les règles : la phrase commence par le bien ou sa désignation cadastrale, ou porte l'intitulé d'un cadastre.
_SOLD_PLOT_SENTENCE_RE = re.compile(
    r"^\W*(?:d[ée]signation\b[^:]{0,40}:\s*)?(?:(?:une?|la|le|les|des|deux|trois|quatre)\s+)?"
    r"(?:maison|villa|pavillon|terrain|parcelles?|propri[ée]t[ée]|cadastr[ée]e?s?|contenance|section)\b"
    r"|\bfigurant\s+au\s+cadastre\b|\bcontenance\s+cadastrale\s*:",
    re.IGNORECASE,
)
# Une page de relevé liste aussi les autres parcelles du propriétaire. Lettres seules : un titre numérisé s'écrit souvent
# « R E L E V E  DE  P R 0 P R I E T E ».
_CADASTRAL_RECORD_RE = re.compile(r"relevedepropriete|extrait(?:duplan)?cadastral|matricecadastrale")
_SHARE_RE = re.compile(
    r"\b\d+\s*/\s*1(?:[ .]?0){2,6}(?!\d)|\b\d+\s+(?:tanti|milli)[èe]mes|[ée]tat\s+descriptif\s+de\s+division", re.IGNORECASE
)


@dataclass(frozen=True)
class LandReading:
    value: int
    evidence: str
    page: int


# « B 45 », « AB n° 12 », « section ab numéro 12 », « n° 12 », « AB 13A », et leur suite (« 12, 13 et 14 », « 12 à 13 »).
_PARCEL_NUMBER_RE = re.compile(
    r"(?:\b(?:(?i:section)\s+(?P<named>[A-Za-z]{1,2})|(?P<bare>[A-Z]{1,2}))"
    r"\s*,?\s*(?:(?i:n\s*[°ºo]s?|num[ée]ros?)\s*)?|\b(?i:n\s*[°ºo]s?|num[ée]ros?|parcelles?)\s*)"
    r"(?P<numbers>\d{1,4}[A-Z]?(?:\s*(?i:,|-|–|/|\bet\b|\bà)\s*\d{1,4}[A-Z]?(?!\s*(?i:ha|ares?|a|ca|centiares?)\b))*)\b"
    r"(?!\s*(?i:ha|ares?|a|ca|centiares?)\b)"
)


def _parcel_count(text: str) -> int:
    """Nombre de parcelles différentes nommées dans ``text`` (un numéro sans section est celui d'une section déjà dite)."""
    sections: dict[str, set[str]] = {}
    for match in _PARCEL_NUMBER_RE.finditer(text):
        section = (match["named"] or match["bare"] or "").upper()
        for number in re.findall(r"\d+[A-Z]?", match["numbers"]):
            sections.setdefault(number, set()).update({section} - {""})
    return sum(max(1, len(named)) for named in sections.values())


def _whole_plot(text: str) -> tuple[int, str] | None:
    """Terrain entier et son passage : un seul total écrit, égal à la somme des parcelles listées ; sinon autant de
    contenances que de parcelles nommées. ``None`` au moindre écart."""
    reading = read_parcel_land_surface(text)
    if reading is None or reading.value is None:
        return None
    amounts = cadastral_amounts(text)
    sentences = [(start, end, text[start:end]) for start, end in split_sentences(text)]
    with_amount = [
        sentence for start, end, sentence in sentences if any(start <= amount.start < end for amount in amounts)
    ]
    if any(_NOT_THE_PLOT_RE.search(sentence) or _SHARE_RE.search(sentence) for sentence in with_amount):
        return None
    totals = {amount.value for amount in amounts if amount.is_total}
    parts = [amount.value for amount in amounts if not amount.is_total]
    if totals:
        agrees = totals == {reading.value} and (not parts or sum(parts) == reading.value)
    else:
        cadastral = (sentence for _s, _e, sentence in sentences if _CADASTRAL_SENTENCE_RE.search(sentence))
        parcels = _parcel_count("\n".join(cadastral))
        same_plot_repeated = set(parts) == {reading.value} and parcels <= 1
        agrees = same_plot_repeated or (parcels == len(parts) and sum(parts) == reading.value)
    return (int(reading.value), reading.evidence) if agrees else None


def _is_cadastral_record(text: str) -> bool:
    letters = re.sub(r"[^a-z]", "", fold(text).replace("0", "o"))
    return _CADASTRAL_RECORD_RE.search(letters) is not None


def sold_plot(pages: Sequence[tuple[int, str]]) -> tuple[LandReading | None, bool]:
    """Pour les règles : le terrain du bien d'après toutes les pages (numéro, texte), et si la pièce s'oppose à une
    contenance prise seule (lot numéroté, tantièmes, contenances et parcelles dont le compte n'y est pas)."""
    if any(LOT_MENTION_RE.search(text) or _SHARE_RE.search(text) for _page, text in pages):
        return None, True
    cadastral = [(page, text) for page, text in pages if not _is_cadastral_record(text)]
    with_amounts = [(page, text) for page, text in cadastral if cadastral_amounts(text)]
    if not with_amounts:
        return None, False
    plot = _whole_plot("\n\n".join(text for _page, text in cadastral))
    if plot is None:
        return None, True
    if not all(_describes_the_sold_plot(text) for _page, text in with_amounts):
        return None, False
    return LandReading(*plot, with_amounts[0][0]), False


def _describes_the_sold_plot(text: str) -> bool:
    if _NOT_THE_PLOT_RE.search(text):
        return False
    amounts = cadastral_amounts(text)
    return all(
        _SOLD_PLOT_SENTENCE_RE.search(text[start:end])
        for start, end in split_sentences(text)
        if any(start <= amount.start < end for amount in amounts)
    )


def land_is_the_whole_plot(text: str, position: int, value: float) -> bool:
    """La contenance citée par l'IA en ``position`` est-elle le terrain entier ? Dans une page à plusieurs lots, lue dans
    la partie du lot qui la porte."""
    lots = [match.start() for match in LOT_MENTION_RE.finditer(text)]
    before = [start for start in lots if start <= position]
    if before:
        text = text[before[-1] : next((start for start in lots if start > position), len(text))]
    plot = _whole_plot(text)
    return plot is not None and plot[0] == value

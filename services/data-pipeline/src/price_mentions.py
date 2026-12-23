"""Prix cités dans le texte d'une annonce qui ne sont pas sa mise à prix : autre lot, vente voisine, prix après baisse."""

from __future__ import annotations

import re
from collections.abc import Iterable
from decimal import Decimal

from src.text_folding import strip_accents

_NO_BID = r"(?:d[ée]sertion|carence|absence|d[ée]faut|faute)\s+d(?:e\s+|['’\s]\s*)(?:toute\s+)?ench[èe]res?"
# « en cas de désertion d'enchères, mise à prix : 75 000 € », « baisse de la mise à prix : 75 000 € » ; mais « suite à
# baisse, nouvelle mise à prix : 80 000 € » annonce le prix en vigueur.
_IN_FORCE = "".join(f"(?<!{words} )" for words in ("suite à", "suite à une", "suite à la", "après", "après une", "après la"))
_LOWERED_BEFORE = re.compile(
    rf"(?:{_NO_BID}\s*|(?:{_NO_BID}|{_IN_FORCE}\bbaiss\w*|\babaiss\w*)[^.;:]{{0,60}}?"
    r"(?:\b(?:de|la|une|nouvelle|sur)\s+|[,:]\s*))$",
    re.I,
)
# « mise à prix : 75 000 € en cas de désertion d'enchères »
_LOWERED_AFTER = re.compile(rf"\s*[,(]?\s*(?:(?:en\s+cas\s+de|[àa]|sur|apr[èe]s|par|pour)\s+)?{_NO_BID}", re.I)
# « 100 000 € à défaut d'enchères : 75 000 € », « 100 000 € faute d'enchères, baisse d'un quart » : la suite dit ce que
# devient le prix faute d'enchères, celui d'avant est donc la mise à prix.
_THEN_LOWERED = re.compile(
    r"\s*[,:]?\s*(?:\d|baiss)|[^.;)\n]{0,80}?(?:\d[\d\s.,]*(?:€|euros?\b)|\b(?:baiss|abaiss|r[ée]du|diminu|nouvel|quart\b|tiers\b))",
    re.I,
)

_LOWERING = re.compile(rf"\b(?:a?baiss|r[ée]dui|r[ée]duction|d[ée]sertion|{_NO_BID})", re.I)


def is_lowered_price(text: str, start: int, end: int) -> bool:
    """Le prix écrit entre ``start`` et ``end`` est celui d'une remise en vente faute d'enchères."""
    before, after = text[max(0, start - 120) : start], text[end : end + 160]
    if _LOWERED_BEFORE.search(before):
        return True
    condition = _LOWERED_AFTER.match(after)
    return bool(condition) and not _THEN_LOWERED.match(after, condition.end())


def has_rival_prices(text: str, stated: Iterable[tuple[Decimal, int, int]]) -> bool:
    """Plusieurs mises à prix ``(prix, début, fin)`` hors des lots, dont une près d'une mention de baisse ou d'absence
    d'enchères : celle qui est en vigueur ne se lit pas avec certitude."""
    mentions = [mention for mention in stated if not is_lot_scoped_price(text, *mention[1:])]
    return len({price for price, _, _ in mentions}) > 1 and any(
        _LOWERING.search(text[max(0, start - 60) : end + 60]) for _, start, end in mentions
    )


def is_lot_scoped_price(text: str, start: int, end: int) -> bool:
    context = text[max(0, start - 60) : min(len(text), end + 40)]
    return bool(re.search(r"\blots?\s*(?:n[°o.]?\s*)?\d+", context, re.I))


def is_dvf_comparable_price(text: str, start: int, end: int, label: str) -> bool:
    if strip_accents(label).lower() != "prix de vente":
        return False
    before = text[max(0, start - 220) : start]
    after = text[end : min(len(text), end + 80)]
    context = strip_accents(f"{before} {after}").lower()
    if re.search(r"\bdonnees?\s+des\s+valeurs\s+foncieres\b", context):
        return True
    dvf_headers = (
        r"\btype\s+de\s+bien\b",
        r"\bdate\s+de\s+vente\b",
        r"\bnb\s+de\s+pieces\b",
    )
    return sum(bool(re.search(pattern, context)) for pattern in dvf_headers) >= 2

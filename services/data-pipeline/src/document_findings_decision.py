"""Un état par sujet, à partir des constats contrôlés de tous les paquets d'une vente.

Au moindre désaccord entre deux pièces, la question reste ouverte : « à vérifier » plutôt que « constaté » ou « rien relevé ».
"""

from __future__ import annotations

from collections.abc import Collection, Sequence

from src.document_findings import (
    ABSENT,
    ANNOUNCED,
    DIAGNOSTICS,
    LETTER,
    LOST,
    MEETING,
    ORDER,
    PRESENT,
    RISK_REPORT,
    SITE_REPORT,
    SUBJECTS,
    TO_CHECK,
    Opinion,
    Verdict,
)

# Qui est le mieux placé pour dire un résultat : 1, contrôle ou autorité ; 2, constat sur place ; 3, contrat ou déclaration.
_FIRST_HAND = frozenset({DIAGNOSTICS, RISK_REPORT, ORDER, LETTER, MEETING})
# Ce qui se constate sur place : le procès-verbal passe avant le rapport de diagnostic.
_SEEN_ON_SITE = frozenset({"occupation", "desordres"})
# Ce qui se répare, se règle ou se lève : la dernière conclusion écrite vaut pour aujourd'hui.
_CHANGING = frozenset({"electricite", "gaz", "assainissement", "dpe", "occupation", "copropriete", "peril"})
# Ce qui se constate endroit par endroit : rien ici ne contredit quelque chose ailleurs.
_PLACE_BY_PLACE = frozenset({"desordres", "servitude"})


def decided(opinions: Sequence[Opinion], holes: Collection[str] = ()) -> dict[str, Verdict]:
    """``holes`` : sujets sur lesquels une partie des pièces n'a rien rendu ; une absence n'y est pas prouvée. Un sujet dont rien
    n'est dit n'est pas dans le résultat."""
    by_subject = {subject: [opinion for opinion in opinions if opinion.subject == subject] for subject in SUBJECTS}
    return {subject: _verdict(subject, found, subject in holes) for subject, found in by_subject.items() if found}


def _verdict(subject: str, opinions: Sequence[Opinion], has_hole: bool) -> Verdict:
    is_lost = any(opinion.state == LOST for opinion in opinions)
    results = [opinion for opinion in opinions if opinion.state not in (ANNOUNCED, LOST)]
    if not results:
        return Verdict(TO_CHECK, "partial_reading" if is_lost else "announced", ())
    if subject in _CHANGING:
        results = [opinion for opinion in results if not _is_replaced(opinion, results)]
    present, absent, to_check = (
        [opinion for opinion in results if opinion.state == state] for state in (PRESENT, ABSENT, TO_CHECK)
    )
    if present:
        present.sort(key=lambda opinion: (_rank(opinion), _day(opinion)))
        contrary = None if subject in _PLACE_BY_PLACE else _contrary(present, absent)
        if subject == "occupation":
            contrary = contrary or _later_doubt(present, to_check)
        if contrary:
            return Verdict(TO_CHECK, "contradiction", (present[0], contrary))
        return Verdict(PRESENT, None, tuple(present))
    if to_check:
        return Verdict(TO_CHECK, to_check[0].reason or "doubt", tuple(to_check))
    if has_hole or is_lost:
        return Verdict(TO_CHECK, "partial_reading", tuple(absent))
    return Verdict(ABSENT, None, tuple(sorted(absent, key=_day, reverse=True)))


def _is_replaced(opinion: Opinion, results: Sequence[Opinion]) -> bool:
    """Une pièce plus récente, au moins aussi bien placée, conclut."""
    return bool(_day(opinion)) and any(
        other.state != TO_CHECK and _day(other) > _day(opinion) and _rank(other) <= _rank(opinion) for other in results
    )


def _contrary(present: Sequence[Opinion], absent: Sequence[Opinion]) -> Opinion | None:
    """Une absence dite par une autre pièce, plus récente, mieux placée, ou du même jour et du même rang."""
    best = present[0]
    latest = max(map(_day, present))
    return next(
        (
            opinion
            for opinion in absent
            if opinion.page.piece.index != best.page.piece.index
            and (
                _day(opinion) > latest
                or _rank(opinion) < _rank(best)
                or (_day(opinion) == latest and _rank(opinion) == _rank(best))
            )
        ),
        None,
    )


def _later_doubt(present: Sequence[Opinion], to_check: Sequence[Opinion]) -> Opinion | None:
    """Un occupant peut partir : le doute écrit dans une pièce plus récente rouvre la question, pas une visite manquée."""
    latest = max(map(_day, present))
    return next((doubt for doubt in to_check if doubt.reason != "not_visited" and _day(doubt) > latest), None)


def _day(opinion: Opinion) -> str:
    return opinion.page.piece.date or ""


def _rank(opinion: Opinion) -> int:
    kind = opinion.page.piece.kind
    if opinion.subject in _SEEN_ON_SITE:
        return 1 if kind in (SITE_REPORT, LETTER) else 2
    return 1 if kind in _FIRST_HAND else 2 if kind == SITE_REPORT else 3

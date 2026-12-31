"""Paires de doublons approuvées par le propriétaire : rien d'autre n'est fusionné ni supprimé en base.

Une paire s'écrit ``<fiche conservée>:<fiche supprimée>``. Le propriétaire a relu les deux annonces : la paire vaut même si
aucune règle ne la propose. La base est relue au moment d'écrire, et la liste entière est refusée si une seule paire n'est
plus sûre (``refusals``) : une fiche disparue, masquée, interrompue, exclue ou retirée ne se fusionne pas, ni deux fiches
de jour, de mise à prix ou de département différents.
"""

from __future__ import annotations

import re
from collections.abc import Sequence
from typing import Any

from src import source_withdrawal
from src.dedupe import (
    LOCATION_FIELDS,
    is_empty,
    known_departments,
    merge_duplicate_sales,
    street_class,
    whole_euros,
)
from src.dedupe_streetless import absorb_streetless
from src.hearing_twin import is_set_aside
from src.merge_guards import MergeGuardRefused, Pair
from src.models import AuctionSale
from src.position_quality import PROBABLE_DUPLICATE
from src.property_rights import record_property_rights
from src.publication_identity import LOCKED_SALE_SELECT, has_excluded_page, sale_from_row
from src.reviewed_aliases import load_reviewed_aliases
from src.sale_schedule import civil_day
from src.source_withdrawal import sale_source_names

APPROVED_CONFIDENCE = "approved_pair"
_ON_SALE = frozenset({"active", "upcoming", "unknown"})

_ID = r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}"
_PAIR_RE = re.compile(rf"({_ID}):({_ID})")
_PAIRS_RE = re.compile(rf"{_ID}:{_ID}(?:[\s,]+{_ID}:{_ID})*")


def parse_approved_pairs(text: str) -> tuple[Pair, ...]:
    """Les paires saisies, dans l'ordre. La saisie n'est jamais recopiée dans un message."""
    if not _PAIRS_RE.fullmatch(text.strip()):
        raise MergeGuardRefused(
            "La liste des paires approuvées est vide ou mal écrite. Attendu : "
            "<identifiant conservé>:<identifiant supprimé>, séparées par des virgules, copiées du rapport."
        )
    pairs = tuple(_PAIR_RE.findall(text))
    kept, removed = {pair[0] for pair in pairs}, [pair[1] for pair in pairs]
    wrong = [number for number, name in enumerate(removed, 1) if removed.count(name) > 1 or name in kept]
    if wrong:
        raise MergeGuardRefused(
            f"Une même fiche est supprimée deux fois, ou à la fois conservée et supprimée : paires n° {', '.join(map(str, wrong))}."
        )
    return pairs


def read_approved_sales(connection: Any, approved: Sequence[Pair], *, lock: bool) -> dict[str, AuctionSale]:
    """Les fiches des paires telles que la base les a ; ``lock`` : jusqu'à la fin de la transaction."""
    rows = connection.execute(
        f"""select to_jsonb(s) from (
              select {LOCKED_SALE_SELECT} from public.auction_sales where id = any(%s::uuid[])
              order by id {'for update' if lock else ''}
            ) s""",
        (sorted({identifier for pair in approved for identifier in pair}),),
    ).fetchall()
    return {str(row["id"]): sale_from_row(row) for (row,) in rows}


def refusals(connection: Any, approved: Sequence[Pair], sales: dict[str, AuctionSale]) -> dict[Pair, str]:
    """Le motif de chaque paire refusée, sans rien qui désigne la vente : le journal est public."""
    protected = load_reviewed_aliases(connection).protected_sale_ids()
    withdrawn = {str(row[0]) for row in connection.execute(source_withdrawal.QUERY).fetchall()}
    found: dict[Pair, str] = {}
    for pair in approved:
        rows = [sales[identifier] for identifier in pair if identifier in sales]
        if len(rows) < 2:
            found[pair] = "une des deux fiches n'existe plus"
        elif protected.intersection(pair):
            found[pair] = "une des deux fiches est protégée par une relecture"
        elif any(sale.status not in _ON_SALE or is_set_aside(sale) for sale in rows):
            found[pair] = "une des deux fiches est masquée, interrompue ou close"
        elif any(sale_source_names(sale.source_name, sale.observations) <= withdrawn for sale in rows):
            found[pair] = "une des deux fiches vient d'un site retiré"
        elif has_excluded_page(connection, *rows):
            found[pair] = "une des deux fiches est exclue ou retirée par la rétention"
        elif reason := _difference(*rows):
            found[pair] = reason
    for kept, removed in _groups(approved).items():
        group = [(kept, identifier) for identifier in removed]
        if found.keys().isdisjoint(group) and is_set_aside(join_approved(sales, kept, removed)):
            found.update(dict.fromkeys(group, "la fiche réunie serait masquée"))
    return found


def _difference(kept: AuctionSale, removed: AuctionSale) -> str | None:
    facts = {
        "jour d'audience": [{civil_day(sale.sale_date)} - {None} for sale in (kept, removed)],
        "mise à prix": [{whole_euros(sale.starting_price_eur)} - {None} for sale in (kept, removed)],
        "département": [known_departments(sale) for sale in (kept, removed)],
    }
    return next((f"{name} différent ou inconnu" for name, (left, right) in facts.items() if not left & right), None)


def verdict_lines(approved: Sequence[Pair], refused: dict[Pair, str]) -> list[str]:
    return [
        f"Paire n° {number} : {f'refusée, {refused[pair]}' if pair in refused else 'acceptée'}"
        for number, pair in enumerate(approved, 1)
    ]


def joined_sales(connection: Any, approved: Sequence[Pair]) -> list[AuctionSale]:
    """Les fiches conservées, chacune avec ce que disaient celles qu'elle remplace. Lève ``MergeGuardRefused`` sans rien
    réunir si une seule paire est refusée."""
    sales = read_approved_sales(connection, approved, lock=True)
    if refused := refusals(connection, approved, sales):
        lines = [line for line in verdict_lines(approved, refused) if "refusée" in line]
        raise MergeGuardRefused(f"{len(lines)} paires refusées sur {len(approved)}. {' ; '.join(lines)}.")
    return [join_approved(sales, kept, removed) for kept, removed in _groups(approved).items()]


def _groups(approved: Sequence[Pair]) -> dict[str, list[str]]:
    groups: dict[str, list[str]] = {}
    for kept, removed in approved:
        groups.setdefault(kept, []).append(removed)
    return groups


def join_approved(sales: dict[str, AuctionSale], kept: str, removed: Sequence[str]) -> AuctionSale:
    """La fiche ``kept`` complétée par les autres : le sens est celui de la liste, quelle que soit la plus riche."""
    url = sales[kept].source_url

    def join(rows: list[AuctionSale]) -> list[AuctionSale]:
        target = next(row for row in rows if row.source_url == url)
        for row in rows:
            if row is not target:
                _complete(target, row)
        return [target]

    copies = [sales[identifier].model_copy(deep=True) for identifier in (kept, *removed)]
    # Aucune règle ne réunit ces fiches entre elles : elle choisirait la fiche conservée.
    [result] = merge_duplicate_sales(copies, then=join, published_apart=lambda _first, _second: True)
    result.dedupe_confidence = APPROVED_CONFIDENCE
    # La fusion recopie les drapeaux de la fiche absorbée, qui n'est plus une copie.
    result.quality_flags = [flag for flag in result.quality_flags if flag != PROBABLE_DUPLICATE]
    record_property_rights(result)
    return result


def _complete(kept: AuctionSale, removed: AuctionSale) -> None:
    """La fiche conservée garde ce qu'elle dit et ne reçoit que ce qui lui manque, dont une voie."""
    if street_class(kept) == "none" and street_class(removed) != "none":
        for field in LOCATION_FIELDS:
            if not is_empty(value := getattr(removed, field)):
                setattr(kept, field, value)
    absorb_streetless(kept, removed)

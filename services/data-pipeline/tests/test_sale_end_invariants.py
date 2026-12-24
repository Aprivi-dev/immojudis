"""Fin d'une vente que plusieurs sources annoncent : ce qui doit rester vrai, quelle que soit la suite des lectures.

Suites aléatoires à graine fixe, sur la vraie chaîne de la collecte. L'attendu est recalculé ici sur la dernière page de
chaque source, sans passer par le code vérifié.
"""

from __future__ import annotations

import random
from dataclasses import dataclass, replace
from datetime import datetime, timedelta
from itertools import combinations, permutations

import pytest
import time_machine
from merged_sale_rounds import TODAY, Published, page

from src.admission import catalogue_expiry_deadline, catalogue_write_rejection, retention_deadline
from src.dedupe import merge_duplicate_sales
from src.models import AuctionSale
from src.timestamps import KEPT_UNTIL, NEW_HEARING, OPENING, SALE_DATE_ROLE

ONLINE = {
    "encheres_publiques": "https://www.encheres-publiques.com/encheres/lot-1",
    "notaires": "https://www.immobilier.notaires.fr/fr/annonces/1",
}
DATED = {
    "vench": "https://www.vench.fr/vente-1.html",
    "licitor": "https://www.licitor.com/annonce/1/2/vente/1002.html",
}
CLOSED = {"adjudicated", "cancelled", "withdrawn"}
SEEDS = range(200)


def _at(day: int, hour: int) -> datetime:
    return (TODAY + timedelta(days=day)).replace(hour=hour)


@dataclass(frozen=True)
class Said:
    """Ce qu'une page dit de la vente."""

    source: str
    opens: datetime
    closes: datetime | None = None
    status: str = "upcoming"
    new_hearing: bool = False

    @property
    def raw(self) -> dict:
        online = self.source in ONLINE
        schedule = {"opens_at": self.opens.isoformat(), "closes_at": self.closes.isoformat()} if self.closes else None
        role = NEW_HEARING if self.new_hearing else OPENING if online and not self.closes else None
        price = "120000" if self.status == "adjudicated" else None
        return page(
            {**ONLINE, **DATED}[self.source], source_name=self.source, status=self.status, sale_date=self.opens.isoformat(),
            source_sale_schedule=schedule, adjudication_price_eur=price,
        ) | {SALE_DATE_ROLE: role}

    @property
    def end(self) -> datetime:
        return self.closes or self.opens

    def margin(self, last: list[Said]) -> timedelta:
        if self.status == "postponed":
            # Une autre source donne une date plus tardive : c'est la nouvelle, le report a sa réponse.
            answered = self.new_hearing or any(other.opens.date() > self.opens.date() for other in last)
            return timedelta(days=0 if answered else 180)
        return timedelta(days=30 if self.source in ONLINE and not self.closes else 0)

    def holds(self, other: Said) -> bool:
        return bool(self.closes) and self.opens.date() <= other.opens.date() <= self.closes.date()


def _next(rng: random.Random, source: str, before: Said | None, results: bool) -> Said:
    if before is None or rng.random() < 0.25:
        opens = _at(rng.choice((8, 8, 8, 9, 10, 30)), rng.choice((8, 8, 14)))
    else:
        opens = before.opens
    if source in ONLINE:
        # Créneau ajouté, prolongé, avancé, mal saisi ou retiré.
        length = rng.choice((None, None, 2, 5, 12, 52, 400))
        return Said(source, opens, opens + timedelta(days=length) if length else None)
    kind = rng.random()
    if kind < 0.15:
        return Said(source, opens, status="postponed")
    if kind < 0.25:
        return Said(source, opens + timedelta(days=20), status="postponed", new_hearing=True)
    if results and kind < 0.32:
        return Said(source, opens, status="adjudicated")
    return Said(source, opens)


def _suite(seed: int, results: bool = True) -> list[Said]:
    """2 à 4 sources, 3 à 7 lectures ; chaque source est lue au moins une fois."""
    rng = random.Random(seed)
    sources = rng.sample([*ONLINE, *DATED], rng.randint(2, 4))
    order = [*sources, *rng.choices(sources, k=max(rng.randint(3, 7) - len(sources), 0))]
    rng.shuffle(order)
    said: list[Said] = []
    last: dict[str, Said] = {}
    for source in order:
        last[source] = _next(rng, source, last.get(source), results)
        said.append(last[source])
    return said


def _read(suite: list[Said], catalogue: Published | None = None) -> AuctionSale:
    catalogue = catalogue or Published()
    for number, said in enumerate(suite):
        raw = said.raw
        sale = catalogue.read({**raw, "raw_text": f"{raw['raw_text']}, lecture {number}"})
    return sale


def _last(suite: list[Said]) -> list[Said]:
    return list({said.source: said for said in suite}.values())


def _withdrawn_closing(suite: list[Said], one: Said) -> list[datetime]:
    """La dernière clôture qu'une page a retirée sans changer de jour, 180 jours au plus après l'ouverture."""
    for said in reversed([said for said in suite if said.source == one.source]):
        if said.opens.date() != one.opens.date():
            return []
        if said.closes:
            return [min(said.closes, said.opens + timedelta(days=180))] if one.closes is None else []
    return []


def _latest_end_with_margins(suite: list[Said]) -> datetime:
    last = _last(suite)
    disputed = any(
        first.opens != second.opens and not first.holds(second) and not second.holds(first)
        for first, second in combinations(last, 2)
    )
    ends = [said.end + max(said.margin(last), timedelta(days=30 if disputed else 0)) for said in last]
    return max([*ends, *(closing for one in last for closing in _withdrawn_closing(suite, one))])


def _interleaved_otherwise(suite: list[Said], seed: int) -> list[Said]:
    """Chaque source garde la suite de ses propres lectures ; seul leur entrelacement change."""
    order = [said.source for said in suite]
    random.Random(-seed - 1).shuffle(order)
    remaining = {source: iter([said for said in suite if said.source == source]) for source in order}
    return [next(remaining[source]) for source in order]


@pytest.mark.parametrize("seed", SEEDS)
def test_the_end_of_a_sale_follows_the_last_reading_of_each_source(seed: int) -> None:
    suite = _suite(seed)
    expected, last = _latest_end_with_margins(suite), _last(suite)

    for ordered in (suite, _interleaved_otherwise(suite, seed)):
        sale = _read(ordered)

        # Gardée jusqu'à la plus tardive des fins, marges comprises, dans n'importe quel ordre.
        assert datetime.fromisoformat(sale.raw_payload[KEPT_UNTIL]) == expected
        deadline = retention_deadline(sale)
        assert sale.status in CLOSED or deadline is None or deadline == expected + timedelta(hours=24)
        # Close selon toutes ses sources, elle n'est pas affichée ouverte.
        shown_until = catalogue_expiry_deadline(sale)
        assert shown_until <= max(said.end for said in last)
        # Le créneau qui contient le jour retenu est affiché jusqu'à sa clôture.
        around = [
            said.closes for said in last
            if said.closes and said.opens.date() <= sale.sale_date.date() <= said.closes.date()
        ]
        assert sale.status in CLOSED | {"postponed"} or not around or shown_until == max(around)


@pytest.mark.parametrize("seed", range(120))
def test_duplicates_of_one_run_give_the_same_sale_in_any_order(seed: int) -> None:
    # Un même jour : à des jours différents, un seul passage ne prouve pas que c'est la même vente.
    rng = random.Random(seed)
    pages = [replace(said, opens=_at(8, rng.choice((8, 14)))) for said in _last(_suite(seed, results=False))]
    merged = set()
    for ordered in permutations(pages):
        [sale] = merge_duplicate_sales([Published().reading(said.raw) for said in ordered])
        # Reportées par deux sources à deux heures du même jour : la vente est masquée, l'ancienne heure n'est pas départagée.
        shown_until = sale.sale_date.date() if sale.status == "postponed" else catalogue_expiry_deadline(sale)
        merged.add((sale.raw_payload[KEPT_UNTIL], shown_until, sale.status))

    assert len(merged) == 1


def _row_or_reading(said: Said, kind: str) -> AuctionSale:
    """Une vente à fusionner : page lue à ce passage, fiche en échec ou inchangée, ou ligne en base."""
    if kind in {"_detail_fetch_failed", "_known_unchanged"}:
        return Published().reading({**said.raw, kind: True})
    catalogue = Published()
    if kind == "read now":
        return catalogue.reading(said.raw)
    catalogue.read(said.raw)
    if kind == "row without reading":
        for observation in catalogue.row["observations"]:
            observation.pop("reading")
        catalogue.row["raw_payload"].pop(KEPT_UNTIL)
    if kind == "row with a lost reading":
        catalogue.lose_reading(said.raw["source_url"])
    return catalogue.stored()


@pytest.mark.parametrize("seed", range(240))
def test_merging_rows_keeps_the_end_of_a_page_without_recorded_reading(seed: int) -> None:
    rng = random.Random(seed)
    pages = [replace(said, opens=_at(8, 8)) for said in _last(_suite(seed, results=False))]
    kinds = ("read now", "row", "row without reading", "row with a lost reading", "_detail_fetch_failed", "_known_unchanged")
    [sale] = merge_duplicate_sales([_row_or_reading(said, rng.choice(kinds)) for said in pages])

    assert datetime.fromisoformat(sale.raw_payload[KEPT_UNTIL]) >= _latest_end_with_margins(pages)


@pytest.mark.parametrize("kind", ["row without reading", "row with a lost reading", "_detail_fetch_failed"])
@pytest.mark.parametrize("closes", [60, None], ids=["window", "opening only"])
def test_a_merge_during_the_auction_does_not_close_it(kind: str, closes: int | None) -> None:
    online = Said("encheres_publiques", _at(8, 8), _at(closes, 8) if closes else None)
    with time_machine.travel(_at(10, 8), tick=False):
        rows = [_row_or_reading(Said("vench", _at(8, 8)), "row"), _row_or_reading(online, kind)]
        [sale] = merge_duplicate_sales(rows)

        assert retention_deadline(sale) == _at((closes or 8 + 30) + 1, 8)
        assert closes is None or catalogue_write_rejection(sale) is None


@pytest.mark.parametrize("seed", range(120))
def test_a_page_read_during_the_auction_does_not_close_it(seed: int) -> None:
    suite = [said for said in _suite(seed, results=False) if said.status != "postponed"]
    if not suite:
        pytest.skip("Rien que des reports")
    catalogue = Published()
    _read(suite, catalogue)
    now = TODAY + timedelta(days=11, hours=1)
    with time_machine.travel(now, tick=False):
        for again in _last(suite):
            sale = _read([again], catalogue)
    running = [said for said in _last(suite) if said.end > now]

    assert datetime.fromisoformat(sale.raw_payload[KEPT_UNTIL]) == _latest_end_with_margins(suite)
    assert not running or (sale.status != "past" and catalogue_expiry_deadline(sale) > now)


@pytest.mark.parametrize("computed", [False, True], ids=["row from before", "row with its end computed"])
@pytest.mark.parametrize("seed", range(120))
def test_a_row_whose_readings_are_unknown_keeps_at_least_its_deadline(seed: int, computed: bool) -> None:
    suite = _suite(seed, results=False)
    catalogue = Published()
    _read(suite, catalogue)
    if not computed:
        catalogue.row["raw_payload"].pop(KEPT_UNTIL)
    for said in _last(suite):
        catalogue.lose_reading({**ONLINE, **DATED}[said.source])
    before = retention_deadline(catalogue.stored())
    after = retention_deadline(_read([suite[-1]], catalogue))

    assert before is None or after is None or after >= before


def test_a_reading_from_before_the_role_takes_it_from_the_sale() -> None:
    """Ventes en ligne marquées par supabase/repairs/20270104130100 : seule la ligne porte le rôle."""
    catalogue = Published()
    online, dated = Said("encheres_publiques", _at(8, 8)), Said("vench", _at(8, 8))
    _read([online, dated], catalogue)
    for observation in catalogue.row["observations"]:
        observation["reading"]["raw"].pop(SALE_DATE_ROLE, None)
    sale = _read([dated], catalogue)

    assert retention_deadline(sale) == _at(8 + 30 + 1, 8)

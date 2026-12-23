"""Suites de lectures de deux sources : la vente se stabilise, sans valeur orpheline ni changement perdu."""

import random

import pytest
from merged_sale_rounds import ALPHA, BETA, Catalogue, day, hearing, page

from src import sale_finalization
from src.normalize import normalize_sale

LAWYERS = ((None, None), ("Maître Alpha", "01 00 00 00 01"), ("Maître Beta", "01 00 00 00 02"))
CHOICES = {
    "starting_price_eur": ("100000", "80000", "60000"),
    "sale_date": (hearing(30), hearing(58)),
    "occupancy_status": (None, "libre", "occupé"),
    "rooms_count": (None, 2, 3),
    "lawyer": LAWYERS,
}


@pytest.fixture(autouse=True)
def _light_finalization(monkeypatch):
    monkeypatch.setattr(sale_finalization, "finalize_sale_for_app", lambda _sale, **_kwargs: None)


def _page(url, facts):
    name, contact = facts["lawyer"]
    return page(url, **{**facts, "lawyer": None, "lawyer_name": name, "lawyer_contact": contact})


def _facts(sale):
    return {
        "starting_price_eur": sale.starting_price_eur,
        "sale_date": day(sale),
        "occupancy_status": sale.occupancy_status,
        "rooms_count": sale.rooms_count,
        "lawyer": (sale.lawyer_name, sale.lawyer_contact),
    }


def _published(url, facts):
    return _facts(normalize_sale(_page(url, facts)))


@pytest.mark.parametrize("seed", range(60))
def test_any_sequence_settles_on_values_the_sources_still_give(seed):
    draw = random.Random(seed)
    facts = {url: {name: values[0] for name, values in CHOICES.items()} for url in (ALPHA, BETA)}
    catalogue = Catalogue()
    for url in facts:
        catalogue.read(_page(url, facts[url]))
    if seed % 3 == 0:
        catalogue.lose_reading(draw.choice((ALPHA, BETA)))
    changed = {}
    for _ in range(6):
        url = draw.choice((ALPHA, BETA))
        name = draw.choice(sorted(CHOICES))
        value = draw.choice(CHOICES[name])
        if value != facts[url][name]:
            facts[url][name] = value
            changed[name] = (url, value)
        catalogue.read(_page(url, facts[url]))
        if draw.random() < 0.5:
            catalogue.reread_detail(_page(url, facts[url]))
    rounds = [_facts(catalogue.read(_page(url, facts[url]))) for url in (ALPHA, BETA) * 3]

    assert rounds[3] == rounds[4] == rounds[5]
    given = {url: _published(url, facts[url]) for url in facts}
    for name, value in rounds[-1].items():
        assert value in {given[url][name] for url in facts}, name
        if name in changed and seed % 3 and changed[name][1] not in (None, (None, None)):
            assert value == given[changed[name][0]][name], name

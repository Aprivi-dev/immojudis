"""Les paires que le rapport imprime et que le propriétaire recopie ; leur écriture : ``test_approved_pairs_postgres.py``."""

from __future__ import annotations

import logging

import httpx
import pytest

from src import dedupe_candidates
from src.dedupe_approval import parse_approved_pairs
from src.merge_guards import MergeGuardRefused
from src.models import AuctionSale
from src.normalize import normalize_sale
from src.reviewed_aliases import registry_from_rows
from src.storage import duplicate_sweep
from src.storage.duplicate_sweep import build_plan

URLS = {
    "licitor": "https://www.licitor.com/annonce/{}.html",
    "avoventes": "https://avoventes.fr/enchere/{}",
    "info_encheres": "https://www.info-encheres.com/vente-{}.html",
}


def _id(number: int) -> str:
    return f"00000000-0000-4000-8000-{number:012d}"


def _sale(source: str, number: int, street: str) -> AuctionSale:
    sale = normalize_sale({
        "source_name": source,
        "source_url": URLS[source].format(number),
        "city": "Montréal",
        "postal_code": "11990",
        "address": f"{street}, 11990 Montreal",
        "property_type": "house",
        "surface_m2": "80,50",
        "starting_price_eur": "70 000 €",
        "sale_date": "mardi 5 janvier 2027 à 14h",
    })
    sale.id = _id(number)
    sale.tribunal = "TJ Ville"
    return sale


def _catalogue() -> list[AuctionSale]:
    """Une paire (1, 2), puis un groupe de trois (3, 4, 5)."""
    return [
        _sale("avoventes", 1, "3 rue Haute"),
        _sale("licitor", 2, "3 rue Haute"),
        _sale("avoventes", 3, "8 rue Basse"),
        _sale("licitor", 4, "8 rue Basse"),
        _sale("info_encheres", 5, "8 rue Basse"),
    ]


def _plan(**options):
    return build_plan(_catalogue(), registry_from_rows([]), **options)


PAIR = (_id(1), _id(2))


def _group(plan) -> set[tuple[str, str]]:
    group = next(group for group in plan.groups if len(group.secondaries) == 2)
    return {(group.primary.id, row.id) for row in group.secondaries}


def test_the_pairs_of_the_report_are_accepted_as_they_are_printed() -> None:
    plan = _plan()
    printed = [line.split("`")[1] for line in duplicate_sweep.markdown_summary(plan).splitlines() if line.startswith("| `")]

    assert set(parse_approved_pairs(",".join(printed))) == {PAIR, *_group(plan)}
    assert parse_approved_pairs(",".join(printed)) == tuple(tuple(pair.split(":")) for pair in printed)


def test_a_sale_kept_and_removed_is_named_by_the_number_of_its_pair() -> None:
    pairs = [PAIR, (_id(3), _id(4)), (_id(4), _id(5)), (_id(6), _id(2))]
    with pytest.raises(MergeGuardRefused, match=r"paires n° 1, 2, 4\."):
        parse_approved_pairs(",".join(map(":".join, pairs)))


# --- rapport -----------------------------------------------------------------------------------------------


@pytest.mark.parametrize("readable", [True, False])
def test_the_report_says_whether_an_account_has_data_without_saying_more(monkeypatch, tmp_path, caplog, readable) -> None:
    def fake_get(url, params, headers, timeout):
        request = httpx.Request("GET", url)
        rows = [{"sale_id": _id(2)}] * 7 if url.endswith("/user_sale_unlocks") else []
        return httpx.Response(200 if readable else 403, json=rows, request=request)

    monkeypatch.setattr(httpx, "get", fake_get)
    monkeypatch.setattr(dedupe_candidates, "load_settings", lambda: {
        "supabase_url": "https://supabase.test", "supabase_service_role_key": "secret"
    })
    monkeypatch.setattr(dedupe_candidates, "plan_duplicate_reconciliation", _plan)
    summary, output = tmp_path / "summary.md", tmp_path / "report.json"
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(summary))

    with caplog.at_level(logging.INFO):
        dedupe_candidates.report_duplicate_candidates(output=output)

    rows = {line.split("`")[1]: line for line in summary.read_text(encoding="utf-8").splitlines() if line.startswith("| `")}
    assert len(rows) == 3
    for pair, row in rows.items():
        expected = "non lu" if not readable else "oui" if pair == ":".join(PAIR) else "non"
        assert f"| {expected} |" in row
        assert "Montréal (11)" in row and "TJ Ville" in row and "80.50 m²" in row
    published = summary.read_text(encoding="utf-8") + output.read_text(encoding="utf-8") + caplog.text
    assert f"| {duplicate_sweep.ACCOUNT_DATA_READ} |" in published and duplicate_sweep.ACCOUNT_DATA_NOT_READ in published
    assert "Données de compte" not in published
    assert "rue Haute" not in published and "user_sale_unlocks" not in published

"""Diagnostic de la publication finale : des comptes et des noms de champs, jamais une donnée."""

from __future__ import annotations

import json
from typing import Any

import pytest

from src.final_publication import MAX_FIELDS, describe_changes


def _print(contacts: list[Any] | None = None, **row: Any) -> str:
    return json.dumps([row, contacts or []], sort_keys=True)


def _fields(before: dict[str, Any], after: dict[str, Any]) -> dict[str, int]:
    return describe_changes([(_print(raw_payload=before), _print(raw_payload=after))])["changed_fields"]


def test_sales_and_fields_are_counted_once_per_sale() -> None:
    same = _print(title="Maison")
    result = describe_changes([
        (same, same),
        (None, same),
        (_print(title="Maison", flags=[{"a": 1}, {"a": 2}]), _print(title="Villa", flags=[{"a": 3}, {"a": 4}])),
        (_print(title="Maison"), _print(title="Villa")),
        (_print(), _print([{"phone": "0500000000"}])),
    ])

    assert result == {
        "without_fingerprint": 1, "changed": 3, "changed_fields": {"title": 2, "flags.a": 1, "internal_contacts": 1},
    }


@pytest.mark.parametrize("block", ["surface_analysis", "asset_normalization", "investment_analysis"])
def test_a_path_stops_at_three_keys_in_a_computed_block(block: str) -> None:
    before = {block: {"candidates": [{"evidence": {"quote": "a"}, "id": 1}]}}
    after = {block: {"candidates": [{"evidence": {"quote": "b"}, "id": 2}]}}
    assert _fields(before, after) == {f"raw_payload.{block}.candidates": 1}


@pytest.mark.parametrize("key", ["detail_ma_tre_jean_dupont", "caracteristique_ma_tre_jean_dupont"])
def test_a_key_made_from_a_page_label_is_never_shown(key: str) -> None:
    before = {"source_blocks": {"description": "a"}}
    assert _fields(before, {"source_blocks": {"description": "a", key: "b"}}) == {"raw_payload.source_blocks": 1}


@pytest.mark.parametrize(
    ("before", "after"),
    [({}, {"rooms": 1}), ({"rooms": 1}, {}), ({"rooms": 1}, {"rooms": 1.0}), ({"rooms": None}, {"rooms": 0}),
     ({"rooms": [1]}, {"rooms": [1, 2]}), ({"rooms": [1, 2]}, {"rooms": [2, 1]}), ({}, {"rooms": None})],
)
def test_every_difference_of_the_fingerprint_is_named(before: dict[str, Any], after: dict[str, Any]) -> None:
    assert _fields(before, after) == {"raw_payload.rooms": 1}


@pytest.mark.parametrize(
    "key",
    ["https://example.test/annonce", "Jean Dupont", "Dupont", "rue-des-lilas", "contact@example.test", "0500000000",
     "a9b8c7d6e5f4a3b2c1d0e9f8", "ref_2099351", "prénom", "a" * 41, ""],
)
def test_a_key_that_comes_from_the_data_is_masked(key: str) -> None:
    assert _fields({}, {key: 1}) == {"raw_payload.*": 1}


@pytest.mark.parametrize("key", ["surface_m2", "_known_unchanged", "geocode", "caracteristique_land_surface_m2"])
def test_a_field_name_is_kept(key: str) -> None:
    assert _fields({}, {key: 1}) == {f"raw_payload.{key}": 1}


def test_only_the_most_frequent_fields_are_listed() -> None:
    names = [f"field_{chr(97 + index)}" for index in range(MAX_FIELDS + 5)]
    pairs = [(_print(), _print(**dict.fromkeys(names, 1))), (_print(), _print(field_o=1))]

    listed = describe_changes(pairs)["changed_fields"]

    assert len(listed) == MAX_FIELDS
    assert next(iter(listed.items())) == ("field_o", 2)

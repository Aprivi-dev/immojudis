"""Tranches de lignes bornées en octets : ce que PostgreSQL ouvre en mémoire suit le poids du paramètre JSON."""

import json

from psycopg.types.json import Jsonb

from src.storage.postgrest_payload import MAX_JSON_PARAMETER_BYTES, json_slices


def _row(name: str, size: int) -> dict[str, str]:
    return {"id": name, "text": "x" * size}


def test_a_slice_weighs_what_is_sent_and_never_exceeds_the_limit() -> None:
    rows = [{"id": str(index), "text": "é" * (index % 7) * 10} for index in range(200)]

    slices = list(json_slices(rows, max_bytes=1_000))

    assert [row for part in slices for row in part.rows] == rows
    assert len(slices) > 1
    for part in slices:
        assert part.bytes == len(json.dumps(Jsonb(part.rows).obj).encode()) <= 1_000
        assert part.heaviest_row_bytes == max(len(json.dumps(row).encode()) for row in part.rows)


def test_slices_are_as_full_as_the_limit_allows() -> None:
    rows = [_row(str(index), 100) for index in range(4)]
    two_rows = len(json.dumps(rows[:2]))

    assert [len(part.rows) for part in json_slices(rows, max_bytes=two_rows)] == [2, 2]
    assert [len(part.rows) for part in json_slices(rows, max_bytes=two_rows - 1)] == [1, 1, 1, 1]


def test_a_row_heavier_than_the_limit_goes_alone_and_whole() -> None:
    rows = [_row("a", 10), _row("b", 5_000), _row("c", 10)]

    assert [part.rows for part in json_slices(rows, max_bytes=1_000)] == [[rows[0]], [rows[1]], [rows[2]]]


def test_a_light_batch_stays_in_one_slice() -> None:
    rows = [_row(str(index), 1_000) for index in range(25)]

    assert [part.rows for part in json_slices(rows)] == [rows]
    assert list(json_slices([])) == []
    assert MAX_JSON_PARAMETER_BYTES == 2_000_000

"""Payload sanitising applied before any PostgREST or Postgres write."""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator
from dataclasses import dataclass
from decimal import Decimal
from typing import Any

LOGGER = logging.getLogger(__name__)

POSTGREST_MAX_PAYLOAD_DEPTH = 64
# PostgreSQL ouvre un paramètre JSON en entier avant d'écrire sa première ligne : le pic de mémoire de la connexion
# suit le poids du paramètre (plusieurs fois sa taille), pas le nombre de lignes.
MAX_JSON_PARAMETER_BYTES = 2_000_000


@dataclass(frozen=True)
class JsonSlice:
    """Lignes à envoyer dans un même paramètre JSON, et leur poids une fois sérialisées."""

    rows: list[Any]
    bytes: int
    heaviest_row_bytes: int


def json_slices(rows: list[Any], max_bytes: int = MAX_JSON_PARAMETER_BYTES) -> Iterator[JsonSlice]:
    """Coupe ``rows``, dans l'ordre, en tranches d'au plus ``max_bytes`` octets de JSON et d'au moins une ligne.

    Le poids est celui de ``json.dumps``, que psycopg envoie tel quel pour un ``Jsonb``. Une ligne plus lourde que la
    limite part seule : elle n'est ni coupée ni tronquée.
    """
    current: list[Any] = []
    total = heaviest = 0
    for row in rows:
        weight = len(json.dumps(row))
        # Les deux crochets de la liste, ou « , » devant une ligne de plus.
        if current and total + 2 + weight > max_bytes:
            yield JsonSlice(current, total, heaviest)
            current, total, heaviest = [], 0, 0
        current.append(row)
        total += 2 + weight
        heaviest = max(heaviest, weight)
    if current:
        yield JsonSlice(current, total, heaviest)


def log_publication_write(table: str, parts: list[JsonSlice]) -> None:
    """Note le poids d'une écriture, avant l'envoi : la ligne existe même si la base s'arrête.

    Le journal est public : des tailles, jamais un contenu.
    """
    LOGGER.info(
        "Publication write table=%s rows=%s bytes=%s heaviest_row_bytes=%s statements=%s",
        table,
        sum(len(part.rows) for part in parts),
        sum(part.bytes for part in parts),
        max(part.heaviest_row_bytes for part in parts),
        len(parts),
    )


def _sanitize_postgrest_payload(
    value: Any,
    *,
    _path: str = "root",
    _active_paths: dict[int, str] | None = None,
    _depth: int = 0,
) -> Any:
    if isinstance(value, str):
        return value.replace("\x00", "")
    if isinstance(value, Decimal):
        return int(value) if value == value.to_integral_value() else float(value)
    if not isinstance(value, (list, dict)):
        return value

    if _depth > POSTGREST_MAX_PAYLOAD_DEPTH:
        raise ValueError(
            f"PostgREST payload exceeds maximum nesting depth {POSTGREST_MAX_PAYLOAD_DEPTH} at {_path}"
        )

    active_paths = _active_paths if _active_paths is not None else {}
    value_id = id(value)
    first_path = active_paths.get(value_id)
    if first_path is not None:
        raise ValueError(
            f"PostgREST payload cycle detected at {_path}; container first seen at {first_path}"
        )
    active_paths[value_id] = _path
    try:
        if isinstance(value, list):
            return [
                _sanitize_postgrest_payload(
                    item,
                    _path=f"{_path}[{index}]",
                    _active_paths=active_paths,
                    _depth=_depth + 1,
                )
                for index, item in enumerate(value)
            ]
        return {
            key: _sanitize_postgrest_payload(
                item,
                _path=f"{_path}[{key!r}]",
                _active_paths=active_paths,
                _depth=_depth + 1,
            )
            for key, item in value.items()
        }
    finally:
        del active_paths[value_id]

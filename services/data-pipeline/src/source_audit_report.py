"""Sorties communes des audits manuels de sources : un bilan chiffré public et, en local seulement, le détail lu.

Le bilan (``--output`` et journal) ne porte que des nombres, des dates de passage et des noms fixes du code : source,
champ, état, motif, type d'erreur. Les ventes auditées viennent de listes versionnées, donc connues : le bilan les
compte par source, sans ligne par vente, même numérotée. Le détail (``--details``) garde les textes et les adresses
lus ; il n'est écrit que sur demande, jamais dans GitHub Actions, dont les journaux et les artefacts sont publics.
"""

from __future__ import annotations

import argparse
import json
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from pathlib import Path
from typing import Any

import httpx

from src.config import in_github_actions


def parse_audit_args(parser: argparse.ArgumentParser, argv: Sequence[str] | None) -> argparse.Namespace:
    parser.add_argument("--output", required=True, type=Path, help="bilan chiffré (JSON)")
    parser.add_argument("--details", type=Path, help="détail lu, en local seulement ; à garder hors du dépôt")
    args = parser.parse_args(argv)
    if args.details is not None and in_github_actions():
        parser.error("--details est refusé dans GitHub Actions")
    return args


def error_code(exc: Exception) -> str:
    """Type de l'erreur, avec le code HTTP s'il y en a un ; jamais son message, qui cite l'adresse lue."""
    if isinstance(exc, httpx.HTTPStatusError):
        return f"{type(exc).__name__} {exc.response.status_code}"
    return type(exc).__name__


def outcome_counts(rows: Iterable[Mapping[str, Any]]) -> dict[str, Any]:
    """Nombre de ventes par ``status`` et par ``reason``, deux codes fixes ; le message d'erreur est dans ``error``."""
    rows = list(rows)
    return {
        "rows": len(rows),
        "statuses": Counter(row["status"] for row in rows),
        "reasons": Counter(row["reason"] for row in rows if "reason" in row),
    }


def write_json(path: Path, data: Mapping[str, Any]) -> None:
    """Remplace le fichier d'un coup : un audit interrompu garde la dernière version complète."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(path.name + ".tmp")
    temporary.write_text(json.dumps(data, ensure_ascii=False, indent=2, default=str), encoding="utf-8")
    temporary.replace(path)

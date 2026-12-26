"""Ce que la publication finale d'une collecte réécrit, en chiffres et en noms de champs.

Le journal d'une collecte est public : jamais une valeur, une URL ni un nom. Une clé de ``raw_payload`` peut venir des
données (``source_checks`` est rangé par URL) : seule une clé écrite comme un nom de champ est montrée, les autres
deviennent ``*``.
"""

from __future__ import annotations

import json
import re
from collections import Counter
from collections.abc import Iterable, Iterator
from typing import Any

MAX_FIELDS = 10
# « raw_payload.surface_analysis.candidates » : plus profond, les sous-clés d'un même bloc rempliraient la liste.
MAX_DEPTH = 3
_FIELD_NAME = re.compile(r"_?[a-z][a-z0-9]*(?:_[a-z0-9]+)*")
# Un identifiant ou une empreinte commence parfois par une lettre : il porte une longue suite sans séparateur.
_DATA_LIKE = re.compile(r"\d{4}|(?=[a-z]*\d)[a-z0-9]{12}")
_ABSENT = object()


def describe_changes(fingerprints: Iterable[tuple[str | None, str]]) -> dict[str, Any]:
    """Compte les ventes d'après leurs empreintes (publication anticipée, maintenant), et nomme ce qui a changé.

    ``changed_fields`` : nombre de ventes par champ, les ``MAX_FIELDS`` plus fréquents.
    """
    without_fingerprint = changed = 0
    fields: Counter[str] = Counter()
    for early, now in fingerprints:
        if early is None:
            without_fingerprint += 1
        elif early != now:
            changed += 1
            fields.update(set(_changed_paths(_written(early), _written(now))))
    ranked = sorted(fields.items(), key=lambda item: (-item[1], item[0]))
    return {
        "without_fingerprint": without_fingerprint,
        "changed": changed,
        "changed_fields": dict(ranked[:MAX_FIELDS]),
    }


def _written(fingerprint: str) -> dict[str, Any]:
    row, internal_contacts = json.loads(fingerprint)
    return {**row, "internal_contacts": internal_contacts}


def _changed_paths(before: Any, after: Any, path: tuple[str, ...] = ()) -> Iterator[str]:
    if len(path) < MAX_DEPTH and isinstance(before, dict) and isinstance(after, dict):
        for key in before.keys() | after.keys():
            yield from _changed_paths(before.get(key, _ABSENT), after.get(key, _ABSENT), (*path, _shown(key)))
    elif isinstance(before, list) and isinstance(after, list) and len(before) == len(after):
        for old, new in zip(before, after, strict=True):
            yield from _changed_paths(old, new, path)
    # Comme l'empreinte : 1 et 1.0 s'écrivent différemment.
    elif before is _ABSENT or after is _ABSENT or json.dumps(before, sort_keys=True) != json.dumps(after, sort_keys=True):
        yield ".".join(path)


def _shown(key: str) -> str:
    return key if len(key) <= 40 and _FIELD_NAME.fullmatch(key) and not _DATA_LIKE.search(key) else "*"

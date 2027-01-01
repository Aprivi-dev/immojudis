"""Ce que la publication finale d'une collecte réécrit : les ventes changées depuis la publication anticipée.

Le diagnostic (``describe_changes``) va dans le journal de la collecte, qui est public : il ne cite aucune valeur, et des
clés seulement. Une clé peut venir de la page (``source_blocks`` reprend des libellés, ``source_checks`` est rangé par
URL) : un chemin s'arrête donc à deux clés, trois dans un bloc de ``COMPUTED_BLOCKS``. En seconde protection, une clé
qui n'a pas la forme d'un nom de champ devient ``*`` ; cette forme ne prouve pas l'origine de la clé.
"""

from __future__ import annotations

import json
import re
from collections import Counter
from collections.abc import Iterable, Iterator
from typing import Any

from src.models import AuctionSale
from src.sale_procedure import without_check_times

MAX_FIELDS = 10
# Blocs calculés par notre code, dont les clés de premier niveau sont toutes écrites dans le code.
COMPUTED_BLOCKS = frozenset({
    ("raw_payload", "asset_normalization"),
    ("raw_payload", "investment_analysis"),
    ("raw_payload", "surface_analysis"),
})
_FIELD_NAME = re.compile(r"_?[a-z][a-z0-9]*(?:_[a-z0-9]+)*")
# Un identifiant ou une empreinte commence parfois par une lettre : il porte une longue suite sans séparateur.
_DATA_LIKE = re.compile(r"\d{4}|(?=[a-z]*\d)[a-z0-9]{12}")
_ABSENT = object()


def sale_fingerprints(sales: list[AuctionSale]) -> dict[str, str]:
    return {sale.source_url: sale_fingerprint(sale) for sale in sales if sale.source_url}


def sales_to_write_again(
    sales: list[AuctionSale],
    fingerprints: dict[str, str],
) -> list[AuctionSale]:
    """Ventes à réécrire, dans l'ordre d'origine : toutes celles d'une ``source_url`` dont une au moins a changé.

    Deux annonces réunies à la même ligne partagent sa ``source_url`` et la dernière écrite l'emporte. Réécrire la
    première seule remettrait son ancien état.
    """
    if not fingerprints:
        return sales
    changed = {
        sale.source_url for sale in sales if fingerprints.get(sale.source_url) != sale_fingerprint(sale)
    }
    return [sale for sale in sales if not sale.source_url or sale.source_url in changed]


def _without_procedure_check_times(value: object) -> object:
    """Copie de ``value`` où chaque procédure (la colonne et ses copies dans ``raw_payload``) est sans heure de contrôle."""
    if isinstance(value, list):
        return [_without_procedure_check_times(item) for item in value]
    if not isinstance(value, dict):
        return value
    return {
        key: without_check_times(item)
        if key == "sale_procedure" and isinstance(item, dict)
        else _without_procedure_check_times(item)
        for key, item in value.items()
    }


def sale_fingerprint(sale: AuctionSale) -> str:
    """Tout ce qui serait écrit, contacts internes compris, sauf l'heure du contrôle de la procédure.

    Chaque finalisation refait ce contrôle : son heure seule ne justifie pas de réécrire la vente.
    """
    return json.dumps(
        [
            {
                **_without_procedure_check_times(sale.to_storage_dict(exclude_none=False)),
                "internal_contact_readings": sale.internal_contact_readings,
            },
            sale.internal_contacts,
        ],
        sort_keys=True,
        default=str,
        ensure_ascii=False,
    )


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
    if (len(path) < 2 or path in COMPUTED_BLOCKS) and isinstance(before, dict) and isinstance(after, dict):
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

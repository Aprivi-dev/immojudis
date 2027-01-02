"""Les risques des ventes à venir suivent leurs constats en vigueur (``DOCUMENT_FINDINGS_ENABLED``, ``src.sale_risks``).

Lit la seule vue ``public.auction_sale_current_document_findings``. Deux moments :

- toute publication d'une vente pose d'abord ses constats en vigueur (:func:`set_current_risks`) ;
- entre deux publications, le passage des constats et la commande d'exclusion réécrivent les ventes dont les risques stockés ne
  sont plus ceux-là (:func:`rewrite_outdated_risks`, :func:`rewrite_risks_of_sale`) : vente jugée, relue, ou qui a perdu ses
  constats.

Éteint, une publication rend la vente à la règle par mots, sauf une vente exclue : ses pièces ne lui donnent plus de risque. La
commande d'exclusion, elle, ne dépend pas de l'interrupteur.

Ce qui reste à faire ne se note nulle part : c'est l'écart entre ``raw_payload`` de la vente et la vue. Une réécriture qui échoue
garde cet écart, et le passage suivant la retrouve.
"""

from __future__ import annotations

import time
from collections import Counter
from typing import Any

from src.asset_normalization import score_again
from src.catalogue_lock import CatalogueLockTimeout, catalogue_writer_lock
from src.document_ai_pass import UPCOMING_SALE_SQL
from src.document_findings_ai import READING_VERSION
from src.document_reading_exclusions import SALES_OF_URL_SQL, is_sale_excluded_from_document_reading
from src.models import AuctionSale
from src.sale_risks import READING_KEY, findings_are_enabled, risk_reading, risks_come_from_findings
from src.storage.known_sale_projection import DATA_REFRESH_SALE_SELECT

# Attente du verrou du catalogue, tenu par une collecte ou un enrichissement : au-delà, le passage suivant reprend.
LOCK_WAIT_SECONDS = 60.0
# Une réécriture, lectures comprises.
_REWRITE_SECONDS = 15.0

_CURRENT_FINDINGS_SQL = """
left join public.auction_sale_current_document_findings current_findings
  on current_findings.sale_id = sale.id and current_findings.rule_version = %(version)s
"""
_FINDINGS_OF_SALES_SQL = f"""
select sale.source_url, current_findings.findings
  from public.auction_sales sale {_CURRENT_FINDINGS_SQL}
 where sale.source_url = any(%(source_urls)s)
"""
_STORED_READINGS_SQL = f"""
select sale.id, current_findings.findings, sale.raw_payload -> '{READING_KEY}'
  from public.auction_sales sale {_CURRENT_FINDINGS_SQL}
 where {UPCOMING_SALE_SQL}
 order by sale.sale_date nulls last, sale.id
"""
_LOCKED_SALE_SQL = f"""
select to_jsonb(stored)
  from (select {DATA_REFRESH_SALE_SELECT} from public.auction_sales where id = %s for no key update) stored
"""


def set_current_risks(connection: Any, sales: list[AuctionSale]) -> None:
    """Pose sur chaque vente ses constats en vigueur, et refait sa note s'ils ont changé ; éteint, la rend aux mots."""
    if findings_are_enabled():
        _follow_findings(connection, sales)
        return
    for sale in sales:
        if READING_KEY not in sale.raw_payload:
            continue
        if is_sale_excluded_from_document_reading(connection, sale.source_url):
            _follow_findings(connection, [sale])
        else:
            del sale.raw_payload[READING_KEY]
            score_again(sale)


def _follow_findings(connection: Any, sales: list[AuctionSale]) -> None:
    parameters = {"version": READING_VERSION, "source_urls": [sale.source_url for sale in sales]}
    findings = dict(connection.execute(_FINDINGS_OF_SALES_SQL, parameters).fetchall())
    for sale in sales:
        reading = risk_reading(READING_VERSION, findings.get(sale.source_url))
        if sale.raw_payload.get(READING_KEY) != reading:
            sale.raw_payload[READING_KEY] = reading
            score_again(sale)


def rewrite_outdated_risks(connection: Any, db_url: str, *, seconds: float) -> dict[str, Any]:
    """Réécrit les ventes à venir dont les risques ne suivent plus leurs constats, les ventes jugées d'abord ; rend des comptes."""
    if not findings_are_enabled():
        return {}
    return _rewrite_each(connection, db_url, _outdated_sales(connection), seconds=seconds, lock_wait_seconds=LOCK_WAIT_SECONDS)


def rewrite_risks_of_sale(connection: Any, db_url: str, source_url: str, *, seconds: float) -> dict[str, Any]:
    """Même réécriture pour les ventes que désigne une URL, passées comprises (commande d'exclusion), interrupteur éteint
    compris. ``by_words`` : ventes dont les risques ne viennent pas des constats, laissées telles quelles."""
    sales = connection.execute(SALES_OF_URL_SQL, {"url": source_url}).fetchall()
    rows = connection.execute(
        "select id from public.auction_sales where source_url = any(%s)", ([url for (url,) in sales],)
    ).fetchall()
    return _rewrite_each(connection, db_url, [sale_id for (sale_id,) in rows], seconds=seconds, lock_wait_seconds=seconds)


def _rewrite_each(
    connection: Any, db_url: str, sale_ids: list[Any], *, seconds: float, lock_wait_seconds: float
) -> dict[str, Any]:
    """Le verrou du catalogue n'est pris que le temps d'une vente. ``left`` : celles qui attendent le passage suivant."""
    connection.commit()
    ends_at = time.monotonic() + seconds
    done = 0
    counts: Counter[str] = Counter()
    failed: Counter[str] = Counter()
    for sale_id in sale_ids:
        seconds_left = ends_at - time.monotonic() - _REWRITE_SECONDS
        if seconds_left <= 0:
            break
        try:
            with catalogue_writer_lock(db_url, label="sale risks", wait_seconds=min(lock_wait_seconds, seconds_left)):
                counts[_rewrite(connection, sale_id)] += 1
                connection.commit()
        except CatalogueLockTimeout:
            counts["lock_timeout"] += 1
            break
        except Exception as exc:
            connection.rollback()
            failed[type(exc).__name__] += 1
            continue
        done += 1
    left = len(sale_ids) - done
    return {
        **counts,
        **({"left": left} if left else {}),
        **({"failed": dict(sorted(failed.items()))} if failed else {}),
    }


def _outdated_sales(connection: Any) -> list[Any]:
    rows = connection.execute(_STORED_READINGS_SQL, {"version": READING_VERSION}).fetchall()
    connection.commit()
    outdated = [
        (findings is None, sale_id) for sale_id, findings, stored in rows if stored != risk_reading(READING_VERSION, findings)
    ]
    return [sale_id for _, sale_id in sorted(outdated, key=lambda item: item[0])]


def _rewrite(connection: Any, sale_id: Any) -> str:
    """Ce qui a été fait de la vente : ``rewritten``, ``unchanged``, ``by_words`` ou ``gone``. Les constats sont relus sous le
    verrou de sa ligne : une vente exclue entre-temps n'en garde rien."""
    from src.storage.supabase_client import write_risks_and_score

    # Le verrou du catalogue est tenu : une vente occupée ailleurs attend le passage suivant.
    connection.execute("set local lock_timeout = '5s'")
    row = connection.execute(_LOCKED_SALE_SQL, (sale_id,)).fetchone()
    if row is None:
        return "gone"
    # D'anciennes lignes portent un nul là où le modèle a une valeur par défaut.
    sale = AuctionSale(**{column: value for column, value in row[0].items() if value is not None})
    if not risks_come_from_findings(sale):
        return "by_words"
    before = sale.raw_payload.get(READING_KEY)
    _follow_findings(connection, [sale])
    if sale.raw_payload[READING_KEY] == before:
        return "unchanged"
    write_risks_and_score(connection, sale)
    return "rewritten"


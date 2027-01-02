"""Ventes exclues de la lecture automatique des pièces (lot V3b-0, migration 20261208100000).

Une vente exclue n'est plus lue par aucun modèle : ni par l'extraction des faits
(``src.enrichment.extract_structured``), ni par la lecture détaillée des pièces (``src.document_reading``), ni par la
lecture de leurs pages (``src.document_vision_reading`` : passe d'écriture et banc), ni par celle de leur référence
cadastrale ou de leurs constats (``src.document_parcels_pass`` et ``src.document_findings_pass``, qui effacent aussi ce qui
est déjà gardé), ni par les essais
(``scripts/fact_chunk_trial.py``, ``scripts/document_reading_trial.py``). Sa lecture déjà servie aux abonnés est
supprimée (:func:`forget_readings_of_excluded_sales`) ; les faits déjà extraits restent sur la fiche. La règle « cette
vente est-elle exclue ? » n'est écrite qu'ici : :data:`EXCLUDED_SALE_SQL` pour une requête qui parcourt les ventes
(alias ``sale``), :func:`is_sale_excluded_from_document_reading` pour une vente seule, et
:func:`is_reading_refused` pour une vente en mémoire, juste avant un envoi. Toutes disent la même chose : l'URL de
l'exclusion est l'URL source de la vente, ou l'une des URL qu'elle a reprises en absorbant un doublon.

L'inscription se fait par la commande opérateur ``python -m scripts.exclude_sale_from_document_reading``.
"""

from __future__ import annotations

from collections.abc import Iterable
from typing import Any
from uuid import UUID

from src.config import direct_database_url, load_settings, supabase_configured
from src.pipeline_usage import QueueJobDeferred

REASONS = ("opposition", "correction", "autre")
_UNREADABLE = [0]


class ReadingExclusionsUnreadable(QueueJobDeferred):
    """La liste des exclusions n'a pas pu être lue : rien n'est envoyé, la lecture est reportée sans compter d'essai."""


def _sale_has_url_sql(url: str) -> str:
    """Condition SQL vraie quand la vente ``sale`` est désignée par ``url`` (expression SQL) : c'est son URL source,
    ou un élément de ``source_urls`` quand c'est un tableau (URL reprise en absorbant un doublon). Seule écriture de
    cette correspondance côté collecte ; la base l'écrit à l'identique dans ``app_private.sale_has_opposition`` et
    dans la recherche par URL de ``app_private.erase_sale_market_estimate_snapshots`` (migration
    ``supabase/migrations/20261213100000_sale_snapshot_cadastre_before_removal.sql``) : à changer ensemble."""
    return f"(sale.source_url = {url} or (jsonb_typeof(sale.source_urls) = 'array' and sale.source_urls ? {url}))"


# Condition SQL vraie quand la vente ``sale`` (public.auction_sales) est exclue.
EXCLUDED_SALE_SQL = f"""exists (
    select 1
      from public.document_reading_exclusions exclusion
     where {_sale_has_url_sql("exclusion.source_url")}
  )"""

# Les ventes (URL source) que désigne une URL, par la même correspondance (paramètre nommé ``url``) : celle que la
# commande d'exclusion a inscrite, retrouvée même après une fusion de doublons.
SALES_OF_URL_SQL = f"""
select sale.source_url
  from public.auction_sales sale
 where {_sale_has_url_sql("%(url)s")}
 order by sale.source_url
"""

_SALE_EXCLUDED_SQL = f"""
select exists (select 1 from public.document_reading_exclusions where source_url = %s)
    or coalesce((select {EXCLUDED_SALE_SQL} from public.auction_sales sale where sale.source_url = %s), false)
"""

_EXCLUDE_SQL = """
insert into public.document_reading_exclusions (source_url, reason, data_subject_request_id)
values (%s, %s, %s)
on conflict (source_url) do nothing
returning source_url
"""

# Migration 20261213100000 : passe au motif « opposition » une exclusion existante, ce qui efface l'instantané
# d'estimation de la vente (app_private.sale_market_estimate_snapshots) ; rend le nombre d'instantanés effacés.
_RECORD_OPPOSITION_SQL = "select app_private.record_document_reading_opposition(%s, %s)"


# La lecture des pièces servie aux abonnés Analyse (``public.auction_document_readings``, écrite par
# ``src.document_reading``) d'une vente exclue est supprimée, pas vidée : ``points`` est non nul par contrainte, et une
# lecture « terminée » sans point se lirait « rien à signaler ». Sans ligne, le site dit qu'aucune lecture n'existe ;
# la table n'a ni journal ni purge propre à garder (seule la suppression de la vente l'efface, en cascade), et la vente
# exclue n'est plus jamais lue, la ligne ne revient donc pas.
_FORGET_READINGS_SQL = f"""
delete from public.auction_document_readings reading
 using public.auction_sales sale
 where reading.sale_id = sale.id
   and {EXCLUDED_SALE_SQL}
"""


def is_sale_excluded_from_document_reading(conn: Any, source_url: str) -> bool:
    """La vente d'URL source ``source_url`` est exclue de toute lecture automatique de ses pièces.

    Vraie aussi quand la vente n'est plus en base mais que son URL est inscrite (vente absorbée par un doublon).
    """
    row = conn.execute(_SALE_EXCLUDED_SQL, (source_url, source_url)).fetchone()
    return bool(row and row[0])


def is_reading_refused(source_url: str, absorbed_urls: Iterable[str] = ()) -> bool:
    """La vente en mémoire d'URL source ``source_url`` est exclue, par cette URL ou l'une de celles qu'elle a reprises
    (peut-être pas encore écrites en base).

    À appeler juste avant un envoi à un modèle. Sans aucune base configurée (tests, export local), il n'existe pas de
    liste : False. Une base configurée qui ne répond pas lève :class:`ReadingExclusionsUnreadable`.
    """
    settings = load_settings()
    if not settings.get("supabase_db_url") and not supabase_configured(settings):
        return False
    from src.storage.supabase_client import shared_postgres_connection

    try:
        with shared_postgres_connection(direct_database_url(settings)) as connection:
            urls = dict.fromkeys((source_url, *absorbed_urls))
            return any(is_sale_excluded_from_document_reading(connection, url) for url in urls)
    except Exception as exc:
        _UNREADABLE[0] += 1
        raise ReadingExclusionsUnreadable(
            f"Document reading exclusions unreadable ({type(exc).__name__}); reading deferred"
        ) from exc


def unreadable_exclusions() -> int:
    """Lectures arrêtées dans ce processus parce que la liste ne se lisait pas (rapport du travailleur de la file)."""
    return _UNREADABLE[0]


def exclude_sale_from_document_reading(
    conn: Any, source_url: str, *, reason: str, request_id: UUID | None = None
) -> bool:
    """Inscrit l'exclusion ; rend False si la vente l'était déjà (l'inscription existante reste telle quelle)."""
    if reason not in REASONS:
        raise ValueError(f"motif hors liste : attendu l'un de {', '.join(REASONS)}")
    row = conn.execute(_EXCLUDE_SQL, (source_url, reason, str(request_id) if request_id else None)).fetchone()
    return row is not None


def record_opposition_on_existing_exclusion(conn: Any, source_url: str, *, request_id: UUID | None = None) -> int:
    """L'URL est déjà exclue (``exclude_sale_from_document_reading`` a rendu False) et l'opposition doit quand même
    produire ses effets : le motif passe à « opposition » (la demande est rattachée si l'exclusion n'en avait pas),
    ce qui efface l'instantané d'estimation de la vente. Rend le nombre d'instantanés effacés.

    Sans ce passage, une URL déjà exclue pour correction ou autre motif garderait l'instantané, que la base n'efface
    que pour le motif « opposition ».
    """
    row = conn.execute(_RECORD_OPPOSITION_SQL, (source_url, str(request_id) if request_id else None)).fetchone()
    return int(row[0]) if row and row[0] is not None else 0


def forget_readings_of_excluded_sales(conn: Any) -> int:
    """Supprime la lecture des pièces servie aux abonnés de toute vente exclue ; rend le nombre de lectures retirées.

    Sans paramètre : la règle d'exclusion seule désigne les ventes, et un second appel ne retire plus rien.
    """
    return int(conn.execute(_FORGET_READINGS_SQL).rowcount or 0)

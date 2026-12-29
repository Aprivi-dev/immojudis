"""Invalidation du cache public après le retrait d'une vente (point 4 du compte-rendu du 18/10/2026).

``python -m src.cache_invalidation --flush``

Un déclencheur de ``public.auction_sales`` (migration ``20261028100000_catalogue_invalidations.sql``) écrit
l'identifiant d'une vente dans ``app_private.catalogue_invalidations`` quand elle quitte le catalogue public
(statut, quarantaine, date) ou quand une ligne visible est supprimée, dans la transaction même de la
modification : aucun chemin d'écriture ne peut l'oublier, et rien n'est lu avant le COMMIT.

Ce module vide cette boîte d'envoi. Il est lancé à la fin de chaque collecte planifiée, dans une étape
dédiée de ``data-pipeline.yml`` (la seule avec ``PIPELINE_CALLBACK_SECRET`` et ``CRON_SECRET``) :

* lit au plus ``BATCH_SIZE`` (100) lignes à la fois, ``for update skip locked`` : deux passages qui se
  chevauchent ne se marchent pas dessus ;
* ``POST {SITE_URL}/api/pipeline/revalidate-sale`` avec ``Authorization: Bearer $PIPELINE_CALLBACK_SECRET``
  (à défaut ``$CRON_SECRET``, voir ``callback_secret``), les identifiants distincts du lot et les lieux
  (tribunal, département) où ces ventes étaient listées, pour que le site n'expire que ces pages ; 10 s au plus, aucune redirection suivie (le secret ne part pas ailleurs) ;
* ne supprime les lignes que sur une réponse 2xx. Sur toute autre réponse (ou une erreur réseau), le lot
  reste en place, le passage s'arrête (inutile d'insister auprès d'un site qui répond mal) et le suivant
  reprend ;
* au plus ``MAX_BATCHES`` lots par passage, pour que l'étape reste courte même après une fusion massive ;
* ne lève jamais. Une panne passagère (site, base) sort avec le code 0 : une invalidation en échec ne doit pas
  faire échouer la collecte (le cache expire de toute façon en quelques minutes), elle est visible dans les
  compteurs journalisés et dans une annotation ``::warning::``. Une configuration absente ou invalide
  (``SITE_URL``, ni ``PIPELINE_CALLBACK_SECRET`` ni ``CRON_SECRET``, ``SUPABASE_DB_URL``) sort avec le code 1 et une annotation ``::error::`` :
  l'étape est rouge (le travail reste vert, ``continue-on-error``) au lieu de sauter en silence.

Ne journalise jamais le secret, ni l'URL de connexion.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import sys
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass
from typing import Any
from urllib.parse import urlsplit

import httpx

from src.storage.answer_deadline import bound_database_answers
from src.storage.supabase_client import connect as postgres_connect

LOGGER = logging.getLogger(__name__)

BATCH_SIZE = 100
"""Identifiants par appel : le maximum que la route accepte (``MAX_SALES_PER_CALL``)."""
MAX_BATCHES = 20
"""Lots par passage (2 000 lignes) : une fusion massive de doublons s'écoule en quelques passages."""
REQUEST_TIMEOUT_SECONDS = 10.0
REVALIDATE_PATH = "/api/pipeline/revalidate-sale"

SELECT_SQL = """
select id, sale_id::text, listed_on
  from app_private.catalogue_invalidations
 order by at, id
 limit %s
   for update skip locked
"""
DELETE_SQL = "delete from app_private.catalogue_invalidations where id = any(%s)"

Listing = dict[str, str | None]
PostFunction = Callable[[str, list[str], list[Listing] | None, str], int]


@dataclass
class FlushSummary:
    """Compteurs d'un passage. Aucune donnée personnelle, aucun secret."""

    batches: int = 0
    rows_read: int = 0
    sales_notified: int = 0
    requests_ok: int = 0
    requests_failed: int = 0
    rows_deleted: int = 0
    last_status: int | None = None
    skipped: str | None = None
    error: str | None = None
    capped: bool = False


def site_origin(value: str | None) -> str | None:
    """Origine ``https://hôte`` de ``SITE_URL``, ou ``None`` si l'adresse ne convient pas.

    Le secret part vers cette adresse : https obligatoire (http seulement en local), ni identifiants, ni
    chemin, ni paramètres.
    """
    text = (value or "").strip()
    if not text:
        return None
    try:
        parts = urlsplit(text)
        host = parts.hostname
        parts.port  # noqa: B018 - lève ValueError sur un port illisible
    except ValueError:
        return None
    if not host or parts.username or parts.password or parts.query or parts.fragment:
        return None
    if parts.path not in ("", "/"):
        return None
    local = host in ("localhost", "127.0.0.1", "::1")
    if parts.scheme != "https" and not (parts.scheme == "http" and local):
        return None
    return f"{parts.scheme}://{parts.netloc}"


def distinct_listings(listings: list[Listing | None]) -> list[Listing] | None:
    """Les lieux distincts d'un lot, ou ``None`` si l'un d'eux est inconnu : le site expire alors toutes les pages."""
    distinct: list[Listing] = []
    for listing in listings:
        if listing is None:
            return None
        if listing not in distinct:
            distinct.append(listing)
    return distinct


def post_revalidation(url: str, sale_ids: list[str], listed_on: list[Listing] | None, secret: str) -> int:
    """Un appel à la route d'invalidation ; renvoie le code HTTP, ou 0 si l'appel n'a pas abouti."""
    try:
        response = httpx.post(
            url,
            json={"saleIds": sale_ids} | ({} if listed_on is None else {"listedOn": listed_on}),
            headers={"authorization": f"Bearer {secret}", "user-agent": "Immojudis-cache-invalidation"},
            timeout=REQUEST_TIMEOUT_SECONDS,
            follow_redirects=False,
        )
    except httpx.HTTPError as exc:
        LOGGER.warning("Cache invalidation: request failed (%s)", type(exc).__name__)
        return 0
    return response.status_code


def flush(
    *,
    db_url: str,
    site_url: str,
    cron_secret: str,
    connect: Callable[..., Any] = postgres_connect,
    post: PostFunction = post_revalidation,
    batch_size: int = BATCH_SIZE,
    max_batches: int = MAX_BATCHES,
) -> FlushSummary:
    """Vide la boîte d'envoi par lots. Ne lève jamais."""
    summary = FlushSummary()
    origin = site_origin(site_url)
    if origin is None:
        summary.skipped = "invalid_site_url"
        return summary
    url = f"{origin}{REVALIDATE_PATH}"
    try:
        with connect(db_url) as db:
            while summary.batches < max_batches:
                rows = db.execute(SELECT_SQL, (batch_size,)).fetchall()
                if not rows:
                    break
                summary.batches += 1
                summary.rows_read += len(rows)
                # Une vente peut avoir plusieurs lignes (plusieurs bascules) : un identifiant par appel.
                sale_ids = list(dict.fromkeys(str(row[1]).lower() for row in rows))
                summary.sales_notified += len(sale_ids)
                listed_on = distinct_listings([row[2] for row in rows])
                status = post(url, sale_ids, listed_on, cron_secret)
                if status == 400 and listed_on is not None:
                    # Un site d'une autre version peut refuser les lieux : sans eux, il expire toutes les pages.
                    status = post(url, sale_ids, None, cron_secret)
                summary.last_status = status
                if 200 <= status < 300:
                    summary.requests_ok += 1
                    db.execute(DELETE_SQL, ([row[0] for row in rows],))
                    db.commit()
                    summary.rows_deleted += len(rows)
                    continue
                # Le lot reste en place (relâche aussi les verrous) : le prochain passage le reprend.
                summary.requests_failed += 1
                db.rollback()
                break
            else:
                summary.capped = True
    except Exception as exc:  # noqa: BLE001 - jamais d'échec de collecte à cause de l'invalidation
        summary.error = type(exc).__name__
        LOGGER.warning("Cache invalidation: %s", summary.error)
    return summary


def callback_secret(values: Mapping[str, str]) -> str:
    """Le secret des rappels du pipeline : ``PIPELINE_CALLBACK_SECRET``, à défaut ``CRON_SECRET``.

    Dès que ``PIPELINE_CALLBACK_SECRET`` est posé sur Vercel, ``/api/pipeline/revalidate-sale`` n'accepte plus
    que lui (``src/lib/cron-auth.ts``) ; le repli sur ``CRON_SECRET`` couvre la transition. Ordre de bascule :
    docs/vercel_setup.md, « Secret des rappels du pipeline ».
    """
    return (values.get("PIPELINE_CALLBACK_SECRET") or "").strip() or (values.get("CRON_SECRET") or "").strip()


def main(argv: list[str] | None = None, *, env: Mapping[str, str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Invalidation du cache public après un retrait de vente.")
    parser.add_argument("--flush", action="store_true", required=True, help="vider la boîte d'envoi")
    parser.parse_args(argv)
    values = os.environ if env is None else env

    db_url = (values.get("SUPABASE_DB_URL") or "").strip()
    site_url = (values.get("SITE_URL") or "").strip()
    secret = callback_secret(values)
    missing = [
        name
        for name, value in (
            ("SUPABASE_DB_URL", db_url),
            ("SITE_URL", site_url),
            # Le secret des rappels, ou à défaut CRON_SECRET (callback_secret) : le code nomme les deux.
            ("PIPELINE_CALLBACK_SECRET_OR_CRON_SECRET", secret),
        )
        if not value
    ]
    if missing:
        summary = FlushSummary(skipped="missing_" + "_".join(name.lower() for name in missing))
    else:
        summary = flush(db_url=db_url, site_url=site_url, cron_secret=secret)

    return _emit(summary)


def _emit(summary: FlushSummary) -> int:
    """Journalise le résultat. Code 1 si l'invalidation a été sautée faute de configuration."""
    payload = {"event": "cache_invalidation", **asdict(summary)}
    print(json.dumps(payload, sort_keys=True), flush=True)
    if summary.skipped:
        # Configuration absente ou invalide : l'invalidation ne partira jamais tant qu'on ne la corrige pas.
        # L'étape devient rouge (le travail reste vert : continue-on-error), avec une annotation d'erreur.
        print(
            f"::error title=Invalidate public cache::cache NON invalidé ({summary.skipped}) : "
            "renseigner la variable de dépôt SITE_URL et les secrets SUPABASE_DB_URL et "
            "PIPELINE_CALLBACK_SECRET (à défaut CRON_SECRET) ; "
            "les lignes restent dans app_private.catalogue_invalidations pour le prochain passage",
            flush=True,
        )
        return 1
    problem = summary.error or (summary.requests_failed and "request_failed")
    if problem:
        # Panne passagère : annotation visible dans le résumé du workflow ; l'étape reste verte.
        print(
            f"::warning title=Invalidate public cache::cache non invalidé ({problem}) ; "
            "les lignes restent dans app_private.catalogue_invalidations pour le prochain passage",
            flush=True,
        )
    return 0


if __name__ == "__main__":
    bound_database_answers()
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s - %(message)s")
    sys.exit(main())

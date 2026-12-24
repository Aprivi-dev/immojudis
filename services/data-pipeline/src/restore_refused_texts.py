"""Remet en service les textes de pièces déjà lus que la base garde, quand robots.txt interdit de redemander la pièce.

    python -m src.restore_refused_texts            # compte seulement : rien n'est écrit en base
    python -m src.restore_refused_texts --apply    # écrit (prend le verrou d'écriture du catalogue)

Concerne les ventes à venir de ``SOURCE_NAME`` dont le manifeste porte une pièce refusée par robots.txt sans son texte,
alors qu'une ligne d'extraction plus ancienne le contient encore. L'état écrit est celui de la règle ordinaire
(``src.robots_refusals``) : ``text_kept`` vrai, preuve au manifeste, texte joint, faits. Aucune pièce n'est demandée :
la passe ordinaire (``enrich_sale_from_pdfs``) est rejouée sans son téléchargement.

Une pièce ne revient que si la dernière lecture non vide de la vente la contient, à la même adresse, avec des
empreintes et des longueurs cohérentes, et si rien n'indique qu'elle a été remplacée, retirée ou supprimée.

Une ligne vide plus récente que cette lecture vient du refus lui-même ou d'une pièce supprimée avant lui (404) ; la base
ne garde pas la cause. Le premier refus observé sur le même site tranche (:func:`site_refusals`) : robots.txt est lu
avant toute requête, donc un texte perdu depuis vient du refus, si l'interdiction vise tout le site. Perdu avant : doute,
la pièce est exclue (``emptied_before_refusal``). Une pièce du site contrôlée depuis sans être refusée montre une
interdiction partielle : toutes celles du site sont exclues (``site_partly_open``), sauf si les règles robots.txt gardées
en base expliquent cette permission (:class:`StoredRobotsRules`) ou si aucune ligne n'est plus récente que son texte
(:func:`_kept_since_reading`). Le manifeste ne garde que le dernier contrôle de chaque
pièce : si toutes ont fini par être refusées, une interdiction d'abord partielle ne s'y voit pas.

Aucun modèle n'est appelé. Les faits des pièces sont relus dans le texte ; ceux du modèle sont repris du cache durable
des extractions (``src.llm_cache``). Les appels que l'écriture ferait faire ensuite à la collecte (faits absents du
cache, synthèse des pièces à refaire) sont comptés, et l'écriture est refusée au-delà de ``--accept-paid-calls``.

Le compte ne porte que des nombres, des motifs et des dates au jour près : ni adresse, ni commune, ni texte, ni longueur
(journaux publics). Le comptage cherche aussi, sans jamais s'en servir pour écrire, les textes manquants dans les lignes
plus anciennes et dans le cache de la collecte (:class:`OtherTexts`). Outil à usage unique : la liste de ce qu'il faut retirer après usage est dans le runbook.
Marche à suivre et retour arrière : ``docs/runbooks/vidage-des-pieces.md``.
"""

from __future__ import annotations

import argparse
import json
import logging
import shutil
import sys
import tempfile
from collections import Counter
from collections.abc import Callable, Iterable, Sequence
from copy import deepcopy
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from urllib.parse import urlsplit

from src.admission import catalogue_write_rejection, quarantine_reason
from src.catalogue_lock import catalogue_writer_lock
from src.config import DATA_DIR, LLM_EXTRACTIONS_DIR, direct_database_url, load_settings, user_agent
from src.document_reading import DOCUMENT_READING_VERSION, documents_from_manifest, input_fingerprint
from src.document_reading_exclusions import is_sale_excluded_from_document_reading
from src.enrichment.extract_structured import enrich_sale_with_llm, needs_fact_extraction
from src.freshness import document_fingerprint
from src.models import AuctionSale
from src.normalize import clean_text
from src.pdf_enrichment import PdfEnrichmentStats, enrich_sale_from_pdfs
from src.pdf_progress import document_url, is_modern_payload, payload_text_sha256
from src.robots_refusals import ROBOTS_DISALLOWED, proven_text_urls, refused_documents_by_url
from src.sale_finalization import derive_sale_facts
from src.sale_local_files import sale_storage_id
from src.sold_lot import sold_lot_from_sale
from src.source_withdrawal import known_withdrawn_sources, sale_is_fully_withdrawn
from src.sources import robots_policy_store
from src.sources.common import RobotsRules, robots_origin_key
from src.storage.pdf_persistence_rows import PDF_EXTRACTION_PROVIDER, without_removed_nul
from src.storage.supabase_client import (
    _load_pdf_texts,
    connect,
    fetch_sale_for_data_refresh,
    upsert_sales_to_supabase,
)
from src.timestamps import assumed_utc_timestamp

SOURCE_NAME = "cessions_etat"
#: Au-delà, le compte ne correspond plus à la réparation prévue : rien n'est écrit.
MAX_SALES = 15
#: Copie du cache de la collecte, que le workflow range à part : rien d'autre ne doit la lire.
COLLECTION_CACHE_DIR = DATA_DIR / "restored-cache"

CANDIDATES_SQL = """
select sale.source_url
  from public.auction_sales sale
 where sale.source_name = %s
   and sale.status in ('active', 'unknown', 'upcoming', 'postponed')
   and (
     jsonb_path_exists(
       sale.raw_payload, '$.document_analysis.permanent_document_failures[*] ? (@.reason == "robots_disallowed")'
     )
     or jsonb_path_exists(
       sale.raw_payload, '$.document_analysis.robots_refused_documents[*] ? (!(@.text_kept == true))'
     )
   )
 order by sale.id
"""
READINGS_SQL = """
select extraction.result, extraction.updated_at, extraction.created_at
  from public.auction_extractions extraction
 where extraction.source_url = %s and extraction.provider = %s and jsonb_typeof(extraction.result) = 'array'
 order by extraction.updated_at desc
"""
#: Même règle de date que le catalogue public : une vente de l'État sans date y reste tant que son annonce est active.
VISIBILITY_SQL = """
select sale.sale_date is null,
       app_private.sale_catalogue_projection_is_live(
         sale.catalogue_expiry_materialized, sale.catalogue_expiry_deadline, sale.sale_date,
         sale.catalogue_expiry_fallback, sale.catalogue_state_observed_at, sale.catalogue_state_end_estimate)
  from public.auction_sales sale
 where sale.source_url = %s
"""
#: Contrôles de toutes les ventes de la source, même passées ou sans refus.
MANIFESTS_SQL = """
select jsonb_build_object(
         'permanent_document_failures', analysis -> 'permanent_document_failures',
         'robots_refused_documents', analysis -> 'robots_refused_documents',
         'blocked_document_urls', analysis -> 'blocked_document_urls',
         'http_checked_at_by_url', analysis -> 'http_checked_at_by_url',
         'cache_proof', analysis -> 'cache_proof',
         'documents_listed', analysis -> 'documents_listed',
         'checked_at', analysis -> 'checked_at'
       )
  from public.auction_sales sale, lateral (select sale.raw_payload -> 'document_analysis' as analysis) manifest
 where sale.source_name = %s
   and jsonb_typeof(analysis) = 'object'
"""
DOCUMENT_READING_SQL = """
select reading.input_fingerprint, reading.prompt_version, reading.status
  from public.auction_document_readings reading
  join public.auction_sales sale on sale.id = reading.sale_id
 where sale.source_url = %s
"""
BACKUP_TABLE = "app_private.restored_document_texts_backup"
#: La copie porte des données personnelles que la purge des ventes n'efface pas.
BACKUP_RETENTION = timedelta(days=7)
#: État d'avant l'écriture, puis ce que la reprise a écrit : le retour arrière du runbook ne touche qu'une vente
#: restée telle quelle. ``to_jsonb`` rend les dates dans le fuseau de la session, le même à l'écriture et au retour.
BACKUP_SQL = f"""
set time zone 'UTC';
create table if not exists {BACKUP_TABLE} (
  source_url text primary key,
  sale_row jsonb not null,
  extraction_rows jsonb not null,
  backed_up_at timestamptz not null default now(),
  restored_sale_digest text,
  restored_extraction_ids uuid[]
);
alter table {BACKUP_TABLE} enable row level security;
revoke all on {BACKUP_TABLE} from public, anon, authenticated;
"""
#: Une vente déjà copiée mais non écrite est recopiée.
BACKUP_ROW_SQL = f"""
insert into {BACKUP_TABLE} (source_url, sale_row, extraction_rows)
select sale.source_url, to_jsonb(sale), coalesce((
         select jsonb_agg(to_jsonb(extraction)) from public.auction_extractions extraction
          where extraction.source_url = sale.source_url and extraction.provider = '{PDF_EXTRACTION_PROVIDER}'
       ), '[]'::jsonb)
  from public.auction_sales sale
 where sale.source_url = %s
on conflict (source_url) do update set
  sale_row = excluded.sale_row, extraction_rows = excluded.extraction_rows, backed_up_at = now(),
  restored_sale_digest = null, restored_extraction_ids = null
"""
MARK_RESTORED_SQL = f"""
update {BACKUP_TABLE} backup
   set restored_sale_digest = md5(to_jsonb(sale)::text),
       restored_extraction_ids = array(
         select extraction.id from public.auction_extractions extraction
          where extraction.source_url = sale.source_url and extraction.provider = '{PDF_EXTRACTION_PROVIDER}'
            and not backup.extraction_rows @> jsonb_build_array(to_jsonb(extraction))
       )
  from public.auction_sales sale
 where sale.source_url = backup.source_url and backup.source_url = %s
"""


class PaidCallRefused(RuntimeError):
    """Un fait manque au cache durable : il faudrait appeler le modèle, ce que cette commande ne fait jamais."""


class _CacheOnlyClient:
    """Client de modèle qui n'appelle rien : ``enrich_sale_with_llm`` ne rend que les extractions déjà en cache."""

    def is_available(self) -> bool:
        return True

    def generate_json(self, _system_prompt: str, _user_prompt: str) -> dict[str, Any]:
        raise PaidCallRefused("no model call in this command")


@dataclass(frozen=True)
class Reading:
    """Dernière lecture non vide d'une vente, par adresse, et les lignes sans texte écrites depuis, avec leurs dates de
    création et de dernière écriture : le texte d'une ligne vidée sur place a disparu entre les deux."""

    payloads: dict[str, dict[str, Any]]
    read_at: datetime
    later: list[tuple[dict[str, dict[str, Any]], datetime, datetime]]


#: Ce que les règles robots.txt gardées en base disent d'une adresse.
FORBIDDEN = "forbidden"
ALLOWED_BY_EXCEPTION = "allowed_by_exception"  # une règle Allow l'emporte sur l'interdiction (images)
OUTSIDE_THE_BAN = "outside_the_ban"  # aucune règle Disallow ne la vise
RULES_UNKNOWN = "rules_unknown"  # copie absente, illisible, de plus de 24 heures ou faite pour un autre agent


class StoredRobotsRules:
    """Règles robots.txt gardées en base (``robots_policy_store``), lues une fois par origine. Aucune requête au site."""

    def __init__(self) -> None:
        self._by_origin: dict[str, RobotsRules | None] = {}

    def verdict(self, url: str) -> str:
        origin = robots_origin_key(url)
        if origin is None:
            return RULES_UNKNOWN
        if origin not in self._by_origin:
            self._by_origin[origin] = self._load(origin)
        rules = self._by_origin[origin]
        if rules is None:
            return RULES_UNKNOWN
        if not rules.can_fetch(url):
            return FORBIDDEN
        ban = RobotsRules(tuple(rule for rule in rules.rules if rule[0] == "disallow"))
        return OUTSIDE_THE_BAN if ban.can_fetch(url) else ALLOWED_BY_EXCEPTION

    @staticmethod
    def _load(origin: str) -> RobotsRules | None:
        shared = robots_policy_store.load(origin)
        copy = shared.copy if shared is not None else None
        return RobotsRules(copy.rules) if copy is not None and copy.usable(user_agent(), datetime.now(UTC)) else None


#: Deux passes d'une même visite de la vente se suivent de près.
SAME_VISIT = timedelta(hours=1)
#: Une passe lit six pièces au plus. Jusqu'à cette date, la passe suivante retirait du manifeste l'échec du lot d'avant.
DOCUMENTS_PER_PASS = 6
REFUSALS_KEPT_SINCE = datetime(2026, 12, 24, 13, 2, 55, tzinfo=UTC)


@dataclass(frozen=True)
class AllowedCheck:
    """Dernier contrôle d'une pièce que son manifeste ne dit pas refusée."""

    at: datetime
    #: ``received`` : fichier reçu ; ``failed`` : autre échec enregistré ; ``untraced`` : issue absente du manifeste. Une
    #: vente de plus de six pièces y perd l'échec de ses premiers lots, un refus comme une suppression.
    outcome: str
    near_refusal: bool  # à moins de ``SAME_VISIT`` d'un refus du même site dans la même vente
    #: Refus que le manifeste a perdu, si les règles gardées interdisent aussi la pièce : ce n'est pas une permission.
    erased_refusal: bool


@dataclass(frozen=True)
class SiteRefusals:
    first_at: datetime
    #: Pièces du site contrôlées depuis sans être refusées, comptées par verdict des règles gardées en base.
    allowed_since: Counter[str]
    #: Les contrôles de celles que ces règles interdisent.
    forbidden_checks: list[AllowedCheck]
    #: Pièces dont le contrôle est un refus perdu par le manifeste (``AllowedCheck.erased_refusal``).
    erased_refusals: list[str]

    @property
    def partly_open(self) -> bool:
        """Les règles gardées n'expliquent pas une de ces permissions : l'interdiction a pu ne pas tout viser."""
        return bool(set(self.allowed_since) - {ALLOWED_BY_EXCEPTION, OUTSIDE_THE_BAN})


@dataclass
class SalePlan:
    """Une vente prête à écrire, et les appels payants qui suivraient."""

    sale: AuctionSale
    texts: int
    read_at: datetime
    first_refused_at: datetime
    fact_calls: int
    reading_calls: int


def _days(dates: Iterable[datetime]) -> dict[str, str] | None:
    """Premier et dernier jour de ``dates`` : jamais l'heure, le journal est public."""
    days = sorted(date.astimezone(UTC).date().isoformat() for date in dates)
    return {"oldest": days[0], "newest": days[-1]} if days else None


@dataclass
class Report:
    examined: int = 0
    plans: list[SalePlan] = field(default_factory=list)
    excluded_sales: Counter[str] = field(default_factory=Counter)
    excluded_documents: Counter[str] = field(default_factory=Counter)
    #: Jours entre lesquels le texte des pièces exclues dans le doute (``emptied_before_refusal``) a disparu.
    emptied_in_doubt: Counter[str] = field(default_factory=Counter)
    #: Contrôles sans refus postérieurs au premier refus de leur site, par verdict des règles robots.txt.
    allowed_since_first_refusal: Counter[str] = field(default_factory=Counter)
    #: Sites dont une pièce que les règles interdisent a été contrôlée sans refus depuis le premier.
    contradicted_sites: list[SiteRefusals] = field(default_factory=list)
    erased_refusals: int = 0
    #: Pièces exclues par ``site_partly_open`` : leur texte a-t-il disparu après le dernier de ces contrôles ?
    partly_open_texts: Counter[str] = field(default_factory=Counter)
    errors: Counter[str] = field(default_factory=Counter)
    #: Absent quand la commande écrit.
    other_texts: OtherTexts | None = None

    @property
    def paid_calls(self) -> int:
        return sum(plan.fact_calls + plan.reading_calls for plan in self.plans)

    def as_dict(self) -> dict[str, Any]:
        return {
            "sales_examined": self.examined,
            "sales_to_restore": len(self.plans),
            "sales_to_quarantine": sum(quarantine_reason(plan.sale) is not None for plan in self.plans),
            "texts_to_restore": sum(plan.texts for plan in self.plans),
            "excluded_sales": dict(sorted(self.excluded_sales.items())),
            "excluded_documents": dict(sorted(self.excluded_documents.items())),
            "allowed_since_first_refusal": dict(sorted(self.allowed_since_first_refusal.items())),
            "allowed_while_forbidden": self._allowed_while_forbidden(),
            "erased_refusals": self.erased_refusals,
            "partly_open_texts": dict(sorted(self.partly_open_texts.items())),
            "errors": dict(sorted(self.errors.items())),
            "later_paid_calls": {
                "facts": sum(plan.fact_calls for plan in self.plans),
                "document_readings": sum(plan.reading_calls for plan in self.plans),
            },
            "last_readings": _days(plan.read_at for plan in self.plans),
            "first_refusals": _days(plan.first_refused_at for plan in self.plans),
            "emptied_in_doubt": dict(sorted(self.emptied_in_doubt.items())),
            **({"other_texts": self.other_texts.as_dict()} if self.other_texts is not None else {}),
        }

    def _allowed_while_forbidden(self) -> dict[str, Any]:
        checks = [check for site in self.contradicted_sites for check in site.forbidden_checks]
        return {
            "first_refusals": _days(site.first_at for site in self.contradicted_sites),
            "checks": _days(check.at for check in checks),
            "near_a_refusal_of_the_sale": sum(check.near_refusal for check in checks),
            "outcomes": dict(sorted(Counter(check.outcome for check in checks).items())),
        }


class SaleExcluded(Exception):
    """La vente n'est pas reprise ; le message est le motif compté."""


# --- Choix des textes -----------------------------------------------------------------------------------------------


def _dict_items(value: object) -> list[dict[str, Any]]:
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def _failure_reasons(analysis: object) -> dict[str, str]:
    items = analysis.get("permanent_document_failures") if isinstance(analysis, dict) else None
    return {document_url(item): str(item.get("reason") or "") for item in _dict_items(items)}


def site_refusals(analyses: Iterable[dict[str, Any]], robots: StoredRobotsRules) -> dict[str, SiteRefusals]:
    """Refus de chaque site, d'après les manifestes de toutes les ventes de la source.

    Le manifeste d'une pièce revérifiée chaque jour ne garde que son dernier contrôle ; celui d'une vente qu'on ne relit
    plus garde le premier. Un contrôle sans date, ou antérieur au premier refus, ne dit rien de l'interdiction."""
    first: dict[str, datetime] = {}
    # Par adresse. Un refus perdu dans une vente ne cache pas une permission relevée dans une autre.
    last_allowed: dict[tuple[str, bool], AllowedCheck] = {}
    for analysis in analyses:
        checked = {document_url(url): date for url, date in (analysis.get("http_checked_at_by_url") or {}).items()}
        since = {url: item.get("refused_since") for url, item in refused_documents_by_url(analysis).items()}
        for url, reason in _failure_reasons(analysis).items():
            if reason == ROBOTS_DISALLOWED and not since.get(url):
                since[url] = checked.get(url) or analysis.get("checked_at")
        blocked = {document_url(url) for url in analysis.get("blocked_document_urls") or []}
        allowed = {url: date for url, date in checked.items() if url not in since and url not in blocked}
        for url, value in since.items():
            if (date := assumed_utc_timestamp(value)) is not None:
                first[_host(url)] = min(first.get(_host(url), date), date)
        refused_at = [
            (_host(url), date) for url in since if (date := assumed_utc_timestamp(checked.get(url) or since[url]))
        ]
        in_several_passes = int(analysis.get("documents_listed") or 0) > DOCUMENTS_PER_PASS
        proven = {document_url(item) for item in _dict_items((analysis.get("cache_proof") or {}).get("documents"))}
        failed = _failure_reasons(analysis)
        for url, value in allowed.items():
            date = assumed_utc_timestamp(value)
            if date is None:
                continue
            outcome = "received" if url in proven else "failed" if url in failed else "untraced"
            near_refusal = any(site == _host(url) and abs(date - at) <= SAME_VISIT for site, at in refused_at)
            erased = (
                outcome == "untraced" and near_refusal and in_several_passes and date < REFUSALS_KEPT_SINCE
            )
            known = last_allowed.get((url, erased))
            if known is None or known.at < date:
                last_allowed[url, erased] = AllowedCheck(date, outcome, near_refusal, erased)
    refusals = {site: SiteRefusals(first_at, Counter(), [], []) for site, first_at in first.items()}
    for (url, _erased), check in last_allowed.items():
        site = refusals.get(_host(url))
        # Même date : même passe, qui a donc refusé une pièce du site et pu en demander une autre.
        if site is not None and check.at >= site.first_at:
            verdict = robots.verdict(url)
            if check.erased_refusal and verdict == FORBIDDEN:
                site.erased_refusals.append(url)
                continue
            site.allowed_since[verdict] += 1
            if verdict == FORBIDDEN:
                site.forbidden_checks.append(check)
    return refusals


def _host(url: str) -> str:
    return (urlsplit(url).hostname or "").removeprefix("www.")


def last_reading(rows: Sequence[tuple[Any, datetime, datetime]]) -> Reading | None:
    """``rows`` : lignes d'extraction (contenu, dernière écriture, création), de la plus récente à la plus ancienne."""
    later = []
    for result, updated_at, created_at in rows:
        payloads = {document_url(payload): payload for payload in _dict_items(result)}
        if any(_has_text(payload) for payload in payloads.values()):
            return Reading(payloads, updated_at, later)
        later.append((payloads, created_at, updated_at))
    return None


def _has_text(payload: dict[str, Any]) -> bool:
    return bool(clean_text(payload.get("text")))


def _refused_urls(analysis: dict[str, Any]) -> list[str]:
    """Pièces refusées par robots.txt et sans texte, une fois chacune. Une vente de plus de six pièces ne garde le refus
    de ses premiers lots que dans ``robots_refused_documents`` ; un autre échec enregistré l'emporte sur lui."""
    refused = refused_documents_by_url(analysis)
    reasons = dict.fromkeys(refused, ROBOTS_DISALLOWED) | _failure_reasons(analysis)
    return [
        url
        for url, reason in reasons.items()
        if reason == ROBOTS_DISALLOWED and (refused.get(url) or {}).get("text_kept") is not True
    ]


def missing_text_reason(
    sale: AuctionSale, rows: Sequence[tuple[Any, datetime, datetime]], refusals: dict[str, SiteRefusals]
) -> str:
    """Pourquoi aucune ligne de la vente ne porte de texte, autant que la base le dise.

    Une ligne vide créée avant le premier refus a pu contenir un texte : une lecture se réécrit sur place quand la vente
    n'a pas changé. Créée après, elle n'en a pas contenu de lu avant l'interdiction."""
    if not rows:
        return "no_reading_recorded"
    sites = {_host(url) for url in _refused_urls(sale.raw_payload["document_analysis"])}
    first_row_at = min(created_at for _result, _updated_at, created_at in rows)
    if all(site in refusals and first_row_at >= refusals[site].first_at for site in sites):
        return "empty_readings_since_refusal"
    return "empty_reading_before_refusal"


def _kept_since_reading(url: str, reading: Reading, site: SiteRefusals, robots: StoredRobotsRules) -> bool:
    """Le texte de la pièce est dans la dernière ligne écrite de la vente, et les règles gardées l'interdisent.

    Une interdiction d'abord partielle n'y change rien : une suppression ou un remplacement constaté réécrit cette ligne
    ou en ajoute une."""
    return not reading.later and RULES_UNKNOWN not in site.allowed_since and robots.verdict(url) == FORBIDDEN


def _emptied_after_last_allowed(site: SiteRefusals, emptied_after: datetime | None) -> str:
    """Compté seulement. Un texte disparu après le dernier contrôle permis ne prouve pas le refus : une pièce permise
    plus tard, supprimée, puis refusée, ne garde que ce refus au manifeste."""
    if RULES_UNKNOWN in site.allowed_since:
        return RULES_UNKNOWN
    if emptied_after is None:
        return "text_in_last_row"
    last = max(check.at for check in site.forbidden_checks)
    return "emptied_after_last_allowed" if emptied_after > last else "emptied_in_doubt"


def restorable_texts(
    sale: AuctionSale,
    reading: Reading,
    refusals: dict[str, SiteRefusals],
    robots: StoredRobotsRules,
    report: Report,
) -> tuple[dict[str, dict[str, Any]], dict[str, str]]:
    """Textes à reprendre parmi les pièces que robots.txt refuse, et motif d'exclusion des autres."""
    listed = _listed_sha256(sale)
    set_apart = _set_apart(sale)
    excluded: dict[str, str] = {}
    emptied_after = min((created_at for _payloads, created_at, _updated_at in reading.later), default=None)
    texts: dict[str, dict[str, Any]] = {}
    for url in _refused_urls(sale.raw_payload["document_analysis"]):
        payload = without_removed_nul(reading.payloads.get(url) or {})
        sha256 = clean_text(payload.get("sha256"))
        seen_since = {clean_text(payloads[url].get("sha256")) for payloads, *_dates in reading.later if url in payloads}
        site = refusals.get(_host(url))
        if url in set_apart:
            excluded[url] = set_apart[url]
        elif not payload:
            excluded[url] = "absent_from_last_reading"
        elif not _is_coherent(payload, url):
            excluded[url] = "incoherent_reading"
        elif {listed[url], *seen_since} - {sha256, "", None}:
            excluded[url] = "file_replaced"
        elif site is None:
            excluded[url] = "undated_refusal"
        elif site.partly_open and not _kept_since_reading(url, reading, site, robots):
            excluded[url] = "site_partly_open"
            report.partly_open_texts[_emptied_after_last_allowed(site, emptied_after)] += 1
        elif (site.allowed_since or site.erased_refusals) and robots.verdict(url) != FORBIDDEN:
            excluded[url] = "not_forbidden_by_stored_rules"
        elif reading.read_at > site.first_at:
            excluded[url] = "read_after_first_refusal"
        elif emptied_after is not None and emptied_after < site.first_at:
            excluded[url] = "emptied_before_refusal"
            emptied_by = min(updated_at for _payloads, _created_at, updated_at in reading.later)
            days = _days((emptied_after, emptied_by))
            report.emptied_in_doubt[f"vidée entre {days['oldest']} et {days['newest']}"] += 1
        else:
            texts[url] = payload
    report.excluded_documents.update(excluded.values())
    return texts, excluded


def _listed_sha256(sale: AuctionSale) -> dict[str, str | None]:
    return {document_url(document): clean_text(document.get("sha256")) for document in sale.documents}


def _set_apart(sale: AuctionSale) -> dict[str, str]:
    """Pièces refusées que l'état présent de la vente écarte, quel que soit le texte retrouvé, avec leur motif."""
    analysis = sale.raw_payload["document_analysis"]
    listed = _listed_sha256(sale)
    skipped = {document_url(url) for url in analysis.get("skipped_document_urls") or []}
    failed_before = _failure_reasons(sale.raw_payload.get("superseded_document_analysis"))
    reasons: dict[str, str] = {}
    for url in _refused_urls(analysis):
        if url not in listed:
            reasons[url] = "no_longer_listed"
        elif url in skipped:
            reasons[url] = "set_aside"
        elif failed_before.get(url, ROBOTS_DISALLOWED) != ROBOTS_DISALLOWED:
            reasons[url] = "removed_before"
    return reasons


def _is_coherent(payload: dict[str, Any], url: str) -> bool:
    text_sha256 = payload_text_sha256(payload)
    return (
        is_modern_payload(payload, expected_url=url)
        and bool(text_sha256)
        and clean_text(payload.get("text_sha256")) == text_sha256
    )


# --- Autres sources, comptées seulement -------------------------------------------------------------------------------

FOUND = "found"
DATE_UNKNOWN = "date_unknown"  # texte présent, sans date enregistrée qui précède le premier refus
#: Motifs des pièces dont le texte est cherché ailleurs ; les trois derniers valent pour toute la vente.
SEARCHED_REASONS = {
    "emptied_before_refusal",
    "absent_from_last_reading",
    "no_reading_recorded",
    "empty_readings_since_refusal",
    "empty_reading_before_refusal",
}


@dataclass(frozen=True)
class CachedText:
    payload: dict[str, Any]
    dates: list[datetime]  # dates enregistrées auxquelles le fichier ou son texte était déjà là
    file_date: datetime


def cached_texts(root: Path) -> dict[str, list[CachedText]] | None:
    """Textes du cache de la collecte par adresse de pièce ; ``None`` sans cache."""
    folder = root / "pdf_texts"
    if not folder.is_dir():
        return None
    texts: dict[str, list[CachedText]] = {}
    for path in folder.rglob("*.json"):
        content = _json_file(path)
        for payload in _dict_items(content if isinstance(content, list) else [content]):
            if _has_text(payload) and (url := document_url(payload)):
                file_date = datetime.fromtimestamp(path.stat().st_mtime, UTC)
                texts.setdefault(url, []).append(CachedText(payload, _recorded_dates(payload, root), file_date))
    return texts


def _recorded_dates(payload: dict[str, Any], root: Path) -> list[datetime]:
    """Contrôle du même fichier auprès du site, et preuve du texte en base. La date du fichier restauré n'en est pas une."""
    values = [payload.get("_persisted_verified_at")]
    if file_path := clean_text(payload.get("file_path")):
        received = _json_file(root.joinpath("documents", *Path(f"{file_path}.http.json").parts[-2:]))
        if isinstance(received, dict) and received.get("sha256") == payload.get("sha256"):
            values.append(received.get("checked_at"))
    return [date for value in values if (date := assumed_utc_timestamp(value)) is not None]


def _json_file(path: Path) -> object:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


@dataclass
class SourceCount:
    #: Pièces cherchées, par issue.
    outcomes: Counter[str] = field(default_factory=Counter)
    found_by_reason: Counter[str] = field(default_factory=Counter)
    read_at: list[datetime] = field(default_factory=list)
    complete_sales: int = 0

    def as_dict(self) -> dict[str, Any]:
        return {
            "documents": dict(sorted(self.outcomes.items())),
            "found_by_reason": dict(sorted(self.found_by_reason.items())),
            "readings": _days(self.read_at),
            "complete_sales": self.complete_sales,
        }


class OtherTexts:
    """Textes des pièces encore exclues, cherchés dans toutes les lignes de la vente et dans le cache de la collecte.

    Un texte retrouvé ne lève pas le motif d'exclusion : il dit seulement qu'il existe encore."""

    def __init__(self, cache_dir: Path) -> None:
        self.cache = cached_texts(cache_dir)
        self.searched: Counter[str] = Counter()
        self.rows, self.cached = SourceCount(), SourceCount()
        self.undated_files: list[datetime] = []
        self.complete_sales: Counter[str] = Counter()

    def search(
        self,
        sale: AuctionSale,
        rows: Sequence[tuple[Any, datetime, datetime]],
        excluded: dict[str, str],
        refusals: dict[str, SiteRefusals],
        robots: StoredRobotsRules,
    ) -> None:
        """``excluded`` : motif de chaque pièce refusée de la vente dont le texte n'est pas repris."""
        if not excluded:
            return
        set_apart, listed = _set_apart(sale), _listed_sha256(sale)
        in_rows, in_cache, undated = set(), set(), set()
        for url, reason in excluded.items():
            site = refusals.get(_host(url))
            if url in set_apart or reason not in SEARCHED_REASONS:
                self.searched[f"not_searched: {set_apart.get(url, reason)}"] += 1
                continue
            rules_needed = site is not None and (site.allowed_since or site.erased_refusals)
            if site is None or site.partly_open or (rules_needed and robots.verdict(url) != FORBIDDEN):
                self.searched["not_searched: refusal_in_doubt"] += 1
                continue
            self.searched[reason] += 1
            outcome, read_at = _text_in_rows(url, listed[url], rows, site.first_at)
            self._count(self.rows, reason, outcome, read_at)
            if outcome == FOUND:
                in_rows.add(url)
            outcome, read_at = self._text_in_cache(url, listed[url], rows, site.first_at)
            self._count(self.cached, reason, outcome, read_at)
            if outcome == FOUND:
                in_cache.add(url)
            elif outcome == DATE_UNKNOWN:
                undated.add(url)
        wanted = set(excluded)
        self.rows.complete_sales += wanted <= in_rows
        self.cached.complete_sales += wanted <= in_cache
        self.complete_sales["both_sources"] += wanted <= in_rows | in_cache
        self.complete_sales["both_sources_with_unknown_dates"] += wanted <= in_rows | in_cache | undated

    def _count(self, source: SourceCount, reason: str, outcome: str, read_at: datetime | None) -> None:
        source.outcomes[outcome] += 1
        if outcome == FOUND:
            source.found_by_reason[reason] += 1
            source.read_at.append(read_at)
        elif outcome == DATE_UNKNOWN:
            self.undated_files.append(read_at)

    def _text_in_cache(
        self, url: str, listed_sha256: str | None, rows: Sequence[tuple[Any, datetime, datetime]], refused_at: datetime
    ) -> tuple[str, datetime | None]:
        copies = (self.cache or {}).get(url)
        if not copies:
            return "absent", None
        known = {listed_sha256, *(clean_text(payload.get("sha256")) for payload, _date in _payloads_of(url, rows))}
        same_file = [
            copy
            for copy in copies
            if is_modern_payload(copy.payload, expected_url=url)
            and not known - {clean_text(copy.payload["sha256"]), "", None}
        ]
        if not same_file:
            return "incoherent_or_replaced", None
        dates = [date for copy in same_file for date in copy.dates if date <= refused_at]
        return (FOUND, max(dates)) if dates else (DATE_UNKNOWN, min(copy.file_date for copy in same_file))

    def as_dict(self) -> dict[str, Any]:
        return {
            "searched": dict(sorted(self.searched.items())),
            "older_rows": self.rows.as_dict(),
            "collection_cache": {
                "restored": self.cache is not None,
                "documents_with_text": len(self.cache or {}),
                **self.cached.as_dict(),
                "undated_files": _days(self.undated_files),
            },
            "complete_sales": dict(sorted(self.complete_sales.items())),
        }


def _payloads_of(url: str, rows: Sequence[tuple[Any, datetime, datetime]]) -> list[tuple[dict[str, Any], datetime]]:
    """Ce que chaque ligne de la vente dit de la pièce, et la dernière écriture de la ligne ; la plus récente d'abord."""
    return [
        (without_removed_nul(payload), updated_at)
        for result, updated_at, _created_at in rows
        for payload in _dict_items(result)
        if document_url(payload) == url
    ]


def _text_in_rows(
    url: str, listed_sha256: str | None, rows: Sequence[tuple[Any, datetime, datetime]], refused_at: datetime
) -> tuple[str, datetime | None]:
    known, outcome = {listed_sha256}, "absent"
    for payload, updated_at in _payloads_of(url, rows):
        sha256 = clean_text(payload.get("sha256"))
        known.add(sha256)
        if not _has_text(payload):
            continue
        if not _is_coherent(payload, url) or known - {sha256, "", None}:
            outcome = "incoherent_or_replaced"
        elif updated_at > refused_at:
            outcome = "written_after_first_refusal"
        else:
            return FOUND, updated_at
    return outcome, None


# --- Reprise d'une vente --------------------------------------------------------------------------------------------


def _reinstate_readings(sale: AuctionSale, texts: dict[str, dict[str, Any]]) -> list[dict[str, str]]:
    """Remet au manifeste la preuve de lecture des pièces de ``texts``, comme avant leur refus. Rend les échecs que le
    manifeste portait, refus compris, avec la date de leur contrôle."""
    analysis = deepcopy(sale.raw_payload["document_analysis"])
    recorded_dates = analysis.get("http_checked_at_by_url") or {}
    recorded = _dict_items(analysis.get("permanent_document_failures"))
    listed = {document_url(item) for item in recorded}
    failures = [
        {**item, "http_checked_at": str(recorded_dates.get(document_url(item)) or analysis["checked_at"])}
        for item in [*recorded, *({"url": url, "reason": ROBOTS_DISALLOWED} for url in texts if url not in listed)]
    ]
    checked_at = {document_url(item): item["http_checked_at"] for item in failures}
    refused = refused_documents_by_url(analysis)
    for url in texts:
        since = (refused.get(url) or {}).get("refused_since") or checked_at[url]
        refused[url] = {"url": url, "refused_since": since, "text_kept": True}
    analysis["robots_refused_documents"] = list(refused.values())
    analysis["terminal_document_urls"] = [
        url for url in analysis.get("terminal_document_urls") or [] if document_url(url) not in texts
    ]
    analysis["unrestored_readings"] = [
        *_dict_items(analysis.get("unrestored_readings")),
        *(_proof(url, payload) for url, payload in texts.items()),
    ]
    sale.raw_payload["document_analysis"] = analysis
    return failures


def _proof(url: str, payload: dict[str, Any]) -> dict[str, Any]:
    return {
        "url": url,
        "sha256": payload["sha256"],
        "text_sha256": payload_text_sha256(payload),
        "text_present": True,
        "extraction_status": payload["extraction_status"],
        "complete": payload["complete"],
        "failed_pages": payload.get("failed_pages") or [],
    }


def _attach_texts(sale: AuctionSale, texts: dict[str, dict[str, Any]]) -> None:
    """Rejoue la passe qui a rencontré les refus, preuves en main : aucune requête, seuls des textes déjà lus y entrent.

    Les échecs enregistrés tiennent lieu de téléchargement, à la date de leur contrôle."""
    already_read = proven_text_urls(sale.raw_payload["document_analysis"])
    failures = _reinstate_readings(sale, texts)

    def recorded_failures(_sale: AuctionSale, *, stats: PdfEnrichmentStats) -> list[dict[str, object]]:
        stats.attempted_document_urls = already_read | set(texts)  # les textes des autres pièces se gardent aussi
        stats.permanent_document_failures = failures
        return []

    enrich_sale_from_pdfs(sale, download=recorded_failures)
    analysis = sale.raw_payload["document_analysis"]
    kept = {url for url, item in refused_documents_by_url(analysis).items() if item.get("text_kept") is True}
    if not set(texts) <= kept or not (already_read | set(texts)) <= proven_text_urls(analysis):
        raise SaleExcluded("text_not_kept_by_the_pass")


def _restore_facts(sale: AuctionSale) -> int:
    """Faits du modèle repris du cache durable et faits dérivés, dans l'ordre de la file (pièces, puis faits du modèle).
    Rend le nombre d'appels payants qui manquent."""
    derive_sale_facts(sale)
    # Dossier neuf : un morceau déjà présent sur le disque serait renvoyé au cache durable, une écriture en base.
    with tempfile.TemporaryDirectory() as directory:
        enrich_sale_with_llm(sale, client=_CacheOnlyClient(), output_dir=Path(directory))
        extraction = Path(directory) / f"{sale_storage_id(sale)}.json"
        if extraction.exists():  # l'écriture de la vente y lit la clé et le modèle de sa ligne de faits
            LLM_EXTRACTIONS_DIR.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(extraction, LLM_EXTRACTIONS_DIR / extraction.name)
    coverage = sale.raw_payload.get("llm_fact_coverage") or {}
    if coverage.get("complete"):  # la vente n'attend plus d'analyse
        for key in ("source_content_changed", "source_content_change_reason", "source_operational_changed"):
            sale.raw_payload.pop(key, None)
    derive_sale_facts(sale)
    missing = int(coverage.get("failed_chunks") or 0) + int(coverage.get("remaining_chunks") or 0)
    # Même critère que l'écriture, qui met en file une lecture des faits quand il est vrai.
    return max(1, missing) if needs_fact_extraction(sale) else missing


def _document_reading_is_due(connection: Any, sale: AuctionSale, payloads: list[dict[str, Any]]) -> bool:
    """La synthèse des pièces (``src.document_reading``, un appel par vente) sera refaite sur le texte repris."""
    if not documents_from_manifest(payloads):
        return False
    row = connection.execute(DOCUMENT_READING_SQL, (sale.source_url,)).fetchone()
    lot = sold_lot_from_sale(sale.property_type, sale.city, sale.raw_payload.get("source_lot_selection"))
    return row is None or tuple(row) != (input_fingerprint(payloads, sold_lot=lot), DOCUMENT_READING_VERSION, "completed")


def _require_restorable_sale(connection: Any, sale: AuctionSale) -> None:
    undated, visible = connection.execute(VISIBILITY_SQL, (sale.source_url,)).fetchone()
    if not visible:
        raise SaleExcluded("undated_and_hidden" if undated else "expired")
    if known_withdrawn_sources() is None:
        raise SaleExcluded("withdrawal_state_unknown")
    if sale_is_fully_withdrawn(sale):
        raise SaleExcluded("source_withdrawn")
    if is_sale_excluded_from_document_reading(connection, sale.source_url):
        raise SaleExcluded("document_reading_excluded")
    analysis = sale.raw_payload["document_analysis"]
    if analysis.get("input_fingerprint") != document_fingerprint(sale.documents):
        raise SaleExcluded("documents_changed")


def plan_sale(
    connection: Any,
    source_url: str,
    refusals: dict[str, SiteRefusals],
    robots: StoredRobotsRules,
    report: Report,
) -> SalePlan:
    """La vente telle qu'elle serait écrite. Lève :class:`SaleExcluded` si rien ne doit l'être."""
    sale = fetch_sale_for_data_refresh(source_url)
    if sale is None:
        raise SaleExcluded("not_found")
    _require_restorable_sale(connection, sale)
    rows = connection.execute(READINGS_SQL, (source_url, PDF_EXTRACTION_PROVIDER)).fetchall()
    reading = last_reading(rows)
    if reading is None:
        texts = {}
        no_text = missing_text_reason(sale, rows, refusals)
        excluded = dict.fromkeys(_refused_urls(sale.raw_payload["document_analysis"]), no_text)
    else:
        no_text = "no_restorable_text"
        texts, excluded = restorable_texts(sale, reading, refusals, robots, report)
    if report.other_texts is not None:
        report.other_texts.search(sale, rows, excluded, refusals, robots)
    if not texts:
        raise SaleExcluded(no_text)
    _attach_texts(sale, texts)
    fact_calls = _restore_facts(sale)
    if (rejection := catalogue_write_rejection(sale)) is not None:
        raise SaleExcluded(f"refused_by_the_catalogue: {rejection}")
    return SalePlan(
        sale=sale,
        texts=len(texts),
        read_at=reading.read_at,
        first_refused_at=min(refusals[_host(url)].first_at for url in texts),
        fact_calls=fact_calls,
        reading_calls=int(_document_reading_is_due(connection, sale, _load_pdf_texts(sale))),
    )


def plan_restoration(connection: Any, other_texts: OtherTexts | None = None) -> Report:
    report = Report(other_texts=other_texts)
    robots = StoredRobotsRules()
    analyses = [row[0] for row in connection.execute(MANIFESTS_SQL, (SOURCE_NAME,)).fetchall()]
    refusals = site_refusals(analyses, robots)
    for site in refusals.values():
        report.allowed_since_first_refusal.update(site.allowed_since)
        report.erased_refusals += len(site.erased_refusals)
        if site.forbidden_checks:
            report.contradicted_sites.append(site)
    for (source_url,) in connection.execute(CANDIDATES_SQL, (SOURCE_NAME,)).fetchall():
        report.examined += 1
        try:
            report.plans.append(plan_sale(connection, source_url, refusals, robots, report))
        except SaleExcluded as exc:
            report.excluded_sales[str(exc)] += 1
        except Exception as exc:  # une vente illisible n'empêche pas de compter les autres ; son type suffit
            report.errors[type(exc).__name__] += 1
    return report


# --- Écriture -------------------------------------------------------------------------------------------------------


def refusal_to_write(report: Report, *, accepted_paid_calls: int) -> str | None:
    if len(report.plans) > MAX_SALES:
        return f"more than {MAX_SALES} sales to restore"
    if report.errors:
        return "some sales could not be read"
    if report.paid_calls > accepted_paid_calls:
        return f"{report.paid_calls} paid model calls would follow, {accepted_paid_calls} accepted"
    return None


def write_plans(connection: Any, plans: Sequence[SalePlan], ensure_lock_held: Callable[[], None]) -> Counter[str]:
    """Une transaction par vente, après la copie de son état d'avant : un arrêt laisse les ventes suivantes intactes."""
    outcomes: Counter[str] = Counter()
    if plans:
        connection.execute(BACKUP_SQL)
    for plan in plans:
        ensure_lock_held()
        connection.execute(BACKUP_ROW_SQL, (plan.sale.source_url,))
        connection.commit()
        try:
            written = upsert_sales_to_supabase([plan.sale], refresh_last_seen=False)
        except Exception as exc:
            outcomes[f"failed: {type(exc).__name__}"] += 1
            continue
        if written:
            outcomes["written"] += 1
        elif plan.sale.status == "quarantined":  # écrite, mais masquée du catalogue
            outcomes["quarantined"] += 1
        else:
            outcomes["discarded"] += 1
            continue
        connection.execute(MARK_RESTORED_SQL, (plan.sale.source_url,))
        connection.commit()
    return outcomes


def run(db_url: str, *, apply: bool, accepted_paid_calls: int = 0) -> tuple[dict[str, Any], int]:
    """Rend le compte et le code de sortie."""
    if not apply:
        with connect(db_url) as connection:
            connection.execute("set transaction read only")
            report = plan_restoration(connection, OtherTexts(COLLECTION_CACHE_DIR))
        return {"mode": "count-only", **report.as_dict()}, int(bool(report.errors))
    with catalogue_writer_lock(db_url, label="restore-refused-texts") as lock, connect(db_url) as connection:
        report = plan_restoration(connection)
        refusal = refusal_to_write(report, accepted_paid_calls=accepted_paid_calls)
        if refusal is not None:
            return {"mode": "apply", **report.as_dict(), "refused": refusal, "outcomes": {}}, 1
        connection.commit()
        outcomes = write_plans(connection, report.plans, lock.ensure_held)
    result = {"mode": "apply", **report.as_dict(), "refused": None, "outcomes": dict(outcomes)}
    if report.plans:
        delete_by = (datetime.now(UTC) + BACKUP_RETENTION).date().isoformat()
        result["reminder"] = f"drop table {BACKUP_TABLE} by {delete_by}: it holds personal data the purge does not reach"
    return result, int(set(outcomes) - {"written", "quarantined"} != set())


def parse_args(argv: Sequence[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Reprend les textes déjà lus de pièces que robots.txt refuse.")
    parser.add_argument("--apply", action="store_true", help="Écrit. Sans cette option : compte seulement.")
    parser.add_argument(
        "--accept-paid-calls",
        type=int,
        default=0,
        metavar="N",
        help="Appels payants que la collecte ferait ensuite et qui sont acceptés (défaut 0 : écriture refusée).",
    )
    args = parser.parse_args(argv)
    if args.accept_paid_calls < 0:
        parser.error("--accept-paid-calls doit être positif ou nul")
    return args


def main(argv: Sequence[str] | None = None) -> int:
    args = parse_args(argv)
    # Journaux publics : les modules appelés citent des adresses de ventes et de pièces.
    logging.disable(logging.CRITICAL)
    try:
        db_url = direct_database_url(load_settings())
        report, exit_code = run(db_url, apply=args.apply, accepted_paid_calls=args.accept_paid_calls)
    except Exception as exc:
        print(f"Stopped: {type(exc).__name__}", file=sys.stderr)
        return 2
    print(json.dumps(report, ensure_ascii=False, indent=2))
    return exit_code


if __name__ == "__main__":
    sys.exit(main())

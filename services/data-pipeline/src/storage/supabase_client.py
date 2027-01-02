from __future__ import annotations

import hashlib
import json
import logging
import os
import threading
import time
import uuid
from collections.abc import Callable, Sequence
from contextlib import contextmanager, nullcontext
from contextvars import ContextVar
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
from supabase import Client, create_client

try:
    import psycopg
    from psycopg import sql
    from psycopg.types.json import Jsonb
except ModuleNotFoundError:  # pragma: no cover - GitHub Actions installs psycopg on Python 3.11.
    psycopg = None
    sql = None
    Jsonb = None

from src import base_reads
from src.admission import catalogue_write_rejection, has_price_or_surface, is_expired, quarantine_reason
from src.asset_normalization import (
    SCORE_COLUMNS,
    SCORE_PAYLOAD_KEYS,
    SUMMARY_COLUMNS,
    build_auction_features_row,
    build_auction_risk_rows_from_occurrences,
    build_auction_score_factor_rows,
    build_auction_surfaces_row,
    extract_risk_occurrences_from_text,
)
from src.catalogue_lock import ensure_catalogue_lock_held
from src.catalogue_readiness import apply_catalogue_readiness
from src.config import (
    LLM_EXTRACTIONS_DIR,
    PDF_DOCUMENT_TEXTS_DIR,
    PDF_TEXTS_DIR,
    direct_database_url,
    load_settings,
    supabase_configured,
)
from src.court_competence import tribunal_reference_rows
from src.fact_claims import build_fact_claim_candidates, materialize_fact_claim_rows
from src.freshness import document_fingerprint, documents_are_current, timestamp_is_fresh
from src.merge_guards import (
    MergeGuardRefused,
    Pair,
    require_merge_triggers,
    require_under_cap,
)
from src.models import OPEN_STATUSES, AuctionSale
from src.normalize import clean_text, make_sale_signature
from src.pdf_document_text_cache import write_document_text_cache
from src.pdf_document_types import classify_document_type, document_type_with_content, with_content_document_types
from src.pdf_partial_tolerance import tolerated_partial_url_set
from src.pdf_progress import (
    PDF_PROGRESS_SCHEMA_VERSION,
    PDF_TEXT_CACHE_VERSION,
    document_url,
    is_modern_payload,
    modern_progress_entries,
    payload_text_sha256,
)
from src.personal_data import redact_storage_row
from src.rejected_listings import persistable_payload
from src.reviewed_aliases import (
    ReviewedAliasRegistry,
    ReviewedAliasRegistryError,
    load_reviewed_aliases,
    registry_from_rows,
)
from src.robots_refusals import analysis_check_hours, http_check_hours, is_recorded_text, proven_text_urls
from src.sale_local_files import sale_storage_id
from src.sale_risks import risk_occurrences
from src.sha256_digest import is_sha256
from src.stage_watchdog import track_stage
from src.storage import internal_contacts
from src.storage.column_sets import POSTGRES_JSON_COLUMNS, UPSERT_COLUMNS
from src.storage.connection_guards import (
    POSTGRES_KEEPALIVE_OPTIONS,
    _client_deadline,
    postgres_ssl_options,
    retry_on_disconnect,
)
from src.storage.document_derived_rows import (
    DocumentRowSources,
    add_kept_rows,
    readings_without_local_text,
    with_recorded_texts,
)
from src.storage.duplicate_sweep import (
    DedupeScan,
    DuplicateSweepPlan,
    build_plan,
    fetch_candidate_rows,
    report_deletions,
)
from src.storage.fact_claim_rows import (
    _insert_fact_claim_rows,
    _materialize_fact_claim_snapshot,
    _sale_ids_for_connection,
)
from src.storage.known_sale_projection import DATA_REFRESH_SALE_SELECT, _known_sale_postgres_select
from src.storage.pdf_checkpoint_rules import (
    _checkpoint_manifest_text_hash,
    _checkpoint_page_coverage_matches,
    _checkpoint_pages_match_payload,
    _checkpoint_payload_text_hash,
    _manifest_urls,
    _refused,
    _reusable_pdf_checkpoint_pages,
    _valid_pdf_checkpoint_pages,
    _validate_pdf_document_checkpoint_payload,
)
from src.storage.pdf_document_evidence import with_document_evidence
from src.storage.pdf_persistence_rows import (
    _PERSISTED_PDF_ROW_COLUMNS,
    PDF_EXTRACTION_MODEL,
    PDF_EXTRACTION_PROVIDER,
    PDF_EXTRACTION_SCHEMA_VERSION,
    _enrichment_revision_for_sale,
    _normalize_persisted_pdf_row,
    _read_persisted_pdf_rows_postgres,
    _rekey_pdf_job_after_checkpoint_with_connection,
    persisted_file_filter,
    read_persisted_pdf_rows_of_file_postgres,
    without_removed_nul,
)
from src.storage.postgrest_helpers import (
    POSTGREST_RETRYABLE_STATUS_CODES,
    _claim_error_diagnostic,
    _claim_retry_after_seconds,
    _has_current_document_analysis,
    _known_source_urls,
    _postgrest_batch_size,
    _postgrest_batches,
    _postgrest_in_filter,
    _timestamped,
    postgrest_request_with_retries,
    rest_headers,
)
from src.storage.postgrest_payload import _sanitize_postgrest_payload, json_slices, log_publication_write
from src.storage.sale_row_builders import (
    _document_extraction_status,
    _judicial_sale_rows_for_sales,
    _pdf_extraction_confidence,
    _property_rows_for_sales,
    _public_occurrence_row,
    _read_json_file,
    _surface_derivation_rows_for_sale,
    _surface_measurement_rows_for_sale,
    _unique_rows_by_keys,
    _unique_source_urls,
)
from src.timestamps import assumed_utc_timestamp, aware_timestamp
from src.urban_planning import build_urban_planning_signal_rows

LOGGER = logging.getLogger(__name__)
POSTGREST_TIMEOUT = httpx.Timeout(120.0, connect=30.0)
CLAIM_RPC_ATTEMPTS = 4
CLAIM_RPC_RETRY_DELAYS = (1.0, 3.0, 5.0)
CLAIM_RPC_MAX_WAIT_SECONDS = 60.0
POSTGRES_CONNECT_TIMEOUT = 15
POSTGRES_CONNECT_RETRY_DELAYS = (1.0, 3.0, 8.0)
# A blocked statement must fail after two minutes instead of holding the job
# until the role or workflow limit. Long jobs (model training, bulk imports)
# pass their own larger value, or 0 to disable the limit explicitly.
POSTGRES_STATEMENT_TIMEOUT_MS = 120_000
POSTGRES_TRAINING_STATEMENT_TIMEOUT_MS = 900_000
POSTGRES_SHARED_CONNECTION_PING_AFTER_SECONDS = 20.0
POSTGRES_OBSERVATION_BATCH_SIZE = 25
# Persisted PDF payloads contain the complete page text and can be large. Keep
# the recovery lookup bounded while still batching it separately from the
# document materialization write (one lookup per small URL batch, never one
# lookup per sale).
PERSISTED_PDF_LOOKUP_BATCH_SIZE = 5
PERSISTED_PDF_LOOKUP_TIMEOUT = httpx.Timeout(15.0, connect=5.0)
# A documentary checkpoint is a bounded recovery write.  It must not inherit
# the publication connection's longer retry and lock budget: a row lock held
# by another worker must leave enough time for the caller's deadline.
PDF_CHECKPOINT_CONNECT_TIMEOUT = 5
PDF_CHECKPOINT_LOCK_TIMEOUT = "5s"
PDF_CHECKPOINT_STATEMENT_TIMEOUT = "15s"
PDF_CHECKPOINT_QUEUE_OWNER = "python"
# The blank-page correction and the writer marker correction each require one
# bounded replay of incomplete/legacy documents. The writer now preserves the
# extractor's explicit markers; old rows without them must pass normal
# extraction again. Keep this deterministic so later scans remain idempotent.
PDF_RETRY_GENERATION = f"{PDF_TEXT_CACHE_VERSION}:decorative_edge_v1:writer_markers_v1"


def get_supabase_client() -> Client | None:
    settings = load_settings()
    url = settings["supabase_url"]
    key = settings["supabase_service_role_key"]
    if not url or not key:
        return None
    return create_client(str(url), str(key))


_PUBLICATION_CONNECTION: ContextVar[Any] = ContextVar("publication_connection", default=None)


def _fetch_reviewed_alias_registry(supabase_url: str, api_key: str) -> ReviewedAliasRegistry:
    """Load the reviewed alias relation and fail closed on any RPC failure."""
    publication_connection = _PUBLICATION_CONNECTION.get()
    if publication_connection is not None:
        return load_reviewed_aliases(publication_connection)
    db_url = load_settings().get("supabase_db_url")
    if db_url:
        with _postgres_connect(str(db_url)) as db:
            return load_reviewed_aliases(db)
    try:
        response = postgrest_request_with_retries(
            "POST",
            f"{supabase_url.rstrip('/')}/rest/v1/rpc/list_reviewed_publication_aliases",
            "reviewed_publication_aliases",
            headers=rest_headers(api_key),
            json={},
            timeout=30,
        )
    except httpx.HTTPError as exc:
        raise ReviewedAliasRegistryError("Reviewed-alias registry lookup failed") from exc
    if response.is_error:
        raise ReviewedAliasRegistryError(
            f"Reviewed-alias registry lookup failed ({response.status_code})"
        )
    try:
        payload = response.json()
        if not isinstance(payload, list):
            raise ReviewedAliasRegistryError("Malformed reviewed-alias RPC response")
        return registry_from_rows(payload)
    except ReviewedAliasRegistryError:
        raise
    except (ValueError, TypeError) as exc:
        raise ReviewedAliasRegistryError("Malformed reviewed-alias RPC response") from exc


def _publication_connection() -> Any:
    """The caller's publication transaction: catalogue tables are written nowhere else."""
    connection = _PUBLICATION_CONNECTION.get()
    if connection is None:
        raise RuntimeError("Catalogue tables are written inside a publication transaction only")
    return connection


def _transaction_write(
    table: str,
    payload: list[dict[str, object]],
    on_conflict: str | None = None,
    *,
    ignore_conflicts: bool = False,
    returning: tuple[str, ...] = (),
) -> list[dict[str, object]]:
    """Écrit ``payload`` dans la transaction de publication ; rend les colonnes ``returning`` des lignes écrites.

    ``returning`` donne la ligne telle que la base l'a gardée, après ses déclencheurs, et non telle qu'elle a été
    envoyée.

    Les lignes partent en tranches bornées en octets (``json_slices``), toutes dans la transaction de l'appelant : une
    tranche refusée annule les précédentes. Les colonnes sont celles de tout le lot, une tranche n'en change pas.
    """
    connection = _publication_connection()
    if not payload:
        return []
    columns = list(dict.fromkeys(key for row in payload for key in row))
    names = sql.SQL(", ").join(sql.Identifier(column) for column in columns)
    statement = sql.SQL("insert into {} ({}) select {} from jsonb_populate_recordset(null::{}, %s)").format(
        sql.Identifier("public", table), names, names, sql.Identifier("public", table)
    )
    if on_conflict:
        keys = tuple(key.strip() for key in on_conflict.split(",") if key.strip())
        if not keys:
            raise ValueError("Transaction upsert requires at least one conflict column")
        updates = [] if ignore_conflicts else [column for column in columns if column not in keys]
        statement += sql.SQL(" on conflict ({}) ").format(sql.SQL(", ").join(sql.Identifier(key) for key in keys))
        statement += (sql.SQL("do update set ") + sql.SQL(", ").join(
            sql.SQL("{} = excluded.{}").format(sql.Identifier(column), sql.Identifier(column)) for column in updates
        )) if updates else sql.SQL("do nothing")
    if returning:
        statement += sql.SQL(" returning ") + sql.SQL(", ").join(sql.Identifier(column) for column in returning)
    rows = _sanitize_postgrest_payload(payload)
    parts = list(json_slices(rows))
    if on_conflict and updates and len(parts) > 1:
        _refuse_repeated_keys(rows, keys)
    log_publication_write(table, parts)
    written: list[dict[str, object]] = []
    for part in parts:
        result = connection.execute(statement, (Jsonb(part.rows),))
        if returning:
            written.extend(dict(zip(returning, row, strict=True)) for row in result.fetchall())
    return written


def _refuse_repeated_keys(rows: list[dict[str, object]], keys: tuple[str, ...]) -> None:
    """Refuse deux lignes nettoyées de même clé, comme PostgreSQL le fait dans une seule instruction.

    Réparties sur deux instructions, la seconde écraserait la première sans rien dire. Une clé nulle ne se répète pas.
    """
    seen: set[tuple[object, ...]] = set()
    for row in rows:
        key = tuple(row.get(column) for column in keys)
        if None in key:
            continue
        if key in seen:
            raise psycopg.errors.CardinalityViolation("Two rows of one write share the same conflict key")
        seen.add(key)


def pdf_enrichment_input_hash_for_sale(
    sale: AuctionSale,
    settings: dict[str, object] | None = None,
) -> str:
    """Return the current queue generation for a sale's PDF prerequisite.

    ``settings`` remains in the signature for callers that also build the
    fact/display revisions. PDF extraction is independent of source checks
    and LLM prompt/model settings, so none of those values may rotate the
    PDF retry budget.
    """

    del settings
    analysis = sale.raw_payload.get("document_analysis") or {}
    if isinstance(analysis, dict):
        profiles = analysis.get("profiles", [])
        last_success = analysis.get("last_successful_check_at") or "initial"
    else:
        profiles = []
        last_success = "initial"
    if not isinstance(profiles, (list, tuple)):
        profiles = []
    profile_fingerprints = sorted(
        (str(profile.get("url") or ""), str(profile.get("sha256") or ""))
        for profile in profiles
        if isinstance(profile, dict)
    )
    document_sha_fingerprints = sorted(
        (str(document.get("url") or ""), str(document.get("sha256") or ""))
        for document in sale.documents
        if isinstance(document, dict)
    )
    revision_parts: list[object] = [
        "pdf_enrichment_v2",
        PDF_TEXT_CACHE_VERSION,
        PDF_RETRY_GENERATION,
        document_fingerprint(sale.documents),
        document_sha_fingerprints,
        profile_fingerprints,
        str(last_success),
    ]
    revision = hashlib.sha256(json.dumps(revision_parts, sort_keys=True).encode()).hexdigest()
    return "pipeline_v2:" + revision


def _coalesce_queued_display_revisions(
    connection: Any,
    jobs: list[dict[str, object]],
) -> set[tuple[str, str, str]]:
    """Re-key one queued fact job instead of creating a superseded row.

    A source refresh can arrive while an older revision is still queued; cancelling it on every
    refresh lets the queue spend its capacity cancelling work. Re-key only queued jobs, never
    running/failed ones, under a row lock of the caller's publication transaction; the unique
    revision constraint remains the final guard. The row keeps its ``created_at`` (one point of
    claim order per hour of age): new fact rows on each republication never got old enough to be
    claimed (02/11/2026: 2,133 superseded, 3 completed in a day).
    """
    candidates: dict[tuple[str, str], dict[str, object]] = {}
    for job in jobs:
        job_type = str(job.get("job_type") or "")
        if job_type != "fact_extraction":
            continue
        source_url = str(job.get("source_url") or "")
        input_hash = str(job.get("input_hash") or "")
        if not source_url or not input_hash:
            continue
        candidates[(source_url, job_type)] = job
    if not candidates:
        return set()

    values = ",".join("(%s,%s,%s,%s)" for _ in candidates)
    params: list[object] = []
    for (source_url, job_type), job in candidates.items():
        params.extend((source_url, job_type, str(job["input_hash"]), int(job.get("priority") or 0)))
    # A claim RPC can lock the same queued row between the candidate scan and
    # the update.  Keep the rewrite in a savepoint so a concurrent unique
    # revision insert cannot abort the publication transaction; the normal
    # insert path below remains the final idempotency guard.
    savepoint = "coalesce_display_revision"
    connection.execute(f"savepoint {savepoint}")
    try:
        rows = connection.execute(
            f"""with incoming(source_url, job_type, input_hash, priority) as (
                  values {values}
                ), candidates as (
                  select queued.id, incoming.input_hash, incoming.priority
                    from incoming
                    cross join lateral (
                      select queued_row.id
                        from public.auction_enrichment_jobs queued_row
                       where queued_row.source_url=incoming.source_url
                         and queued_row.job_type=incoming.job_type
                         and queued_row.status='queued'
                         and queued_row.input_hash <> incoming.input_hash
                       order by queued_row.created_at desc, queued_row.id desc
                       for update skip locked
                       limit 1
                    ) queued
                   where not exists (
                     select 1 from public.auction_enrichment_jobs exact
                      where exact.source_url=incoming.source_url
                        and exact.job_type=incoming.job_type
                        and exact.input_hash=incoming.input_hash
                   )
                ), updated as (
                  update public.auction_enrichment_jobs queued
                     set input_hash=candidates.input_hash,
                         priority=candidates.priority,
                         status='queued',
                         attempt_count=0,
                         locked_at=null,
                         completed_at=null,
                         next_attempt_at=statement_timestamp(),
                         updated_at=statement_timestamp(),
                         last_error=null
                    from candidates
                   where queued.id=candidates.id
                     and queued.status='queued'
                     and queued.input_hash <> candidates.input_hash
                     and not exists (
                       select 1 from public.auction_enrichment_jobs exact
                        where exact.source_url=queued.source_url
                          and exact.job_type=queued.job_type
                          and exact.input_hash=candidates.input_hash
                     )
                  returning queued.source_url, queued.job_type, queued.input_hash
                )
                select source_url, job_type, input_hash from updated""",
            tuple(params),
        ).fetchall()
    except Exception as exc:
        connection.execute(f"rollback to savepoint {savepoint}")
        if psycopg is None or not isinstance(exc, psycopg.errors.UniqueViolation):
            raise
        LOGGER.warning("Queued display revision coalescing lost a concurrent row race; enqueueing a new row")
        rows = []
    finally:
        connection.execute(f"release savepoint {savepoint}")
    return {
        (str(source_url), str(job_type), str(input_hash))
        for source_url, job_type, input_hash in rows
    }


def _enqueue_due_enrichment(sales: list[AuctionSale]) -> None:
    from src.enrichment.extract_structured import needs_fact_extraction

    settings = load_settings()
    jobs = []
    for sale in sales:
        if sale.status not in {"active", "unknown", "upcoming", "postponed"} or quarantine_reason(sale):
            continue
        documents_current = bool(sale.documents and documents_are_current(sale))
        revision = _enrichment_revision_for_sale(
            sale,
            settings,
            documents_current=documents_current,
        )
        kinds = []
        if sale.documents and not documents_current:
            # A failed document keeps the same retry budget across daily scans.
            kinds.append(("pdf", pdf_enrichment_input_hash_for_sale(sale, settings), 30))
        if needs_fact_extraction(sale):
            kinds.append(("fact_extraction", revision, 25))
        for kind, fingerprint, priority in kinds:
            jobs.append({"source_url": sale.source_url, "job_type": kind,
                         "input_hash": fingerprint if kind == "pdf" else "pipeline_v2:" + fingerprint,
                         # Queue ordering applies age and urgency to every generation.
                         "priority": priority})
    if jobs:
        coalesced = _coalesce_queued_display_revisions(_publication_connection(), jobs)
        coalesced_keys = {
            (source_url, job_type)
            for source_url, job_type, _ in coalesced
        }
        pending = [
            job for job in jobs
            if (
                str(job.get("source_url") or ""),
                str(job.get("job_type") or ""),
            ) not in coalesced_keys
        ]
        if pending:
            _transaction_write(
                "auction_enrichment_jobs",
                pending,
                "source_url,job_type,input_hash",
                ignore_conflicts=True,
            )


def upsert_sales_to_supabase(
    sales: list[AuctionSale],
    *,
    refresh_last_seen: bool = True,
) -> int:
    # Même règle que l'admission (catalogue_write_rejection : une quarantaine s'écrit, masquée), sauf la relecture qui clôt un appel d'offres échu.
    from src.admission import closes_expired_offer_deadline as closes
    sales = [s for s in sales if catalogue_write_rejection(s) is None or (not refresh_last_seen and closes(s))]
    for sale in sales:
        apply_catalogue_readiness(sale)
    if not sales:
        return 0
    settings = load_settings()
    if not settings["supabase_url"] or not settings["supabase_service_role_key"]:
        LOGGER.info("Supabase variables are missing; skipping upsert")
        return 0
    if _PUBLICATION_CONNECTION.get() is not None:
        # Écriture dans la transaction d'un appelant : c'est lui qui valide ou annule, donc lui qui ouvre la portée de
        # la garde d'écho.
        return _write_sale_revisions(sales, refresh_last_seen=refresh_last_seen)
    db_url = direct_database_url(settings)
    if len(sales) > 25:
        committed = 0
        for offset in range(0, len(sales), 25):
            committed += upsert_sales_to_supabase(sales[offset:offset + 25], refresh_last_seen=refresh_last_seen)
            LOGGER.info("Publication committed %s/%s sales", committed, len(sales))
        return committed
    # All product tables of a bounded batch commit together.
    submitted_sales = sales
    from src.publication_identity import readings_ahead
    def connect_once() -> Any:
        return _postgres_connect(db_url, connect_timeout=5, retry_delays=())

    ahead = readings_ahead(connect_once, sales) if refresh_last_seen else nullcontext()
    # La portée entoure la transaction : ce que la base a gardé des lignes écrites ne devient l'état de
    # référence de la garde d'écho qu'une fois la transaction validée, et n'en laisse rien si elle est annulée.
    with ahead, base_reads.written_scope(), _postgres_connect(db_url) as connection:
        connection.execute("select set_config('app.pipeline_queue_owner', 'python', true)")
        connection.execute("set local lock_timeout = '15s'")
        connection.execute("set local statement_timeout = '120s'")
        connection.execute("select pg_advisory_xact_lock(hashtextextended('immojudis:outcome_catalogue_bridge:v1',0))")
        if refresh_last_seen:
            from src.publication_identity import resolve_publication_identities
            sales = resolve_publication_identities(connection, sales)
            if not sales:
                return 0
        if not refresh_last_seen:
            sales = _guard_enrichment_revision(connection, sales)
            if not sales:
                return 0
        written_at = datetime.now(UTC)
        token = _PUBLICATION_CONNECTION.set(connection)
        try:
            result = _write_sale_revisions(sales, refresh_last_seen=refresh_last_seen, written_at=written_at)
        finally:
            _PUBLICATION_CONNECTION.reset(token)
    # The next enrichment write compares the in-memory version with the
    # committed row. Identity resolution may write copies of the caller's
    # sales, so advance both only after the transaction has committed.
    written_urls = {sale.source_url for sale in sales}
    for sale in (*submitted_sales, *sales):
        if sale.source_url in written_urls:
            sale.updated_at = written_at
    return result


def pairs_free_to_join(pairs: list[tuple[AuctionSale, AuctionSale]]) -> list[tuple[AuctionSale, AuctionSale]]:
    """Les paires qu'un passage peut réunir : sans site retiré, ni page exclue ou retirée par la rétention.

    Aucune si la base ne répond pas : la publication décidera. Toutes sans base configurée : rien ne sera publié.
    """
    settings = load_settings()
    if not settings["supabase_url"] or not settings["supabase_service_role_key"]:
        return pairs
    from src.publication_identity import is_kept_apart
    try:
        with _postgres_connect(direct_database_url(settings)) as connection:
            return [pair for pair in pairs if not is_kept_apart(connection, *pair)]
    except Exception as exc:  # noqa: BLE001 - une réunion remise à la publication ne coûte rien
        LOGGER.warning("Listings of two sites left to the publication error=%s", type(exc).__name__)
        return []


def _write_sale_revisions(
    sales: list[AuctionSale], *, refresh_last_seen: bool,
    written_at: datetime | None = None,
) -> int:
    """Write all catalogue tables inside the caller's publication transaction (admission/version boundary)."""
    from src.freshness import settle_source_change_without_documents
    from src.publication_identity import ensure_room_bedroom_consistency
    from src.sale_risk_readings import set_current_risks

    connection = _publication_connection()
    now = (written_at or datetime.now(UTC)).isoformat()
    set_current_risks(connection, sales)
    payload = []
    for sale in sales:
        # A sale without documents gets no fact pass to clear its source-change flags.
        settle_source_change_without_documents(sale)
        # Normalization can happen after identity resolution (for example in
        # a detail/enrichment path).  Recheck the SQL invariant immediately
        # before serializing the parent row so a contradictory pair is stored
        # as evidence plus NULLs instead of aborting the whole publication.
        ensure_room_bedroom_consistency(sale)
        apply_catalogue_readiness(sale)
        reason = quarantine_reason(sale)
        if reason:
            sale.raw_payload["publication_quarantine"] = reason
            sale.status = "quarantined"
        else:
            sale.raw_payload.pop("publication_quarantine", None)
        data = sale.to_storage_dict(exclude_none=False)
        row = redact_storage_row({column: data.get(column) for column in UPSERT_COLUMNS})
        row["last_seen_at"] = now if refresh_last_seen else data.get("last_seen_at") or now
        row["updated_at"] = now
        payload.append(row)
    if not payload:
        return 0
    tribunal_rows = [{**row, "updated_at": now} for row in tribunal_reference_rows(sales)]
    if tribunal_rows:
        # The FK target must exist before auction_sales and judicial_sales are
        # written. Only evidence-gated Ministry assignments produce rows here.
        _transaction_write("tribunals", tribunal_rows, "code")
    # L'écriture de ce processus n'est pas un mouvement de la base. La garde d'écho compare la lecture suivante
    # à ce que la base a gardé (``returning``), pas à ce qui a été envoyé : la base peut retenir une valeur.
    # Noté ici en attente ; l'état de référence ne change qu'une fois la transaction validée
    # (``upsert_sales_to_supabase``).
    kept = _transaction_write("auction_sales", payload, "source_url", returning=base_reads.KEPT_COLUMNS)
    if len(kept) == len(payload):
        base_reads.stage_written(kept)
    else:
        # La base n'a pas rendu une ligne par ligne envoyée : rien n'est noté pour ce lot. La lecture sous
        # verrou suivante comparera à l'ancienne référence, ce qui ne peut que retenir une valeur relue.
        LOGGER.warning(
            "Publication write returned %s rows for %s sent; echo reference left unchanged", len(kept), len(payload)
        )
    _write_fact_claims_postgres(sales, connection)
    _sync_normalized_sale_tables(sales, now, refresh_last_seen=refresh_last_seen)
    _upsert_asset_tables(sales, now)
    _enqueue_due_enrichment(sales)
    internal_contacts.write_safely(sales, now, connection)
    if refresh_last_seen:
        from src.collection_evidence import record_sale_decisions
        for run_id in {sale.last_run_id for sale in sales if sale.last_run_id}:
            run_sales = [sale for sale in sales if sale.last_run_id == run_id]
            record_sale_decisions(str(run_id), [sale for sale in run_sales if not quarantine_reason(sale)],
                                  decision="published", connection=connection)
            for sale in (sale for sale in run_sales if quarantine_reason(sale)):
                record_sale_decisions(str(run_id), [sale], decision="quarantined",
                                      reason=quarantine_reason(sale), connection=connection)
    return sum(not quarantine_reason(sale) for sale in sales)


def _write_fact_claims_postgres(sales: list[AuctionSale], connection: Any) -> int:
    """Insert source-backed candidates in the publication transaction.

    The claim table is introduced after the catalogue tables and is therefore
    checked explicitly.  This keeps older disposable databases usable while a
    migration is rolling out; once present, a failed insert aborts the same
    transaction as the parent sale write.
    """
    eligible_sales = [sale for sale in sales if build_fact_claim_candidates(sale)]
    if not eligible_sales or sql is None or Jsonb is None:
        return 0
    relation = connection.execute("select to_regclass('public.auction_fact_claims')")
    relation_row = relation.fetchone() if relation is not None and hasattr(relation, "fetchone") else None
    if not relation_row or not relation_row[0]:
        return 0
    sale_ids = _sale_ids_for_connection(connection, eligible_sales)
    rows = [
        row
        for sale in eligible_sales
        for row in materialize_fact_claim_rows(sale, sale_ids.get(sale.source_url, ""))
    ]
    if not rows:
        return 0
    _insert_fact_claim_rows(connection, rows)
    LOGGER.info("Fact claims candidates persisted source=postgres rows=%s sales=%s", len(rows), len(eligible_sales))
    return len(rows)


def retry_fact_claims_to_supabase(
    sale: AuctionSale,
    *,
    snapshot: object | None = None,
) -> int:
    """Replay one queued ``fact_claims`` job in a direct transaction, without creating another queue row.

    Nothing queues these jobs any more; this drains the rows already in the queue. A job carries the exact candidate rows that failed to publish. Resolve the
    current canonical sale id before re-keying those rows, so a deleted and
    recreated sale cannot receive claims under a stale UUID. Legacy jobs with
    no snapshot fall back to the current sale payload, but an empty candidate
    set is an explicit failure rather than a silently successful replay.
    """
    db_url = direct_database_url(load_settings())
    if snapshot is None and not build_fact_claim_candidates(sale):
        raise RuntimeError("Fact claims replay snapshot is unavailable and current candidates are empty")
    with _postgres_connect(db_url) as connection:
        if snapshot is None:
            written = _write_fact_claims_postgres([sale], connection)
        else:
            canonical_sale_id = _sale_ids_for_connection(connection, [sale]).get(sale.source_url)
            if not canonical_sale_id:
                raise RuntimeError("Canonical auction sale id unavailable for fact claims replay")
            rows = _materialize_fact_claim_snapshot(snapshot, canonical_sale_id)
            if not rows:
                raise RuntimeError("Fact claims replay snapshot is malformed or empty")
            _insert_fact_claim_rows(connection, rows)
            written = len(rows)
    if written <= 0:
        raise RuntimeError("Fact claims replay produced no persisted rows")
    return written


def _guard_enrichment_revision(connection, sales: list[AuctionSale]) -> list[AuctionSale]:
    """Lock and compare before *any* parent/child write; never recreate a deleted sale."""
    retained = []
    for sale in sorted(sales, key=lambda item: item.source_url):
        current = connection.execute(
            "select updated_at from public.auction_sales where source_url=%s for no key update",
            (sale.source_url,),
        ).fetchone()
        if current is None or sale.updated_at is None or current[0] != sale.updated_at:
            LOGGER.warning("Discarding obsolete enrichment for %s", sale.source_url)
            continue
        retained.append(sale)
    return retained


def upsert_cadastre_parcels_to_supabase(rows: list[dict[str, object]]) -> int:
    settings = load_settings()
    url = settings["supabase_url"]
    key = settings["supabase_service_role_key"]
    if not url or not key:
        LOGGER.info("Supabase variables are missing; skipping cadastre upsert")
        return 0

    now = datetime.now(UTC).isoformat()
    payload = _deduplicate_conflict_rows([
        _timestamped(dict(row), now)
        for row in rows
        if row.get("source_url") and row.get("parcel_key")
    ], ("source_url", "parcel_key"))
    if not payload:
        return 0

    _postgrest_upsert(
        str(url),
        str(key),
        "auction_cadastre_parcels",
        payload,
        on_conflict="source_url,parcel_key",
    )
    return len(payload)


def _deduplicate_conflict_rows(
    rows: list[dict[str, object]], key_columns: tuple[str, ...],
) -> list[dict[str, object]]:
    """Match the result of sequential upserts before sending one PostgREST batch."""
    unique: dict[tuple[object, ...], dict[str, object]] = {}
    for row in rows:
        conflict_key = tuple(row[column] for column in key_columns)
        unique[conflict_key] = {**unique.get(conflict_key, {}), **row}
    if len(unique) != len(rows):
        LOGGER.info("Collapsed %s duplicate upsert rows for %s", len(rows) - len(unique), key_columns)
    return list(unique.values())


def create_run_in_supabase(source: str, use_llm: bool, run_id: str | None = None) -> str | None:
    settings = load_settings()
    url = settings["supabase_url"]
    key = settings["supabase_service_role_key"]
    if not url or not key:
        return None
    if run_id:
        return start_existing_run_in_supabase(run_id, source, use_llm)
    now = datetime.now(UTC).isoformat()
    payload = {
        "status": "running",
        "source": source,
        "use_llm": use_llm,
        "started_at": now,
        "updated_at": now,
    }
    response = postgrest_request_with_retries(
        "POST",
        f"{str(url).rstrip('/')}/rest/v1/auction_runs",
        "auction_runs",
        headers=rest_headers(str(key), prefer="return=representation"),
        json=payload,
        timeout=POSTGREST_TIMEOUT,
    )
    if response.is_error:
        LOGGER.warning("Supabase run creation failed: %s", response.text)
        return None
    rows = response.json()
    return rows[0]["id"] if rows else None


def start_existing_run_in_supabase(run_id: str, source: str, use_llm: bool) -> str | None:
    settings = load_settings()
    if not supabase_configured(settings):
        return run_id
    db_url = direct_database_url(settings)

    def write() -> Any:
        with _postgres_connect(db_url) as db:
            return db.execute(
                """update public.auction_runs
                   set status='running', source=%s, use_llm=%s, started_at=now(),
                       finished_at=null, updated_at=now()
                   where id=%s returning id""",
                (source, use_llm, run_id),
            ).fetchone()

    row = retry_on_disconnect(write, RUN_TRACKING_RETRY_DELAYS, what="Run start")
    return run_id if row else None


def fetch_next_queued_run_from_supabase() -> dict[str, Any] | None:
    settings = load_settings()
    url = settings["supabase_url"]
    key = settings["supabase_service_role_key"]
    if not url or not key:
        LOGGER.info("Supabase variables are missing; no queued run can be fetched")
        return None
    response = postgrest_request_with_retries(
        "GET",
        f"{str(url).rstrip('/')}/rest/v1/auction_runs",
        "auction_runs",
        params={
            "select": "id,status,source,use_llm,started_at,created_at,summary,errors",
            "status": "eq.queued",
            "order": "created_at.asc",
            "limit": "1",
        },
        headers=rest_headers(str(key), prefer="return=representation"),
        timeout=30,
    )
    if response.is_error:
        LOGGER.warning("Supabase queued run fetch failed: %s", response.text)
        return None
    rows = response.json()
    if not rows:
        return None
    return rows[0]


# enrichment_oldest: the general lane served by oldest due date (migration 20261201100000); enrichment_pdf: its document
# readings only (migration 20261205100000).
ENRICHMENT_QUEUE_FAMILIES = frozenset({'source_detail', 'enrichment', 'enrichment_oldest', 'enrichment_pdf'})


class QueueClaimDeferred(RuntimeError):
    """A provider requested a wait longer than this worker may block."""

    def __init__(self, request_id: str, retry_not_before: datetime):
        self.request_id = request_id
        self.retry_not_before = retry_not_before
        super().__init__(f"Supabase queue claim deferred until {retry_not_before.isoformat()}")


def _claim_auction_enrichment_jobs_rpc(
    rpc_name: str,
    payload: dict[str, Any],
) -> list[dict[str, Any]]:
    settings = load_settings()
    url = settings["supabase_url"]
    key = settings["supabase_service_role_key"]
    if not url or not key:
        return []
    response = httpx.post(
        f"{str(url).rstrip('/')}/rest/v1/rpc/{rpc_name}",
        headers=rest_headers(str(key), prefer="return=representation"),
        json=payload,
        timeout=30,
    )
    if response.is_error:
        response.raise_for_status()
    rows = response.json()
    return [row for row in rows if isinstance(row, dict)]


def claim_auction_enrichment_jobs_from_supabase(
    limit: int = 10,
    *,
    family: str | None = None,
) -> list[dict[str, Any]]:
    """Claim through the historical RPC, or one explicit family when given."""
    if family is not None:
        return claim_auction_enrichment_jobs_family_from_supabase(family=family, limit=limit)
    return _claim_auction_enrichment_jobs_rpc(
        "claim_auction_enrichment_jobs",
        {"p_limit": max(1, min(100, int(limit)))},
    )


def has_eligible_pdf_job_for_sale(source_url: str) -> bool:
    """Check whether a PDF prerequisite can still advance for this sale."""

    return eligible_pdf_job_due_at(source_url) is not None


def eligible_pdf_job_due_at(source_url: str) -> datetime | None:
    """Heure à laquelle la première tâche pdf de la vente qui peut encore avancer sera due (maintenant si elle tourne
    ou si son échéance est inconnue) ; ``None`` sans telle tâche (même règle que ``has_eligible_pdf_job_for_sale``)."""

    now = datetime.now(UTC)
    return min(
        (
            now if row.get("status") == "running" else aware_timestamp(row.get("next_attempt_at")) or now
            for row in read_pdf_job_states_for_sale(source_url)
            if row.get("status") == "running"
            or int(row.get("attempt_count") or 0) < int(row.get("max_attempts") or 0)
        ),
        default=None,
    )


def read_pdf_job_states_for_sale(
    source_url: str,
    *,
    include_terminal: bool = False,
) -> list[dict[str, object]]:
    """Read current PDF retry states without changing queue state.

    The fact worker uses this only to distinguish a genuinely exhausted PDF
    revision from a missing/stale queue row. An empty result deliberately
    remains inconclusive and must not cancel the fact job.
    """

    settings = load_settings()
    url = settings["supabase_url"]
    key = settings["supabase_service_role_key"]
    if not url or not key:
        raise RuntimeError("Supabase credentials are required to inspect PDF prerequisites")
    params = {
        "select": "id,status,attempt_count,max_attempts,input_hash,next_attempt_at,created_at,updated_at",
        "source_url": f"eq.{source_url}",
        "job_type": "eq.pdf",
        "order": "created_at.desc",
        "limit": "100",
    }
    if not include_terminal:
        params["status"] = "in.(queued,running,failed)"
    response = httpx.get(
        f"{str(url).rstrip('/')}/rest/v1/auction_enrichment_jobs",
        params=params,
        headers=rest_headers(str(key), prefer="return=representation"),
        timeout=30,
    )
    response.raise_for_status()
    payload = response.json()
    return [row for row in payload if isinstance(row, dict)] if isinstance(payload, list) else []


def claim_auction_enrichment_jobs_family_from_supabase(
    family: str,
    limit: int = 1,
) -> list[dict[str, Any]]:
    """Claim one explicit queue family through the idempotent fairness RPC."""
    normalized_family = str(family or "").strip().lower()
    if normalized_family not in ENRICHMENT_QUEUE_FAMILIES:
        raise ValueError(f"Unknown enrichment queue family: {family!r}")
    return _claim_auction_enrichment_jobs_request_rpc(
        normalized_family,
        max(1, min(100, int(limit))),
    )


def _claim_auction_enrichment_jobs_request_rpc(
    family: str,
    limit: int,
) -> list[dict[str, Any]]:
    """Claim one family with a stable UUID across transient HTTP retries.

    The database receipt makes a retry after a committed lease reservation
    replay-only.  A new UUID4 is created once per logical call, never per HTTP
    attempt, so a lost response cannot reserve another queue slot.
    """
    request_id = str(uuid.uuid4())
    settings = load_settings()
    url = settings["supabase_url"]
    key = settings["supabase_service_role_key"]
    if not url or not key:
        return []

    endpoint = f"{str(url).rstrip('/')}/rest/v1/rpc/claim_auction_enrichment_jobs_request"
    payload = {
        "p_request_id": request_id,
        "p_family": family,
        "p_limit": limit,
    }
    for attempt in range(1, CLAIM_RPC_ATTEMPTS + 1):
        try:
            response = httpx.post(
                endpoint,
                headers=rest_headers(str(key), prefer="return=representation"),
                json=payload,
                timeout=30,
            )
        except (httpx.TimeoutException, httpx.NetworkError, httpx.RemoteProtocolError):
            if attempt == CLAIM_RPC_ATTEMPTS:
                raise
            delay = CLAIM_RPC_RETRY_DELAYS[attempt - 1]
            LOGGER.warning(
                "Supabase queue claim transport failed on attempt %s/%s; retrying in %.1fs",
                attempt,
                CLAIM_RPC_ATTEMPTS,
                delay,
            )
            time.sleep(delay)
            continue

        if not response.is_error:
            rows = response.json()
            return [row for row in rows if isinstance(row, dict)]

        diagnostic = _claim_error_diagnostic(response)
        if response.status_code not in POSTGREST_RETRYABLE_STATUS_CODES:
            LOGGER.error(
                "Supabase queue claim failed with HTTP %s on attempt %s/%s: %s",
                response.status_code,
                attempt,
                CLAIM_RPC_ATTEMPTS,
                diagnostic,
            )
            response.raise_for_status()

        retry_after = _claim_retry_after_seconds(response.headers.get("Retry-After"))
        if retry_after is not None and retry_after > CLAIM_RPC_MAX_WAIT_SECONDS:
            retry_not_before = datetime.now(UTC) + timedelta(seconds=retry_after)
            try:
                persisted_not_before = _persist_queue_claim_backoff(
                    settings,
                    retry_not_before,
                )
            except Exception as exc:
                # A long provider delay is only safe to hand to the next
                # worker after it is durable.  Do not silently turn a failed
                # direct write into an unpersisted new-UUID retry.
                LOGGER.exception(
                    "Could not persist queue claim backoff after HTTP %s; request_id=%s",
                    response.status_code,
                    request_id,
                )
                raise RuntimeError(
                    "Cannot persist provider queue claim backoff"
                ) from exc
            LOGGER.warning(
                "Supabase queue claim deferred until %s after HTTP %s Retry-After; request_id=%s",
                persisted_not_before.isoformat(),
                response.status_code,
                request_id,
            )
            raise QueueClaimDeferred(request_id, persisted_not_before)
        if attempt == CLAIM_RPC_ATTEMPTS:
            LOGGER.error(
                "Supabase queue claim failed with HTTP %s on attempt %s/%s: %s",
                response.status_code,
                attempt,
                CLAIM_RPC_ATTEMPTS,
                diagnostic,
            )
            response.raise_for_status()

        delay = max(CLAIM_RPC_RETRY_DELAYS[attempt - 1], retry_after or 0.0)
        LOGGER.warning(
            "Supabase queue claim returned HTTP %s on attempt %s/%s; retrying in %.1fs: %s",
            response.status_code,
            attempt,
            CLAIM_RPC_ATTEMPTS,
            delay,
            diagnostic,
        )
        time.sleep(delay)

    raise RuntimeError("Supabase queue claim failed before request")


def _persist_queue_claim_backoff(
    settings: dict[str, Any],
    retry_not_before: datetime,
) -> datetime:
    """Persist the provider-wide claim gate through the transactional DB.

    The REST endpoint can be the component returning a long Retry-After, so
    this write deliberately uses the existing direct Postgres path.  The
    advisory lock is shared with the claim RPC: a new lease cannot be claimed
    between the gate check and this update.  ``GREATEST`` keeps a concurrent
    or older response from shortening either the durable gate or the next
    scheduler tick.
    """
    db_url = str(settings.get("supabase_db_url") or "")
    if not db_url:
        raise RuntimeError("SUPABASE_DB_URL is required for queue claim backoff")
    if psycopg is None:
        raise RuntimeError("psycopg is required for queue claim backoff")
    with _postgres_connect(db_url) as connection:
        connection.execute(
            "select pg_advisory_xact_lock(hashtextextended(%s, 0))",
            ("immojudis:queue-claim-backoff",),
        )
        row = connection.execute(
            """
            update public.auction_pipeline_control
               set queue_claim_not_before = greatest(
                     coalesce(queue_claim_not_before, %s), %s
                   ),
                   next_enrichment_at = greatest(next_enrichment_at, %s),
                   updated_at = statement_timestamp()
             where id
         returning queue_claim_not_before
            """,
            (retry_not_before, retry_not_before, retry_not_before),
        ).fetchone()
        if not row:
            raise RuntimeError("auction_pipeline_control singleton is missing")
        return row[0]


def finish_auction_enrichment_job_in_supabase(
    job_id: str,
    *,
    succeeded: bool,
    cancelled: bool = False,
    error_message: str | None = None,
    attempt_count: int | None = None,
    locked_at: str | datetime | None = None,
    retry_not_before: str | datetime | None = None,
) -> bool:
    settings = load_settings()
    url = settings["supabase_url"]
    key = settings["supabase_service_role_key"]
    if not url or not key or not job_id:
        return False
    now = datetime.now(UTC)
    status = "cancelled" if cancelled else ("completed" if succeeded else "failed")
    payload: dict[str, Any] = {
        "status": status,
        "completed_at": now.isoformat() if succeeded else None,
        "locked_at": None,
        "last_error": None if succeeded else (error_message or "enrichment failed")[:1000],
        "updated_at": now.isoformat(),
    }
    if not succeeded and not cancelled:
        retry_at = now + timedelta(minutes=30)
        requested = aware_timestamp(retry_not_before)
        if requested is not None:
            retry_at = max(retry_at, requested)
        payload["next_attempt_at"] = retry_at.isoformat()
    response = httpx.patch(
        f"{str(url).rstrip('/')}/rest/v1/auction_enrichment_jobs",
        params={"select": "id", "id": f"eq.{job_id}", "status": "eq.running",
                **({"locked_at": f"eq.{locked_at.isoformat() if isinstance(locked_at, datetime) else locked_at}"} if locked_at is not None else {}),
                **({"attempt_count": f"eq.{attempt_count}"} if attempt_count is not None else {})},
        headers=rest_headers(str(key), prefer="return=representation"),
        json=payload,
        timeout=30,
    )
    if response.is_error:
        response.raise_for_status()
    try:
        rows = response.json()
    except (AttributeError, TypeError, ValueError):
        return False
    return (
        isinstance(rows, list)
        and len(rows) == 1
        and isinstance(rows[0], dict)
        and str(rows[0].get("id") or "") == job_id
    )


def fetch_next_data_refresh_request_from_supabase() -> dict[str, Any] | None:
    settings = load_settings()
    url = settings["supabase_url"]
    key = settings["supabase_service_role_key"]
    if not url or not key:
        LOGGER.info("Supabase variables are missing; no data refresh request can be fetched")
        return None
    endpoint = f"{str(url).rstrip('/')}/rest/v1/data_refresh_requests"
    response = postgrest_request_with_retries(
        "GET",
        endpoint,
        "data_refresh_requests",
        params={
            "select": "id,user_id,sale_id,source_url,request_kind,status,priority,requested_payload,created_at",
            "status": "eq.queued",
            "order": "priority.desc,created_at.asc",
            "limit": "1",
        },
        headers=rest_headers(str(key), prefer="return=representation"),
        timeout=30,
    )
    if response.is_error:
        LOGGER.warning("Supabase data refresh request fetch failed: %s", response.text)
        return None
    rows = response.json()
    if not rows:
        return None

    request = rows[0]
    started_at = datetime.now(UTC).isoformat()
    # Sent again on a transient failure: the payload is fixed before the first attempt and the ``status=queued``
    # filter makes a repeat a no-op once the row is running. A repeat whose first attempt did land returns no row,
    # which the fallback below already reads as « locked ».
    patch = postgrest_request_with_retries(
        "PATCH",
        endpoint,
        "data_refresh_requests",
        params={"id": f"eq.{request['id']}", "status": "eq.queued"},
        headers=rest_headers(str(key), prefer="return=representation"),
        json={
            "status": "running",
            "started_at": started_at,
            "updated_at": started_at,
        },
        timeout=30,
    )
    if patch.is_error:
        LOGGER.warning("Supabase data refresh request lock failed: %s", patch.text)
        return None
    locked_rows = patch.json()
    return locked_rows[0] if locked_rows else {**request, "status": "running", "started_at": started_at}


def finish_data_refresh_request_in_supabase(
    request_id: str | None,
    status: str,
    result_summary: dict[str, Any] | None = None,
    error_message: str | None = None,
) -> None:
    if not request_id:
        return
    settings = load_settings()
    url = settings["supabase_url"]
    key = settings["supabase_service_role_key"]
    if not url or not key:
        return
    now = datetime.now(UTC).isoformat()
    payload = {
        "status": status,
        "result_summary": result_summary or {},
        "error_message": error_message,
        "completed_at": now if status in {"completed", "failed", "cancelled"} else None,
        "updated_at": now,
    }
    # Sent again on a transient failure: the payload (timestamps included) is fixed before the first attempt, so a
    # repeat writes the same row again.
    response = postgrest_request_with_retries(
        "PATCH",
        f"{str(url).rstrip('/')}/rest/v1/data_refresh_requests",
        "data_refresh_requests",
        params={"id": f"eq.{request_id}"},
        headers=rest_headers(str(key), prefer="return=minimal"),
        json=_sanitize_postgrest_payload(payload),
        timeout=30,
    )
    if response.is_error:
        LOGGER.warning("Supabase data refresh request finish failed: %s", response.text)


def fail_stale_running_runs_in_supabase(max_age_minutes: int = 190) -> int:
    settings = load_settings()
    url = settings["supabase_url"]
    key = settings["supabase_service_role_key"]
    if not url or not key:
        return 0

    cutoff = datetime.now(UTC) - timedelta(minutes=max_age_minutes)
    response = postgrest_request_with_retries(
        "GET",
        f"{str(url).rstrip('/')}/rest/v1/auction_runs",
        "auction_runs",
        params={
            "select": "id,summary,errors,started_at",
            "status": "eq.running",
            "started_at": f"lt.{cutoff.isoformat()}",
        },
        headers=rest_headers(str(key)),
        timeout=30,
    )
    if response.is_error:
        LOGGER.warning("Supabase stale run fetch failed: %s", response.text)
        return 0

    rows = response.json()
    closes = []
    for row in rows:
        if not row.get("id"):
            continue
        errors = row.get("errors") if isinstance(row.get("errors"), dict) else {}
        runner_errors = errors.get("runner") if isinstance(errors.get("runner"), list) else []
        summary_patch = {
            "stale_cleanup": {
                "max_age_minutes": max_age_minutes,
                "started_at": row.get("started_at"),
                "cleaned_at": datetime.now(UTC).isoformat(),
            },
        }
        errors_patch = {
            "runner": [
                *runner_errors,
                f"Run marqué failed automatiquement après {max_age_minutes} min sans fin GitHub Actions.",
            ]
        }
        closes.append((str(row["id"]), summary_patch, errors_patch))
    if not closes:
        return len(rows)
    db_url = direct_database_url(settings)

    def write() -> None:
        with _postgres_connect(db_url) as db:
            for run_id, summary_patch, errors_patch in closes:
                close_open_run(db, run_id, "failed", summary_patch, errors_patch)

    retry_on_disconnect(write, RUN_TRACKING_RETRY_DELAYS, what="Stale run close")
    return len(rows)


def has_active_running_run_in_supabase(max_age_minutes: int = 190) -> bool:
    settings = load_settings()
    url = settings["supabase_url"]
    key = settings["supabase_service_role_key"]
    if not url or not key:
        return False

    cutoff = datetime.now(UTC) - timedelta(minutes=max_age_minutes)
    response = postgrest_request_with_retries(
        "GET",
        f"{str(url).rstrip('/')}/rest/v1/auction_runs",
        "auction_runs",
        params={
            "select": "id",
            "status": "eq.running",
            "started_at": f"gte.{cutoff.isoformat()}",
            "limit": "1",
        },
        headers=rest_headers(str(key)),
        timeout=30,
    )
    if response.is_error:
        LOGGER.warning("Supabase active run fetch failed: %s", response.text)
        return False
    return bool(response.json())


def finish_run_in_supabase(
    run_id: str | None,
    status: str,
    summary: dict[str, Any],
    errors: dict[str, list[str]] | None = None,
) -> None:
    """Close the run this process executed, with its complete report.

    ``summary`` and ``errors`` replace the stored ones, like the progress snapshots of
    ``update_run_progress_in_supabase``: the worker is the author of its report, and the final one supersedes every
    snapshot (a merge would keep keys that a snapshot carried and the final report dropped). A closer that does not
    hold that report (another process, or ``queued_runner`` around ``run_pipeline``) uses ``close_open_run`` instead.
    """
    if not run_id:
        return
    settings = load_settings()
    if not supabase_configured(settings):
        return
    db_url = direct_database_url(settings)
    params = (
        status,
        Jsonb(_sanitize_postgrest_payload(summary)),
        Jsonb(_sanitize_postgrest_payload(errors or {})),
        run_id,
    )

    def write() -> None:
        with _postgres_connect(db_url) as db:
            db.execute(
                """update public.auction_runs
                   set status=%s, finished_at=now(), updated_at=now(), summary=%s, errors=%s
                   where id=%s""",
                params,
            )

    retry_on_disconnect(write, RUN_TRACKING_RETRY_DELAYS, what="Run finish")


def close_open_run(
    db: Any,
    run_id: str,
    status: str,
    summary: dict[str, Any],
    errors: dict[str, Any],
) -> None:
    """Close, on ``db``, a run whose report the closer does not hold: merge into it, only while the run is open.

    Shared by every closer that is not the worker itself (``run_finalizer``, ``autonomous_runner``, ``queued_runner``
    around ``run_pipeline``, the stale run cleanup): the worker may have written progress, or closed the run
    already, and neither must be lost. The lease expiry of the SQL scheduler (``pipeline_dispatch_retries``
    migrations) applies the same rule. Repeating it is a no-op once the run is closed.
    """
    db.execute(
        """update public.auction_runs set status=%s,finished_at=now(),updated_at=now(),
            errors=coalesce(errors,'{}') || %s,
            summary=coalesce(summary,'{}') || %s
            where id=%s and status in ('queued','running')""",
        (status, Jsonb(_sanitize_postgrest_payload(errors)), Jsonb(_sanitize_postgrest_payload(summary)), run_id),
    )


def merge_into_run_report(db: Any, run_id: str, summary: dict[str, Any], errors: dict[str, Any]) -> None:
    """Add, on ``db``, what a closer knows to the report of a run, whatever its status.

    Follows ``close_open_run`` when the worker may have closed its run already (``autonomous_runner`` around
    ``src.main``): the status stays the worker's, and the closer's facts and errors are not lost.
    """
    db.execute(
        """update public.auction_runs set summary=coalesce(summary,'{}') || %s,
            errors=coalesce(errors,'{}') || %s
            where id=%s""",
        (Jsonb(_sanitize_postgrest_payload(summary)), Jsonb(_sanitize_postgrest_payload(errors)), run_id),
    )


def close_open_run_in_supabase(
    run_id: str | None,
    status: str,
    summary: dict[str, Any],
    errors: dict[str, list[str]],
) -> None:
    """``close_open_run`` on its own connection, for a closer that holds none (``queued_runner``)."""
    if not run_id:
        return
    settings = load_settings()
    if not supabase_configured(settings):
        return
    db_url = direct_database_url(settings)

    def write() -> None:
        with _postgres_connect(db_url) as db:
            close_open_run(db, run_id, status, summary, errors)

    retry_on_disconnect(write, RUN_TRACKING_RETRY_DELAYS, what="Run close")


def update_run_progress_in_supabase(
    run_id: str | None,
    summary: dict[str, Any],
    errors: dict[str, list[str]] | None = None,
) -> None:
    if not run_id:
        return
    settings = load_settings()
    url = settings["supabase_url"]
    key = settings["supabase_service_role_key"]
    if not url or not key:
        return
    payload: dict[str, Any] = {
        "summary": summary,
        "updated_at": datetime.now(UTC).isoformat(),
    }
    if errors is not None:
        payload["errors"] = errors
    response = postgrest_request_with_retries(
        "PATCH",
        f"{str(url).rstrip('/')}/rest/v1/auction_runs",
        "auction_runs",
        params={"id": f"eq.{run_id}", "status": "eq.running"},
        headers=rest_headers(str(key), prefer="return=minimal"),
        json=_sanitize_postgrest_payload(payload),
        timeout=POSTGREST_TIMEOUT,
    )
    if response.is_error:
        LOGGER.warning("Supabase run progress update failed: %s", response.text)


def _historical_timestamp_is_valid(value: object) -> bool:
    """Accept a persisted verification timestamp without applying the 24h TTL.

    The timestamp describes when the bytes were checked.  Freshness for a new
    extraction remains the responsibility of ``documents_are_current``; this
    guard only rejects malformed or future-dated provenance.
    """
    parsed = aware_timestamp(str(value))
    return parsed is not None and parsed <= datetime.now(UTC)


def _validated_persisted_pdf_manifest(sale: AuctionSale) -> dict[str, object] | None:
    """Validate the complete historical PDF manifest for one reconstructed sale.

    This is deliberately stricter than the normal materialization path.  A
    persisted text fallback is eligible only when every current document has a
    matching profile and cache-proof entry.  It never accepts a mixed/partial
    sibling, a legacy profile, or metadata without a real text hash.
    """
    documents = sale.documents
    if not isinstance(documents, list) or any(not isinstance(document, dict) for document in documents):
        return None
    document_urls = [clean_text(document.get("url")) for document in documents]
    if not document_urls or any(not url for url in document_urls):
        return None
    normalized_document_urls = [str(url) for url in document_urls]
    if len(set(normalized_document_urls)) != len(normalized_document_urls):
        return None
    raw_payload = sale.raw_payload if isinstance(sale.raw_payload, dict) else {}
    analysis = raw_payload.get("document_analysis")
    if not isinstance(analysis, dict):
        return None
    if analysis.get("input_fingerprint") != document_fingerprint(documents):
        return None
    if (
        analysis.get("progress_schema_version") != PDF_PROGRESS_SCHEMA_VERSION
        or analysis.get("manifest_complete") is not True
    ):
        return None
    pending_http = analysis.get("http_revalidation_pending_urls")
    if not isinstance(pending_http, list) or pending_http:
        return None
    if not _historical_timestamp_is_valid(analysis.get("checked_at")):
        return None
    try:
        failed_documents = int(analysis.get("failed_documents") or 0)
    except (OverflowError, TypeError, ValueError):
        return None
    if failed_documents != 0:
        return None

    document_url_set = set(normalized_document_urls)
    excluded_urls: set[str] = set()
    excluded_groups: list[set[str]] = []
    for key in ("blocked_document_urls", "skipped_document_urls", "terminal_document_urls"):
        urls = _manifest_urls(analysis.get(key))
        if urls is None or not urls.issubset(document_url_set):
            return None
        excluded_groups.append(urls)
        excluded_urls.update(urls)
    if any(left & right for index, left in enumerate(excluded_groups) for right in excluded_groups[index + 1:]):
        return None
    # This fallback must never turn a mixed/blocked manifest into a partial
    # materialization.  The ordinary path retains those per-document states;
    # persisted text recovery is reserved for a globally complete manifest.
    if excluded_urls:
        return None
    expected_urls = document_url_set - excluded_urls
    if not expected_urls:
        return None

    proof = analysis.get("cache_proof")
    if not isinstance(proof, dict):
        return None
    if (
        proof.get("version") != 1
        or proof.get("input_fingerprint") != document_fingerprint(documents)
        or not _historical_timestamp_is_valid(proof.get("verified_at"))
    ):
        return None
    proof_documents = proof.get("documents")
    if not isinstance(proof_documents, list):
        return None
    proof_by_url: dict[str, dict[str, object]] = {}
    for item in proof_documents:
        if not isinstance(item, dict):
            return None
        url = clean_text(item.get("url"))
        if not url or url in proof_by_url:
            return None
        proof_by_url[url] = item
    proof_urls = set(proof_by_url)
    if (
        not expected_urls.issubset(proof_urls)
        or not (proof_urls - expected_urls).issubset(excluded_urls)
    ):
        return None

    profiles_payload = analysis.get("profiles")
    if not isinstance(profiles_payload, list):
        return None
    profiles_by_url: dict[str, dict[str, object]] = {}
    for item in profiles_payload:
        if not isinstance(item, dict):
            return None
        url = clean_text(item.get("url"))
        if not url or url in profiles_by_url:
            return None
        profiles_by_url[url] = item
    profile_urls = set(profiles_by_url)
    if (
        not expected_urls.issubset(profile_urls)
        or not (profile_urls - expected_urls).issubset(excluded_urls)
    ):
        return None

    for url in expected_urls:
        proof_item = proof_by_url[url]
        profile = profiles_by_url[url]
        try:
            proof_text_chars = int(proof_item.get("text_chars") or 0)
            profile_text_chars = int(profile.get("text_chars") or 0)
        except (OverflowError, TypeError, ValueError):
            return None
        proof_status = (clean_text(proof_item.get("extraction_status")) or "").casefold()
        profile_status = (clean_text(profile.get("extraction_status")) or "").casefold()
        proof_failed_pages = proof_item.get("failed_pages")
        profile_failed_pages = profile.get("failed_pages")
        if (
            proof_status != "extracted"
            or proof_item.get("complete") is not True
            or bool(proof_failed_pages)
            or proof_item.get("text_present") is not True
            or proof_text_chars <= 0
            or not is_sha256(proof_item.get("sha256"))
            or not is_sha256(proof_item.get("text_sha256"))
            or profile_status != "extracted"
            or profile.get("complete") is not True
            or bool(profile_failed_pages)
            or not is_sha256(profile.get("sha256"))
            or clean_text(profile.get("sha256")) != clean_text(proof_item.get("sha256"))
            or profile_text_chars != proof_text_chars
            or not timestamp_is_fresh(proof_item.get("http_checked_at"), hours=http_check_hours(analysis, url))
        ):
            return None

    return {
        "expected_urls": expected_urls,
        "excluded_urls": excluded_urls,
        "terminal_urls": _manifest_urls(analysis.get("terminal_document_urls")) or set(),
        "proof_by_url": proof_by_url,
        "profiles_by_url": profiles_by_url,
        "verified_at": clean_text(proof.get("verified_at")),
    }


def _has_usable_local_pdf_cache(sale: AuctionSale) -> bool:
    """Return true only for a current modern cache with documentary proof.

    Legacy or malformed files must not suppress the SQL recovery path. A
    validated partial modern cache still blocks historical mixing, because the
    extractor can resume from its page records locally.
    """
    payload = _read_json_file(PDF_TEXTS_DIR / f"{sale_storage_id(sale)}.json")
    analysis = sale.raw_payload.get("document_analysis") if isinstance(sale.raw_payload, dict) else None
    return _validate_pdf_document_checkpoint_payload(sale, analysis, payload) is not None


def validated_persisted_pdf_texts(
    sale: AuctionSale,
    extraction_row: dict[str, object],
) -> list[dict[str, object]] | None:
    manifest = _validated_persisted_pdf_manifest(sale)
    if manifest is None:
        return None
    if (
        clean_text(extraction_row.get("source_url")) != sale.source_url
        or extraction_row.get("provider") != PDF_EXTRACTION_PROVIDER
        or extraction_row.get("model") != PDF_EXTRACTION_MODEL
        or extraction_row.get("schema_version") != PDF_EXTRACTION_SCHEMA_VERSION
    ):
        return None
    # ``input_hash`` belongs to the source sale revision and can legitimately
    # change after an operational/factual refresh while the document identity
    # and both persisted byte/text hashes remain unchanged.  The strict
    # document identity is the manifest fingerprint plus the per-document
    # SHA checks below; do not couple this reader to the whole-sale hash.
    result = extraction_row.get("result")
    if not isinstance(result, list) or any(not isinstance(item, dict) for item in result):
        return None
    expected_urls = manifest["expected_urls"]
    excluded_urls = manifest["excluded_urls"]
    terminal_urls = manifest["terminal_urls"]
    if not isinstance(expected_urls, set) or not isinstance(excluded_urls, set) or not isinstance(terminal_urls, set):
        return None
    result_by_url: dict[str, dict[str, object]] = {}
    for item in result:
        url = clean_text(item.get("url"))
        if not url or url in result_by_url:
            return None
        result_by_url[url] = item
    result_urls = set(result_by_url)
    if (
        not expected_urls.issubset(result_urls)
        or not (result_urls - expected_urls).issubset(terminal_urls)
    ):
        return None

    proof_by_url = manifest["proof_by_url"]
    if not isinstance(proof_by_url, dict):
        return None
    validated: list[dict[str, object]] = []
    for url, item in result_by_url.items():  # l'ordre de lecture : il compte dans le choix des risques
        if url not in expected_urls:
            continue
        proof_item = proof_by_url.get(url)
        if not isinstance(proof_item, dict):
            return None
        text = clean_text(item.get("text")) or ""
        try:
            text_chars = int(item.get("text_chars") or len(text))
            proof_text_chars = int(proof_item.get("text_chars") or 0)
        except (OverflowError, TypeError, ValueError):
            return None
        computed_text_sha = hashlib.sha256(text.encode("utf-8")).hexdigest() if text else ""
        item_text_sha = clean_text(item.get("text_sha256"))
        if not (
            item.get("cache_version") == PDF_TEXT_CACHE_VERSION
            and (clean_text(item.get("extraction_status")) or "").casefold() == "extracted"
            and item.get("complete") is True
            and not item.get("failed_pages")
            and text
            and text_chars == len(text)
            and text_chars == proof_text_chars
            and clean_text(item.get("sha256")) == clean_text(proof_item.get("sha256"))
            and is_sha256(item.get("sha256"))
            and is_sha256(proof_item.get("sha256"))
            and computed_text_sha == clean_text(proof_item.get("text_sha256"))
            and is_sha256(proof_item.get("text_sha256"))
            and (item_text_sha is None or item_text_sha == computed_text_sha)
        ):
            return None
        sanitized = dict(item)
        # The original local path is not available on the worker that reads
        # this persisted result.  Keep actual text and hashes, but never claim
        # that a path can be opened again.
        sanitized["file_path"] = None
        sanitized["_persisted_pdf_proof"] = True
        sanitized["_persisted_verified_at"] = manifest.get("verified_at")
        validated.append(sanitized)
    return validated


def read_persisted_pdf_rows_rest(
    supabase_url: str,
    api_key: str,
    source_urls: list[str],
    *,
    file: tuple[str, str] | None = None,
) -> list[dict[str, object]]:
    """Recent extraction rows, or only those that carry one file of one document (``file`` : its URL and sha256)."""
    # This lookup is optional recovery work.  It must not inherit the five
    # retry attempts used by durable writes, otherwise a missing/slow cache
    # can consume most of a worker budget before normal pending rows are
    # materialized.
    response = httpx.get(
        f"{supabase_url.rstrip('/')}/rest/v1/auction_extractions",
        params={
            "select": ",".join(_PERSISTED_PDF_ROW_COLUMNS),
            "source_url": _postgrest_in_filter(source_urls),
            "provider": f"eq.{PDF_EXTRACTION_PROVIDER}",
            "model": f"eq.{PDF_EXTRACTION_MODEL}",
            "schema_version": f"eq.{PDF_EXTRACTION_SCHEMA_VERSION}",
            "order": "updated_at.desc",
            "limit": str(min(len(source_urls) * 5, 100)),
            **({"result": f"cs.{persisted_file_filter(*file)}"} if file else {}),
        },
        headers=rest_headers(api_key),
        timeout=PERSISTED_PDF_LOOKUP_TIMEOUT,
    )
    if response.is_error:
        raise RuntimeError(f"Persisted PDF extraction lookup failed ({response.status_code})")
    payload = response.json()
    if not isinstance(payload, list):
        raise RuntimeError("Persisted PDF extraction lookup returned a malformed payload")
    return [normalized for row in payload if (normalized := _normalize_persisted_pdf_row(row)) is not None]


def _prepare_pdf_document_checkpoint(
    sale: AuctionSale,
) -> tuple[dict[str, object], list[dict[str, object]]] | None:
    """Return a strict modern checkpoint without accepting legacy cache data."""

    analysis = sale.raw_payload.get("document_analysis") if isinstance(sale.raw_payload, dict) else None
    payload = _read_json_file(PDF_TEXTS_DIR / f"{sale_storage_id(sale)}.json")
    return _validate_pdf_document_checkpoint_payload(sale, analysis, payload)


def _persist_pdf_document_checkpoint_with_connection(
    connection: Any,
    sale: AuctionSale,
    analysis: dict[str, object],
    result: list[dict[str, object]],
    *,
    pdf_job: dict[str, object] | None = None,
) -> bool:
    """Write the documentary checkpoint inside the caller's transaction."""

    source_url = clean_text(sale.source_url)
    expected_updated_at = sale.updated_at
    current = connection.execute(
        "select updated_at from public.auction_sales where source_url=%s for no key update",
        (source_url,),
    ).fetchone()
    if current is None or current[0] != expected_updated_at:
        return bool(_refused(source_url, "obsolete_revision"))  # le motif va dans last_error (file pdf)

    updated = connection.execute(
        """
        update public.auction_sales
           set raw_payload = jsonb_set(
                 coalesce(raw_payload, '{}'::jsonb),
                 '{document_analysis}',
                 %s,
                 true
               )
         where source_url=%s
           and updated_at=%s
           and (
                 raw_payload is null
                 or jsonb_typeof(raw_payload) = 'object'
               )
         returning updated_at
        """,
        (
            _postgres_value("raw_payload", _sanitize_postgrest_payload(analysis)),
            source_url,
            expected_updated_at,
        ),
    ).fetchone()
    if updated is None:  # logged: the queue only said "checkpoint was not persisted" (04/11/2026)
        return bool(_refused(source_url, "revision_moved"))
    if updated[0] != expected_updated_at:
        raise RuntimeError("PDF checkpoint changed the source sale revision")

    input_hash = "pdf_checkpoint:" + pdf_enrichment_input_hash_for_sale(sale)
    now = datetime.now(UTC)
    connection.execute(
        """
        insert into public.auction_extractions (
            source_url, provider, model, input_hash, schema_version,
            confidence, result, updated_at
        )
        values (%s, %s, %s, %s, %s, %s, %s, %s)
        on conflict (source_url, provider, input_hash) do update set
            model = excluded.model,
            schema_version = excluded.schema_version,
            confidence = excluded.confidence,
            result = excluded.result,
            updated_at = excluded.updated_at
        """,
        (
            source_url,
            PDF_EXTRACTION_PROVIDER,
            PDF_EXTRACTION_MODEL,
            input_hash,
            PDF_EXTRACTION_SCHEMA_VERSION,
            # ``confidence`` and ``result`` are JSONB on auction_extractions,
            # but their names cannot be added to POSTGRES_JSON_COLUMNS because
            # other publication tables use a numeric confidence column.
            Jsonb(_sanitize_postgrest_payload(_pdf_extraction_confidence(result))),
            Jsonb(_sanitize_postgrest_payload(result)),
            now,
        ),
    )
    if pdf_job is not None:
        _rekey_pdf_job_after_checkpoint_with_connection(
            connection,
            sale,
            pdf_job,
            input_hash=pdf_enrichment_input_hash_for_sale(sale),
        )
    return True


def _persist_pdf_document_checkpoint_payload_to_supabase(
    sale: AuctionSale,
    analysis: dict[str, object],
    result: list[dict[str, object]],
    *,
    pdf_job: dict[str, object] | None = None,
) -> bool:
    """Persist only modern PDF evidence after an incomplete extraction.

    The source revision is fenced by ``auction_sales.updated_at``.  The helper
    updates only the nested documentary analysis and writes one PDF extraction
    row. When a currently claimed ``pdf_job`` is supplied, that same queue row
    is rekeyed after the checkpoint so its retry budget follows the durable
    generation. A direct Postgres connection is required so these writes share
    one transaction. When called from an existing publication transaction,
    psycopg's nested transaction context supplies a savepoint.
    """

    settings = load_settings()
    db_url = settings.get("supabase_db_url")
    connection = _PUBLICATION_CONNECTION.get()
    if connection is None and not db_url:
        return bool(_refused(clean_text(sale.source_url), "no_direct_connection"))

    def configure_dedicated_connection(current_connection: Any) -> None:
        """Keep checkpoint settings transaction-local to a new connection."""

        current_connection.execute(
            """
            select set_config('app.pipeline_queue_owner', %s, true),
                   set_config('lock_timeout', %s, true),
                   set_config('statement_timeout', %s, true)
            """,
            (
                PDF_CHECKPOINT_QUEUE_OWNER,
                PDF_CHECKPOINT_LOCK_TIMEOUT,
                PDF_CHECKPOINT_STATEMENT_TIMEOUT,
            ),
        )

    def write(current_connection: Any, *, dedicated: bool) -> bool:
        transaction = getattr(current_connection, "transaction", None)
        if callable(transaction):
            with transaction():
                if dedicated:
                    configure_dedicated_connection(current_connection)
                return _persist_pdf_document_checkpoint_with_connection(
                    current_connection,
                    sale,
                    analysis,
                    result,
                    pdf_job=pdf_job,
                )
        if dedicated:
            configure_dedicated_connection(current_connection)
        return _persist_pdf_document_checkpoint_with_connection(
            current_connection,
            sale,
            analysis,
            result,
            pdf_job=pdf_job,
        )

    if connection is not None:
        # A publication transaction owns its session settings.  In
        # particular, do not overwrite its queue owner or timeout policy.
        return write(connection, dedicated=False)
    with _postgres_connect(
        str(db_url),
        connect_timeout=PDF_CHECKPOINT_CONNECT_TIMEOUT,
        retry_delays=(),
    ) as current_connection:
        return write(current_connection, dedicated=True)


def persist_pdf_document_checkpoint_to_supabase(
    sale: AuctionSale,
    *,
    pdf_job: dict[str, object] | None = None,
) -> bool:
    """Persist the modern aggregate cache after a bounded PDF pass."""

    prepared = _prepare_pdf_document_checkpoint(sale)
    if prepared is None:
        return False
    analysis, result = prepared
    return _persist_pdf_document_checkpoint_payload_to_supabase(
        sale,
        analysis,
        result,
        pdf_job=pdf_job,
    )


def persist_pdf_progress_checkpoint_to_supabase(
    sale: AuctionSale,
    *,
    analysis: dict[str, object],
    pdf_texts: list[dict[str, object]],
    pdf_job: dict[str, object] | None = None,
) -> bool:
    """Persist modern in-memory PDF progress before a deferred extraction.

    The caller must provide the extractor's explicit manifest and page payloads.
    This helper never reads or invents a local cache, promotes a partial
    manifest, or spends a retry.  The same optimistic source-revision and
    optional queue rekey guards as the normal checkpoint apply.
    """

    prepared = _validate_pdf_document_checkpoint_payload(sale, analysis, pdf_texts)
    if prepared is None:
        return False
    validated_analysis, validated_texts = prepared
    return _persist_pdf_document_checkpoint_payload_to_supabase(
        sale,
        validated_analysis,
        validated_texts,
        pdf_job=pdf_job,
    )


def _persisted_pdf_rows_by_source(sales: list[AuctionSale]) -> dict[str, list[dict[str, object]]]:
    """Recent extraction rows, newest first, of the sales whose local texts do not cover what was read."""
    source_urls = [
        sale.source_url for sale in sales
        if readings_without_local_text(sale, _load_pdf_texts(sale)) or _may_recover_persisted_texts(sale)
    ]
    rows_by_source: dict[str, list[dict[str, object]]] = {}
    connection = _publication_connection()
    for offset in range(0, len(source_urls), PERSISTED_PDF_LOOKUP_BATCH_SIZE):
        batch = source_urls[offset : offset + PERSISTED_PDF_LOOKUP_BATCH_SIZE]
        try:
            rows = _read_persisted_pdf_rows_postgres(connection, batch)
        except (RuntimeError, TypeError, ValueError) as exc:
            LOGGER.warning("Persisted PDF extraction lookup failed; keeping normal pending rows: %s", exc)
            continue
        # The SQL read orders newest first.  Sorting again makes the
        # choice deterministic for test doubles and drivers that do not retain
        # the requested order.
        for row in sorted(rows, key=lambda row: str(row.get("updated_at") or ""), reverse=True):
            rows_by_source.setdefault(str(row.get("source_url")), []).append(row)
    return rows_by_source


def _may_recover_persisted_texts(sale: AuctionSale) -> bool:
    return not _has_usable_local_pdf_cache(sale) and _validated_persisted_pdf_manifest(sale) is not None


def _document_row_sources(
    sales: list[AuctionSale],
    persisted_rows: dict[str, list[dict[str, object]]],
    document_rows: list[dict[str, object]],
) -> dict[str, DocumentRowSources]:
    """``document_rows`` : les lignes ``auction_documents`` que cette écriture va poser."""
    sources: dict[str, DocumentRowSources] = {}
    for sale in sales:
        texts = _load_pdf_texts(sale)
        if readings := readings_without_local_text(sale, texts):
            recent = persisted_rows.get(sale.source_url, [])
            recorded = recorded_document_texts(sale, readings, recent=recent)
            order = dict.fromkeys(
                document_url(item) for row in recent if _is_payload_list(row.get("result")) for item in row["result"]
            )
            texts = with_content_document_types(with_recorded_texts(texts, recorded, order))
        sources[sale.source_url] = DocumentRowSources(texts)
    add_kept_rows(_publication_connection(), sales, sources, document_rows)
    return sources


def _strict_persisted_pdf_texts(
    sales: list[AuctionSale], persisted_rows: dict[str, list[dict[str, object]]]
) -> dict[str, list[dict[str, object]]]:
    """Complete persisted PDF texts, for the sales with a complete current manifest and no usable local cache.

    Any validation failure leaves that sale on the normal pending path; a
    partial persisted result is never mixed into materialized rows.
    """
    validated: dict[str, list[dict[str, object]]] = {}
    for sale in sales:
        if not _may_recover_persisted_texts(sale):
            continue
        for row in persisted_rows.get(sale.source_url, []):
            payload = validated_persisted_pdf_texts(sale, row)
            if payload is not None:
                validated[sale.source_url] = payload
                break
    return validated


def validated_persisted_pdf_progress(
    sale: AuctionSale,
    extraction_row: dict[str, object],
) -> list[dict[str, object]] | None:
    """Validate a partial modern PDF checkpoint for a cold worker.

    This path is intentionally separate from ``validated_persisted_pdf_texts``:
    it can restore only the modern per-document entries represented by the
    current progress manifest. It never makes a partial manifest current and
    never feeds the strict complete fallback.
    """
    analysis = sale.raw_payload.get("document_analysis") if isinstance(sale.raw_payload, dict) else None
    if not isinstance(analysis, dict):
        return None
    if (
        analysis.get("progress_schema_version") != PDF_PROGRESS_SCHEMA_VERSION
        or analysis.get("input_fingerprint") != document_fingerprint(sale.documents)
        or analysis.get("manifest_complete") is not False
        or not _historical_timestamp_is_valid(analysis.get("checked_at"))
    ):
        return None
    if (
        clean_text(extraction_row.get("source_url")) != sale.source_url
        or extraction_row.get("provider") != PDF_EXTRACTION_PROVIDER
        or extraction_row.get("model") != PDF_EXTRACTION_MODEL
        or extraction_row.get("schema_version") != PDF_EXTRACTION_SCHEMA_VERSION
    ):
        return None
    result = extraction_row.get("result")
    if not isinstance(result, list) or any(not isinstance(item, dict) for item in result):
        return None
    document_urls = {document_url(document) for document in sale.documents if document_url(document)}
    progress = modern_progress_entries(analysis, sale.documents)
    if not progress:
        return None
    result_by_url: dict[str, dict[str, object]] = {}
    for item in result:
        url = document_url(item)
        if not url or url in result_by_url or url not in document_urls:
            return None
        if not is_modern_payload(item, expected_url=url):
            return None
        require_chars = item.get("complete") is not True
        if not _checkpoint_page_coverage_matches(item, require_chars=require_chars):
            return None
        if (
            clean_text(item.get("extraction_method")) == "pymupdf_pages"
            and not _checkpoint_pages_match_payload(item, require_chars=require_chars)
        ):
            return None
        manifest_item = progress.get(url)
        if not isinstance(manifest_item, dict):
            return None
        item_text_hash = _checkpoint_payload_text_hash(item)
        manifest_text_hash = _checkpoint_manifest_text_hash(manifest_item)
        if (
            clean_text(item.get("sha256")) != clean_text(manifest_item.get("sha256"))
            or clean_text(item.get("extraction_status")) != clean_text(manifest_item.get("extraction_status"))
            or item.get("complete") is not manifest_item.get("complete")
            or list(item.get("failed_pages") or []) != list(manifest_item.get("failed_pages") or [])
            or item_text_hash is None
            or manifest_text_hash is None
            or item_text_hash != manifest_text_hash
        ):
            return None
        result_by_url[url] = item
    if not result_by_url:
        return None
    verified_at = (analysis.get("cache_proof") or {}).get("verified_at") if isinstance(analysis.get("cache_proof"), dict) else None
    restored: list[dict[str, object]] = []
    for url in sorted(result_by_url):
        sanitized = dict(result_by_url[url])
        sanitized["file_path"] = None
        sanitized["_persisted_pdf_proof"] = True
        sanitized["_persisted_verified_at"] = verified_at or analysis.get("checked_at")
        restored.append(sanitized)
    return restored


def restore_pdf_page_caches_for_documents(
    restored: list[dict[str, object]],
    downloaded_documents: list[dict[str, object]],
) -> None:
    """Restore validated page records only beside matching local PDF bytes."""

    documents_by_url = {
        document_url(document): document
        for document in downloaded_documents
        if isinstance(document, dict) and document_url(document)
    }
    if not documents_by_url:
        return
    settings = load_settings()
    ocr_settings = (
        bool(settings.get("pdf_ocr_enabled")),
        str(settings.get("pdf_ocr_language") or "fra+eng"),
        PDF_TEXT_CACHE_VERSION,
    )
    for payload in restored:
        url = document_url(payload)
        document = documents_by_url.get(url)
        file_path_value = document.get("file_path") if isinstance(document, dict) else None
        file_path = Path(str(file_path_value)) if file_path_value else None
        pages = payload.get("pages") if isinstance(payload, dict) else None
        if (
            not isinstance(document, dict)
            or file_path is None
            or not file_path.is_file()
            or not _valid_pdf_checkpoint_pages(
                pages,
                page_count=payload.get("page_count") if isinstance(payload, dict) else None,
            )
        ):
            LOGGER.warning("Skipping local PDF page restoration without a verified file for %s", url)
            continue
        reusable_pages = _reusable_pdf_checkpoint_pages(pages)
        if not reusable_pages:
            LOGGER.warning("Skipping local PDF page restoration without reusable pages for %s", url)
            continue
        try:
            file_bytes = file_path.read_bytes()
            file_sha = hashlib.sha256(file_bytes).hexdigest()
        except OSError as exc:
            LOGGER.warning("Could not read local PDF for page restoration %s: %s", url, exc)
            continue
        expected_sha = clean_text(payload.get("sha256"))
        if expected_sha != file_sha or clean_text(document.get("sha256")) != file_sha:
            LOGGER.warning("Skipping PDF page restoration after SHA mismatch for %s", url)
            continue
        cache_key = hashlib.sha256(file_bytes + str(ocr_settings).encode()).hexdigest()
        page_dir = PDF_DOCUMENT_TEXTS_DIR / "pages" / cache_key
        try:
            page_dir.mkdir(parents=True, exist_ok=True)
            for page in reusable_pages:
                page_path = page_dir / f"{page['page']}.json"
                if page_path.exists():
                    continue
                temporary = page_path.with_suffix(".tmp")
                temporary.write_text(json.dumps(page, ensure_ascii=False), encoding="utf-8")
                temporary.replace(page_path)
            local_payload = dict(payload)
            local_payload["file_path"] = str(file_path)
            write_document_text_cache(document, file_path, local_payload, cache_root=PDF_DOCUMENT_TEXTS_DIR)
        except (OSError, TypeError, ValueError) as exc:
            LOGGER.warning("Could not materialize persisted PDF pages for %s: %s", url, exc)


def newest_restorable_pdf_progress(
    sale: AuctionSale,
    rows: list[dict[str, object]],
) -> list[dict[str, object]] | None:
    """Pièces lues à reprendre : celles de la ligne d'extraction la plus récente qui porte un texte complet valide,
    sinon une progression partielle valide ; ``None`` si aucune ligne n'en porte."""
    for row in sorted(rows, key=lambda row: str(row.get("updated_at") or ""), reverse=True):
        restored = validated_persisted_pdf_texts(sale, row) or validated_persisted_pdf_progress(sale, row)
        if restored:
            return restored
    return None


def _read_persisted_pdf_rows(source_url: str) -> list[dict[str, object]]:
    """Lignes d'extraction récentes de la vente ; aucune sans base configurée. Une lecture ratée lève."""
    settings = load_settings()
    supabase_url, api_key = settings.get("supabase_url"), settings.get("supabase_service_role_key")
    if not supabase_url or not api_key:
        return []
    connection = _PUBLICATION_CONNECTION.get()
    if connection is not None:
        return _read_persisted_pdf_rows_postgres(connection, [source_url])
    return read_persisted_pdf_rows_rest(str(supabase_url), str(api_key), [source_url])


def _read_persisted_pdf_rows_of_file(source_url: str, url: str, sha256: str) -> list[dict[str, object]]:
    """Lignes d'extraction récentes de la vente qui portent le fichier ``sha256`` de la pièce ``url``, au-delà des
    seules dernières lignes de la vente. Une lecture ratée lève."""
    settings = load_settings()
    supabase_url, api_key = settings.get("supabase_url"), settings.get("supabase_service_role_key")
    if not supabase_url or not api_key:
        return []
    connection = _PUBLICATION_CONNECTION.get()
    if connection is not None:
        return read_persisted_pdf_rows_of_file_postgres(connection, source_url, url, sha256)
    return read_persisted_pdf_rows_rest(str(supabase_url), str(api_key), [source_url], file=(url, sha256))


def recorded_document_texts(
    sale: AuctionSale,
    readings: dict[str, dict[str, object]],
    *,
    recent: list[dict[str, object]] | None = None,
) -> dict[str, dict[str, object]]:
    """Texte enregistré de chaque pièce de ``readings`` (``robots_refusals.recorded_readings``), par URL.

    Chaque pièce est reprise seule, de la ligne la plus récente qui porte exactement la lecture prouvée (mêmes
    empreintes du fichier et du texte), quel que soit l'état des autres pièces : d'abord dans les dernières lignes de
    la vente (``recent``, si l'appelant les a lues), sinon dans celles qui portent son fichier. Une lecture ratée de la
    base lève : « texte introuvable » et « base injoignable » ne se confondent pas.
    """
    found: dict[str, dict[str, object]] = {}
    recent = _read_persisted_pdf_rows(sale.source_url) if recent is None else recent
    for url, proof in readings.items():
        payload = _recorded_payload(recent, url, proof)
        if payload is None:
            rows = _read_persisted_pdf_rows_of_file(sale.source_url, url, str(proof.get("sha256") or ""))
            payload = _recorded_payload(rows, url, proof)
        if payload is not None:
            found[url] = {**payload, "file_path": None}
    return found


def _recorded_payload(
    rows: list[dict[str, object]], url: str, proof: dict[str, object]
) -> dict[str, object] | None:
    for row in sorted(rows, key=lambda row: str(row.get("updated_at") or ""), reverse=True):
        result = row.get("result")
        for payload in result if isinstance(result, list) else []:
            if document_url(payload) != url or not is_recorded_text(
                payload, proof, text_sha256=clean_text(payload.get("text_sha256")) or payload_text_sha256(payload)
            ):
                continue
            payload = without_removed_nul(payload)
            if is_modern_payload(payload, expected_url=url):
                return payload
    return None


def restore_persisted_pdf_progress_for_sale(
    sale: AuctionSale,
    *,
    downloaded_documents: list[dict[str, object]] | None = None,
) -> list[dict[str, object]]:
    """Restore modern complete or partial PDF text before a cold queue pass."""
    if not clean_text(sale.source_url) or _has_usable_local_pdf_cache(sale):
        return []
    source_url = clean_text(sale.source_url)
    try:
        rows = _read_persisted_pdf_rows(source_url)
    except (RuntimeError, TypeError, ValueError, httpx.HTTPError) as exc:
        LOGGER.warning("Cold PDF progress lookup failed; keeping pending documents: %s", exc)
        return []
    restored = newest_restorable_pdf_progress(sale, rows)
    if not restored:
        return []
    from src.pdf_fact_extraction import write_pdf_text_cache

    try:
        write_pdf_text_cache(sale, restored)
    except (KeyError, OSError, TypeError, ValueError) as exc:
        LOGGER.warning("Could not materialize cold PDF progress for %s: %s", source_url, exc)
        return []
    if downloaded_documents:
        restore_pdf_page_caches_for_documents(restored, downloaded_documents)
    return restored


def upsert_documents_to_supabase(
    sales: list[AuctionSale],
    *,
    persisted_pdf_texts: dict[str, list[dict[str, object]]] | None = None,
    prune_stale: bool = False,
    rows: list[dict[str, object]] | None = None,
) -> int:
    """Write the document rows (``rows``, if the caller built them) inside the caller's publication transaction."""
    if rows is None:
        rows = _document_rows(sales, persisted_pdf_texts)
    if rows:
        _transaction_write("auction_documents", rows, "source_url,document_url")
    if prune_stale:
        _prune_stale_document_rows(_with_document_rows(sales))
    return len(rows)


def _document_rows(
    sales: list[AuctionSale], persisted_pdf_texts: dict[str, list[dict[str, object]]] | None = None
) -> list[dict[str, object]]:
    sales = _with_document_rows(sales)
    if not sales:
        return []
    if persisted_pdf_texts is None:
        recoverable = [sale for sale in sales if _may_recover_persisted_texts(sale)]
        persisted_pdf_texts = _strict_persisted_pdf_texts(recoverable, _persisted_pdf_rows_by_source(recoverable))
    # Per-document persisted evidence for the projection only (never the local text cache).
    persisted_pdf_texts = with_document_evidence(_publication_connection(), sales, persisted_pdf_texts, _load_pdf_texts)
    rows = [
        row
        for sale in sales
        for row in _document_rows_for_sale(
            sale,
            pdf_texts=persisted_pdf_texts.get(sale.source_url),
        )
    ]
    return _unique_rows_by_keys(rows, ("source_url", "document_url"))


def _with_document_rows(sales: list[AuctionSale]) -> list[AuctionSale]:
    return [sale for sale in sales if has_price_or_surface(sale) and not is_expired(sale)]


def _restore_persisted_pdf_text_caches(
    sales: list[AuctionSale],
    persisted_pdf_texts: dict[str, list[dict[str, object]]],
) -> None:
    """Materialize validated historical PDF text after extraction upsert.

    The validated payload is already used for the document rows.  Delaying the
    local write until after ``auction_extractions`` is upserted keeps this
    recovery path from manufacturing a second current extraction row in the
    same publication.  The writer is atomic; a cache failure is an
    optimization failure and leaves the publication on its normal queue path.
    """
    if not persisted_pdf_texts:
        return
    from src.pdf_fact_extraction import write_pdf_text_cache

    for sale in sales:
        source_url = clean_text(sale.source_url)
        payload = persisted_pdf_texts.get(source_url)
        if not payload:
            continue
        try:
            write_pdf_text_cache(sale, payload)
        except (KeyError, OSError, TypeError, ValueError) as exc:
            LOGGER.warning("Could not restore persisted PDF cache for %s: %s", source_url, exc)


def upsert_extractions_to_supabase(sales: list[AuctionSale]) -> int:
    """Write the extraction rows inside the caller's publication transaction."""
    sales = [sale for sale in sales if has_price_or_surface(sale) and not is_expired(sale)]
    if not sales:
        return 0
    rows = [row for sale in sales for row in _extraction_rows_for_sale(sale)]
    if not rows:
        return 0
    _transaction_write("auction_extractions", rows, "source_url,provider,input_hash")
    return len(rows)


def upsert_observations_to_supabase(sales: list[AuctionSale]) -> int:
    sales = [
        sale for sale in sales
        if has_price_or_surface(sale)
        and not is_expired(sale)
        and sale.status != 'quarantined'
        and not quarantine_reason(sale)
    ]
    if not sales:
        return 0
    settings = load_settings()
    if not settings["supabase_url"] or not settings["supabase_service_role_key"]:
        return 0
    db_url = direct_database_url(settings)
    now = datetime.now(UTC).isoformat()

    def _content_freshness(observation: dict[str, object], content: object, source_url: str) -> datetime | None:
        # Ranking may use only timestamps carried by this observation. Parent
        # catalogue mutation times are not evidence that its payload is newer.
        candidates: list[object] = [observation.get("observed_at")]
        if isinstance(content, dict):
            candidates.append(content.get("_checkpoint_checked_at"))
            checks = content.get("source_checks")
            if isinstance(checks, dict):
                check = checks.get(source_url)
                if isinstance(check, dict):
                    candidates.append(check.get("checked_at"))
        parsed = [assumed_utc_timestamp(value) for value in candidates]
        valid = [value for value in parsed if value is not None]
        return max(valid) if valid else None

    def _rank(row: dict[str, object], freshness: datetime | None) -> tuple[datetime, int, str]:
        richness = sum(bool(row.get(field)) for field in (
            "source_name", "external_id", "content_hash", "canonical_source_url", "raw_payload"
        ))
        stable = json.dumps(row, sort_keys=True, default=str, separators=(",", ":"))
        return freshness or datetime.min.replace(tzinfo=UTC), richness, stable

    def _merge(current: dict[str, object], incoming: dict[str, object]) -> dict[str, object]:
        current_rank = current.pop("_dedupe_rank")
        incoming_rank = incoming.pop("_dedupe_rank")
        winner, fallback = (
            (incoming, current) if incoming_rank > current_rank else (current, incoming)
        )
        merged = dict(winner)
        for field in ("source_name", "external_id", "content_hash", "canonical_source_url", "raw_payload"):
            if not merged.get(field) and fallback.get(field):
                merged[field] = fallback[field]
        merged["_dedupe_rank"] = max(current_rank, incoming_rank)
        return merged

    rows_by_source_url: dict[str, dict[str, object]] = {}
    for sale in sales:
        observations = sale.observations or [
            {
                "source_name": sale.source_name,
                "source_url": sale.source_url,
                "external_id": sale.external_id,
                "raw_payload": sale.raw_payload,
            }
        ]
        for observation in observations:
            if not isinstance(observation, dict) or not observation.get("source_url"):
                continue
            source_url = str(observation.get("source_url"))
            content = persistable_payload(observation.get("raw_payload") or observation)
            # Keep the column's ingest/explicit observation meaning; checkpoint
            # evidence ranks duplicates but is not relabeled as observed_at.
            observed_at = assumed_utc_timestamp(observation.get("observed_at"))
            row = {
                "source_name": observation.get("source_name") or sale.source_name,
                "source_url": source_url,
                "external_id": observation.get("external_id"),
                "content_hash": sale.content_hash,
                "canonical_source_url": sale.source_url,
                "raw_payload": content,
                "observed_at": observed_at.isoformat() if observed_at else now,
                "updated_at": now,
            }
            row["_dedupe_rank"] = _rank(row, _content_freshness(observation, content, source_url))
            previous = rows_by_source_url.get(source_url)
            rows_by_source_url[source_url] = _merge(previous, row) if previous is not None else row

    payload = []
    for source_url in sorted(rows_by_source_url):
        row = rows_by_source_url[source_url]
        row.pop("_dedupe_rank", None)
        payload.append(row)
    if not payload:
        return 0
    return _postgres_upsert_observations_with_parent_guard(db_url, payload, on_conflict="source_url")


def fetch_enriched_content_hashes(
    content_hashes: list[str],
    *,
    require_document_analysis: bool = False,
) -> set[str]:
    """Return the subset of content_hashes already present and enriched in DB.

    Used for incremental runs: an unchanged listing (same content_hash) that was
    already scored does not need to be re-downloaded / re-OCR'd / re-sent to the
    LLM. We require score_version IS NOT NULL so partially-failed rows are
    re-processed.
    """
    settings = load_settings()
    url = settings["supabase_url"]
    key = settings["supabase_service_role_key"]
    db_url = settings.get("supabase_db_url")
    unique = [h for h in {h for h in content_hashes if h}]
    if not unique or (not db_url and (not url or not key)):
        return set()

    endpoint = f"{str(url).rstrip('/')}/rest/v1/auction_sales" if url else ""
    found: set[str] = set()
    if db_url:
        try:
            with _postgres_connect(str(db_url)) as db:
                for index in range(0, len(unique), 150):
                    batch = unique[index : index + 150]
                    rows = db.execute(
                        """
                        select content_hash,
                               raw_payload->'document_analysis' as document_analysis
                        from public.auction_sales
                        where content_hash = any(%s::text[])
                          and score_version is not null
                        """,
                        (batch,),
                    ).fetchall()
                    for row in rows:
                        if not isinstance(row, (list, tuple)) or len(row) != 2:
                            raise RuntimeError("Malformed compact enriched-hash PostgreSQL row")
                        value, document_analysis = row
                        compact_payload = {} if document_analysis is None else {"document_analysis": document_analysis}
                        if value and (not require_document_analysis or _has_current_document_analysis(compact_payload)):
                            found.add(str(value))
            return found
        except Exception as exc:
            # PostgreSQL is the preferred low-egress path, but this lookup is
            # advisory. Preserve the existing Data API fallback if a worker
            # has a stale/misconfigured direct connection.
            LOGGER.warning("Compact enriched-hash PostgreSQL lookup failed; falling back to PostgREST: %s", exc)
            if not url or not key:
                return set()

    for index in range(0, len(unique), 150):
        batch = unique[index : index + 150]
        try:
            response = httpx.get(
                endpoint,
                params={
                    # Jamais ``raw_payload`` entier : la base assemble la page en un seul texte JSON.
                    "select": "content_hash,document_analysis:raw_payload->document_analysis",
                    "content_hash": _postgrest_in_filter(batch),
                    "score_version": "not.is.null",
                },
                headers=rest_headers(str(key)),
                timeout=30,
            )
            if response.is_error:
                LOGGER.warning(
                    "Could not fetch enriched hashes (%s): %s", response.status_code, response.text[:200]
                )
                continue
            for row in response.json():
                value = row.get("content_hash")
                if value and (
                    not require_document_analysis or _has_current_document_analysis(row)
                ):
                    found.add(str(value))
        except httpx.HTTPError as exc:
            LOGGER.warning("Enriched-hash lookup failed: %s", exc)
    return found


def _auction_sale_from_row(row: dict[str, Any]) -> AuctionSale | None:
    try:
        return AuctionSale.model_validate(row)
    except Exception as exc:
        LOGGER.warning("Could not hydrate auction sale %s: %s", row.get("id"), type(exc).__name__)
        return None


def plan_duplicate_reconciliation(
    *,
    limit: int | None = None,
    to_review: bool = False,
) -> DuplicateSweepPlan | None:
    """Calcule, sans rien écrire, les fusions que le balayage propose sur les lignes publiées.

    ``limit`` plafonne les lignes lues (toutes les pages sont parcourues jusque-là). ``None`` si Supabase n'est
    pas configuré.
    """
    settings = load_settings()
    url, key = settings["supabase_url"], settings["supabase_service_role_key"]
    max_rows = limit if limit is not None else int(settings.get("dedupe_reconcile_max_rows") or 20000)
    if not url or not key or max_rows <= 0:
        return None
    reviewed_aliases = _fetch_reviewed_alias_registry(str(url), str(key))
    scan = DedupeScan()
    sales = _fetch_dedupe_candidate_sales(
        str(url), str(key), statuses=OPEN_STATUSES, limit=max_rows, reviewed_aliases=reviewed_aliases, scan=scan
    )
    return build_plan(
        sales,
        reviewed_aliases,
        truncated=scan.truncated,
        truncation_reason=scan.truncation_reason,
        to_review=to_review,
    )


def approved_pairs_verdict(approved_pairs: Sequence[Pair]) -> dict[Pair, str]:
    """The refused pairs and why, read in the database as the merge would read them. Writes nothing."""
    from src.dedupe_approval import read_approved_sales, refusals

    with _postgres_connect(direct_database_url(load_settings())) as connection:
        connection.execute("set transaction read only")
        return refusals(connection, approved_pairs, read_approved_sales(connection, approved_pairs, lock=False))


def reconcile_duplicate_sales_in_supabase(*, approved_pairs: Sequence[Pair]) -> int:
    """Merge the stored duplicate rows whose (kept id, removed id) pairs the owner approved, and nothing else.

    The rows are locked, checked and merged as the database has them (``src.dedupe_approval``). The kept rows, the
    deletions, the account data moved by the delete triggers and the child tables are written in one transaction: any
    refusal leaves the database as it was.
    """
    from src.dedupe_approval import joined_sales

    settings = load_settings()
    # Sans le déclencheur de report des données des comptes, une suppression effacerait favoris et notes.
    require_merge_triggers(settings)
    require_under_cap(len(approved_pairs), settings)

    now = datetime.now(UTC).isoformat()
    with _postgres_connect(direct_database_url(settings)) as connection:
        connection.execute("select pg_advisory_xact_lock(hashtextextended('immojudis:outcome_catalogue_bridge:v1',0))")
        sales = joined_sales(connection, approved_pairs)
        token = _PUBLICATION_CONNECTION.set(connection)
        try:
            _transaction_write("auction_sales", [_merged_row(sale, now) for sale in sales], "source_url")
            _delete_approved_rows(connection, approved_pairs)
            _sync_normalized_sale_tables(sales, now)
            _upsert_asset_tables(sales, now)
        finally:
            _PUBLICATION_CONNECTION.reset(token)
    report_deletions(approved_pairs)
    return len(approved_pairs)


def _merged_row(sale: AuctionSale, now: str) -> dict[str, Any]:
    data = sale.to_storage_dict(exclude_none=False)
    row = redact_storage_row({column: data.get(column) for column in UPSERT_COLUMNS})
    return {**row, "updated_at": now, "last_seen_at": data.get("last_seen_at") or now}


def _delete_approved_rows(connection: Any, approved_pairs: Sequence[Pair]) -> None:
    """Delete exactly the approved rows; raising rolls the caller's transaction back."""
    # ``kept``: the row the delete triggers will move the account data to (same choice as
    # app_private.carry_sale_user_data_to_merged_sale).
    rows = connection.execute(
        """
        select removed.id::text, removed.source_url, (
          select merged.id::text from public.auction_sales merged
          where merged.id <> removed.id
            and jsonb_typeof(merged.source_urls) = 'array'
            and merged.source_urls ? removed.source_url
          order by merged.updated_at desc nulls last, merged.id
          limit 1
        ) kept
        from public.auction_sales removed
        where removed.id = any(%s::uuid[])
        order by removed.id
        """,
        (sorted(removed for _kept, removed in approved_pairs),),
    ).fetchall()
    receivers = {sale_id: kept_id for sale_id, _source_url, kept_id in rows}
    if wrong := [number for number, (kept, removed) in enumerate(approved_pairs, 1) if receivers.get(removed) != kept]:
        raise MergeGuardRefused(
            f"Les données des comptes n'iraient pas vers la fiche conservée : paires n° {', '.join(map(str, wrong))}."
        )
    # Last check after every wait above.
    ensure_catalogue_lock_held()
    connection.execute(
        "delete from public.auction_observations where source_url = any(%s)",
        ([source_url for _sale_id, source_url, _kept_id in rows],),
    )
    deleted = connection.execute(
        "delete from public.auction_sales where id = any(%s::uuid[]) returning id::text",
        ([sale_id for sale_id, _source_url, _kept_id in rows],),
    ).fetchall()
    if {sale_id for (sale_id,) in deleted} != {removed for _kept, removed in approved_pairs}:
        raise MergeGuardRefused("Les fiches réellement supprimées ne sont pas celles de la liste approuvée.")


def _fetch_dedupe_candidate_sales(
    supabase_url: str,
    api_key: str,
    *,
    statuses: tuple[str, ...],
    limit: int,
    reviewed_aliases: ReviewedAliasRegistry | None = None,
    scan: DedupeScan | None = None,
) -> list[AuctionSale]:
    reviewed_aliases = reviewed_aliases or _fetch_reviewed_alias_registry(supabase_url, api_key)
    rows = fetch_candidate_rows(
        supabase_url,
        api_key,
        statuses=statuses,
        limit=limit,
        protected_ids=reviewed_aliases.protected_sale_ids(),
        scan=scan,
    )
    return [sale for sale in map(_auction_sale_from_row, rows) if sale is not None]


KNOWN_SALE_DETAIL_PAGE_SIZE = 100
# Applied with ``set local`` inside the snapshot transaction: a transaction-mode pooler
# rejects the connection-level ``statement_timeout`` (startup option), and a session-level
# ``set`` does not follow the transaction from one backend to the next.
KNOWN_SALE_DETAIL_STATEMENT_TIMEOUT = "60s"
# Client-side limit: the server one does not apply when the pooler holds the query or the connection vanished.
KNOWN_SALE_DETAIL_CLIENT_DEADLINE_SECONDS = 90.0
# Start and finish of a run are idempotent updates: a dropped connection is retried instead of turning a
# published run into a failed one (the former REST path gave it a second chance the same way).
RUN_TRACKING_RETRY_DELAYS: tuple[float, ...] = (2.0, 5.0, 10.0)
KNOWN_SALE_DETAIL_RETRY_DELAYS = (5.0, 20.0)


def fetch_sale_for_data_refresh(source_url: str) -> AuctionSale | None:
    settings = load_settings()
    url = settings["supabase_url"]
    key = settings["supabase_service_role_key"]
    if not url or not key or not source_url:
        return None

    response = httpx.get(
        f"{str(url).rstrip('/')}/rest/v1/auction_sales",
        params={
            "select": DATA_REFRESH_SALE_SELECT,
            "source_url": f"eq.{source_url}",
            "limit": "1",
        },
        headers=rest_headers(str(key)),
        timeout=30,
    )
    if response.is_error:
        LOGGER.warning("Supabase data refresh sale lookup failed: %s", response.text[:200])
        return None
    rows = response.json()
    if not rows:
        return None
    row = rows[0]
    if not row.get("source_name") or not row.get("source_url"):
        return None
    # A few legacy rows contain SQL NULL rather than the JSON empty arrays
    # required by AuctionSale. Pydantic defaults do not apply to explicit NULL.
    row["visit_dates"] = row.get("visit_dates") or []
    row["documents"] = row.get("documents") or []
    return AuctionSale(**row)


def _read_known_sales_snapshot(
    db_url: str,
    source_urls: list[str] | None,
    requested_urls: list[str],
    include_enrichment_payload: bool,
) -> tuple[Any, list[Any]]:
    """One attempt at the known-sales snapshot: ``(relevant_aliases, all_rows)``."""
    with _postgres_connect(db_url) as db:
        # Aliases and every keyset page are read on one MVCC snapshot.
        db.execute("set transaction isolation level repeatable read")
        db.execute(f"set local statement_timeout = '{KNOWN_SALE_DETAIL_STATEMENT_TIMEOUT}'")
        with track_stage("known_sales.preflight"):
            compact_presence = db.execute(
                "select to_regclass(%s), to_regprocedure(%s)",
                ("app_private.auction_sale_source_presence", "app_private.auction_sale_source_presence_json(uuid)"),
            ).fetchone()
        postgres_select = _known_sale_postgres_select(
            compact_presence=bool(compact_presence and compact_presence[0] and compact_presence[1]),
            include_enrichment_payload=include_enrichment_payload,
        )
        with track_stage("known_sales.reviewed_aliases"):
            reviewed_aliases = load_reviewed_aliases(db)
        relevant_aliases = (
            reviewed_aliases.aliases_for_urls(requested_urls)
            if source_urls is not None
            else tuple(reviewed_aliases.by_alias_url.values())
        )
        canonical_ids = sorted({alias.canonical_sale_id for alias in relevant_aliases})
        filter_params: list[object] = []
        where = "id is not null"
        if source_urls is not None:
            source_filters = ["source_url = any(%s::text[])", "source_urls ?| %s"]
            filter_params.extend((requested_urls, requested_urls))
            if canonical_ids:
                source_filters.append("id = any(%s::uuid[])")
                filter_params.append(canonical_ids)
            where += " and (" + " or ".join(source_filters) + ")"
        all_rows = []
        last_id: str | None = None
        page_number = 0
        while True:
            page_number += 1
            after = [] if last_id is None else [last_id]
            query = (
                f"select to_jsonb(sale) from (select {postgres_select} "
                f"from public.auction_sales where {where}{' and id > %s::uuid' if after else ''} "
                "order by id limit %s) sale"
            )
            params = (*filter_params, *after, KNOWN_SALE_DETAIL_PAGE_SIZE)
            with track_stage(f"known_sales.page_{page_number}"), _client_deadline(
                db, KNOWN_SALE_DETAIL_CLIENT_DEADLINE_SECONDS, "known sale detail page"
            ):
                rows = db.execute(query, params).fetchall()
            if not rows:
                break
            all_rows.extend(row[0] for row in rows)
            if len(rows) < KNOWN_SALE_DETAIL_PAGE_SIZE:
                break
            page_ids = [str(row[0].get("id")) for row in rows if isinstance(row[0], dict) and row[0].get("id")]
            if not page_ids or page_ids[-1] == last_id:
                raise ReviewedAliasRegistryError("Known sale detail snapshot could not advance its id cursor")
            last_id = page_ids[-1]
    return relevant_aliases, all_rows


def _read_known_sales_snapshot_with_retries(
    db_url: str,
    source_urls: list[str] | None,
    requested_urls: list[str],
    include_enrichment_payload: bool,
    *,
    retry_delays: tuple[float, ...] | None = None,
    sleep: Callable[[float], None] = time.sleep,
) -> tuple[Any, list[Any]]:
    """Read the snapshot again, on a new connection, when the database dropped or stalled the first one."""
    delays = KNOWN_SALE_DETAIL_RETRY_DELAYS if retry_delays is None else retry_delays
    return retry_on_disconnect(
        lambda: _read_known_sales_snapshot(db_url, source_urls, requested_urls, include_enrichment_payload),
        delays,
        sleep,
        what="Known sale detail read",
    )


def fetch_known_sale_details(
    *,
    source_urls: list[str] | None = None,
    include_enrichment_payload: bool = False,
) -> dict[str, dict[str, Any]]:
    """Map known source URLs to fallback fields, hydrating payloads on demand.

    The default collection index keeps scalar source facts and freshness proof
    but omits the wide enrichment JSONB.  Pass ``source_urls`` and
    ``include_enrichment_payload=True`` after source discovery to hydrate only
    rows that will be reconciled in this run.
    """
    settings = load_settings()
    requested_urls = _unique_source_urls(source_urls) if source_urls is not None else []
    if source_urls is not None and not requested_urls:
        return {}
    if not supabase_configured(settings):
        return {}
    relevant_aliases, all_rows = _read_known_sales_snapshot_with_retries(
        direct_database_url(settings), source_urls, requested_urls, include_enrichment_payload
    )

    for row in all_rows:
        if not isinstance(row, dict):
            raise ReviewedAliasRegistryError("Malformed auction_sales detail row")
        row["_signature"] = make_sale_signature(row.get("sale_date"), row.get("starting_price_eur"), row.get("status"))
        # Ces valeurs seront recopiées dans des ventes écrites plus tard : la garde d'écho doit savoir qu'elles
        # viennent de la base.
        base_reads.note(row)

    details: dict[str, dict[str, Any]] = {}
    rows_by_id = {
        str(row["id"]): row
        for row in all_rows
        if row.get("id")
    }
    for row in all_rows:
        for source_url in _known_source_urls(row):
            details.setdefault(source_url, row)
    for alias in relevant_aliases:
        canonical = rows_by_id.get(alias.canonical_sale_id)
        if canonical is None or canonical.get("source_url") != alias.canonical_source_url:
            raise ReviewedAliasRegistryError(
                f"Canonical row missing for reviewed alias {alias.alias_source_url}"
            )
        details[alias.alias_source_url] = canonical
    return details


def mark_past_sales_in_supabase() -> int:
    settings = load_settings()
    url = settings["supabase_url"]
    key = settings["supabase_service_role_key"]
    if not url or not key:
        return 0
    response = httpx.post(
        f"{str(url).rstrip('/')}/rest/v1/rpc/mark_elapsed_auction_sales",
        headers=rest_headers(str(key), prefer="return=representation"),
        json={}, timeout=30,
    )
    response.raise_for_status()
    return int(response.json() or 0)


def delete_expired_sales_in_supabase(now: datetime | None = None) -> int:
    """Use the same atomic 24-hour policy as the independent scheduled job."""
    settings = load_settings()
    url, key = settings["supabase_url"], settings["supabase_service_role_key"]
    if not url or not key:
        return 0
    current = now or datetime.now(UTC)
    if current.tzinfo is None:
        current = current.replace(tzinfo=UTC)
    deleted = 0
    for _ in range(40):
        response = httpx.post(
            f"{str(url).rstrip('/')}/rest/v1/rpc/purge_expired_auction_sales",
            headers=rest_headers(str(key), prefer="return=representation"),
            json={"p_now": current.isoformat(), "p_limit": 25}, timeout=120,
        )
        response.raise_for_status()
        result = response.json()
        deleted += int(result["deleted"])
        if result.get("busy") or not result.get("remaining") or not result["deleted"]:
            break
    return deleted


def _parented_observation_payload(connection: Any, payload: list[dict[str, object]]) -> list[dict[str, object]]:
    """Return observations whose canonical URL has a locked catalogue parent.

    An identity merge may quarantine an incoming sale without persisting its
    URL.  Observations are written after the sale call by the collector, so
    this check is deliberately repeated here.  ``FOR KEY SHARE`` keeps a
    concurrent parent deletion from slipping between the check and the child
    upsert; aliases already recorded in ``source_urls`` are rewritten to the
    locked canonical URL.
    """
    canonical_urls = sorted({
        str(row.get('canonical_source_url'))
        for row in payload
        if row.get('canonical_source_url')
    })
    if not canonical_urls:
        return []
    def as_text(value: object) -> str:
        if isinstance(value, bytes):
            return value.decode('utf-8', errors='replace')
        return str(value)

    parents = connection.execute(
        """
        select source_url, source_urls
        from public.auction_sales
        where source_url = any(%s) or source_urls ?| %s
        for key share
        """,
        (canonical_urls, canonical_urls),
    ).fetchall()
    parent_by_candidate: dict[str, set[str]] = {}
    for parent_url, aliases in parents:
        parent = as_text(parent_url)
        parent_by_candidate.setdefault(parent, set()).add(parent)
        if isinstance(aliases, list):
            for alias in aliases:
                if alias:
                    parent_by_candidate.setdefault(as_text(alias), set()).add(parent)

    eligible: list[dict[str, object]] = []
    for row in payload:
        candidate = str(row.get('canonical_source_url') or '')
        matches = parent_by_candidate.get(candidate, set())
        if len(matches) != 1:
            LOGGER.warning(
                "Skipping observation without one locked canonical parent: %s",
                candidate,
            )
            continue
        canonical = next(iter(matches))
        eligible.append({**row, 'canonical_source_url': canonical})
    return eligible


def _postgres_upsert_observations_with_parent_guard(
    db_url: str,
    payload: list[dict[str, object]],
    on_conflict: str,
) -> int:
    def write_batch(connection: Any, batch: list[dict[str, object]]) -> int:
        eligible = _parented_observation_payload(connection, batch)
        if not eligible:
            return 0
        _transaction_write("auction_observations", eligible, on_conflict)
        return len(eligible)

    if not payload:
        return 0

    connection = _PUBLICATION_CONNECTION.get()
    if connection is not None:
        return sum(
            write_batch(connection, batch)
            for batch in _observation_payload_batches(payload)
        )

    persisted = 0
    # Each batch uses its own transaction. A later timeout therefore leaves
    # earlier observation checkpoints durable and safe to replay idempotently.
    for batch in _observation_payload_batches(payload):
        with _postgres_connect(db_url) as connection:
            token = _PUBLICATION_CONNECTION.set(connection)
            try:
                persisted += write_batch(connection, batch)
            finally:
                _PUBLICATION_CONNECTION.reset(token)
    return persisted


def _observation_payload_batches(
    payload: list[dict[str, object]],
    batch_size: int = POSTGRES_OBSERVATION_BATCH_SIZE,
) -> list[list[dict[str, object]]]:
    """Split observation writes without separating one canonical sale's aliases.

    The caller fills ``canonical_source_url`` from the sale identity. Keeping
    that canonical group together avoids locking and resolving the same parent
    repeatedly while preserving the source URL uniqueness used by the
    idempotent ``ON CONFLICT`` write. A group larger than the bound is split
    because the bound must remain hard. A malformed direct caller without a
    canonical value is grouped by its source URL only; the parent guard still
    rejects that row because it cannot prove a canonical parent.
    """
    if batch_size <= 0:
        raise ValueError("Observation batch size must be positive")
    groups: dict[str, list[dict[str, object]]] = {}
    for row in payload:
        canonical = str(row.get("canonical_source_url") or row.get("source_url") or "")
        groups.setdefault(canonical, []).append(row)

    batches: list[list[dict[str, object]]] = []
    current: list[dict[str, object]] = []
    for group in groups.values():
        if len(group) > batch_size:
            if current:
                batches.append(current)
                current = []
            for offset in range(0, len(group), batch_size):
                batches.append(group[offset : offset + batch_size])
            continue
        if current and len(current) + len(group) > batch_size:
            batches.append(current)
            current = []
        current.extend(group)
    if current:
        batches.append(current)
    return batches


def _statement_timeout_options(db_url: str, statement_timeout_ms: int | None) -> str | None:
    """Server option applying the default statement timeout to the whole session.

    A URL that already carries its own ``options`` keeps full control.
    """
    if statement_timeout_ms is None or "options=" in db_url.lower():
        return None
    return f"-c statement_timeout={max(0, int(statement_timeout_ms))}"


def _postgres_connect(
    db_url: str,
    *,
    connect_timeout: int = POSTGRES_CONNECT_TIMEOUT,
    retry_delays: tuple[float, ...] | None = None,
    statement_timeout_ms: int | None = POSTGRES_STATEMENT_TIMEOUT_MS,
) -> Any:
    if psycopg is None:
        raise RuntimeError("psycopg is required for direct Postgres writes")
    delays = POSTGRES_CONNECT_RETRY_DELAYS if retry_delays is None else retry_delays
    options = _statement_timeout_options(db_url, statement_timeout_ms)
    ssl_options = postgres_ssl_options(db_url)
    from src.storage.answer_deadline import connection_opener  # needs psycopg, checked above

    open_connection = connection_opener(psycopg.connect, statement_timeout_ms)
    for attempt, delay in enumerate((0.0, *delays), start=1):
        if delay:
            time.sleep(delay)
        try:
            connect_kwargs: dict[str, Any] = {
                "connect_timeout": connect_timeout,
                "prepare_threshold": None,
                **POSTGRES_KEEPALIVE_OPTIONS,
                **ssl_options,
            }
            if options:
                connect_kwargs["options"] = options
            return open_connection(db_url, **connect_kwargs)
        except Exception as exc:
            message = str(exc).lower()
            if options and "unsupported startup parameter" in message:
                # Transaction poolers reject startup options. Fall back to a
                # session-level SET once connected (statements that need a
                # guaranteed limit still use SET LOCAL).
                LOGGER.warning("PostgreSQL pooler rejected startup options; using SET statement_timeout")
                connection = open_connection(
                    db_url,
                    connect_timeout=connect_timeout,
                    prepare_threshold=None,
                    **POSTGRES_KEEPALIVE_OPTIONS,
                    **ssl_options,
                )
                try:
                    connection.execute(f"set statement_timeout = {max(0, int(statement_timeout_ms or 0))}")
                    connection.commit()
                except Exception:
                    connection.close()
                    raise
                return connection
            transient = any(
                marker in message
                for marker in (
                    "checkouttime",
                    "connection pool",
                    "connection timeout",
                    "connection reset",
                    "connection refused",
                    "closed unexpectedly",
                )
            )
            if not transient or attempt > len(delays):
                raise
            LOGGER.warning(
                "Transient PostgreSQL connection failure; retrying attempt=%s/%s: %s",
                attempt,
                len(delays) + 1,
                exc,
            )
    raise AssertionError("unreachable")


def connect(db_url: str, **options: Any) -> Any:
    """Public entry point for opening a direct PostgreSQL connection.

    Every module outside ``src.storage`` goes through here instead of importing
    the private ``_postgres_connect``. The keyword ``options`` are forwarded
    untouched (``connect_timeout``, ``retry_delays``, ``statement_timeout_ms``),
    so the timeouts, startup options, SSL handling and retry behaviour are
    exactly those of ``_postgres_connect``.

    The call is resolved through the module attribute ``_postgres_connect`` at
    call time, so tests that patch ``supabase_client._postgres_connect`` keep
    intercepting every caller, including those that imported ``connect`` by name.
    """
    return _postgres_connect(db_url, **options)


_SHARED_CONNECTIONS: dict[tuple[int, str], tuple[Any, float]] = {}
_SHARED_CONNECTION_LOCK = threading.RLock()


@contextmanager
def shared_postgres_connection(db_url: str):
    """Yield one autocommit connection per process, instead of one per call.

    Meant for the short single-statement calls made once per LLM prediction or
    per source-detail request. Callers are serialised by a lock, a connection
    that sat idle is pinged before use, and a connection that failed is
    discarded so the next call reconnects.
    """
    key = (os.getpid(), db_url)
    with _SHARED_CONNECTION_LOCK:
        entry = _SHARED_CONNECTIONS.get(key)
        connection = entry[0] if entry else None
        if connection is not None:
            usable = not getattr(connection, "closed", False)
            if usable and time.monotonic() - entry[1] > POSTGRES_SHARED_CONNECTION_PING_AFTER_SECONDS:
                try:
                    connection.execute("select 1")
                except Exception:  # whatever the failure, the idle session is not trusted any more: reconnect
                    usable = False
            if not usable:
                _discard_shared_connection(key)
                connection = None
        if connection is None:
            connection = _postgres_connect(db_url)
            connection.autocommit = True
            _SHARED_CONNECTIONS[key] = (connection, time.monotonic())
        try:
            yield connection
        except BaseException as exc:
            # An SQL error in autocommit mode leaves the session usable; a
            # transport failure, cancellation or interrupt does not.
            broken_types = (psycopg.OperationalError, psycopg.InterfaceError) if psycopg else ()
            if not isinstance(exc, Exception) or isinstance(exc, broken_types) or getattr(connection, "closed", False):
                _discard_shared_connection(key)
            raise
        else:
            _SHARED_CONNECTIONS[key] = (connection, time.monotonic())


def _discard_shared_connection(key: tuple[int, str]) -> None:
    entry = _SHARED_CONNECTIONS.pop(key, None)
    if entry is not None:
        try:
            entry[0].close()
        except Exception:  # a broken session may fail to close; it is dropped from the pool either way
            pass


def _postgres_value(column: str, value: object) -> object:
    value = _sanitize_postgrest_payload(value)
    if value is None:
        return None
    if column in POSTGRES_JSON_COLUMNS:
        return Jsonb(value) if Jsonb is not None else value
    return value


def _sync_normalized_sale_tables(
    sales: list[AuctionSale],
    now: str,
    *,
    refresh_last_seen: bool = True,
) -> None:
    properties = [
        _timestamped(row, now)
        for row in _property_rows_for_sales(sales, now, refresh_last_seen=refresh_last_seen)
    ]
    judicial_sales = [
        _timestamped(row, now)
        for row in _judicial_sale_rows_for_sales(sales, now, refresh_last_seen=refresh_last_seen)
    ]
    if properties:
        _transaction_write("properties", properties, "source_url")
    if judicial_sales:
        _transaction_write("judicial_sales", judicial_sales, "source_url")


def _upsert_asset_tables(sales: list[AuctionSale], now: str) -> None:
    features = [_timestamped(build_auction_features_row(sale), now) for sale in sales]
    surfaces = [_timestamped(build_auction_surfaces_row(sale), now) for sale in sales]
    if features:
        _transaction_write("auction_features", features, "source_url")
    if surfaces:
        _transaction_write("auction_surfaces", surfaces, "source_url")
    source_urls = [sale.source_url for sale in sales]
    # Read the recorded texts once, before any child row is deleted: the risk
    # and signal rows, the document rows and the post-extraction cache writer
    # all come from this read, so a cold worker writes what a warm one writes.
    persisted_rows = _persisted_pdf_rows_by_source(sales)
    # The document rows and the post-extraction cache writer must consume this
    # exact map so a cold worker cannot materialize a partial sibling.
    persisted_pdf_texts = _strict_persisted_pdf_texts(sales, persisted_rows)
    # Built before the risk rows, which compare the file hashes written here with the stored ones.
    document_rows = _document_rows(sales, persisted_pdf_texts)
    row_sources = _document_row_sources(sales, persisted_rows, document_rows)
    if source_urls:
        _transaction_delete_by_source_urls("auction_surface_derivations", source_urls)
        _transaction_delete_by_source_urls("auction_surface_measurements", source_urls)
        _transaction_delete_by_source_urls("auction_urban_planning_signals", source_urls)
    _write_risk_tables(sales, row_sources, now)
    urban_planning_signals = [
        _timestamped(row, now)
        for sale in sales
        for row in build_urban_planning_signal_rows(
            sale,
            pdf_texts=row_sources[sale.source_url].texts,
            kept_rows=row_sources[sale.source_url].kept_signals,
        )
    ]
    if urban_planning_signals:
        _transaction_write("auction_urban_planning_signals", urban_planning_signals)
    surface_measurements = [
        _timestamped(row, now)
        for sale in sales
        for row in _surface_measurement_rows_for_sale(sale)
    ]
    if surface_measurements:
        _transaction_write("auction_surface_measurements", surface_measurements)
    surface_derivations = [
        _timestamped(row, now)
        for sale in sales
        for row in _surface_derivation_rows_for_sale(sale)
    ]
    if surface_derivations:
        _transaction_write("auction_surface_derivations", surface_derivations)
    upsert_documents_to_supabase(sales, rows=document_rows, prune_stale=True)
    upsert_extractions_to_supabase(sales)
    _restore_persisted_pdf_text_caches(sales, persisted_pdf_texts)


def _write_risk_tables(sales: list[AuctionSale], row_sources: dict[str, DocumentRowSources], now: str) -> None:
    """Remplace les risques de chaque vente, leurs relevés et les facteurs de la note, qui s'écrivent ensemble."""
    source_urls = [sale.source_url for sale in sales]
    for table in ("auction_risks", "auction_risk_occurrences", "auction_score_factors"):
        _transaction_delete_by_source_urls(table, source_urls)
    occurrences_by_source = {
        sale.source_url: risk_occurrences(
            sale, lambda sale=sale: _risk_occurrence_rows_for_sale(sale, row_sources[sale.source_url])
        )
        for sale in sales
    }
    rows = {
        "auction_risks": [
            row for url, found in occurrences_by_source.items() for row in build_auction_risk_rows_from_occurrences(url, found)
        ],
        # Un relevé est un extrait : un risque jugé n'en a pas.
        "auction_risk_occurrences": [row for found in occurrences_by_source.values() for row in found if row["excerpt"]],
        "auction_score_factors": [
            row for sale in sales for row in build_auction_score_factor_rows(sale, occurrences_by_source[sale.source_url])
        ],
    }
    for table, table_rows in rows.items():
        if table_rows:
            _transaction_write(table, [_timestamped(row, now) for row in table_rows])


def write_risks_and_score(connection: Any, sale: AuctionSale) -> None:
    """Écrit, dans la transaction de l'appelant, les risques et la note d'une vente déjà en base, et rien d'autre.

    Ni date de collecte, ni pièce, ni texte, ni tâche d'enrichissement : une publication entière rouvrirait la lecture des
    pièces. ``updated_at`` avance : les Pépites se recalculent, et une écriture préparée avant celle-ci est écartée.
    """
    now = datetime.now(UTC)
    row = redact_storage_row(sale.to_storage_dict(exclude_none=False))
    payload = {key: row["raw_payload"][key] for key in SCORE_PAYLOAD_KEYS if key in row["raw_payload"]}
    score = {column: row[column] for column in SCORE_COLUMNS}
    token = _PUBLICATION_CONNECTION.set(connection)
    try:
        # Une clé que le calcul a retirée part aussi : ``||`` seul la garderait.
        connection.execute(
            sql.SQL(
                "update public.auction_sales stored set {}, updated_at = %s,"
                " raw_payload = (coalesce(stored.raw_payload, '{{}}'::jsonb) - %s::text[]) || %s"
                " from jsonb_populate_record(null::public.auction_sales, %s) written where stored.source_url = %s"
            ).format(_copied_columns(SCORE_COLUMNS, "written")),
            (
                now, list(SCORE_PAYLOAD_KEYS), Jsonb(_sanitize_postgrest_payload(payload)),
                Jsonb(_sanitize_postgrest_payload(score)), sale.source_url,
            ),
        )  # fmt: skip
        for table, columns in (("judicial_sales", SCORE_COLUMNS), ("auction_features", SUMMARY_COLUMNS)):
            connection.execute(
                sql.SQL(
                    "update {} stored set {}, updated_at = sale.updated_at from public.auction_sales sale"
                    " where sale.source_url = %s and stored.source_url = sale.source_url"
                ).format(sql.Identifier("public", table), _copied_columns(columns, "sale")),
                (sale.source_url,),
            )
        _write_risk_tables([sale], {}, now.isoformat())
    finally:
        _PUBLICATION_CONNECTION.reset(token)


def _copied_columns(columns: tuple[str, ...], origin: str) -> Any:
    return sql.SQL(", ").join(
        sql.SQL("{0} = {1}.{0}").format(sql.Identifier(column), sql.Identifier(origin)) for column in columns
    )


def _postgrest_upsert(
    supabase_url: str,
    api_key: str,
    table: str,
    payload: list[dict[str, object]],
    on_conflict: str,
) -> None:
    endpoint = f"{supabase_url.rstrip('/')}/rest/v1/{table}"
    for batch in _postgrest_batches(payload, _postgrest_batch_size(table)):
        response = postgrest_request_with_retries(
            "POST",
            endpoint,
            table,
            params={"on_conflict": on_conflict},
            headers=rest_headers(api_key, prefer="resolution=merge-duplicates,return=minimal"),
            json=_sanitize_postgrest_payload(batch),
            timeout=POSTGREST_TIMEOUT,
        )
        if response.is_error:
            raise httpx.HTTPStatusError(
                f"{response.status_code} response from Supabase {table}: {response.text}",
                request=response.request,
                response=response,
            )


def _transaction_delete_by_source_urls(table: str, source_urls: list[str]) -> int:
    _publication_connection().execute(
        sql.SQL("delete from {} where source_url = any(%s)").format(sql.Identifier("public", table)), (source_urls,)
    )
    return len(set(source_urls))


def _prune_stale_document_rows(sales: list[AuctionSale]) -> None:
    """Remove old attachment rows after a complete source revision.

    ``auction_documents`` is a child projection.  Upserting the current
    attachments alone leaves removed URLs visible forever because the view
    joins every child row by ``source_url``.  Delete only rows owned by a
    source revision explicitly marked ``complete``; restricted/partial,
    failed, malformed, and unmarked manifests remain upsert-only.
    The source-url predicate also prevents a stale revision from deleting a
    row belonging to another sale.
    """
    expected_by_source: dict[str, set[str]] = {}
    invalid_sources: set[str] = set()
    for sale in sales:
        source_url = clean_text(sale.source_url)
        if not source_url:
            continue
        documents = sale.documents
        if not isinstance(documents, list) or any(
            not isinstance(document, dict) or not clean_text(document.get("url"))
            for document in documents
        ):
            invalid_sources.add(source_url)
            continue
        raw_payload = sale.raw_payload if isinstance(sale.raw_payload, dict) else {}
        detail_status = (clean_text(raw_payload.get("source_detail_status")) or "").casefold()
        if detail_status != "complete":
            invalid_sources.add(source_url)
            continue
        expected_by_source.setdefault(source_url, set()).update(
            clean_text(document.get("url"))
            for document in documents
            if isinstance(document, dict) and clean_text(document.get("url"))
        )
    for source_url in invalid_sources:
        expected_by_source.pop(source_url, None)
    if not expected_by_source:
        return

    connection = _publication_connection()
    for source_url, current_urls in expected_by_source.items():
        if current_urls:
            connection.execute(
                "delete from public.auction_documents "
                "where source_url = %s and not (document_url = any(%s))",
                (source_url, list(current_urls)),
            )
        else:
            connection.execute(
                "delete from public.auction_documents where source_url = %s",
                (source_url,),
            )


def _risk_occurrence_rows_for_sale(sale: AuctionSale, sources: DocumentRowSources) -> list[dict[str, object]]:
    rows: list[dict[str, object]] = []
    seen: set[tuple[object, ...]] = set()
    for item in sources.texts:
        if not isinstance(item, dict):
            continue
        document_url = str(item.get("url") or "")
        document_type = str(item.get("document_type") or "") or classify_document_type(str(item.get("label") or ""), document_url)
        pages = item.get("pages")
        has_page_text = isinstance(pages, list) and any(
            isinstance(page, dict) and page.get("text") for page in pages
        )
        page_items = pages if has_page_text else [{"page": None, "text": item.get("text")}]
        for page in page_items:
            if not isinstance(page, dict):
                continue
            page_number = page.get("page") if isinstance(page.get("page"), int) else None
            for occurrence in extract_risk_occurrences_from_text(
                str(page.get("text") or ""),
                sale.source_url,
                source_kind="pdf",
                document_url=document_url or None,
                document_label=str(item.get("label") or "") or None,
                document_type=document_type,
                page_number=page_number,
            ):
                key = (
                    occurrence.get("risk_label"),
                    occurrence.get("document_url"),
                    occurrence.get("page_number"),
                    str(occurrence.get("excerpt") or "")[:120],
                )
                if key in seen:
                    continue
                seen.add(key)
                rows.append(_public_occurrence_row(occurrence))

    rows.extend(_public_occurrence_row(row) for row in sources.kept_occurrences)
    if rows:
        return rows[:100]

    fallback_text = " ".join(filter(None, [sale.title, sale.description, sale.raw_text]))
    return [
        _public_occurrence_row(occurrence)
        for occurrence in extract_risk_occurrences_from_text(
            fallback_text,
            sale.source_url,
            source_kind="sale_text",
        )
    ][:50]


def _document_rows_for_sale(
    sale: AuctionSale,
    *,
    pdf_texts: list[dict[str, object]] | None = None,
) -> list[dict[str, object]]:
    documents = sale.documents
    if not isinstance(documents, list) or any(not isinstance(document, dict) for document in documents):
        return []
    pdf_texts = _load_pdf_texts(sale) if pdf_texts is None else pdf_texts
    text_by_url = {item.get("url"): item for item in pdf_texts if isinstance(item, dict)}
    analysis = sale.raw_payload.get("document_analysis") if isinstance(sale.raw_payload, dict) else None
    invalid_analysis = analysis is not None and not isinstance(analysis, dict)
    current_analysis_profiles: dict[str, dict[str, object]] = {}
    fresh_analysis = (
        isinstance(analysis, dict)
        and analysis.get("input_fingerprint") == document_fingerprint(documents)
        and timestamp_is_fresh(analysis.get("checked_at"), hours=analysis_check_hours(analysis))
    )
    if (
        fresh_analysis
        and (
            "profiles" not in analysis
            or (
                isinstance(analysis.get("profiles"), list)
                and all(isinstance(profile, dict) for profile in analysis["profiles"])
            )
        )
    ):
        current_analysis_profiles = {
            str(profile.get("url")): profile
            for profile in analysis.get("profiles") or []
            if isinstance(profile, dict) and profile.get("url")
        }
        if "profiles" in analysis:
            profile_urls = set(current_analysis_profiles)
            excluded_urls: set[str] = set()
            for key in ("skipped_document_urls", "blocked_document_urls", "terminal_document_urls"):
                values = analysis.get(key)
                if values is not None and not isinstance(values, (list, tuple, set)):
                    invalid_analysis = True
                    continue
                excluded_urls.update(clean_text(url) for url in values or [] if clean_text(url))
            expected_profile_urls = {
                clean_text(document.get("url"))
                for document in documents
            } - excluded_urls
            if not expected_profile_urls.issubset(profile_urls):
                invalid_analysis = True
    tolerated_partial_urls = tolerated_partial_url_set(analysis) if fresh_analysis else set()
    rows = []
    if isinstance(analysis, dict) and "profiles" in analysis and not (
        isinstance(analysis.get("profiles"), list)
        and all(isinstance(profile, dict) for profile in analysis["profiles"])
    ):
        invalid_analysis = True
    for document in documents:
        url = document.get("url")
        if not url:
            continue
        extracted = text_by_url.get(url, {})
        pages = extracted.get("pages") if isinstance(extracted, dict) else None
        page_count = len(pages) if isinstance(pages, list) else extracted.get("page_count")
        extracted_text = clean_text(extracted.get("text")) if isinstance(extracted, dict) else None
        try:
            text_chars = int(extracted.get("text_chars") or len(extracted_text or "")) if extracted else 0
        except (OverflowError, TypeError, ValueError):
            text_chars = 0
        extraction_confidence = extracted.get("confidence") if isinstance(extracted, dict) else None
        row_file_path = extracted.get("file_path") if isinstance(extracted, dict) else None
        row_sha256 = extracted.get("sha256") if isinstance(extracted, dict) else None
        persisted_pdf_proof = isinstance(extracted, dict) and extracted.get("_persisted_pdf_proof") is True
        persisted_verified_at = (
            extracted.get("_persisted_verified_at")
            if isinstance(extracted, dict) and persisted_pdf_proof
            else None
        )
        raw_payload = dict(document)
        if persisted_pdf_proof:
            # A reconstructed worker cannot reopen a local path from the
            # original extraction host.  Keep the document URL and hashes,
            # but do not persist that stale path in the child payload either.
            raw_payload.pop("file_path", None)
        if isinstance(extracted, dict):
            raw_payload["extraction"] = {
                "cache_version": extracted.get("cache_version"),
                "extraction_method": extracted.get("extraction_method"),
                "page_count": page_count,
                "ocr_pages": extracted.get("ocr_pages"),
                "empty_pages": extracted.get("empty_pages"),
                "page_text_chars": extracted.get("page_text_chars"),
                "confidence": extraction_confidence,
                "sha256": extracted.get("sha256"),
                "text_sha256": (
                    hashlib.sha256(extracted_text.encode("utf-8")).hexdigest()
                    if extracted_text
                    else None
                ),
                "text_chars": text_chars,
                "text_present": bool(extracted_text) or bool(extracted.get("_persisted_document_proof") and text_chars),
                "complete": extracted.get("complete") is True,
                "failed_pages": extracted.get("failed_pages") or [],
                "extraction_status": extracted.get("extraction_status"),
            }
            if persisted_pdf_proof:
                raw_payload["extraction"].update(
                    {
                        "provenance": "persisted_pdf_text",
                        "proof_version": 1,
                        "verified_at": persisted_verified_at,
                    }
                )
        extraction_status = "pending" if invalid_analysis else _document_extraction_status(extracted)
        manifest_profile = current_analysis_profiles.get(str(url))
        discard_cached_evidence = invalid_analysis or (
            fresh_analysis and not isinstance(manifest_profile, dict)
        )
        if isinstance(manifest_profile, dict):
            manifest_status = str(manifest_profile.get("extraction_status") or "").strip().lower()
            if manifest_profile.get("complete") is False or manifest_profile.get("failed_pages"):
                manifest_status = "incomplete"
            if manifest_status in {"incomplete", "failed"}:
                # A current manifest can carry a failed-page result from the latest extraction while an
                # older local cache still has text: never advertise a complete document. A few pages
                # unreadable after a retry make it "partial" (settled, see pdf_partial_tolerance).
                extraction_status = manifest_status
                if manifest_status == "incomplete" and clean_text(url) in tolerated_partial_urls:
                    extraction_status = "partial"
                if isinstance(raw_payload.get("extraction"), dict):
                    raw_payload["extraction"]["manifest_status"] = manifest_status
                    raw_payload["extraction"]["complete"] = False
                    raw_payload["extraction"]["failed_pages"] = (
                        manifest_profile.get("failed_pages")
                        or raw_payload["extraction"].get("failed_pages")
                        or []
                    )
            elif manifest_status == "empty":
                # A fresh empty result is authoritative for this document.
                # Do not let a previous cache entry with text turn it back
                # into an extracted row, and keep the materialized metadata
                # aligned with the current profile.
                extraction_status = "empty"
                manifest_sha = clean_text(manifest_profile.get("sha256"))
                if isinstance(raw_payload.get("extraction"), dict):
                    raw_payload["extraction"].update(
                        {
                            "manifest_status": "empty",
                            "extraction_status": "empty",
                            "sha256": manifest_sha or None,
                            "complete": manifest_profile.get("complete") is True,
                            "failed_pages": manifest_profile.get("failed_pages") or [],
                            "text_chars": 0,
                            "text_present": False,
                            "text_sha256": None,
                        }
                    )
                extracted_text = None
                text_chars = 0
                row_file_path = None
                row_sha256 = manifest_sha or None
            elif manifest_status == "extracted":
                manifest_sha = str(manifest_profile.get("sha256") or "")
                extracted_sha = str(extracted.get("sha256") or "")
                if (
                    not manifest_sha
                    or not extracted_sha
                    or manifest_sha != extracted_sha
                    or manifest_profile.get("complete") is not True
                ):
                    extraction_status = "pending"
                    discard_cached_evidence = True
                    if isinstance(raw_payload.get("extraction"), dict):
                        raw_payload["extraction"].update(
                            {
                                "manifest_status": "pending",
                                "extraction_status": "pending",
                                "complete": False,
                            }
                        )
            else:
                # Missing/unknown current status is not proof that an older
                # local cache is still current. Keep the row visible while
                # making the uncertainty explicit.
                extraction_status = "pending"
                discard_cached_evidence = True
                if isinstance(raw_payload.get("extraction"), dict):
                    raw_payload["extraction"].update(
                        {
                            "manifest_status": manifest_status or None,
                            "extraction_status": "pending",
                            "complete": False,
                        }
                    )
        if discard_cached_evidence:
            # A current profile that cannot prove this cache also cannot lend
            # its old text counters, hashes or file identity to the row.
            extraction_status = "pending"
            extracted_text = None
            text_chars = 0
            row_file_path = None
            row_sha256 = None
            if isinstance(raw_payload.get("extraction"), dict):
                raw_payload["extraction"].update(
                    {
                        "extraction_status": "pending",
                        "complete": False,
                        "sha256": None,
                        "text_sha256": None,
                        "text_chars": 0,
                        "text_present": False,
                        "cache_version": None,
                        "extraction_method": None,
                        "page_count": None,
                        "ocr_pages": None,
                        "empty_pages": None,
                        "page_text_chars": None,
                        "confidence": None,
                        "failed_pages": [],
                    }
                )
        rows.append(
            {
                "source_url": sale.source_url,
                "document_url": url,
                "label": document.get("label"),
                "document_type": document_type_with_content(document.get("label") or extracted.get("label"), url, extracted),
                "file_path": None if persisted_pdf_proof else row_file_path,
                "sha256": row_sha256,
                "download_status": (
                    "verified"
                    if persisted_pdf_proof
                    else ("downloaded" if row_file_path or row_sha256 else "unknown")
                ),
                "text_chars": text_chars,
                "extraction_status": extraction_status,
                "docling_status": None if discard_cached_evidence else extracted.get("extraction_method"),
                "raw_payload": raw_payload,
                "updated_at": datetime.now(UTC).isoformat(),
            }
        )
    return rows


def _extraction_rows_for_sale(sale: AuctionSale) -> list[dict[str, object]]:
    rows = []
    sale_id = sale_storage_id(sale)
    pdf_path = PDF_TEXTS_DIR / f"{sale_id}.json"
    payload = _read_json_file(pdf_path) if pdf_path.exists() else None
    local_urls = {document_url(item) for item in payload if item.get("text")} if _is_payload_list(payload) else set()
    # Un fichier local sans un texte que le manifeste prouve est périmé (écrit par une passe plus ancienne de ce
    # runner) : l'écrire remplacerait, à empreinte égale, la bonne ligne.
    is_outdated = bool(proven_text_urls(sale.raw_payload.get("document_analysis")) - local_urls)
    if pdf_path.exists() and not is_outdated:
        input_hash = sale.content_hash or sale.source_url
        rows.append(
            {
                "source_url": sale.source_url,
                "provider": PDF_EXTRACTION_PROVIDER,
                "model": PDF_EXTRACTION_MODEL,
                "input_hash": input_hash,
                "schema_version": PDF_EXTRACTION_SCHEMA_VERSION,
                "result": payload,
                "confidence": _pdf_extraction_confidence(payload),
                "updated_at": datetime.now(UTC).isoformat(),
            }
        )
    llm_payload = sale.raw_payload.get("llm_extraction")
    if isinstance(llm_payload, dict):
        cache = _read_json_file(LLM_EXTRACTIONS_DIR / f"{sale_id}.json") or {}
        input_hash = str(cache.get("_cache", {}).get("key") or sale.content_hash or sale.source_url)
        # Qui a vraiment lu (fournisseur et modèle, src.enrichment.extract_structured) ; absent avant le 22/11/2026.
        reader = cache.get("_cache", {}).get("reader")
        reader = reader if isinstance(reader, dict) and reader.get("model") else None
        rows.append(
            {
                "source_url": sale.source_url,
                # Clé de la ligne des faits (unicité source_url, provider, input_hash) : gardée telle quelle, quel que
                # soit le lecteur, pour ne pas dédoubler la ligne d'une vente. Le lecteur réel est dans model et result.
                "provider": "replicate",
                "model": str(
                    (reader or {}).get("model") or cache.get("_cache", {}).get("model") or "zsxkib/qwen2-7b-instruct"
                ),
                "input_hash": input_hash,
                "schema_version": "llm_extraction_v2_structured_assets",
                "result": {**llm_payload, "_reader": reader} if reader else llm_payload,
                "confidence": llm_payload.get("confidence") or {},
                "updated_at": datetime.now(UTC).isoformat(),
            }
        )
    return rows


def _is_payload_list(payload: object) -> bool:
    return isinstance(payload, list) and all(isinstance(item, dict) for item in payload)


def _load_pdf_texts(sale: AuctionSale) -> list[dict[str, object]]:
    path = PDF_TEXTS_DIR / f"{sale_storage_id(sale)}.json"
    payload = _read_json_file(path)
    if not _is_payload_list(payload):
        return []
    return with_content_document_types(payload)



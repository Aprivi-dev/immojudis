"""Resolve existing catalogue identity under the publication transaction lock."""
from __future__ import annotations

import logging
import threading
import time
from collections import Counter
from collections.abc import Callable, Iterator, Sequence
from contextlib import AbstractContextManager, contextmanager, nullcontext
from datetime import UTC, datetime, timedelta
from datetime import time as clock_time
from itertools import combinations
from typing import Any

from psycopg.types.json import Jsonb

from src import base_reads, listing_minimum, rejected_listings
from src.admission import (
    MAIN_SOURCE_LOTS_KEY,
    licitor_lot_count,
)
from src.collection_evidence import record_sale_decisions
from src.dedupe import (
    PRIMARY_SOURCE_PRIORITY,
    _address_dedupe_keys,
    _merge_into,
    another_listing_fits,
    different_lots,
    exact_surface_for,
    named_internal_contacts,
    observation_summary,
    same_property_among,
    same_shared_listing,
    shared_listing_id,
    with_merged_source,
)
from src.french_dates import PARIS
from src.freshness import invalidate_analysis, is_new_source_change
from src.geocode import drop_precision_of_another_point
from src.hearing_twin import find_twin, hearing_of, is_masked, is_page_read, is_set_aside, run_sales
from src.information_sufficiency import publication_gate
from src.models import AuctionSale
from src.named_home import same_type_named, types_compatible
from src.page_conflicts import (
    EVIDENCE_KEY,
    JUDGING_SECONDS_UNDER_LOCK,
    MASK_KEY,
    carry_page_conflicts,
    judge_former_row,
    judge_new_pages,
)
from src.page_identity import is_another_property
from src.page_texts import keep_fuller_text, settle_source_description, withdraw_page_text
from src.property_rights import record_property_rights
from src.retention_tombstones import drop_retired, is_retired
from src.reviewed_aliases import (
    ReviewedAlias,
    ReviewedAliasRegistryError,
    load_reviewed_aliases,
)
from src.sale_finalization import keep_derived_facts, settle_merged_facts
from src.sale_procedure import with_check_times_of
from src.source_readings import (
    READING_KEY,
    READING_VERSION,
    SOURCED_COLUMNS,
    Exchange,
    SourceKey,
    apply_known_ends,
    has_several_sources,
    last_check,
    last_facts_of_page,
    readings_kept_ahead,
    separate,
)
from src.source_text import with_main_text
from src.source_withdrawal import sale_source_names
from src.storage.known_sale_projection import DATA_REFRESH_SALE_SELECT
from src.timestamps import aware_timestamp, sale_window

LOGGER = logging.getLogger(__name__)

# Colonnes lues sous le verrou de publication : celles du modèle, et aucune autre. Une colonne interne ajoutée à la
# table ne quitte donc jamais la base par cette lecture (``select to_jsonb(s)`` rendait la ligne entière).
LOCKED_SALE_SELECT = DATA_REFRESH_SALE_SELECT

# Les autres écrivains renoncent au verrou après 15 secondes (``lock_timeout``) : le reste du lot doit y tenir aussi.
SETTLING_SECONDS_PER_BATCH = 5.0

# Ce que devient chaque vente à sa publication : la ligne en base, plus récente, est gardée telle quelle ; la nouvelle
# lecture de sa source la remplace ; une autre page ou source s'y ajoute ; ou la vente est nouvelle.
STORED_ROW, SAME_SOURCE, OTHER_PAGE, NEW_SALE = "stored_row", "same_source", "other_page", "new"
MERGE_PATHS = (STORED_ROW, SAME_SOURCE, OTHER_PAGE, NEW_SALE)
_MERGE_COUNTS: Counter[str] = Counter()
_MERGE_COUNTS_LOCK = threading.Lock()

_REVIEWED_ALIAS_RESOLVED_FLAGS = frozenset({'sale_procedure_conflict'})
_REVIEWED_ALIAS_IDENTITY_FLAGS = frozenset({
    'property_identity_conflict',
    'lot_identity_conflict',
    'source_identity_mismatch',
})


def _merge_observations(
    existing: AuctionSale, incoming: AuctionSale, readings: dict[SourceKey, dict]
) -> list[dict]:
    """Keep same-URL evidence when two collectors report one catalogue row.

    Each kept report carries what its own page gave (``readings``, see ``src.source_readings``).

    The database observation table is keyed by URL, so the embedded evidence
    is the place where a same-URL report from a second collector must remain
    distinguishable.  Reports from the same collector and URL stay
    idempotent; a different collector gets its own evidence entry.
    """
    def observation_key(observation: dict) -> tuple[object, ...]:
        return (
            observation.get('source_url'),
            observation.get('source_name') or incoming.source_name,
            observation.get('external_id'),
        )

    def observation_time(observation: dict) -> datetime:
        values = [observation.get('observed_at')]
        content = observation.get('raw_payload')
        if isinstance(content, dict):
            values.append(content.get('_checkpoint_checked_at'))
            checks = content.get('source_checks')
            if isinstance(checks, dict):
                check = checks.get(observation.get('source_url'))
                if isinstance(check, dict):
                    values.append(check.get('checked_at'))
        source_name = observation.get('source_name')
        for source in (existing, incoming):
            if source_name and source_name != source.source_name:
                continue
            checks = source.raw_payload.get('source_checks') or {}
            check = checks.get(observation.get('source_url'))
            if isinstance(check, dict):
                values.append(check.get('checked_at'))
        parsed_values = [aware_timestamp(str(value)) for value in values if value]
        return max((value for value in parsed_values if value is not None), default=datetime.min.replace(tzinfo=UTC))

    observations: list[dict] = []
    positions: dict[tuple[object, ...], int] = {}
    candidates = [
        *(existing.observations or [observation_summary(existing)]),
        *(incoming.observations or [observation_summary(incoming)]),
    ]
    for observation in candidates:
        if not isinstance(observation, dict) or not observation.get('source_url'):
            continue
        key = observation_key(observation)
        previous_position = positions.get(key)
        if previous_position is None:
            positions[key] = len(observations)
            observations.append(observation)
            continue
        previous = observations[previous_position]
        # Une fiche non relue est complétée avec la vente enregistrée : ces valeurs ne sont pas celles de la source.
        if existing.observations and not base_reads.was_reread(observation.get('raw_payload') or {}):
            continue
        # Candidate order ends with the incoming report, so equal or newer
        # timestamps intentionally replace stale embedded evidence.
        if observation_time(observation) >= observation_time(previous):
            observations[previous_position] = observation
    return [
        {**observation, READING_KEY: reading} if (reading := readings.get(
            (observation['source_url'], observation.get('source_name') or incoming.source_name))) else observation
        for observation in observations
    ]


def _merge_source_check_provenance(
    result: AuctionSale,
    sources: list[AuctionSale],
) -> None:
    """Retain per-collector check evidence even when check URLs collide."""
    payload = result.raw_payload
    by_source = payload.setdefault('source_checks_by_source', {})
    if not isinstance(by_source, dict):
        by_source = {}
        payload['source_checks_by_source'] = by_source
    for source in sources:
        checks = source.raw_payload.get('source_checks') or {}
        if not isinstance(checks, dict):
            continue
        source_checks = by_source.setdefault(source.source_name, {})
        if not isinstance(source_checks, dict):
            source_checks = {}
            by_source[source.source_name] = source_checks
        for checked_url, check in checks.items():
            if isinstance(check, dict):
                source_checks[str(checked_url)] = dict(check)


def _merge_latest_source_checks(
    previous: dict,
    incoming: dict,
) -> dict:
    """Merge check maps without letting an older collector rewind freshness."""
    merged = dict(previous)
    for checked_url, check in incoming.items():
        if not isinstance(check, dict):
            merged[checked_url] = check
            continue
        old_check = merged.get(checked_url)
        old_time = str((old_check or {}).get('checked_at') or '') if isinstance(old_check, dict) else ''
        new_time = str(check.get('checked_at') or '')
        if old_time and new_time:
            try:
                old_checked = datetime.fromisoformat(old_time)
                new_checked = datetime.fromisoformat(new_time)
            except ValueError:
                old_checked = new_checked = None
            if old_checked is not None and new_checked is not None and old_checked > new_checked:
                continue
        merged[checked_url] = dict(check)
    return merged


def ensure_room_bedroom_consistency(
    sale: AuctionSale,
    *evidence_sources: AuctionSale,
) -> AuctionSale:
    """Null contradictory room counts while preserving their source evidence.

    The SQL check is intentionally retained as a final invariant.  A merge
    can combine independently valid observations into ``rooms < bedrooms``;
    neither value can then be selected safely, so both are cleared and the
    observed values are retained in ``source_conflicts``.
    """
    rooms = sale.rooms_count
    bedrooms = sale.bedrooms_count
    if rooms is None or bedrooms is None or rooms > bedrooms or (rooms == bedrooms and rooms <= 1):
        return sale
    # Autant de chambres que de pièces (plus d'une) : les pièces comptent le séjour, le compte des pièces est faux
    # (05/11/2026, Avoventes « 3 pièces 3 chambres » pour une maison dont le PV décrit une pièce à vivre et trois
    # chambres). Seul le nombre de pièces, la valeur douteuse, est effacé ; les chambres restent.
    equal = rooms == bedrooms

    evidence = {
        'code': 'rooms_equal_bedrooms' if equal else 'rooms_below_bedrooms',
        'field': 'rooms_count',
        'rooms_count': rooms,
        'bedrooms_count': bedrooms,
        'source_values': [
            {
                'source_name': source.source_name,
                'source_url': source.source_url,
                'rooms_count': source.rooms_count,
                'bedrooms_count': source.bedrooms_count,
            }
            for source in [sale, *evidence_sources]
            if source.rooms_count is not None or source.bedrooms_count is not None
        ],
    }
    conflicts = sale.raw_payload.setdefault('source_conflicts', [])
    if not isinstance(conflicts, list):
        conflicts = []
        sale.raw_payload['source_conflicts'] = conflicts
    if not any(
        isinstance(conflict, dict)
        and conflict.get('code') == evidence['code']
        and conflict.get('rooms_count') == rooms
        and conflict.get('bedrooms_count') == bedrooms
        for conflict in conflicts
    ):
        conflicts.append(evidence)
    sale.raw_payload['rooms_bedrooms_conflict_evidence'] = evidence
    sale.quality_flags = sorted(set(sale.quality_flags) | {'rooms_bedrooms_conflict'})
    sale.rooms_count = None
    if not equal:
        sale.bedrooms_count = None
    return sale


def sale_from_row(row: dict) -> AuctionSale:
    return AuctionSale.model_validate({key: value for key, value in row.items()
                                      if key in AuctionSale.model_fields and value is not None})


def _urls(sale: AuctionSale) -> set[str]:
    return {url for url in [sale.source_url, *sale.source_urls] if url}


def conflicting_identity(existing: AuctionSale, incoming: AuctionSale) -> bool:
    """Legacy aliases are claims, not proof that two properties are identical.

    A page the sale already knows only has to agree with the sale, or with its own last reading: detailing an address
    is not a conflict.
    """
    if _corrects_first_lot_reading(existing, incoming):
        return False
    if incoming.source_url in _urls(existing):
        # Conforme à la vente : inutile de relire ce que la page disait.
        if not is_another_property(existing, incoming):
            return False
        page_before = last_facts_of_page(existing, incoming.source_url, incoming.source_name)
        return page_before is None or is_another_property(page_before, incoming)
    if different_lots(existing, incoming):
        return True
    before = set(_address_dedupe_keys(existing))
    after = set(_address_dedupe_keys(incoming))
    return bool(before and after and not before.intersection(after))


def _corrects_first_lot_reading(existing: AuctionSale, incoming: AuctionSale) -> bool:
    """La même URL Licitor relue lot par lot : l'adresse stockée était celle du premier lot, pas une autre vente.

    Avant le 03/11/2026, chaque URL d'une annonce à plusieurs lots recevait la commune, l'adresse et la mise à
    prix du premier lot (src.sources.licitor_lots). La relecture du lot de l'URL change donc l'adresse sans
    changer de bien : ce n'est pas un conflit d'identité à mettre en quarantaine.
    """
    if existing.source_name != 'licitor' or incoming.source_name != 'licitor':
        return False
    if not existing.source_url or existing.source_url != incoming.source_url:
        return False
    selection = incoming.raw_payload.get('source_lot_selection')
    if not isinstance(selection, dict) or selection.get('status') != 'selected':
        return False
    # Ancienne lecture seulement : une ligne déjà lue lot par lot garde la règle d'identité ordinaire.
    return 'source_lot_selection' not in existing.raw_payload and licitor_lot_count(existing.raw_payload) > 1


_LIFTABLE_HOLDS = frozenset({'ambiguous_persisted_identity', 'verified_detail_identity_conflict'})


def set_aside(connection, incoming: AuctionSale, matches: list[AuctionSale], reason: str) -> dict:
    """L'annonce entrante n'est pas publiée ; les ventes déjà publiées ne changent pas."""
    evidence = {'source_url': incoming.source_url, 'reason': reason,
                'candidate_urls': [row.source_url for row in matches]}
    _mark_held(incoming, evidence)
    record_sale_decisions(incoming.last_run_id, [incoming], decision='quarantined',
                          reason=reason, connection=connection)
    return evidence


def hold_evidence(sale: AuctionSale, evidence: dict) -> dict:
    """Le masquage à écrire : un motif qui ne se lève pas seul n'est jamais remplacé par un motif qui se lève."""
    held = sale.raw_payload.get('publication_identity_conflict')
    settled = held and (not isinstance(held, dict) or held.get('reason') not in _LIFTABLE_HOLDS)
    return held if settled else evidence


def _mark_held(sale: AuctionSale, evidence: dict) -> None:
    sale.quality_flags = sorted(set(sale.quality_flags) | {'property_identity_conflict'})
    sale.status = 'quarantined'
    sale.raw_payload['publication_identity_conflict'] = evidence


def hold_identity(connection, incoming: AuctionSale, row: AuctionSale, reason: str) -> None:
    """La page contredit la vente qu'elle décrivait : la vente est masquée aussi, avec ses preuves."""
    evidence = hold_evidence(row, set_aside(connection, incoming, [row], reason))
    _mark_held(row, evidence)
    connection.execute("""update public.auction_sales set status='quarantined',updated_at=now(),
        quality_flags=case when coalesce(quality_flags,'[]'::jsonb) ? 'property_identity_conflict'
          then quality_flags else coalesce(quality_flags,'[]'::jsonb)||'["property_identity_conflict"]'::jsonb end,
        raw_payload=coalesce(raw_payload,'{}'::jsonb)||jsonb_build_object('publication_identity_conflict',%s::jsonb)
        where source_url=any(%s)""", (Jsonb(evidence), [row.source_url]))


def carry_hold(result: AuctionSale, existing: AuctionSale, incoming: AuctionSale) -> bool:
    """Garde le masquage de la vente, ou le lève (vrai) si la page en cause vient d'être relue sans contradiction.

    À appeler une fois l'identité admise. Un masquage dû à une page étrangère à la vente ne la concerne pas : toute
    relecture le lève. Une décision de revue ne se lève jamais seule.
    """
    hold = existing.raw_payload.get('publication_identity_conflict')
    if not hold:
        return False
    evidence = hold if isinstance(hold, dict) else {}
    concerned = evidence.get('source_url') == incoming.source_url or evidence.get('source_url') not in _urls(existing)
    lifted = evidence.get('reason') in _LIFTABLE_HOLDS and concerned and base_reads.was_reread(incoming.raw_payload)
    flags = set(result.quality_flags) - {'property_identity_conflict'}
    if lifted:
        result.raw_payload.pop('publication_identity_conflict', None)
    else:
        result.raw_payload['publication_identity_conflict'] = hold
        flags.add('property_identity_conflict')
    result.quality_flags = sorted(flags)
    return lifted


def _merged_sources(existing: AuctionSale, incoming: AuctionSale, *, from_main: bool) -> list:
    """Copies allégées des autres sources : la source principale est déjà le premier niveau de ``raw_payload``."""
    kept = existing.raw_payload.get('merged_sources') or []
    if from_main:
        # Les pages réunies à la principale avant la publication.
        pages = {item.get('source_url'): item.get('raw_payload') for item in incoming.observations}
        joined = incoming.raw_payload.get('merged_sources') or []
        read = [(copy, pages.get(copy['source_url'])) for copy in joined if copy.get('source_url')]
    else:
        read = [(observation_summary(incoming, slim_payload=True), incoming.raw_payload)]
    for copy, page in read:
        known = any(isinstance(item, dict) and item.get('source_url') == copy['source_url'] for item in kept)
        if known and not base_reads.was_reread(page):
            continue
        if not base_reads.read_in_full(page):
            keep_fuller_text(copy, kept)
        kept = with_merged_source(kept, copy)
    return kept


def _as_main_reading(merged: AuctionSale, incoming: AuctionSale, news: AuctionSale) -> AuctionSale:
    """La nouvelle lecture de la source principale (``news``), avec les valeurs que la fusion a retenues."""
    result = news.model_copy(deep=True)
    for column in SOURCED_COLUMNS:
        setattr(result, column, getattr(merged, column))
    result.quality_flags = merged.quality_flags
    result.internal_contacts = named_internal_contacts(incoming)
    result.raw_text = with_main_text(merged.raw_text, incoming.raw_text)
    for key in ('source_conflicts', 'merged_sources'):
        if merged.raw_payload.get(key):
            result.raw_payload[key] = merged.raw_payload[key]
    return result


def _absorb_secondary_change(result: AuctionSale, existing: AuctionSale, incoming: AuctionSale) -> None:
    """Un vrai changement d'une source secondaire périme l'analyse de la vente fusionnée."""
    result.raw_payload['source_content_changed_at'] = incoming.raw_payload.get('source_content_changed_at')
    incoming_is_operational = (
        incoming.raw_payload.get('source_operational_changed') is True
        and incoming.raw_payload.get('source_content_change_reason') == 'source_operational_changed'
    )
    previous_content_changed = existing.raw_payload.get('source_content_changed') is True
    previous_reason = existing.raw_payload.get('source_content_change_reason')
    previous_documentary_or_unknown = previous_content_changed and previous_reason != 'source_operational_changed'
    if incoming_is_operational and previous_documentary_or_unknown:
        # The primary row already carries a documentary (or
        # unexplained) invalidation.  Keep that conservative reason
        # while clearing any stale facts through the same documentary
        # invalidation contract.
        invalidate_analysis(
            result.raw_payload,
            previous_reason or 'source_revision_changed',
        )
        result.raw_payload['source_operational_changed'] = True
    else:
        invalidate_analysis(
            result.raw_payload,
            'source_operational_changed' if incoming_is_operational else 'source_revision_changed',
            preserve_facts=incoming_is_operational,
        )


def take_merge_counts() -> dict[str, int]:
    """Ventes par chemin de publication depuis le dernier appel, et remise à zéro. Des nombres, jamais une vente.

    La somme n'est pas le nombre de ventes : une vente refusée ou mise de côté n'est pas comptée et, le compte étant
    pris avant l'écriture, une transaction annulée puis rejouée compte deux fois.
    """
    with _MERGE_COUNTS_LOCK:
        counts = {path: _MERGE_COUNTS[path] for path in MERGE_PATHS}
        _MERGE_COUNTS.clear()
    return counts


def _count_merge(path: str) -> None:
    with _MERGE_COUNTS_LOCK:
        _MERGE_COUNTS[path] += 1


def _merge_path(existing: AuctionSale, incoming: AuctionSale) -> str:
    # A resumed old checkpoint must not replace a newer observation of the same source.
    key = (incoming.source_url, incoming.source_name)
    stored_check, new_check = last_check(existing.raw_payload, key), last_check(incoming.raw_payload, key)
    if stored_check and new_check and stored_check > new_check:
        return STORED_ROW
    return SAME_SOURCE if key == (existing.source_url, existing.source_name) else OTHER_PAGE


def _in_page_order(value: Any, page: Any) -> Any:
    """``value``, les clés communes dans l'ordre de ``page``.

    La base range les clés à sa façon. Les citations se découpent dans le texte lu clé après clé : sans l'ordre de la
    page, la finalisation suivante en tirerait d'autres d'un contenu identique, et la vente serait réécrite pour rien.
    """
    if isinstance(value, dict) and isinstance(page, dict):
        keys = [*(key for key in page if key in value), *(key for key in value if key not in page)]
        return {key: _in_page_order(value[key], page.get(key)) for key in keys}
    if isinstance(value, list) and isinstance(page, list) and len(value) == len(page):
        return [_in_page_order(item, other) for item, other in zip(value, page, strict=True)]
    return value


def _take_result(sale: AuctionSale, result: AuctionSale) -> None:
    """Keep caller references coherent with the canonical journal URL."""
    result.raw_payload = _in_page_order(result.raw_payload, sale.raw_payload)
    for key in AuctionSale.model_fields:
        setattr(sale, key, getattr(result, key))


def merge_revision(existing: AuctionSale, incoming: AuctionSale, *, only_completes: bool = False) -> AuctionSale:
    """``only_completes`` : première réunion de deux annonces rapprochées par leur audience (``src.source_readings``)."""
    # Garde d'écho, pour toutes les branches : un groupe que la collecte n'a fait que relire en base n'est pas réécrit
    # si la base a bougé depuis (src.base_reads). ``submitted`` n'est pas modifiée ; sans mouvement, rien ne change.
    submitted = incoming
    incoming = base_reads.suppress_echo(existing, submitted)
    # L'arrondi d'un titre laisse la valeur exacte de la vente ; l'observation, elle, garde ce que la page dit.
    incoming = incoming.model_copy(update=exact_surface_for(incoming, existing))
    incoming_url = incoming.source_url
    previous_checks = existing.raw_payload.get('source_checks') or {}
    new_checks = incoming.raw_payload.get('source_checks') or {}
    if _merge_path(existing, incoming) == STORED_ROW:
        return existing.model_copy(deep=True, update={'last_run_id': incoming.last_run_id})
    stored, exchange = existing, Exchange(existing, incoming, only_completes=only_completes)
    existing, incoming = exchange.existing, exchange.incoming
    from_main = existing.source_url == incoming_url and existing.source_name == incoming.source_name
    if from_main and not exchange.is_shared:
        # Une seule source : sa nouvelle lecture remplace l'ancienne, champs retirés compris.
        result = incoming.model_copy(deep=True)
        if result.raw_payload.get('merged_sources'):
            result.raw_payload['merged_sources'] = _merged_sources(existing, result, from_main=True)
    else:
        baseline, news = separate(exchange)
        if exchange.same_content or only_completes:
            # La page n'a rien dit de neuf, ou ne fait que compléter : la vente garde ce qui a été calculé sur toutes ses sources.
            keep_derived_facts(news, existing)
        result = _merge_into(
            baseline, news, confidence='source_url' if existing.source_url == incoming_url else 'persisted_identity'
        )
        result.raw_payload['merged_sources'] = _merged_sources(existing, incoming, from_main=from_main)
        if from_main:
            result = _as_main_reading(result, incoming, news)
        # Le contrôle vient d'être refait, même s'il n'a rien changé. ``apply_known_ends``, plus bas, recopie la procédure
        # dans ``raw_payload``.
        result.sale_procedure = with_check_times_of(result.sale_procedure, incoming.sale_procedure)
    result.raw_payload['source_checks'] = _merge_latest_source_checks(previous_checks, new_checks)
    # The catalogue URL and id stay stable even if another source is richer.
    result.source_url = existing.source_url
    result.source_name = existing.source_name
    result.primary_source = existing.primary_source or existing.source_name
    result.source_urls = sorted(_urls(existing) | _urls(incoming))
    result.observations = _merge_observations(existing, incoming, exchange.kept_readings(result))
    _merge_source_check_provenance(result, [existing, incoming])
    result.raw_payload.pop(MAIN_SOURCE_LOTS_KEY, None)
    result.raw_payload.update(exchange.main_source_lots())
    if from_main:
        for key in ('source_presence', 'source_conflicts'):
            if existing.raw_payload.get(key) and not result.raw_payload.get(key):
                result.raw_payload[key] = existing.raw_payload[key]
    if existing.source_url == incoming_url:
        if set(_address_dedupe_keys(existing)) & set(_address_dedupe_keys(incoming)):
            for field in ('latitude', 'longitude'):
                if getattr(result, field) is None:
                    setattr(result, field, getattr(existing, field))
    elif is_new_source_change(incoming.raw_payload, existing.raw_payload):
        _absorb_secondary_change(result, existing, incoming)
    drop_precision_of_another_point(result)
    ensure_room_bedroom_consistency(result, existing, incoming)
    gone, outdated = carry_page_conflicts(result, existing, incoming, exchange)
    for page in gone:
        withdraw_page_text(result, page, incoming, exchange)
    if outdated or result.raw_payload.get('merged_sources'):
        settle_source_description(result, existing, incoming, outdated)
    result.id = existing.id
    result.first_seen_at = existing.first_seen_at
    result.created_at = existing.created_at
    result.last_run_id = incoming.last_run_id
    carry_hold(result, existing, incoming)
    if result.source_url == incoming_url and sale_window(incoming.raw_payload.get('source_sale_schedule')):
        result.raw_payload['source_conflicts'] = [c for c in result.raw_payload.get('source_conflicts') or []
            if not (c.get('code') == 'closing_time_unverified' and c.get('selected_source') == incoming_url)]
    apply_known_ends(result, [stored, incoming])
    # Les copies de la valeur retenue (premier niveau de raw_payload, observations embarquées) suivent la valeur écrite.
    base_reads.align_copies(result, submitted, incoming)
    # D'après la dernière page de chaque source : la mention dure tant que l'une d'elles la donne, puis disparaît.
    record_property_rights(result)
    return result


class _SettlingTime:
    """Temps que ``settle_merged_facts`` peut encore prendre sous le verrou d'un lot : il croît avec les textes."""

    def __init__(self) -> None:
        self._left = SETTLING_SECONDS_PER_BATCH
        self._skipped = 0

    def settle(self, sale: AuctionSale) -> None:
        if self._left <= 0:
            self._skipped += 1
            return
        started = time.monotonic()
        settle_merged_facts(sale)
        self._left -= time.monotonic() - started

    def report(self) -> None:
        if self._skipped:
            LOGGER.info("Merged facts left to the final publication sales=%s", self._skipped)


def _published_revision(
    existing: AuctionSale, incoming: AuctionSale, settling: _SettlingTime, *, only_completes: bool = False
) -> AuctionSale:
    """La vente à écrire. Réunie entre plusieurs sources, son score et sa procédure se lisent sur la vente entière.

    ``incoming`` a été préparée sur sa seule page : sans ce calcul, la publication finale réécrirait la vente à chaque
    passage. Si la base a bougé pendant le passage, la fusion vient d'en reprendre les valeurs : un calcul sur le texte
    des pages pourrait les défaire, la vente reste telle quelle. De même une fois le temps du lot épuisé : la publication
    finale la réécrit.
    """
    result = merge_revision(existing, incoming, only_completes=only_completes)
    if has_several_sources(result) and not base_reads.moved_groups(existing.id):
        settling.settle(result)
    return result


def _reviewed_alias_for_sale(registry, sale: AuctionSale) -> ReviewedAlias | None:
    """Return the direct reviewed mapping for an incoming source URL.

    ``source_urls`` may already contain reviewed aliases on a canonical row.
    Routing is therefore based on the incoming primary URL only; otherwise a
    normal canonical publication could accidentally be treated as a secondary
    publication.  The registry itself is loaded and validated once per batch.
    """
    return registry.for_url(sale.source_url)


def _alias_merge_input(existing: AuctionSale, incoming: AuctionSale) -> AuctionSale:
    """Keep source evidence while preventing secondary quarantine flags from
    contaminating the reviewed canonical row.

    ``merge_revision`` remains the single normal merge implementation.  The
    copy only removes publication-lifecycle flags which belong to the
    quarantined secondary row.  Date, price, surface and other factual fields
    remain untouched, so the usual conflict recording and source authority
    rules still apply.
    """
    candidate = incoming.model_copy(deep=True)
    if candidate.status == 'quarantined':
        candidate.status = existing.status
    candidate.quality_flags = [
        flag for flag in candidate.quality_flags
        if flag not in _REVIEWED_ALIAS_RESOLVED_FLAGS
    ]
    candidate.sale_verification_status = existing.sale_verification_status
    return candidate


def _replace_existing(existing: dict[str, AuctionSale], old: AuctionSale, new: AuctionSale) -> None:
    key = old.id or old.source_url
    existing[key] = new


_LISTING_ID_SOURCE_PREFIXES = (
    # (source_name, motif LIKE) : le motif ne vise que la source qui publie cet identifiant.
    ('vench', '%/vente-{listing_id}-%'),
    ('petites_affiches', '%-{listing_id}.html%'),
)
_LISTING_LOOKUP_ROWS_PER_ID = 10


def _candidate_lock_query(urls, postal_codes, hashes, canonical_ids, listing_ids, hearings=()):
    """Requête de verrouillage des candidats : identifiants indexés, recherche par numéro d'annonce bornée.

    Un motif ``like '%/vente-N-%'`` à joker initial n'est servi par aucun index : placé dans le même
    ``or`` que les autres prédicats, il condamnait toute la requête à lire la table entière. Il est
    donc isolé dans sa propre branche, ajoutée seulement quand une annonce Vench / Petites Affiches
    est en jeu, limitée à la source qui publie cet identifiant et à quelques lignes par annonce. Les
    autres prédicats (URL, source_urls, code postal, empreinte, identifiant) restent indexables.

    ``hearings`` (``_hearings_to_read``) : les ventes du même jour et de la même mise à prix qu'une annonce encore inconnue,
    lues par l'index de ``sale_date``. Une annonce déjà en base n'en charge aucune : sa ligne se trouve par son URL.
    """
    indexed = """select a.id from public.auction_sales a
        where a.source_url=any(%s) or a.source_urls ?| %s or a.postal_code=any(%s)
          or a.content_hash=any(%s) or a.id=any(%s::uuid[])"""
    params: list = [urls, urls, postal_codes, hashes, canonical_ids]
    listing_branch = ''
    if listing_ids:
        conditions = []
        for source_name, pattern in _LISTING_ID_SOURCE_PREFIXES:
            conditions.append('(b.source_name=%s and b.source_url like any(%s))')
            params += [source_name, [pattern.format(listing_id=listing_id) for listing_id in listing_ids]]
        listing_branch = f"""
          union (select b.id from public.auction_sales b where {' or '.join(conditions)}
                 order by b.id limit %s)"""
        params.append(_LISTING_LOOKUP_ROWS_PER_ID * len(listing_ids))
    hearing_branch = ''
    if hearings:
        hearing_branch = """
          union (select c.id from jsonb_to_recordset(%s) as h(url text, opens timestamptz, closes timestamptz, price numeric)
                 join public.auction_sales c on c.sale_date >= h.opens and c.sale_date < h.closes
                   and round(c.starting_price_eur) = h.price
                 where not exists (select 1 from public.auction_sales k
                                   where k.source_url = h.url or k.source_urls ? h.url))"""
        params.append(Jsonb(list(hearings)))
    sql = f"""select s.id from public.auction_sales s
        where s.id in ({indexed}{listing_branch}{hearing_branch})
        order by s.id for no key update"""
    return sql, tuple(params)


def _hearings_to_read(sales: list[AuctionSale]) -> list[dict[str, Any]]:
    """Le jour civil de Paris, en instants, et la mise à prix de chaque annonce."""
    hearings = []
    for sale in sales:
        if hearing := hearing_of(sale):
            day, price = hearing
            opens, closes = (
                datetime.combine(date, clock_time.min, PARIS).isoformat() for date in (day, day + timedelta(days=1))
            )
            hearings.append({'url': sale.source_url, 'opens': opens, 'closes': closes, 'price': price})
    return hearings


_WITHDRAWN_SITE_SQL = """
select exists (select 1 from public.auction_source_state where catalogue_withdrawn and lower(source_name) = any(%s))
"""
_EXCLUDED_PAGE_SQL = """
select exists (select 1 from public.document_reading_exclusions where source_url = any(%(urls)s))
    or exists (select 1 from public.source_detail_exclusions
                where source_url = any(%(urls)s) and active and (expires_at is null or expires_at > now()))
"""


def is_kept_apart(connection, *sales: AuctionSale) -> bool:
    """L'une des ventes a un site retiré du catalogue, ou une adresse exclue ou retirée par la rétention."""
    return _has_withdrawn_site(connection, *sales) or has_excluded_page(connection, *sales)


def _has_withdrawn_site(connection, *sales: AuctionSale) -> bool:
    sites = set().union(*(sale_source_names(sale.source_name, sale.observations) for sale in sales))
    row = connection.execute(_WITHDRAWN_SITE_SQL, (sorted(sites),)).fetchone()
    return bool(row and row[0])


def has_excluded_page(connection, *sales: AuctionSale) -> bool:
    urls = set().union(*(_urls(sale) for sale in sales))
    row = connection.execute(_EXCLUDED_PAGE_SQL, {'urls': sorted(urls)}).fetchone()
    return bool(row and row[0]) or is_retired(connection, *sales)


def _twin_from_another_site(sale: AuctionSale, existing, sales, registry) -> AuctionSale | None:
    """La même vente, déjà publiée par un autre site (``src.hearing_twin``), pour une annonce dont la fiche a été lue."""
    if not is_page_read(sale):
        return None
    # Un alias relu n'est pas une vente à part : sa ligne canonique la représente.
    return find_twin(sale, [row for row in existing if registry.for_id(row.id) is None], sales)


def _place_at_its_address(
    connection, sale: AuctionSale, existing: list[AuctionSale], collected: Sequence[AuctionSale] | None, sales: list[AuctionSale]
) -> tuple[list[AuctionSale], bool] | None:
    """Les ventes que l'annonce peut être à son adresse, et si elle a sa propre fiche ; ``None`` : attendre la fin de la collecte."""
    keys = set(_address_dedupe_keys(sale))
    matches = same_property_among([row for row in existing if keys & set(_address_dedupe_keys(row))], sale)
    if not matches:
        return [], False
    if len(matches) > 1:
        if collected is None:
            return None
        # Rien ne les départage : l'annonce a sa fiche, et le rapport des doublons propose les paires
        # (``undecided_at_one_address``). Si l'une des ventes possibles est mise de côté ou exclue, elle attend : ce
        # serait la remettre en ligne.
        held = any(is_set_aside(row) or has_excluded_page(connection, row) for row in matches)
        return (matches, False) if held else ([], True)
    [match] = matches
    if same_type_named(match, sale):
        return matches, False
    if collected is None and not types_compatible(match, sale):
        return None  # un autre bien de cette adresse, pas encore lu, peut être celui de la fiche
    return ([] if another_listing_fits(match, sale, [*existing, *(collected or sales)]) else matches), False


def _stays_apart(connection, sale: AuctionSale, twin: AuctionSale) -> bool:
    """Une annonce interrompue ne change pas la vente en ligne d'un autre site ; masquée, elle ne rejoint rien."""
    only_here = is_masked(sale) or (is_set_aside(sale) and not is_set_aside(twin))
    return only_here or is_kept_apart(connection, sale, twin)


def _shared_listing_primary(rows: list[AuctionSale], incoming: AuctionSale) -> AuctionSale | None:
    """Ligne qui reçoit la fusion quand l'entrante réunit deux lignes persistées d'une même annonce.

    Vench et Petites Affiches peuvent avoir été enregistrées à part ; fusionnées en mémoire dans un
    run, l'annonce entrante réclame alors les deux lignes. Ce n'est pas une ambiguïté si les lignes
    sont liées entre elles par le même identifiant d'annonce, le même lieu et un fait commun
    (``same_shared_listing``) et si aucune ne contredit l'entrante. La ligne primaire est choisie
    sans dépendre de l'ordre de lecture : priorité de source (Vench avant Petites Affiches), puis
    URL, puis identifiant. L'autre ligne reste en place, visible, pour le balayage de réconciliation.
    """
    if len(rows) < 2 or any(not shared_listing_id(row) for row in rows):
        return None
    if any(conflicting_identity(row, incoming) for row in rows):
        return None
    if any(not same_shared_listing(first, second) for first, second in combinations(rows, 2)):
        return None
    return min(rows, key=lambda row: (PRIMARY_SOURCE_PRIORITY.get(row.source_name, 99),
                                      row.source_url or '', row.id or ''))


def _record_refusals(connection, refused: list[AuctionSale]) -> None:
    """Décision ``excluded`` des annonces refusées, dans la transaction de publication (jamais bloquante).

    ``excluded`` n'est ni en attente ni un échec : la publication du passage reste complète, et l'annonce découverte
    (ou sautée, fiche non relue) reste comptée dans l'inventaire de la source. Les refus après lecture de la fiche
    sont mémorisés (``rejected_listings``) : la fiche n'est pas relue pendant 7 jours.
    """
    verdicts = [(sale, listing_minimum.assess(sale)) for sale in refused]
    # Ni fiche non lue, ni vente au tribunal refusée faute de référentiel lisible : ces refus ne se mémorisent pas.
    rejected_listings.remember(
        connection,
        [sale for sale, verdict in verdicts if not verdict.detail_unread and not verdict.court_registry_unavailable],
    )
    for run_id, group in listing_minimum.decision_groups(refused).items():
        if not run_id:
            continue
        try:
            savepoint = connection.transaction() if hasattr(connection, "transaction") else nullcontext()
            with savepoint:
                record_sale_decisions(
                    run_id, group, decision="excluded", reason=listing_minimum.REASON, connection=connection
                )
        except Exception:  # noqa: BLE001 - un journal de décision ne doit pas faire échouer la publication
            LOGGER.warning("Unable to record the refusal of %s listings", len(group), exc_info=True)


@contextmanager
def readings_ahead(connect: Callable[[], AbstractContextManager], sales: list[AuctionSale]) -> Iterator[None]:
    """Relit avant la transaction les pages dont une ligne d'avant n'a pas gardé les faits, et juge celles en conflit.

    Relire une page prend jusqu'à une seconde : sous le verrou, un lot entier ferait renoncer les autres écrivains. Ici
    les lignes sont lues sans verrou et la fusion jouée une fois à blanc. Sous le verrou, une observation au contenu
    identique reprend sa relecture ; une autre est relue. Un échec ici ne coûte que ce temps, jamais la publication. Les
    verdicts qui manqueraient encore ont alors un temps borné (``src.page_conflicts``).
    """
    with readings_kept_ahead() as ahead:
        try:
            for sale in sales:
                judge_new_pages(sale)
            rows = _rows_to_read_again(connect, sales)
            for row in rows:
                judge_former_row(row)
            _rehearse(rows, sales)
        except Exception as exc:  # noqa: BLE001 - simple avance : la transaction refait tout ce qui manque
            LOGGER.warning("Unable to read old observations ahead error=%s", type(exc).__name__)
        ahead.seconds_left = JUDGING_SECONDS_UNDER_LOCK
        yield


def _rows_to_read_again(connect: Callable[[], AbstractContextManager], sales: list[AuctionSale]) -> list[AuctionSale]:
    urls = sorted(set().union(*(_urls(sale) for sale in sales)))
    with connect() as connection:
        connection.execute("set local lock_timeout = '1s'")
        connection.execute("set local statement_timeout = '10s'")
        rows = connection.execute(f"""select to_jsonb(s) from (
              select {LOCKED_SALE_SELECT} from public.auction_sales
              where (source_url=any(%s) or source_urls ?| %s)
                and (not jsonb_path_exists(coalesce(observations, '[]'), '$[*]')
                     or jsonb_path_exists(observations, '$[*] ? (!(@.{READING_KEY}.version == {READING_VERSION}))')
                     or (raw_payload->'{MASK_KEY}' = 'true'
                         and not coalesce(raw_payload->'{EVIDENCE_KEY}' ? 'pages', false)))
            ) s""", (urls, urls)).fetchall()
    return [sale_from_row(row[0]) for row in rows]


def _rehearse(rows: list[AuctionSale], sales: list[AuctionSale]) -> None:
    for sale in sales:
        for position, row in enumerate(rows):
            if _urls(row) & _urls(sale) and not conflicting_identity(row, sale):
                rows[position] = merge_revision(row, sale)


def resolve_publication_identities(connection, sales: list[AuctionSale]) -> list[AuctionSale]:
    if not sales:
        return []
    # An unavailable registry is a publication failure, never an empty alias
    # set.  The migration exposes this RPC to both direct Postgres and service
    # role callers; loading once also keeps one batch internally consistent.
    registry = load_reviewed_aliases(connection)
    urls = sorted(set().union(*(_urls(sale) for sale in sales)))
    postal_codes = sorted({sale.postal_code for sale in sales if sale.postal_code})
    hashes = sorted({sale.content_hash for sale in sales if sale.content_hash})
    # Vench et Petites Affiches publient le même identifiant d'annonce dans leur URL : l'autre
    # source est chargée même si le code postal manque d'un côté.
    listing_ids = sorted({listing_id for sale in sales if (listing_id := shared_listing_id(sale))})
    relevant_aliases = registry.aliases_for_urls(urls)
    canonical_ids = sorted({alias.canonical_sale_id for alias in relevant_aliases})
    # Lock and de-duplicate candidate IDs before touching the wide JSON row.
    # The lock remains held by the caller's transaction while the second
    # statement hydrates the rows, so the merge sees the same concurrency
    # boundary without sorting/detoasting every candidate as part of FOR
    # UPDATE.  Keep the explicit ID predicate for reviewed aliases whose
    # current URL no longer matches the incoming source URL.
    candidate_rows = connection.execute(*_candidate_lock_query(
        urls, postal_codes, hashes, canonical_ids, listing_ids, _hearings_to_read(sales))).fetchall()
    candidate_ids = sorted({str(row[0]) for row in candidate_rows if row and row[0]})
    if candidate_ids:
        rows = connection.execute(f"""select to_jsonb(s) from (
              select {LOCKED_SALE_SELECT} from public.auction_sales where id=any(%s::uuid[])
            ) s order by s.id""", (candidate_ids,)).fetchall()
    else:
        rows = []
    # Chaque ligne lue sous verrou est une lecture en base de ce passage : comparée à l'état de référence, elle dit si
    # la base a bougé depuis, et ses valeurs peuvent rester dans les ventes en mémoire jusqu'à l'écriture finale.
    for row in rows:
        base_reads.note_locked(row[0])
    existing_rows = [sale_from_row(row[0]) for row in rows]
    existing_by_key: dict[str, AuctionSale] = {
        row.id or row.source_url: row for row in existing_rows
    }

    # The canonical row may not match source_url/source_urls in the initial
    # lookup (for example after a source URL was repaired).  The explicit ID
    # predicate above loads and locks it in the same transaction.  A reviewed
    # alias is ignored as a candidate only after both parents are present and
    # their immutable URLs agree with the registry.
    for alias in relevant_aliases:
        alias_row = next(
            (row for row in existing_by_key.values() if row.id == alias.alias_sale_id),
            None,
        )
        canonical_row = next(
            (row for row in existing_by_key.values() if row.id == alias.canonical_sale_id),
            None,
        )
        if alias_row is None or canonical_row is None:
            raise ReviewedAliasRegistryError(
                f"Reviewed alias {alias.alias_source_url} has no locked parent rows"
            )
        if alias_row.source_url != alias.alias_source_url:
            raise ReviewedAliasRegistryError(
                f"Reviewed alias source URL changed for {alias.alias_sale_id}"
            )
        if canonical_row.source_url != alias.canonical_source_url:
            raise ReviewedAliasRegistryError(
                f"Reviewed canonical source URL changed for {alias.canonical_sale_id}"
            )
        existing_by_key.pop(alias.alias_sale_id, None)

    resolved: dict[str, AuctionSale] = {}
    refused: list[AuctionSale] = []
    settling = _SettlingTime()
    collected = run_sales()
    for sale in sales:
        reviewed_alias = _reviewed_alias_for_sale(registry, sale)
        if reviewed_alias is not None:
            canonical = next(
                (row for row in existing_by_key.values()
                 if row.id == reviewed_alias.canonical_sale_id),
                None,
            )
            if canonical is None:
                # This should already have been caught by the locked-parent
                # validation, but keep the branch fail-closed if the batch
                # contains a malformed row update.
                raise ReviewedAliasRegistryError(
                    f"Reviewed canonical row disappeared for {reviewed_alias.alias_source_url}"
                )
            if conflicting_identity(canonical, sale) or any(
                flag in sale.quality_flags
                for flag in _REVIEWED_ALIAS_IDENTITY_FLAGS
            ):
                hold_identity(connection, sale, canonical, 'reviewed_alias_identity_conflict')
                resolved.pop(canonical.source_url, None)
                continue
            _count_merge(_merge_path(canonical, sale))
            result = _published_revision(canonical, _alias_merge_input(canonical, sale), settling)
            _replace_existing(existing_by_key, canonical, result)
            _take_result(sale, result)
            resolved[result.source_url] = result
            continue

        existing = list(existing_by_key.values())
        exact = [row for row in existing if _urls(row) & _urls(sale)]
        matches = exact or [row for row in existing if same_shared_listing(row, sale)]
        own_sale = False
        if not matches:
            place = _place_at_its_address(connection, sale, existing, collected, sales)
            if place is None:
                LOGGER.info("Listing left to the end of the collection: may be one of several properties at its address")
                continue
            matches, own_sale = place
        if len(matches) > 1 and (primary := _shared_listing_primary(matches, sale)) is not None:
            matches = [primary]
        if len(matches) > 1 and _urls(sale) == {sale.source_url}:
            # Une page que plusieurs ventes citent met à jour celle qu'elle a fondée. Une annonce déjà réunie à une
            # autre ne le peut pas : elle porte aussi les faits de l'autre vente.
            matches = [row for row in matches if row.source_url == sale.source_url] or matches
        if len(matches) > 1:
            set_aside(connection, sale, matches, 'ambiguous_persisted_identity')
            continue
        if matches and conflicting_identity(matches[0], sale):
            if exact:
                hold_identity(connection, sale, matches[0], 'ambiguous_persisted_identity')
                resolved.pop(matches[0].source_url, None)
            else:
                set_aside(connection, sale, matches, 'ambiguous_persisted_identity')
            continue
        twin = None if matches or own_sale else _twin_from_another_site(sale, existing, collected or sales, registry)
        # Une fiche exclue et masquée ne revient pas en ligne par la page d'un autre site : cette page attend avec elle.
        withheld = twin is not None and is_set_aside(twin) and has_excluded_page(connection, sale, twin)
        if twin is not None and not withheld and _stays_apart(connection, sale, twin):
            twin = None
        if twin is not None:
            if collected is None:
                # Une annonce pas encore lue peut aussi y prétendre : la publication d'après collecte décidera.
                LOGGER.info("Listing left to the end of the collection: may be a sale of another site")
                continue
            if withheld:
                set_aside(connection, sale, [twin], 'ambiguous_persisted_identity')
                continue
            matches = [twin]
        if matches:
            _count_merge(_merge_path(matches[0], sale))
            result = _published_revision(matches[0], sale, settling, only_completes=twin is not None)
            _take_result(sale, result)
            _replace_existing(existing_by_key, matches[0], result)
            resolved[result.source_url] = result
            continue
        # Annonce nouvelle en base (aucune ligne de même URL, aucun rapprochement) : elle doit avoir le minimum
        # (voie ou lieu-dit, email de contact, pièce, autre source). Une annonce déjà en base ne passe jamais ici.
        verdict = publication_gate(sale)
        if not verdict.sufficient:
            refused.append(sale)
            continue
        if verdict.basis == (listing_minimum.BASIS_COURT_EMAIL,):  # écrite grâce au seul email de son tribunal
            listing_minimum.count_court_email_fallback(sale)
        _count_merge(NEW_SALE)
        ensure_room_bedroom_consistency(sale)
        existing_by_key[sale.id or sale.source_url] = sale
        resolved[sale.source_url] = sale
    settling.report()
    _record_refusals(connection, listing_minimum.refuse(refused))
    # The tombstone trigger sees the resolved url/date, so the check belongs after the resolution.
    return drop_retired(connection, list(resolved.values()), sales)

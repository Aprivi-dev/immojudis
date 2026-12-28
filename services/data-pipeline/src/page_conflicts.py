"""Les pages d'une vente qui se contredisent : chacune la masque jusqu'à une lecture sans conflit, ou sa disparition.

La vente réunie ne se juge pas elle-même : réécrite sans page nouvelle, elle garde le verdict de ses pages. Ce que ses
sources ont de contradictoire entre elles se rejuge à chaque écriture (``src.admission.quarantine_reason``).
"""

from __future__ import annotations

import logging
import time
from collections.abc import Mapping
from copy import deepcopy
from datetime import datetime, timedelta
from typing import Any

from src.admission import FIXED_PRICE_CONFLICT, page_conflict, quarantine_reason
from src.base_reads import read_in_full, was_reread
from src.models import AuctionSale
from src.normalize import normalize_sale
from src.sale_procedure import classify_sale_procedure
from src.source_readings import (
    Exchange,
    ReadAhead,
    SourceKey,
    has_several_sources,
    last_check,
    last_pages,
    page_content,
    page_found_at,
    read_ahead,
    set_accepted_date_aside,
    shows_another_sale,
)
from src.timestamps import aware_timestamp
from src.tribunal import fill_tribunal

LOGGER = logging.getLogger(__name__)

Pages = Mapping[SourceKey, Mapping[str, Any] | None]
Verdict = tuple[str | None, dict[str, Any] | None]  # (motif du conflit, procédure de vente)

MASK_KEY = "source_identity_mismatch"
EVIDENCE_KEY = "publication_conflict_evidence"
# Une ligne d'avant ne dit pas toujours quelle page se contredisait : celle-ci peut l'être.
_UNATTRIBUTED = "unattributed_page_conflict"
# Une fiche masquée est relue à chaque collecte tant que sa source la montre (``src.freshness.detail_is_fresh``).
UNREAD_PAGE_LIMIT = timedelta(days=7)
# Les autres écrivains renoncent au verrou après 15 secondes. Une vente commencée se juge jusqu'au bout : chaque lot en
# règle donc au moins une, même si le jugement fait d'avance échoue à chaque passage.
JUDGING_SECONDS_UNDER_LOCK = 1.0
_UNDESCRIBED_SINCE = "undescribed_since"


def carry_page_conflicts(
    result: AuctionSale, existing: AuctionSale, incoming: AuctionSale, exchange: Exchange
) -> tuple[list[SourceKey], list[SourceKey]]:
    """Écrit sur ``result`` les pages en conflit de ``existing``, mises à jour des pages que cette lecture apporte.

    Rend les pages qui se contredisaient et que leur source ne montre plus, puis celles dont l'ancien texte ne compte
    plus faute de description depuis ``UNREAD_PAGE_LIMIT``.
    """
    known = conflicts = _known_conflicts(existing)
    if known is None:
        _hold_as_before(result, existing, exchange)
        return [], []
    corrected, outdated = set(), []
    judged = _judged(_pages_to_judge(incoming, exchange.pages_read))
    for key, raw in exchange.pages_read.items():
        reason, sale_procedure = page_conflict(incoming), incoming.sale_procedure
        if judged is None:
            reason = reason or _UNATTRIBUTED
        elif key in judged:
            reason, sale_procedure = judged[key]
        if reason:
            conflicts = [*_without(conflicts, key), _conflict(key, reason, raw, sale_procedure)]
        elif raw is not None and was_reread(raw):
            corrected.add(key)
            others = _without(conflicts, key)
            held = [] if read_in_full(raw) else (
                [item for item in conflicts if item not in others] or _unrecorded_conflict(existing, key)
            )
            waiting = _still_undescribed(held, last_check(incoming.raw_payload, key))
            if held and not waiting:
                outdated.append(key)
            conflicts = [*others, *waiting]
    main, gone = (existing.source_url, existing.source_name), []
    if main in corrected:
        now = last_check(incoming.raw_payload, main)
        # Son propre conflit, gardé faute de description, ne cède pas à elle-même.
        yielding = [item for item in _without(conflicts, main) if _yields_to_main(item, result.raw_payload, now)]
        conflicts = [item for item in conflicts if item not in yielding]
        # Le texte d'une annonce remplacée par une autre ne se contredisait pas.
        gone = [(item["source_url"], item["source_name"]) for item in yielding
                if item["reason"] not in (FIXED_PRICE_CONFLICT, MASK_KEY)]
    listed = known or conflicts or EVIDENCE_KEY in existing.raw_payload
    for name in (MASK_KEY, EVIDENCE_KEY):
        result.raw_payload.pop(name, None)
    if conflicts:
        result.raw_payload[MASK_KEY] = True
    if listed:
        # Vide, la liste reste : une preuve ancienne gardée dans une observation ne masque pas la vente de nouveau.
        result.raw_payload[EVIDENCE_KEY] = {"pages": conflicts}
    return gone, outdated


def _hold_as_before(result: AuctionSale, existing: AuctionSale, exchange: Exchange) -> None:
    """Vente d'avant, pas encore jugée : elle reste masquée sous son ancienne preuve, et le passage suivant la juge."""
    evidence = existing.raw_payload.get(EVIDENCE_KEY)
    evidence = dict(evidence) if isinstance(evidence, Mapping) else {}
    if any(shows_another_sale(page) for page in exchange.pages_read.values()):
        # Cette fiche-là ne remplace pas l'observation de la page : seule la preuve s'en souvient.
        evidence["reason"] = MASK_KEY
    result.raw_payload.update({MASK_KEY: True, EVIDENCE_KEY: evidence})


def judge_new_pages(sale: AuctionSale) -> None:
    """Avant la transaction : les verdicts dont la fusion de cette lecture aura besoin."""
    if sale.id is None:  # une vente déjà écrite ne fait que se réécrire
        _judged(_pages_to_judge(sale, last_pages(sale)))


def judge_former_row(row: AuctionSale) -> None:
    """Avant la transaction : les verdicts des pages gardées d'une vente masquée d'avant."""
    _known_conflicts(set_accepted_date_aside(row))


def _pages_to_judge(incoming: AuctionSale, pages: Pages) -> Pages:
    """Une page seule et sans conflit se juge sur la vente entrante."""
    return pages if has_several_sources(incoming) or page_conflict(incoming) else {}


def _judged(pages: Pages) -> dict[SourceKey, Verdict] | None:
    """Le verdict de chaque page au contenu connu ; ``None`` si le temps permis sous le verrou est épuisé."""
    ahead = read_ahead() or ReadAhead()
    contents = {key: page_content(key, page) for key, page in pages.items() if page is not None}
    missing = [key for key, content in contents.items() if content not in ahead.verdicts]
    if missing and ahead.seconds_left <= 0:
        return None
    started = time.monotonic()
    for key in missing:
        ahead.verdicts[contents[key]] = _verdict(key, pages[key])
    ahead.seconds_left -= time.monotonic() - started
    return {key: ahead.verdicts[content] for key, content in contents.items()}


def _unrecorded_conflict(existing: AuctionSale, key: SourceKey) -> list[dict[str, Any]]:
    """Le conflit de la dernière lecture gardée d'une page : la première écriture d'une vente masquée ne le note pas."""
    if not quarantine_reason(existing) or (page := last_pages(existing).get(key)) is None:
        return []
    judged = _judged({key: page})
    reason, sale_procedure = judged[key] if judged is not None else (_UNATTRIBUTED, None)
    return [_conflict(key, reason, page, sale_procedure)] if reason else []


def _still_undescribed(conflicts: list[dict[str, Any]], read_at: datetime | None) -> list[dict[str, Any]]:
    """Les conflits d'une page relue sans sa description : elle ne prouve pas la correction, sauf si cela dure.

    Une maintenance ne lève donc rien ; une source qui ne donne jamais de description ne masque pas pour toujours.
    """
    dated = [(item, aware_timestamp(item.get(_UNDESCRIBED_SINCE)) or read_at) for item in conflicts]
    return [
        {**item, _UNDESCRIBED_SINCE: since.isoformat() if since else None} for item, since in dated
        if not (since and read_at and read_at - since > UNREAD_PAGE_LIMIT)
    ]


def _yields_to_main(item: Mapping[str, Any], payload: Mapping[str, Any], now: datetime | None) -> bool:
    """La source principale, relue sans conflit, l'emporte sur un prix fixe lu ailleurs et sur une page disparue."""
    if item["reason"] == FIXED_PRICE_CONFLICT:
        return True
    read_at = _last_seen(item, payload)
    return bool(now and read_at and now - read_at > UNREAD_PAGE_LIMIT)


def _last_seen(item: Mapping[str, Any], payload: Mapping[str, Any]) -> datetime | None:
    if "seen_at" in item:
        # Ouvrir la fiche d'une autre annonce n'est pas une lecture : la dernière preuve de lecture est plus ancienne.
        return aware_timestamp(item["seen_at"])
    url, source_name = item["source_url"], item["source_name"]
    if not source_name:
        check = (payload.get("source_checks") or {}).get(url)
        source_name = check.get("source_name") if isinstance(check, Mapping) else None
    return last_check(payload, (url, source_name or ""))


def _known_conflicts(sale: AuctionSale) -> list[dict[str, Any]] | None:
    """Les pages en conflit de la vente ; ``None`` pour une vente d'avant que le temps permis n'a pas laissé juger."""
    evidence, mask = sale.raw_payload.get(EVIDENCE_KEY), sale.raw_payload.get(MASK_KEY)
    evidence = evidence if isinstance(evidence, Mapping) else {}
    if isinstance(evidence.get("pages"), list):
        return evidence["pages"]
    pages = last_pages(sale)
    if not mask or isinstance(mask, Mapping):
        # Vente nouvelle, jamais réunie à une ligne : la preuve est encore celle que le collecteur a laissée.
        return [_conflict(key, MASK_KEY, page) for key, page in pages.items() if shows_another_sale(page)]
    if MASK_KEY in (evidence.get("reason"), *sale.quality_flags):
        # La fiche d'une autre annonce n'est pas toujours gardée : toutes les pages sont en cause.
        seen_at = sale.last_seen_at.isoformat() if sale.last_seen_at else None
        return [{**_conflict(key, _UNATTRIBUTED), "seen_at": seen_at} for key in pages]
    judged = _judged(pages)
    if judged is None:
        return None
    verdicts = {key: judged.get(key, (_UNATTRIBUTED, None)) for key in pages}
    return [_conflict(key, reason, pages[key], procedure) for key, (reason, procedure) in verdicts.items() if reason]


def _verdict(key: SourceKey, raw: Mapping[str, Any]) -> Verdict:
    """La page sans ce que la collecte y a repris de la vente enregistrée, ni ce qu'une autre page y a ajouté."""
    if shows_another_sale(raw):
        return MASK_KEY, None
    try:
        page = normalize_sale({**deepcopy(dict(raw)), "source_url": key[0], "source_name": key[1]})
        fill_tribunal(page)
        classify_sale_procedure(page)
    except Exception:  # noqa: BLE001 - une page illisible reste en cause, sans arrêter la publication
        LOGGER.warning("Unreadable source page kept as a possible conflict source_name=%s", key[1])
        return _UNATTRIBUTED, None
    return page_conflict(page), page.sale_procedure


def _conflict(
    key: SourceKey, reason: str, page: Mapping[str, Any] | None = None, sale_procedure: Mapping[str, Any] | None = None
) -> dict[str, Any]:
    conflict = {"source_url": key[0], "source_name": key[1], "reason": reason, "sale_procedure": sale_procedure}
    if shows_another_sale(page):
        found_at = page_found_at(page)
        conflict["seen_at"] = found_at.isoformat() if found_at else None
    return conflict


def _without(conflicts: list[dict[str, Any]], key: SourceKey) -> list[dict[str, Any]]:
    # Une adresse sans observation n'a pas de source connue : toute lecture de cette page la concerne.
    return [item for item in conflicts if (item["source_url"], item["source_name"]) not in (key, (key[0], ""))]

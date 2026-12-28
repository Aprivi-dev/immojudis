"""Le texte publié d'une vente réunie : le plus complet de ceux que ses pages donnent à leur dernière lecture."""

from __future__ import annotations

from collections.abc import Collection, Iterable

from src.base_reads import read_in_full
from src.dedupe import with_merged_source
from src.enrichment.extract_structured import page_description, record_source_description
from src.models import AuctionSale
from src.personal_data import redact_email_addresses, redact_personal_text
from src.source_readings import Exchange, SourceKey
from src.source_text import section_name, without_section

_TEXT = "source_description"


def keep_fuller_text(copy: dict, former_copies: Iterable) -> None:
    """Une page lue en partie garde le texte de sa dernière lecture complète."""
    former = next((item for item in _copies(former_copies) if item.get("source_url") == copy["source_url"]), None)
    if former and (text := page_description(former["raw_payload"])):
        copy["raw_payload"][_TEXT] = text


def withdraw_page_text(result: AuctionSale, page: SourceKey, incoming: AuctionSale, exchange: Exchange) -> None:
    """Le texte d'une page que sa source ne montre plus quitte la vente ; l'observation et l'adresse restent."""
    url, source_name = page
    result.raw_text = without_section(
        result.raw_text, section_name(url, source_name, result.observations, result.source_url)
    )
    identity = {"source_name": source_name, "source_url": url}
    # Une copie sans texte, plutôt qu'aucune : l'enrichissement lirait sinon la page dans son observation.
    result.raw_payload["merged_sources"] = with_merged_source(
        result.raw_payload.get("merged_sources"), {**identity, "raw_payload": identity}
    )
    given = [reading.facts for reading in exchange.others]
    elsewhere = [incoming.description, *(facts.description for facts in given if facts.source_url != url)]
    withdrawn = [facts.description for facts in given if facts.source_url == url]
    if result.description in withdrawn and result.description not in elsewhere:
        result.description = next(filter(None, elsewhere), None)


def settle_source_description(
    result: AuctionSale, existing: AuctionSale, incoming: AuctionSale, outdated: Collection[SourceKey]
) -> None:
    """Refait le texte publié, sans celui qu'une page donnait et ne donne plus, ni l'ancien texte des ``outdated``."""
    payload, stored, urls = result.raw_payload, existing.raw_payload, {url for url, _ in outdated}
    is_main = (incoming.source_url, incoming.source_name) == (existing.source_url, existing.source_name)
    if is_main and stored.get(_TEXT) and not read_in_full(incoming.raw_payload):
        # Une vignette apporte le texte lu en base au début du passage : une autre page a pu être corrigée depuis.
        payload[_TEXT] = stored[_TEXT]
    if (existing.source_url, existing.source_name) in outdated:
        payload.pop(_TEXT, None)
    if urls and payload.get("merged_sources"):
        payload["merged_sources"] = [
            {**copy, "raw_payload": {key: value for key, value in copy["raw_payload"].items() if key != _TEXT}}
            if copy.get("source_url") in urls else copy
            for copy in _copies(payload["merged_sources"])
        ]
    if _published(payload.get(_TEXT)) in _texts(stored) - _texts(payload):
        del payload[_TEXT]
    record_source_description(result)


def _copies(entries: Iterable | None) -> list[dict]:
    return [item for item in entries or [] if isinstance(item, dict) and isinstance(item.get("raw_payload"), dict)]


def _texts(payload: dict) -> set[str]:
    texts = (page_description(item["raw_payload"]) for item in _copies(payload.get("merged_sources")))
    return {_published(text) for text in texts if text}


def _published(text: str | None) -> str | None:
    """Le texte tel que la vente l'enregistre : celui d'une page ne s'y compare que sous cette forme."""
    return redact_email_addresses(redact_personal_text(text))

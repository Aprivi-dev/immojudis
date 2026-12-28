"""Relectures successives d'une même vente par plusieurs sources, sur la vraie chaîne de la collecte.

``Catalogue`` garde la ligne d'une vente comme la base la rend (JSON) et rejoue, à chaque lecture d'une page, la reprise
de l'enrichissement connu, la preuve de lecture, la normalisation et la fusion. Données fictives.
"""

from __future__ import annotations

import json
from copy import deepcopy
from datetime import UTC, datetime, timedelta
from typing import Any

from src.base_reads import PAGE_DESCRIBED_KEY
from src.freshness import record_source_checks
from src.known_enrichment import preserve_known_enrichment_payloads
from src.models import AuctionSale
from src.normalize import normalize_sale
from src.personal_data import redact_storage_row
from src.publication_identity import conflicting_identity, merge_revision
from src.sale_finalization import finalize_sale_for_app
from src.source_detail import prepare_source_revision
from src.source_readings import remember_reading

ALPHA = "https://avoventes.fr/enchere/1001"
BETA = "https://www.licitor.com/annonce/1/2/vente/1002.html"
SOURCES = {ALPHA: "avoventes", BETA: "licitor"}
# Audiences relatives au jour du test : une date trop lointaine est écartée comme invraisemblable.
TODAY = datetime.now(UTC).replace(hour=8, minute=0, second=0, microsecond=0)
START = TODAY - timedelta(days=60)
MONTHS = ("janvier", "février", "mars", "avril", "mai", "juin", "juillet", "août", "septembre", "octobre", "novembre",
          "décembre")


def hearing(days: int) -> str:
    """L'audience dans ``days`` jours, écrite comme sur une page."""
    date = TODAY + timedelta(days=days)
    return f"{date.day} {MONTHS[date.month - 1]} {date.year} à 14h00"


def day_in(days: int) -> str:
    return (TODAY + timedelta(days=days)).date().isoformat()


def page(url: str, **facts: Any) -> dict[str, Any]:
    """Une fiche lue en entier. Un fait à ``None`` est absent de la page."""
    raw = {
        "source_name": SOURCES.get(url, "avoventes"),
        "source_url": url,
        "title": "Appartement Les Tilleuls",
        "city": "Villeneuve",
        "postal_code": "99100",
        "address": "12 rue des Tilleuls, 99100 Villeneuve",
        "starting_price_eur": "100000",
        "sale_date": hearing(30),
        "documents": [],
        "raw_text": f"Annonce {SOURCES.get(url, 'avoventes')}",
        "source_blocks": {},
        "source_detail_status": "complete",
        **facts,
    }
    if raw["source_detail_status"] == "complete" and raw.get("description"):
        raw[PAGE_DESCRIBED_KEY] = True
    return {key: value for key, value in raw.items() if value is not None}


class Catalogue:
    def __init__(self) -> None:
        self.row: dict[str, Any] | None = None
        self.hours = 0

    def reading(self, raw: dict[str, Any]) -> AuctionSale:
        """La vente entrante, telle que la collecte la présente à la publication."""
        self.hours += 12
        raw = {**deepcopy(raw), "_checkpoint_checked_at": (START + timedelta(hours=self.hours)).isoformat()}
        known = {url: self.row for url in self.row["source_urls"]} if self.row else {}
        preserve_known_enrichment_payloads([raw], known)
        record_source_checks([raw], known)
        sale = normalize_sale(raw)
        remember_reading(sale)
        return sale

    def stored(self) -> AuctionSale:
        return AuctionSale.model_validate(deepcopy(self.row))

    def store(self, sale: AuctionSale) -> AuctionSale:
        self.row = json.loads(json.dumps(redact_storage_row(sale.to_storage_dict(exclude_none=False)), default=str))
        return self.stored()

    def read(self, raw: dict[str, Any]) -> AuctionSale:
        incoming = self.reading(raw)
        if self.row is None:
            return self.store(incoming)
        existing = self.stored()
        assert not conflicting_identity(existing, incoming)
        return self.store(merge_revision(existing, incoming))

    def reread_detail(self, raw: dict[str, Any]) -> AuctionSale:
        """La tâche ``source_detail`` relit une page de la vente."""
        self.hours += 5
        raw = {**deepcopy(raw), "_checkpoint_checked_at": (START + timedelta(hours=self.hours)).isoformat()}
        return self.store(prepare_source_revision(self.stored(), raw))

    def lose_reading(self, url: str) -> None:
        """Ligne d'avant : la page a été relue avec un autre contenu, sans que l'observation suive."""
        self.hours += 1
        self.row["raw_payload"]["source_checks"][url].update(
            fingerprint="autre contenu", checked_at=(START + timedelta(hours=self.hours)).isoformat()
        )
        self.row["raw_payload"].pop("source_checks_by_source", None)
        for item in self.row["observations"]:
            if item["source_url"] == url:
                item.pop("reading", None)

    def settle_documents(self) -> None:
        """La file des pièces est passée : analyse écrite, changement de source absorbé."""
        payload = self.row["raw_payload"]
        payload.update(document_analysis={"profiles": []}, document_facts_version="v-test", source_content_changed=False)
        for key in ("source_content_changed_at", "source_content_change_reason", "source_operational_changed"):
            payload.pop(key, None)


class Published(Catalogue):
    """La collecte entière : la procédure de vente, que la rétention et le site lisent d'abord, est écrite avant la fusion."""

    def reading(self, raw: dict[str, Any]) -> AuctionSale:
        sale = super().reading(raw)
        finalize_sale_for_app(sale, geocode=False)
        return sale


def day(sale: AuctionSale) -> str | None:
    return sale.sale_date.date().isoformat() if sale.sale_date else None


def pdf(url: str, label: str) -> dict[str, str]:
    return {"label": label, "url": url, "type": "pdf"}

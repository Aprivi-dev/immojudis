"""Une vente réunie entre plusieurs sources, publiée deux fois par passage contre un vrai PostgreSQL.

La publication anticipée calcule score, drapeaux et procédure sur la page qui vient d'être lue ; la publication finale
les refait sur la vente entière. Sans le même calcul dès la fusion, la seconde réécrivait la vente à chaque passage.
Chaque test crée sa propre base (``PIPELINE_TEST_DB_URL``), supprimée ensuite.
"""

from __future__ import annotations

import copy
import socket
from collections.abc import Iterator
from datetime import timedelta
from typing import Any

import pytest
from merged_sale_rounds import ALPHA, BETA, START, page, pdf
from test_base_echo_postgres import Base
from test_base_echo_postgres import base as base  # la même base jetable, table et déclencheurs compris

from src import base_reads, publication_identity
from src.admission import MAIN_SOURCE_LOTS_KEY, MULTI_LOT_QUARANTINE, quarantine_reason
from src.catalogue_readiness import apply_catalogue_readiness
from src.final_publication import describe_changes, sale_fingerprint
from src.freshness import record_source_checks
from src.known_enrichment import preserve_known_enrichment_payloads
from src.models import AuctionSale
from src.normalize import normalize_sale
from src.sale_finalization import derive_sale_facts, finalize_sale_for_app
from src.source_readings import remember_reading
from src.storage import supabase_client as storage

SHARED = {"tribunal": "Tribunal Judiciaire de Dax", "department": "40", "postal_code": "40100", "city": "Dax",
          "address": "12 rue des Tilleuls, 40100 Dax", "property_type": "Maison"}
RICH = page(
    BETA, **SHARED, title="Une maison", surface_m2=120,
    description="Maison à usage d'habitation de 120 m², libre de toute occupation, avec jardin de 600 m².",
    raw_text="Maison à usage d'habitation de 120 m², libre de toute occupation, avec jardin de 600 m². Vente sur saisie "
    "immobilière au tribunal judiciaire de Dax.",
    documents=[pdf(f"{BETA}/cahier.pdf", "Cahier des conditions de vente")],
    source_blocks={"bien": "maison avec jardin"},
)
POOR = page(
    ALPHA, **SHARED, title="Maison",
    description="Présence d'amiante et de plomb. Servitude de passage.",
    raw_text="Présence d'amiante et de plomb. Servitude de passage. Consignation 3000 euros.",
    source_blocks={"bien": "cadastre section AB 12"},
)


class Passages:
    def __init__(self, base: Base):
        self.base, self.count = base, 0

    def prepare(self, raw: dict[str, Any]) -> AuctionSale:
        """Lecture des ventes connues, puis la page, préparée comme à la publication anticipée."""
        self.count += 1
        base_reads.reset()
        raw = copy.deepcopy(raw) | {"_checkpoint_checked_at": (START + timedelta(hours=12 * self.count)).isoformat()}
        known = storage.fetch_known_sale_details(source_urls=[raw["source_url"]], include_enrichment_payload=True)
        preserve_known_enrichment_payloads([raw], known)
        record_source_checks([raw], known)
        raw.pop("_checkpoint_checked_at")
        sale = normalize_sale(raw)
        remember_reading(sale)
        finalize_sale_for_app(sale, geocode=False)
        derive_sale_facts(sale)
        return sale

    def write(self, sale: AuctionSale) -> None:
        shown = storage.upsert_sales_to_supabase([sale])
        assert shown == (0 if quarantine_reason(sale) else 1)

    def early(self, sale: AuctionSale) -> str:
        self.write(sale)
        apply_catalogue_readiness(sale)
        return sale_fingerprint(sale)

    def final(self, sale: AuctionSale, early: str | None) -> dict[str, int]:
        """Les champs qui font réécrire la vente à la publication finale."""
        finalize_sale_for_app(sale, geocode=False)
        changes = describe_changes([(early, sale_fingerprint(sale))])
        if early is None or changes["changed"]:
            self.write(sale)
        return changes["changed_fields"]

    def run(self, raw: dict[str, Any]) -> dict[str, int]:
        sale = self.prepare(raw)
        return self.final(sale, self.early(sale))

    def row(self) -> dict[str, Any]:
        [(row,)] = self.base.other_writer.execute("select to_jsonb(s) from public.auction_sales s").fetchall()
        return row


def _without_times(value: Any) -> Any:
    """La ligne sans ses heures d'écriture et de contrôle."""
    if isinstance(value, dict):
        return {key: _without_times(item) for key, item in value.items()
                if key not in {"id", "last_run_id"} and not key.endswith("_at")}
    return [_without_times(item) for item in value] if isinstance(value, list) else value


@pytest.fixture
def passages(base) -> Iterator[Passages]:
    yield Passages(base)


@pytest.mark.parametrize("order", [(RICH, POOR), (POOR, RICH)], ids=["riche_principale", "riche_secondaire"])
def test_a_sale_of_two_sources_is_written_once_per_run(passages, order) -> None:
    for raw in order:
        passages.run(raw)

    changes = [passages.run(raw) for raw in order * 3]

    assert changes == [{}] * len(changes)


def test_the_page_alone_flag_leaves_with_the_documents_of_another_source(passages) -> None:
    for raw in (RICH, POOR, RICH, POOR):
        passages.run(raw)

    row = passages.row()
    assert row["documents"] and "source_page_only" not in row["quality_flags"]


def test_a_sale_of_one_source_is_left_as_its_page_gave_it(passages, monkeypatch) -> None:
    def refused(_sale: AuctionSale) -> None:
        raise AssertionError("vente à source unique recalculée sous le verrou")

    monkeypatch.setattr(publication_identity, "settle_merged_facts", refused)
    assert [passages.run(RICH) for _ in range(3)] == [{}] * 3


def test_a_run_cut_after_its_early_write_ends_as_a_whole_run(passages) -> None:
    for raw in (RICH, POOR, RICH, POOR, RICH):
        passages.run(raw)
    whole = _without_times(passages.row())
    passages.run(POOR)
    next_whole = _without_times(passages.row())

    passages.early(passages.prepare(RICH))  # coupé : aucune publication finale
    assert _without_times(passages.row()) == whole
    passages.run(POOR)
    assert _without_times(passages.row()) == next_whole


def test_a_sale_left_out_of_the_time_of_its_batch_ends_in_the_same_state(passages, monkeypatch) -> None:
    def state() -> dict[str, Any]:
        row = _without_times(passages.row())
        assert row["raw_payload"][MAIN_SOURCE_LOTS_KEY] is None and row["status"] == "upcoming"
        return row

    order = (RICH, POOR) * 3
    for raw in order:
        passages.run(raw)
    settled = {}
    for raw in (RICH, POOR):
        assert passages.run(raw) == {}
        settled[raw["source_url"]] = state()

    monkeypatch.setattr(publication_identity, "SETTLING_SECONDS_PER_BATCH", 0.0)
    for raw in (RICH, POOR) * 2:
        assert passages.run(raw)  # la publication finale la réécrit
        assert state() == settled[raw["source_url"]]


ONE_HOUSE = "Maison à usage d'habitation de 120 m² avec jardin de 600 m², libre de toute occupation, dépendances et garage."


def _house(url: str, description: str) -> dict[str, Any]:
    return page(url, **SHARED, title="Maison", surface_m2=120, description=description, raw_text=description)


@pytest.mark.parametrize("seconds", [publication_identity.SETTLING_SECONDS_PER_BATCH, 0.0], ids=["calculée", "reportée"])
@pytest.mark.parametrize(
    ("main", "other", "verdict"),
    [
        ("Maison de 120 m².", ONE_HOUSE + " La vente est réalisée en deux lots.", None),
        ("Maison vendue en deux lots.", ONE_HOUSE, MULTI_LOT_QUARANTINE),
    ],
    ids=["principale_un_bien", "principale_deux_lots"],
)
def test_the_main_source_alone_says_whether_a_sale_has_several_lots(
    passages, monkeypatch, main, other, verdict, seconds
) -> None:
    monkeypatch.setattr(publication_identity, "SETTLING_SECONDS_PER_BATCH", seconds)
    status = "quarantined" if verdict else "upcoming"

    def assert_judged() -> None:
        row = passages.row()
        assert (row["raw_payload"][MAIN_SOURCE_LOTS_KEY], row["status"]) == (verdict, status)

    pages = _house(ALPHA, main), _house(BETA, other)
    passages.run(pages[0])
    for raw in (pages[1], *pages, *pages):
        sale = passages.prepare(raw)
        early = passages.early(sale)
        assert_judged()
        passages.final(sale, early)
        assert_judged()

    # Les pièces, puis le modèle, réécrivent la vente telle que la base la rend.
    for found in ({"document_facts_version": "v-test"}, {"llm_display_description": other}):
        base_reads.reset()
        sale = AuctionSale.model_validate(passages.row())
        sale.raw_payload.update(found)
        passages.final(sale, None)
        assert passages.row()["raw_payload"].items() >= found.items()
        assert_judged()


def test_no_network_call_is_made_while_the_rows_are_locked(passages, monkeypatch) -> None:
    passages.run(RICH)
    sale = passages.prepare(POOR)
    settle, calls = publication_identity.settle_merged_facts, []

    def without_network(merged: AuctionSale) -> None:
        with monkeypatch.context() as patch:
            for name in ("create_connection", "getaddrinfo"):
                patch.setattr(socket, name, lambda *_args, **_kwargs: pytest.fail("appel réseau sous le verrou"))
            settle(merged)
        calls.append(merged.source_url)

    monkeypatch.setattr(publication_identity, "settle_merged_facts", without_network)
    passages.early(sale)

    assert calls == [BETA]


def test_a_value_decided_during_the_run_is_not_recomputed_from_the_pages(passages) -> None:
    """Un relecteur change la surface et l'occupation entre la lecture et l'écriture : ses valeurs restent."""
    for raw in (RICH, POOR, RICH, POOR):
        passages.run(raw)
    sale = passages.prepare(POOR)
    passages.base.other_writer.execute(
        """update public.auction_sales set surface_m2=131, app_surface_m2=131, app_surface_kind='declared',
           surface_source='declared', surface_confidence=0.9, occupancy_status='rented', updated_at=now()"""
    )

    passages.early(sale)

    row = passages.row()
    assert (row["surface_m2"], row["app_surface_m2"], row["occupancy_status"]) == (131, 131, "rented")


def test_the_facts_of_merged_sales_are_derived_within_the_time_of_the_batch(monkeypatch, caplog) -> None:
    """Horloge factice : 2 secondes par vente, 5 par lot. La troisième commence encore, les suivantes attendent."""
    clock, settled = [100.0], []

    def two_seconds(sale: AuctionSale) -> None:
        settled.append(sale.source_url)
        clock[0] += 2

    monkeypatch.setattr(publication_identity.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(publication_identity, "settle_merged_facts", two_seconds)

    for _batch in range(2):
        settled.clear()
        settling = publication_identity._SettlingTime()
        for number in range(6):
            settling.settle(AuctionSale(source_name="licitor", source_url=f"https://example.test/{number}"))
        with caplog.at_level("INFO"):
            settling.report()
        assert settled == [f"https://example.test/{number}" for number in range(3)]
        assert caplog.messages[-1] == "Merged facts left to the final publication sales=3"

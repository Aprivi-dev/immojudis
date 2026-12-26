"""Publication finale d'une collecte : seule une vente changée depuis la publication anticipée est réécrite."""

from __future__ import annotations

import copy
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

import pytest

from src import main
from src.models import AuctionSale
from src.normalize import normalize_sale
from src.sale_finalization import finalize_sale_for_app
from src.sale_procedure import classify_sale_procedure

URL = "https://avoventes.fr/enchere/4242"


def _sale(**facts: Any) -> AuctionSale:
    """Vente finalisée comme à la publication anticipée. Données fictives."""
    text = "Tribunal judiciaire de Tarbes. Sur saisie immobilière, une maison de quatre pièces avec jardin et garage."
    sale = normalize_sale({
        "source_name": "avoventes", "source_url": URL, "title": "Maison", "description": text, "raw_text": text,
        "city": "Tarbes", "postal_code": "65000", "department": "65", "address": "12 rue des Tilleuls, 65000 Tarbes",
        "starting_price_eur": "50000", "sale_date": (datetime.now(UTC) + timedelta(days=40)).isoformat(),
        "documents": [{"url": f"{URL}/cahier.pdf", "label": "Cahier des conditions de vente"}],
        "source_blocks": {"description": text}, **facts,
    })
    finalize_sale_for_app(sale, geocode=False)
    return sale


def _changed(before: dict[str, str], sale: AuctionSale) -> bool:
    return main._sales_changed_since_publication([sale], before) == [sale]


def _another(value: Any) -> Any:
    """Une valeur différente, du même genre."""
    match value:
        case bool():
            return not value
        case int() | float() | Decimal():
            return value + 1
        case datetime():
            return value + timedelta(minutes=1)
        case list():
            return [*value, "ajout"]
        case dict():
            return {**value, "ajout": 1}
        case _:
            return f"{value or ''} autre"


@pytest.mark.parametrize("field", list(AuctionSale.model_fields))
def test_a_change_of_any_stored_field_is_published_again(field: str) -> None:
    sale = _sale()
    # Les contacts internes partent dans leur propre table ; tout le reste est dans la ligne écrite.
    assert {*sale.to_storage_dict(exclude_none=False), "internal_contacts"} == set(AuctionSale.model_fields)
    published = main._sale_publication_fingerprints([sale])
    assert not _changed(published, sale)

    changed = sale.model_copy(update={field: _another(getattr(sale, field))})

    assert _changed(published, changed)


def _leaves(value: Any, path: tuple[Any, ...] = ()) -> list[tuple[Any, ...]]:
    if isinstance(value, dict) and value:
        return [leaf for key, item in value.items() for leaf in _leaves(item, (*path, key))]
    if isinstance(value, list) and value:
        return [leaf for index, item in enumerate(value) for leaf in _leaves(item, (*path, index))]
    return [path]


def _with_other_leaf(value: Any, path: tuple[Any, ...]) -> Any:
    changed = copy.deepcopy(value)
    parent = changed
    for key in path[:-1]:
        parent = parent[key]
    parent[path[-1]] = _another(parent[path[-1]])
    return changed


def test_only_the_time_of_the_procedure_check_is_ignored() -> None:
    """Chaque feuille de la vente finalisée, une par une, dans les colonnes comme dans leurs copies."""
    sale = _sale()
    published = main._sale_publication_fingerprints([sale])

    ignored = set()
    for field in ("sale_procedure", "raw_payload", "score_factors", "documents", "premium_readiness_factors"):
        value = getattr(sale, field)
        for path in _leaves(value, ()):
            if not _changed(published, sale.model_copy(update={field: _with_other_leaf(value, path)})):
                ignored.add((field, *path))

    procedure_times = {
        ("verification", "verified_at"),
        *(
            ("verification", "regulatory_sources", index, "checked_at")
            for index in range(len(sale.sale_procedure["verification"]["regulatory_sources"]))
        ),
    }
    assert len(procedure_times) > 1
    assert ignored == {
        (*copy_of, *path)
        for copy_of in (
            ("sale_procedure",), ("raw_payload", "sale_procedure"), ("raw_payload", "source_blocks", "sale_procedure"),
        )
        for path in procedure_times
    }


def test_the_same_key_elsewhere_still_counts() -> None:
    sale = _sale()
    sale.raw_payload["document_analysis"] = {"cache_proof": {"verified_at": "2026-12-01T00:00:00+00:00"}}
    published = main._sale_publication_fingerprints([sale])

    sale.raw_payload["document_analysis"]["cache_proof"]["verified_at"] = "2026-12-02T00:00:00+00:00"

    assert _changed(published, sale)


def test_finalizing_an_unchanged_sale_again_does_not_publish_it_again() -> None:
    sale = _sale()
    published = main._sale_publication_fingerprints([sale])
    first_check = sale.sale_procedure["verification"]["verified_at"]

    finalize_sale_for_app(sale, geocode=False)

    assert sale.sale_procedure["verification"]["verified_at"] != first_check
    assert not _changed(published, sale)

    sale.latitude, sale.longitude = Decimal("43.23"), Decimal("0.07")
    finalize_sale_for_app(sale, geocode=False)
    assert _changed(published, sale)


def test_a_procedure_flag_that_still_holds_keeps_its_place() -> None:
    sale = AuctionSale(source_name="avoventes", source_url=URL)
    classify_sale_procedure(sale)
    sale.quality_flags.append("missing_gps")
    classify_sale_procedure(sale)
    assert sale.quality_flags == ["sale_procedure_unverified", "missing_gps"]

    sale.description = "Vente au tribunal judiciaire de Tarbes, à la barre."
    classify_sale_procedure(sale)
    assert sale.quality_flags == ["missing_gps"]


@pytest.fixture
def publishing_run(monkeypatch):
    """Les étapes 9 et 13 réelles, sur des écritures simulées."""
    sale = _sale()
    sale.id = "00000000-0000-4000-8000-000000000001"  # vente déjà en base, réunie à sa ligne par la publication
    run = main._PipelineRun(
        options=main.PipelineOptions(source="avoventes", upsert=True),
        settings={"pipeline_pdf_workers": 1, "pipeline_llm_workers": 1}, run_id="run-1",
    )
    run.canonical_sales = [sale]
    writes: list[str] = []
    for name in ("record_sale_decisions", "ensure_catalogue_lock_held", "warm_image_validations",
                 "update_run_progress_in_supabase", "finish_run_in_supabase"):
        monkeypatch.setattr(main, name, lambda *_args, **_kwargs: None)
    monkeypatch.setattr(main, "admit_sales", lambda batch, _record: batch)
    monkeypatch.setattr(main, "upsert_sales_to_supabase", lambda sales: writes.append("ventes") or len(sales))
    monkeypatch.setattr(main, "upsert_observations_to_supabase", lambda sales: writes.append("observations") or len(sales))
    run.summary = {"stage_status": {}}
    return run, writes


def _final(run: main._PipelineRun) -> None:
    for sale in run.app_ready:
        finalize_sale_for_app(sale, geocode=False)
    main._publish_run(run)


def test_a_run_writes_an_unchanged_sale_once(publishing_run) -> None:
    run, writes = publishing_run
    main._prepare_and_publish_early(run)
    _final(run)

    assert writes == ["ventes", "observations"]
    assert run.timings["final_supabase_sales_changed"] == 0
    assert (run.upserted, run.observations_upserted, run.publication_failed) == (1, 1, False)


def test_a_new_sale_is_written_twice(publishing_run) -> None:
    """La première écriture d'une vente ne la réunit à aucune ligne : ses observations viennent de la seconde."""
    run, writes = publishing_run
    run.canonical_sales[0].id = None
    main._prepare_and_publish_early(run)
    _final(run)

    assert writes == ["ventes", "observations"] * 2


@pytest.mark.parametrize("changed", [None, 0, 1])
def test_two_listings_of_one_row_are_published_again_together_and_in_order(changed: int | None) -> None:
    """Seule l'empreinte de la dernière reste : la première paraît changée, et l'écrire seule écraserait la dernière."""
    pair = [_sale(starting_price_eur="90000"), _sale(starting_price_eur="80000")]
    other = _sale(source_url=f"{URL}1")
    published = main._sale_publication_fingerprints([*pair, other])
    if changed is not None:
        pair[changed].description = "Une maison avec un étage."

    again = main._sales_changed_since_publication([pair[0], other, pair[1]], published)

    assert [id(sale) for sale in again] == [id(sale) for sale in pair]


@pytest.mark.parametrize("targets", ["pdf_targets", "llm_targets"])
def test_a_sale_whose_documents_were_read_is_always_published_again(publishing_run, targets: str) -> None:
    run, writes = publishing_run
    main._prepare_and_publish_early(run)
    setattr(run, targets, list(run.app_ready))
    _final(run)

    assert writes == ["ventes", "observations"] * 2


def test_a_failed_early_write_is_done_again_at_the_end(publishing_run, monkeypatch) -> None:
    run, writes = publishing_run
    working = main.upsert_observations_to_supabase

    def failing(_sales):
        raise RuntimeError("observations refusées")

    monkeypatch.setattr(main, "upsert_observations_to_supabase", failing)
    main._prepare_and_publish_early(run)
    monkeypatch.setattr(main, "upsert_observations_to_supabase", working)
    _final(run)

    assert writes == ["ventes", "ventes", "observations"]

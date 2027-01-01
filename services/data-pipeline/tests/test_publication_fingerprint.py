"""Publication finale d'une collecte : seule une vente changée depuis la publication anticipée est réécrite."""

from __future__ import annotations

import copy
import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

import pytest
from test_notaires_extraction import VNI_URL, vni_payload
from test_page_identity import Base

from src import main, publication_identity
from src.config import load_settings
from src.final_publication import sale_fingerprints, sales_to_write_again
from src.models import AuctionSale
from src.normalize import normalize_sale
from src.publication_identity import resolve_publication_identities, take_merge_counts
from src.reviewed_aliases import registry_from_rows
from src.sale_finalization import finalize_sale_for_app
from src.sale_procedure import classify_sale_procedure
from src.source_readings import remember_reading
from src.sources.notaires import _merge_detail, parse_notaires_detail_json, parse_notaires_json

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
    return sales_to_write_again([sale], before) == [sale]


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
    registry = {"internal_contacts", "internal_contact_readings"}
    assert set(sale.to_storage_dict(exclude_none=False)) | registry == set(AuctionSale.model_fields)
    published = sale_fingerprints([sale])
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
    published = sale_fingerprints([sale])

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
    published = sale_fingerprints([sale])

    sale.raw_payload["document_analysis"]["cache_proof"]["verified_at"] = "2026-12-02T00:00:00+00:00"

    assert _changed(published, sale)


def test_finalizing_an_unchanged_sale_again_does_not_publish_it_again() -> None:
    sale = _sale()
    published = sale_fingerprints([sale])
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


def _notarial_sale() -> AuctionSale:
    """Annonce notariale lue par le vrai extracteur : le titre affiché ne garde rien du sien."""
    opens = datetime.now(UTC).replace(microsecond=0) + timedelta(days=40)
    description = "Appartement lumineux de trois pièces. Appartement de 80 m² en bon état, vendu libre."
    card = parse_notaires_json(json.dumps({"annonceResumeDto": [{
        "annonceId": 9000002, "typeTransaction": "VNI", "urlDetailAnnonceFr": VNI_URL, "inseeDepartement": "33",
        "communeNom": "Exempleville", "codePostal": "33000", "typeBien": "APP", "descriptionFr": description,
        "prixAffiche": 200000,
    }]}))[0]
    _merge_detail(card, parse_notaires_detail_json(vni_payload(
        descriptions=[{"langue": "fr", "descCourte": "Appartement lumineux", "descLongue": description}],
        dateDebutEncheres=opens.isoformat(), dateFinEncheres=(opens + timedelta(days=1)).isoformat(),
    ), card))
    return normalize_sale(card)


def test_a_notarial_sale_is_written_once_through_every_stage(publishing_run, monkeypatch) -> None:
    """Le titre affiché, relu par la seconde finalisation, changeait les preuves de surface de presque toutes les ventes."""
    run, writes = publishing_run
    sale = _notarial_sale()
    sale.id = "00000000-0000-4000-8000-000000000002"
    assert sale.title == "Appartement lumineux"
    run.canonical_sales = [sale]
    run.options = main.PipelineOptions(source="notaires", upsert=True, use_llm=False, heavy_enrichment=False)
    run.settings = {**load_settings(), "cadastre_enrich_enabled": False}
    monkeypatch.setattr(main, "autonomous_run_id", lambda: "run-1")  # collecte planifiée : aucun géocodage en ligne
    monkeypatch.setattr(main, "export_sales", lambda _sales: (None, None))

    main._prepare_and_publish_early(run)
    assert sale.title == "Appartement 80 m²"
    main._select_enrichment_scope(run)
    main._enrich_pdf_documents(run)
    main._enrich_with_llm(run)
    main._finalize_enriched_sales(run)
    main._apply_admission_and_reports(run)
    main._publish_run(run)

    assert run.summary["final_publication_changes"] == {
        "reworked": 0, "without_fingerprint": 0, "changed": 0, "changed_fields": {},
    }
    assert writes == ["ventes", "observations"]


def _in_database_order(value: Any) -> Any:
    """Les clés comme ``jsonb`` les rend : les plus courtes d'abord."""
    if isinstance(value, dict):
        return {key: _in_database_order(value[key]) for key in sorted(value, key=lambda key: (len(key.encode()), key))}
    return [_in_database_order(item) for item in value] if isinstance(value, list) else value


def _checked(sale: AuctionSale, day: int) -> AuctionSale:
    check = {"checked_at": f"2026-12-{day:02d}T08:00:00+00:00", "source_name": sale.source_name, "fingerprint": "f"}
    sale.raw_payload["source_checks"] = {sale.source_url: check}
    return sale


@pytest.mark.parametrize(("read_on", "path"), [(1, "stored_row"), (2, "same_source")])
def test_a_sale_merged_with_its_stored_row_is_written_once(publishing_run, monkeypatch, read_on: int, path: str) -> None:
    """La ligne en base a ses clés dans un autre ordre que la page ; la seconde finalisation en tirait d'autres citations."""
    run, writes = publishing_run
    page = _notarial_sale()
    stored = _checked(page.model_copy(deep=True), 2)
    remember_reading(stored)
    finalize_sale_for_app(stored, geocode=False)
    main.derive_sale_facts(stored)
    base = Base(_in_database_order(json.loads(json.dumps(stored.to_storage_dict(exclude_none=False), default=str))))
    read = _checked(page.model_copy(deep=True), read_on)
    read.raw_payload["_known_unchanged"] = path == "same_source"  # même lecture qu'en base : seule la vignette a été revue
    run.canonical_sales = [read]

    def upsert(sales: list[AuctionSale]) -> int:
        writes.append("ventes")
        return len(resolve_publication_identities(base, sales))

    monkeypatch.setattr("src.publication_identity.load_reviewed_aliases", lambda _connection: registry_from_rows([]))
    monkeypatch.setattr("src.publication_identity.drop_retired", lambda _connection, resolved, _sales: resolved)
    monkeypatch.setattr(main, "upsert_sales_to_supabase", upsert)
    take_merge_counts()

    main._prepare_and_publish_early(run)
    assert run.merge_counts["early"] == {"stored_row": 0, "same_source": 0, "other_page": 0, "new": 0, path: 1}
    assert not any(run.errors.values())
    _final(run)

    assert run.summary["final_publication_changes"]["changed_fields"] == {}
    assert writes == ["ventes", "observations"]


def test_a_new_sale_is_written_twice(publishing_run) -> None:
    """La première écriture d'une vente ne la réunit à aucune ligne : ses observations viennent de la seconde."""
    run, writes = publishing_run
    run.canonical_sales[0].id = None
    main._prepare_and_publish_early(run)
    _final(run)

    assert writes == ["ventes", "observations"] * 2
    assert run.summary["final_publication_changes"]["without_fingerprint"] == 1


def test_a_run_says_which_fields_made_it_write_again(publishing_run, caplog) -> None:
    run, _writes = publishing_run
    main._prepare_and_publish_early(run)
    run.app_ready[0].raw_payload["source_checks"] = {"https://example.test/Jean-Dupont": {"etag": "secret"}}
    with caplog.at_level("INFO", logger=main.__name__):
        main._publish_run(run)

    changes = run.summary["final_publication_changes"]
    assert (changes["changed"], changes["changed_fields"]) == (1, {"raw_payload.source_checks": 1})
    line = next(message for message in caplog.messages if message.startswith("Final publication"))
    assert "raw_payload.source_checks" in line and "Dupont" not in line and "secret" not in line
    nothing = {"stored_row": 0, "same_source": 0, "other_page": 0, "new": 0}
    waves = {"progressive": nothing, "early": nothing, "final": nothing}  # aucune écriture réelle dans ce test
    assert [message for message in caplog.messages if message.startswith("Publication paths")] == [
        f"Publication paths {waves}"
    ]


def test_a_failed_final_write_still_says_which_paths_the_sales_took(publishing_run, monkeypatch, caplog) -> None:
    run, _writes = publishing_run
    main._prepare_and_publish_early(run)
    run.app_ready[0].description = "Une maison avec un étage."
    take_merge_counts()

    def failing(_sales):
        publication_identity._count_merge("same_source")
        raise RuntimeError("écriture refusée")

    monkeypatch.setattr(main, "upsert_sales_to_supabase", failing)
    caplog.set_level("INFO", logger=main.LOGGER.name)
    main._publish_run(run)

    assert len([message for message in caplog.messages if message.startswith("Publication paths")]) == 1
    assert run.merge_counts["final"] == {"stored_row": 0, "same_source": 1, "other_page": 0, "new": 0}
    # L'erreur d'origine arrive intacte à la clôture du passage.
    assert (run.publication_failed, run.errors["supabase"]) == (True, ["écriture refusée"])
    assert run.summary["stage_status"]["publication"] == "partial_or_failed"


def test_a_failed_diagnostic_does_not_stop_the_final_write(publishing_run, monkeypatch, caplog) -> None:
    run, writes = publishing_run
    main._prepare_and_publish_early(run)
    run.app_ready[0].description = "Une maison avec un étage."

    def failing(_fingerprints):
        raise ValueError("Jean Dupont")

    monkeypatch.setattr(main, "describe_changes", failing)
    main._publish_run(run)

    assert writes == ["ventes", "observations"] * 2
    assert (run.publication_failed, any(run.errors.values())) == (False, False)
    assert "Final publication diagnostic failed: ValueError" in caplog.messages
    assert "Dupont" not in caplog.text


@pytest.mark.parametrize("changed", [None, 0, 1])
def test_two_listings_of_one_row_are_published_again_together_and_in_order(changed: int | None) -> None:
    """Seule l'empreinte de la dernière reste : la première paraît changée, et l'écrire seule écraserait la dernière."""
    pair = [_sale(starting_price_eur="90000"), _sale(starting_price_eur="80000")]
    other = _sale(source_url=f"{URL}1")
    published = sale_fingerprints([*pair, other])
    if changed is not None:
        pair[changed].description = "Une maison avec un étage."

    again = sales_to_write_again([pair[0], other, pair[1]], published)

    assert [id(sale) for sale in again] == [id(sale) for sale in pair]


@pytest.mark.parametrize("targets", ["pdf_targets", "llm_targets"])
def test_a_sale_whose_documents_were_read_is_always_published_again(publishing_run, targets: str) -> None:
    run, writes = publishing_run
    main._prepare_and_publish_early(run)
    setattr(run, targets, list(run.app_ready))
    _final(run)

    assert writes == ["ventes", "observations"] * 2
    assert run.summary["final_publication_changes"]["reworked"] == 1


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

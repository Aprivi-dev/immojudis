"""Vente donnée par deux sources : son score et sa procédure sont ceux de la vente entière dès la première publication.

Communes, adresses et URL fictives ; aucun réseau.
"""

from __future__ import annotations

import copy
import hashlib
import json
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

import pytest

from src import geocode
from src.catalogue_readiness import apply_catalogue_readiness
from src.final_publication import describe_changes, sale_fingerprint
from src.models import AuctionSale
from src.normalize import normalize_sale
from src.publication_identity import merge_revision
from src.sale_finalization import derive_sale_facts, finalize_sale_for_app
from src.sale_procedure import with_check_times_of
from src.source_detail import prepare_source_revision
from src.source_readings import remember_reading

# Relative au jour du test : une date passée ou trop lointaine serait refusée à la lecture.
HEARING = datetime.now(UTC).replace(hour=9, minute=0, second=0, microsecond=0) + timedelta(days=60)
COMMON = {
    "city": "Villefictive",
    "department": "30",
    "postal_code": "30190",
    "address": "12 rue Exemple",
    "starting_price_eur": "50000",
    "sale_date": HEARING.isoformat(),
    "status": "upcoming",
    "tribunal": "Tribunal Judiciaire de Nîmes",
    "surface_m2": "90",
}
DESCRIBED = "Une maison de 90 m² à rénover, trois chambres. Occupée par un locataire."
PAGES: dict[str, dict[str, Any]] = {
    # L'occupation et la saisie : le régime de la vente se lit ici.
    "licitor": {
        **COMMON,
        "source_name": "licitor",
        "source_url": "https://example.test/licitor/1.html",
        "description": DESCRIBED,
        "raw_text": f"{DESCRIBED} Vente aux enchères publiques au Tribunal Judiciaire de Nîmes. Saisie immobilière.",
        "source_blocks": {"bien": DESCRIBED},
        "documents": [{"url": "https://example.test/pv.pdf", "label": "PV descriptif"}],
    },
    # Les risques : ils changent le score.
    "avoventes": {
        **COMMON,
        "source_name": "avoventes",
        "source_url": "https://example.test/avoventes/1",
        "description": "Maison avec garage et dépendances, sur un terrain clos. Présence d'amiante et de plomb.",
        "raw_text": "Maison avec garage, présence d'amiante et de plomb, servitude de passage.",
        "source_blocks": {"lieu": "Villefictive"},
        "documents": [{"url": "https://example.test/cahier.pdf", "label": "Cahier des conditions de vente"}],
    },
}
CHECKS = ("sale_verification_status", "investment_score", "score_confidence")


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    monkeypatch.setattr(geocode, "resolve_sale_cadastre", lambda *args, **kwargs: False)
    monkeypatch.setattr(geocode, "load_settings", lambda: {"geocode_enabled": False})


class Catalogue:
    """La ligne d'une vente et les deux publications d'un passage, comme ``src.main`` les enchaîne."""

    def __init__(self) -> None:
        self.row: AuctionSale | None = None
        self.passes = 0

    def _write(self, sale: AuctionSale) -> AuctionSale:
        merged = merge_revision(self.row, sale) if self.row else sale
        merged.id = "00000000-0000-4000-8000-000000000001"
        apply_catalogue_readiness(merged)
        self.row = AuctionSale.model_validate(json.loads(json.dumps(merged.to_storage_dict(), default=str)))
        return merged

    def collect(self, source: str, **changed: Any) -> tuple[AuctionSale, AuctionSale]:
        """La vente à la publication anticipée, puis après la finalisation finale."""
        self.passes += 1
        page = {**copy.deepcopy(PAGES[source]), **changed}
        page["source_checks"] = {
            page["source_url"]: {
                "checked_at": f"2026-12-{self.passes:02d}T08:00:00+00:00",
                "source_name": source,
                "fingerprint": hashlib.sha256(json.dumps(page, sort_keys=True).encode()).hexdigest(),
            }
        }
        sale = normalize_sale(page)
        remember_reading(sale)
        finalize_sale_for_app(sale, geocode=False)
        derive_sale_facts(sale)
        early = self._write(sale)
        final = early.model_copy(deep=True)
        finalize_sale_for_app(final, geocode=False)
        if sale_fingerprint(early) != sale_fingerprint(final):
            self._write(final)
        return early, final


def _changed_fields(early: AuctionSale, final: AuctionSale) -> dict[str, int]:
    return describe_changes([(sale_fingerprint(early), sale_fingerprint(final))])["changed_fields"]


@pytest.mark.parametrize("main, other", [("licitor", "avoventes"), ("avoventes", "licitor")])
@pytest.mark.parametrize("read_again", ["main", "other"])
def test_an_unchanged_page_leaves_the_shared_sale_as_it_was(main: str, other: str, read_again: str) -> None:
    # Échoue sans la correction : la page seule donnait son score, et sa procédure si elle est la source principale.
    # Les deux pages donnent les mêmes faits : seuls le score et ce qui se calcule sur les textes les distinguent.
    catalogue = Catalogue()
    source = main if read_again == "main" else other
    for name in (main, other, main, other, source):
        catalogue.collect(name)

    for _ in range(3):
        early, final = catalogue.collect(source)
        # Non repris : la description affichée (le plus long texte des sources), et l'analyse des surfaces quand le texte
        # de la page n'en donne aucune.
        assert _changed_fields(early, final).keys() <= {"raw_payload.source_description", "raw_payload.surface_analysis"}

    alone, _ = Catalogue().collect(source)
    assert early.investment_score != alone.investment_score
    assert early.sale_verification_status == "verified"
    assert early.source_name == main
    assert early.sale_date == final.sale_date == HEARING


def test_a_changed_page_is_still_scored_again() -> None:
    # Protège la limite : le score repris ne se fige pas, la finalisation finale le recalcule.
    catalogue = Catalogue()
    for name in ("licitor", "avoventes", "licitor"):
        _, before = catalogue.collect(name)

    vacant = "Une maison de 90 m² entièrement rénovée, trois chambres. Libre de toute occupation."
    _, changed = catalogue.collect("licitor", description=vacant, raw_text=vacant, source_blocks={"bien": vacant})
    assert changed.investment_score != before.investment_score
    early, final = catalogue.collect("licitor", description=vacant, raw_text=vacant, source_blocks={"bien": vacant})
    for column in CHECKS:
        assert getattr(early, column) == getattr(final, column) == getattr(changed, column)


def test_a_surface_analysis_no_page_supports_any_more_does_not_come_back() -> None:
    # Protège l'état actuel : la page principale, relue sans surface dans son texte, retire l'analyse périmée.
    catalogue = Catalogue()
    for name in ("avoventes", "licitor", "avoventes"):
        catalogue.collect(name)
    silent = "Une maison à rénover. Libre de toute occupation."
    page = {"description": silent, "raw_text": silent, "source_blocks": {"bien": silent}}
    catalogue.collect("licitor", **page)
    assert catalogue.row is not None and "surface_analysis" in catalogue.row.raw_payload

    catalogue.collect("avoventes")

    assert "surface_analysis" not in catalogue.row.raw_payload


def test_a_score_is_not_a_contradiction_between_sources() -> None:
    # Échoue sans la correction : le score d'une page inchangée passait pour un désaccord avec celui de la vente.
    catalogue = Catalogue()
    for name in ("licitor", "avoventes", "licitor", "avoventes"):
        catalogue.collect(name)
    assert catalogue.row is not None
    before = catalogue.row.raw_payload["source_conflicts"]

    catalogue.row.investment_score = catalogue.row.investment_score - 1
    catalogue.collect("avoventes")

    assert catalogue.row.raw_payload["source_conflicts"] == before


def _check_times(procedure: dict[str, Any]) -> set[str]:
    verification = procedure["verification"]
    return {verification["verified_at"], *(source["checked_at"] for source in verification["regulatory_sources"])}


@pytest.mark.parametrize("read_again", ["licitor", "avoventes"])
def test_the_check_time_moves_on_when_nothing_else_changed(read_again: str) -> None:
    # Échoue sans la correction : la publication finale est sautée, et la fiche gardait l'heure d'un ancien contrôle.
    catalogue = Catalogue()
    for name in ("licitor", "avoventes", "licitor", "avoventes", read_again):
        catalogue.collect(name)
    assert catalogue.row is not None
    before = catalogue.row.model_copy(deep=True)
    [former] = _check_times(before.sale_procedure)

    early, _ = catalogue.collect(read_again)

    blocks = early.raw_payload["source_blocks"]
    copies = (early.sale_procedure, early.raw_payload["sale_procedure"], blocks["sale_procedure"])
    [checked_at] = set().union(*(_check_times(procedure) for procedure in copies))
    assert checked_at > former


@pytest.mark.parametrize(
    ("former", "new", "kept"),
    [
        ("2026-12-09T08:00:00+00:00", "2026-12-05T08:00:00+00:00", "2026-12-09T08:00:00+00:00"),
        ("2026-12-05T08:00:00+00:00", "2026-12-09T08:00:00+00:00", "2026-12-09T08:00:00+00:00"),
        # Le même jour, l'heure écrite la plus petite est ici la plus tardive.
        ("2026-12-09T09:00:00+02:00", "2026-12-09T08:00:00+00:00", "2026-12-09T08:00:00+00:00"),
    ],
)
def test_the_latest_check_dates_the_procedure(former: str, new: str, kept: str) -> None:
    # Échoue sans la correction : une page contrôlée avant la vente en reculait la date.
    def checked(at: str) -> dict[str, Any]:
        return {"verification": {"verified_at": at, "regulatory_sources": [{"checked_at": at}]}}

    assert _check_times(with_check_times_of(checked(former), checked(new))) == {kept}


def test_merging_leaves_the_stored_sale_untouched() -> None:
    # Protège la ligne reçue : la procédure est redatée sur une copie.
    catalogue = Catalogue()
    for name in ("licitor", "avoventes", "licitor"):
        catalogue.collect(name)
    stored = catalogue.row
    assert stored is not None
    before = stored.model_dump_json()

    catalogue.collect("licitor")

    assert stored.model_dump_json() == before


def test_a_detail_read_with_a_new_extractor_is_scored_on_the_whole_sale() -> None:
    # Échoue sans la correction : la fiche relue seule s'écrit sans finalisation, avec l'ancien score.
    catalogue = Catalogue()
    for name in ("licitor", "avoventes", "licitor"):
        _, whole = catalogue.collect(name)
    stored = catalogue.row
    assert stored is not None
    first = prepare_source_revision(stored, copy.deepcopy(PAGES["licitor"]))
    for check in first.raw_payload["source_checks"].values():
        check["extractor_version"] = "ancienne"
    first.investment_score, first.score_version, first.sale_verification_status = Decimal("11"), "ancien", "pending"

    revised = prepare_source_revision(first, copy.deepcopy(PAGES["licitor"]))

    assert (revised.investment_score, revised.score_version) == (whole.investment_score, whole.score_version)
    assert revised.sale_verification_status == "verified"


def test_a_sale_with_a_single_source_keeps_its_own_reading() -> None:
    # Protège l'état actuel : sans autre source, la nouvelle lecture remplace l'ancienne.
    catalogue = Catalogue()
    catalogue.collect("licitor")
    assert catalogue.row is not None
    catalogue.row.investment_score = None

    early, _ = catalogue.collect("licitor")

    assert early.investment_score is not None

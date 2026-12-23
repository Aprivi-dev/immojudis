"""Une adresse vérifiée par la BAN tient quand la collecte relit la fiche.

La vraie chaîne, sans réseau : reprise de la ligne connue, normalisation, finalisation sans géocodage, fusion. Communes
et adresses fictives.
"""

from __future__ import annotations

from decimal import Decimal

import pytest

from src import court_competence, geocode, municipality_location
from src.court_competence import verified_sale_insee_code
from src.geocode import GeocodeResult, geocode_sale, sale_needs_position
from src.models import AuctionSale
from src.recompute_scoring import _recomputed_sale_from_storage_row
from src.sale_finalization import derive_sale_facts, finalize_sale_for_app
from tests.merged_sale_rounds import ALPHA, BETA, Catalogue, page, pdf

COMMUNES = [
    {"code_insee": "74998", "name_normalized": "villefictive", "department_code": "74", "postal_codes": ["74998"],
     "latitude": 45.90, "longitude": 6.12},
]
PLACE = {"city": "Villefictive", "postal_code": "74998", "department": "74",
         "address": "12 rue des Tilleuls, 74998 Villefictive"}
SOURCE_POINT = {"latitude": "45.905", "longitude": "6.125"}
VERIFIED = ("ban_geoplateforme", Decimal("45.91"), Decimal("6.13"), "address", "74998")
PIECE = pdf("https://pieces.example/cahier.pdf", "Cahier des conditions")


class PublishedCatalogue(Catalogue):
    """La finalisation de la collecte en plus, et le recalcul qui vérifie les adresses."""

    def reading(self, raw) -> AuctionSale:
        sale = super().reading(raw)
        finalize_sale_for_app(sale, geocode=False)
        return sale

    def verify_address(self) -> AuctionSale:
        sale = self.stored()
        geocode_sale(sale)
        derive_sale_facts(sale)
        return self.store(sale)


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    monkeypatch.setattr(municipality_location, "load_communes", lambda: COMMUNES)
    municipality_location.reset_cache()
    monkeypatch.setattr(court_competence, "_configured_reference", lambda: None)
    monkeypatch.setattr(
        geocode,
        "load_settings",
        lambda: {"geocode_enabled": True, "geocode_api_url": "https://ban.test", "geocode_min_score": 0.45},
    )
    monkeypatch.setattr(geocode, "geocode_address", lambda **_kwargs: GeocodeResult(
        latitude=VERIFIED[1], longitude=VERIFIED[2], score=0.95, label="12 Rue des Tilleuls 74998 Villefictive",
        result_type="housenumber", city="Villefictive", citycode="74998", postcode="74998", street="Rue des Tilleuls",
    ))


def verified_catalogue(first_page) -> PublishedCatalogue:
    catalogue = PublishedCatalogue()
    catalogue.read(first_page)
    assert position(catalogue.verify_address()) == VERIFIED
    return catalogue


def position(sale: AuctionSale) -> tuple:
    evidence = sale.raw_payload.get("geocode") or {}
    return (
        evidence.get("provider"), sale.latitude, sale.longitude, sale.raw_payload.get("geo_precision"),
        verified_sale_insee_code(sale),
    )


@pytest.mark.parametrize("coordinates", [SOURCE_POINT, {}], ids=["source_point", "no_source_point"])
@pytest.mark.parametrize("before, after", [([], [PIECE]), ([PIECE], [])], ids=["added", "removed"])
@pytest.mark.parametrize("reader", ["read", "reread_detail"])
def test_a_changed_document_list_keeps_the_verified_address_and_drops_the_old_analysis(
    reader, before, after, coordinates
) -> None:
    catalogue = verified_catalogue(page(ALPHA, **PLACE, **coordinates, documents=before))
    catalogue.settle_documents()
    reread = page(ALPHA, **PLACE, **coordinates, documents=after)

    sale = getattr(catalogue, reader)(reread)

    assert position(sale) == VERIFIED
    assert "document_analysis" not in sale.raw_payload
    assert "document_facts_version" not in sale.raw_payload
    assert position(catalogue.read(reread)) == VERIFIED


@pytest.mark.parametrize("url", [ALPHA, BETA])
@pytest.mark.parametrize("changes", [{}, {"starting_price_eur": "90000"}], ids=["unchanged", "new_price"])
def test_the_point_of_the_source_does_not_replace_the_verified_address(url, changes) -> None:
    first = page(url, **PLACE, **SOURCE_POINT)
    catalogue = verified_catalogue(first)

    assert position(catalogue.read({**first, **changes})) == VERIFIED
    assert position(catalogue.read({**first, **changes})) == VERIFIED


@pytest.mark.parametrize("address", ["14 rue des Tilleuls", "12 bis rue des Tilleuls", "48 avenue des Acacias"])
def test_the_verified_point_is_not_applied_to_a_corrected_address(address) -> None:
    first = page(ALPHA, **PLACE, **SOURCE_POINT)
    catalogue = verified_catalogue(first)

    sale = catalogue.reading({**first, "address": f"{address}, 74998 Villefictive"})

    assert (sale.latitude, sale.longitude) == (Decimal("45.905"), Decimal("6.125"))
    # Le point de la source n'emprunte pas la précision de l'ancienne adresse.
    assert sale.raw_payload.get("geo_precision") is None


def test_the_evidence_of_another_commune_is_not_carried_with_new_documents() -> None:
    first = page(ALPHA, **{**PLACE, "address": "12 rue des Tilleuls"})
    catalogue = verified_catalogue(first)
    # Commune absente de la table de référence : aucun contrôle suivant ne refuserait la preuve de l'ancienne.
    moved = {**first, "city": "Bourgfictif", "documents": [PIECE]}

    assert position(catalogue.reading(moved)) == (None, None, None, None, None)


@pytest.mark.parametrize("precision", ["parcel", "address", "street"])
def test_a_point_placed_by_another_evidence_is_kept(precision) -> None:
    catalogue = verified_catalogue(page(ALPHA, **PLACE))
    catalogue.row.update(id="99900000-1000-4000-8000-000000000001", latitude="45.907", longitude="6.127")
    catalogue.row["raw_payload"]["geo_precision"] = precision

    sale = _recomputed_sale_from_storage_row(catalogue.row)

    assert (sale.latitude, sale.longitude) == (Decimal("45.907"), Decimal("6.127"))
    assert sale.raw_payload["geo_precision"] == precision


@pytest.mark.parametrize(
    "evidence",
    [
        {"type": "locality"},
        {"type": "municipality"},
        {"accepted": False},
        {"citycode": "74997"},
        {"label": "12 Rue Foch 74998 Villefictive"},
        {"label": None},
        {"label": "12 Rue des Tilleuls Villefictive"},
    ],
    ids=["locality", "municipality", "refused", "other_commune", "other_street", "no_label", "label_without_postcode"],
)
def test_a_weaker_or_refused_result_does_not_replace_the_point_of_the_source(evidence) -> None:
    first = page(ALPHA, **PLACE, **SOURCE_POINT)
    catalogue = verified_catalogue(first)
    catalogue.row["raw_payload"]["geocode"].update(evidence)

    sale = catalogue.read(first)

    assert (sale.latitude, sale.longitude) == (Decimal("45.905"), Decimal("6.125"))


def test_an_old_result_on_an_address_without_a_comparable_street_leaves_the_point_of_the_source() -> None:
    first = page(ALPHA, **{**PLACE, "address": "12 RN 7, 74998 Villefictive"}, **SOURCE_POINT)
    catalogue = PublishedCatalogue()
    catalogue.read(first)
    catalogue.verify_address()
    catalogue.row["raw_payload"]["geocode"]["label"] = "12 Rue Foch 74998 Villefictive"

    sale = catalogue.read(first)

    assert (sale.latitude, sale.longitude) == (Decimal("45.905"), Decimal("6.125"))


@pytest.mark.parametrize(
    ("before", "after"),
    [
        ("12 rue des Tilleuls, 74998 Villefictive", "48 avenue des Acacias, 74998 Villefictive"),
        ("rue des Tilleuls, 74998 Villefictive", "12 rue des Tilleuls, 74998 Villefictive"),
        ("12 rue des Tilleuls, 74998 Villefictive", "74998 Villefictive"),
    ],
    ids=["other_street", "number_added", "commune_only"],
)
def test_new_documents_with_another_address_do_not_bring_back_the_old_point(before, after) -> None:
    first = page(ALPHA, **{**PLACE, "address": before})
    catalogue = verified_catalogue(first)

    sale = catalogue.reading({**first, "address": after, "documents": [PIECE]})

    assert (sale.latitude, sale.longitude) != VERIFIED[1:3]
    assert sale.raw_payload["geo_precision"] == "municipality"
    assert sale_needs_position(sale)


@pytest.mark.parametrize(
    "rewritten",
    [
        {"address": "12, RUE DES TILLEULS - 74998  VILLEFICTIVE"},
        # La fiche ne donne l'adresse que dans ses blocs.
        {"address": None, "source_blocks": {"adresse": PLACE["address"]}},
    ],
    ids=["punctuation", "source_block"],
)
def test_new_documents_keep_the_verified_address_written_another_way(rewritten) -> None:
    first = page(ALPHA, **PLACE)
    catalogue = verified_catalogue(first)

    sale = catalogue.reading({**first, **rewritten, "documents": [PIECE]})

    assert position(sale) == VERIFIED


def test_the_verified_address_replaces_a_commune_centre() -> None:
    catalogue = verified_catalogue(page(ALPHA, **PLACE))
    catalogue.row.update(id="99900000-1000-4000-8000-000000000001", latitude="45.90", longitude="6.12")
    catalogue.row["raw_payload"]["geo_precision"] = "municipality"

    assert position(_recomputed_sale_from_storage_row(catalogue.row)) == VERIFIED


@pytest.mark.parametrize("main_point", [{}, SOURCE_POINT], ids=["main_without_point", "main_with_point"])
@pytest.mark.parametrize("address", ["rue des Tilleuls, 74998 Villefictive", "12 r. des Tilleuls 74998 Villefictive"])
def test_the_point_of_another_source_never_takes_the_precision_of_the_verified_address(address, main_point) -> None:
    main = page(ALPHA, **PLACE, **main_point)
    other = page(BETA, **{**PLACE, "address": address}, latitude="45.92", longitude="6.14")
    catalogue = verified_catalogue(main)

    rounds = [catalogue.read(reading) for reading in (other, main, other, main, {**other, "documents": [PIECE]}, main)]

    placed = [(sale.latitude, sale.longitude, sale.raw_payload.get("geo_precision")) for sale in rounds]
    assert placed == [(Decimal("45.92"), Decimal("6.14"), None)] * len(rounds)


@pytest.mark.parametrize(
    ("precision", "evidence"),
    [("parcel", {}), ("address", {"provider": "source_coordinates", "precision": "address"})],
    ids=["parcel", "promoted_source_point"],
)
def test_a_merge_keeps_a_precision_established_by_another_evidence(precision, evidence) -> None:
    first = page(ALPHA, **PLACE)
    catalogue = verified_catalogue(first)
    catalogue.row.update(latitude="45.907", longitude="6.127")
    catalogue.row["raw_payload"]["geo_precision"] = precision
    catalogue.row["raw_payload"]["geocode"].update(evidence)

    sale = catalogue.read(page(BETA, **PLACE))

    assert (sale.latitude, sale.longitude) == (Decimal("45.907"), Decimal("6.127"))
    assert sale.raw_payload["geo_precision"] == precision

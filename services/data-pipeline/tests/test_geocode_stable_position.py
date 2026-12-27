"""La position vérifiée d'une vente reste la même quand sa page est relue sans code postal.

Communes, adresses et URL fictives ; aucun réseau.
"""

from __future__ import annotations

import copy
from decimal import Decimal

import pytest

from src import geocode, municipality_location
from src.geocode import geocode_sale
from src.normalize import normalize_sale
from src.publication_identity import merge_revision
from src.sale_finalization import finalize_sale_for_app

ONE_CODE = {
    "code_insee": "30999",
    "name_normalized": "villefictive",
    "department_code": "30",
    "postal_codes": ["30190"],
    "latitude": 43.93,
    "longitude": 4.28,
}
SEVERAL_CODES = {**ONE_CODE, "postal_codes": ["30190", "30191"]}
NEIGHBOUR = {
    **ONE_CODE,
    "code_insee": "30998",
    "name_normalized": "voisinefictive",
    "postal_codes": ["30180"],
    "latitude": 43.96,
    "longitude": 4.32,
}
VERIFIED = (Decimal("43.935"), Decimal("4.285"))
PAGE_POINT = ("43.9310", "4.2790")
NEIGHBOUR_POINT = ("43.9601", "4.3201")
WITH_CODE = "12 rue Exemple 30190 Villefictive"
WITHOUT_CODE = "12 rue Exemple Villefictive"


@pytest.fixture(autouse=True)
def offline(monkeypatch):
    def no_request(*args, **kwargs):
        raise AssertionError("aucune requête attendue")

    monkeypatch.setattr(geocode.httpx, "get", no_request)
    monkeypatch.setattr(geocode, "resolve_sale_cadastre", lambda *args, **kwargs: False)
    monkeypatch.setattr(geocode, "load_settings", lambda: {"geocode_enabled": False})
    yield
    municipality_location.reset_cache()


@pytest.fixture
def communes(monkeypatch):
    """Pose la table des communes et compte ses lectures."""

    def install(*rows) -> list[int]:
        reads: list[int] = []

        def load():
            reads.append(1)
            return list(rows)

        monkeypatch.setattr(municipality_location, "load_communes", load)
        municipality_location.reset_cache()
        return reads

    return install


def _evidence(query: str = WITH_CODE, **fields) -> dict:
    return {
        "provider": "ban_geoplateforme",
        "accepted": True,
        "type": "housenumber",
        "query": query,
        "label": "12 Rue Exemple 30190 Villefictive",
        "score": 0.95,
        "latitude": 43.935,
        "longitude": 4.285,
        "citycode": "30999",
        "postcode": "30190",
        "city": "Villefictive",
        "attempted_at": "2026-12-20T00:00:00Z",
        **fields,
    }


def _page(evidence: dict, *, point: tuple[str, str] | None = PAGE_POINT, **fields):
    """La page relue : point brut du plan, preuve déjà acceptée, pas de code postal."""
    raw = {
        "source_name": "licitor",
        "source_url": "https://example.test/annonce/1.html",
        "title": "Une maison",
        "city": "Villefictive",
        "department": "30",
        "address": "12 rue Exemple",
        "geocode": copy.deepcopy(evidence),
        **fields,
    }
    if point:
        raw["latitude"], raw["longitude"] = point
    return normalize_sale(raw)


def _point(sale) -> tuple[Decimal, Decimal]:
    return sale.latitude, sale.longitude


def _published_points(evidence: dict, *, passes: int = 3, **page) -> list[tuple[Decimal, Decimal]]:
    """Points de la première et de la dernière publication de chaque passage, fusion avec la ligne stockée comprise."""
    stored = None
    points = []
    for _ in range(passes):
        read = _page(evidence, **page)
        finalize_sale_for_app(read, geocode=False)
        first = merge_revision(stored, read) if stored is not None else read
        last = first.model_copy(deep=True)
        finalize_sale_for_app(last, geocode=False)
        points += [_point(first), _point(last)]
        stored = merge_revision(first, last)
        stored.id = "00000000-0000-4000-8000-000000000001"
    return points


def test_the_verified_position_is_the_same_from_first_to_last_publication(communes) -> None:
    # Échoue sans la règle : la première publication de chaque passage porte le point brut de la page.
    reads = communes(ONE_CODE)

    assert _published_points(_evidence()) == [VERIFIED] * 6
    # Table des communes lue une fois par processus, pas par vente.
    assert len(reads) == 1


def test_evidence_found_without_postal_code_is_still_recognised(communes) -> None:
    # Protège l'ordre inverse : compléter le code postal avant de comparer les requêtes ferait perdre ce point.
    communes(ONE_CODE)

    assert _published_points(_evidence(WITHOUT_CODE)) == [VERIFIED] * 6


@pytest.mark.parametrize("query", [WITH_CODE, WITHOUT_CODE])
def test_a_page_point_in_the_next_commune_changes_neither_commune_nor_postal_code(communes, query) -> None:
    # Avec le code postal : échoue sans la règle. Sans lui : protège l'état actuel.
    communes(SEVERAL_CODES, NEIGHBOUR)
    sale = _page(_evidence(query), point=NEIGHBOUR_POINT)

    finalize_sale_for_app(sale, geocode=False)

    assert _point(sale) == VERIFIED
    assert sale.raw_payload["commune"]["insee"] == "30999"
    assert sale.postal_code == "30190"


def test_the_postal_code_of_the_query_may_differ_from_the_one_of_the_result(communes) -> None:
    # Commune à plusieurs codes. Échoue sans la règle, et aussi si l'on compare avec le code déduit du résultat.
    communes(SEVERAL_CODES)

    assert _published_points(_evidence("12 rue Exemple 30191 Villefictive")) == [VERIFIED] * 6


def test_a_commune_result_of_the_geocoder_is_kept_too(communes) -> None:
    # Échoue sans la règle : le centre de la table de référence remplaçait le résultat accepté et sa preuve.
    communes(ONE_CODE)
    evidence = _evidence(type="municipality", label="Villefictive", latitude=43.94, longitude=4.29)
    sale = _page(evidence, point=None)

    finalize_sale_for_app(sale, geocode=False)

    assert _point(sale) == (Decimal("43.94"), Decimal("4.29"))
    assert sale.raw_payload["geocode"]["provider"] == "ban_geoplateforme"


def test_geocoding_reuses_the_evidence_without_a_new_request(communes, monkeypatch) -> None:
    # Échoue sans la règle : la preuve n'était pas reconnue et une requête partait (refusée ici).
    communes(ONE_CODE)
    monkeypatch.setattr(
        geocode,
        "load_settings",
        lambda: {"geocode_enabled": True, "geocode_api_url": "https://ban.test", "geocode_min_score": 0.45},
    )
    sale = _page(_evidence())

    geocode_sale(sale)

    assert _point(sale) == VERIFIED


@pytest.mark.parametrize(
    "changed",
    [{"address": "14 rue Exemple"}, {"address": "12 rue Autre"}, {"postal_code": "30191"}, {"city": "Voisinefictive"}],
)
def test_evidence_of_another_address_does_not_replace_the_page_point(communes, changed) -> None:
    # Protège la limite de la règle : numéro, voie, code postal publié ou ville différents.
    communes(SEVERAL_CODES, NEIGHBOUR)
    sale = _page(_evidence(), **changed)

    finalize_sale_for_app(sale, geocode=False)

    assert _point(sale) == tuple(Decimal(value) for value in PAGE_POINT)

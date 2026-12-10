"""Audit du 07/12/2026, n° 53 (N-D10) : une preuve BAN déjà acceptée est relue avec la règle d'un résultat neuf.

Communes, adresses et URL fictives.
"""

from __future__ import annotations

import logging
from decimal import Decimal

import pytest

from src import geocode, municipality_location
from src.court_competence import verified_sale_insee_code
from src.geocode import geocode_sale, locate_sale_by_cadastre, restore_accepted_geocode
from src.normalize import normalize_sale

# Commune de la vente dans la table de référence (fictive) et son centre.
SALE_COMMUNE = {
    "code_insee": "74010",
    "name_normalized": "annecy",
    "department_code": "74",
    "postal_codes": ["74000"],
    "latitude": 45.9,
    "longitude": 6.12,
}
STREET_LABEL = "5 Rue du Château Fictif 74000 Autre-Commune"


@pytest.fixture
def reference(monkeypatch):
    monkeypatch.setattr(municipality_location, "load_communes", lambda: [SALE_COMMUNE])
    municipality_location.reset_cache()
    yield
    municipality_location.reset_cache()


def _sale(**fields):
    return normalize_sale(
        {
            "source_name": "vench",
            "source_url": "https://example.test/vente/recheck",
            "address": "5 rue du Château Fictif",
            "postal_code": "74000",
            "city": "Annecy",
            "department": "74",
            **fields,
        }
    )


def _stored(citycode: str, *, latitude: float = 45.91, longitude: float = 6.13, type_: str = "housenumber") -> dict:
    return {
        "provider": "ban_geoplateforme",
        "query": "5 rue du Château Fictif 74000 Annecy",
        "accepted": True,
        "attempted_at": "2026-06-01T08:00:00Z",
        "rejection_reason": None,
        "score": 0.91,
        "label": STREET_LABEL,
        "type": type_,
        "city": "Autre-Commune",
        "citycode": citycode,
        "postcode": "74000",
        "latitude": latitude,
        "longitude": longitude,
    }


def _served(evidence: dict, **fields):
    """Vente dont le point est celui de la preuve stockée (servi comme adresse exacte)."""
    sale = _sale(**fields)
    sale.raw_payload["geocode"] = evidence
    sale.latitude, sale.longitude = Decimal(str(evidence["latitude"])), Decimal(str(evidence["longitude"]))
    sale.raw_payload["geo_precision"] = "address"
    return sale


def test_a_stored_point_in_another_commune_is_refused_and_no_longer_served(reference, caplog) -> None:
    sale = _served(_stored("74056"))

    with caplog.at_level(logging.WARNING, logger="src.geocode"):
        assert restore_accepted_geocode(sale) is False

    evidence = sale.raw_payload["geocode"]
    assert evidence["accepted"] is False
    assert evidence["rejection_reason"] == "commune_mismatch"
    # La tentative BAN d'origine reste datée et décrite telle quelle.
    assert evidence["attempted_at"] == "2026-06-01T08:00:00Z"
    assert evidence["query"] == "5 rue du Château Fictif 74000 Annecy"
    assert "geocode_commune_mismatch" in sale.quality_flags
    assert sale.latitude is None and sale.longitude is None
    assert "geo_precision" not in sale.raw_payload
    messages = [record.getMessage() for record in caplog.records]
    assert any("re-check (commune_mismatch)" in message for message in messages)
    # Journal sans adresse : ni la rue, ni le libellé BAN.
    assert not any("Château" in message or STREET_LABEL in message for message in messages)


def test_without_network_the_refused_point_falls_back_to_the_commune_centre(reference, monkeypatch) -> None:
    monkeypatch.setattr(geocode, "resolve_sale_cadastre", lambda *args, **kwargs: False)
    monkeypatch.setattr(geocode, "load_settings", lambda: {"geocode_enabled": False})
    sale = _served(_stored("74056"))

    locate_sale_by_cadastre(sale)

    assert (sale.latitude, sale.longitude) == (Decimal("45.9"), Decimal("6.12"))
    assert sale.raw_payload["geo_precision"] == "municipality"
    assert sale.raw_payload["geocode"]["provider"] == "reference_communes"
    assert sale.raw_payload["commune"]["insee"] == "74010"
    assert "mismatch" not in sale.raw_payload["commune"]
    assert verified_sale_insee_code(sale) is None


class _Response:
    status_code = 200

    def __init__(self, features):
        self._features = features

    def raise_for_status(self) -> None:
        return None

    def json(self) -> dict:
        return {"features": self._features}


def test_with_network_a_refused_stored_point_is_geocoded_again(reference, monkeypatch) -> None:
    calls: list[dict] = []

    def fake_get(url, params, timeout):
        calls.append(dict(params))
        feature = {
            "properties": {
                "score": 0.92,
                "label": "5 Rue du Château Fictif 74000 Annecy",
                "type": "housenumber",
                "city": "Annecy",
                "citycode": "74010",
                "postcode": "74000",
                "street": "Rue du Château Fictif",
            },
            "geometry": {"coordinates": [6.121, 45.901]},
        }
        return _Response([feature])

    monkeypatch.setattr(geocode.httpx, "get", fake_get)
    monkeypatch.setattr(geocode, "resolve_sale_cadastre", lambda *args, **kwargs: False)
    monkeypatch.setattr(
        geocode,
        "load_settings",
        lambda: {"geocode_enabled": True, "geocode_api_url": "https://ban.test", "geocode_min_score": 0.45},
    )
    sale = _served(_stored("74056"))

    geocode_sale(sale)

    assert len(calls) == 1
    assert sale.raw_payload["geocode"]["accepted"] is True
    assert sale.raw_payload["geocode"]["citycode"] == "74010"
    assert (sale.latitude, sale.longitude) == (Decimal("45.901"), Decimal("6.121"))
    assert "geocode_commune_mismatch" not in sale.quality_flags


def test_a_stored_point_outside_the_department_is_refused(reference) -> None:
    sale = _served(_stored("33063", latitude=44.84, longitude=-0.58))

    assert restore_accepted_geocode(sale) is False

    assert sale.raw_payload["geocode"]["rejection_reason"] == "outside_department"
    assert "geocode_outside_department" in sale.quality_flags
    assert sale.latitude is None


def test_a_coherent_stored_point_stays(reference) -> None:
    sale = _served(_stored("74010"))

    assert restore_accepted_geocode(sale) is False  # rien à recopier : le point est déjà là

    assert sale.raw_payload["geocode"]["accepted"] is True
    assert sale.latitude == Decimal("45.91")
    assert sale.raw_payload["geo_precision"] == "address"
    assert not {"geocode_commune_mismatch", "geocode_outside_department"} & set(sale.quality_flags)


def test_an_arrondissement_code_still_counts_for_its_commune(monkeypatch) -> None:
    paris = {
        "code_insee": "75056",
        "name_normalized": "paris",
        "department_code": "75",
        "postal_codes": ["75008"],
        "latitude": 48.8566,
        "longitude": 2.3522,
    }
    monkeypatch.setattr(municipality_location, "load_communes", lambda: [paris])
    municipality_location.reset_cache()
    try:
        sale = _sale(address="12 rue Fictive", postal_code="75008", city="Paris", department="75")
        sale.raw_payload["geocode"] = _stored("75108", latitude=48.87, longitude=2.31)

        assert restore_accepted_geocode(sale) is True
        assert sale.raw_payload["geocode"]["accepted"] is True
        assert sale.latitude == Decimal("48.87")
    finally:
        municipality_location.reset_cache()


def test_without_a_certain_commune_nothing_is_refused() -> None:
    # Pas de table de référence (tests hors base) : la commune de la vente n'est pas certaine, rien n'est contredit.
    sale = _served(_stored("74056"))

    assert restore_accepted_geocode(sale) is False

    assert sale.raw_payload["geocode"]["accepted"] is True
    assert sale.latitude == Decimal("45.91")


def test_a_stored_point_that_is_not_served_is_refused_but_the_sale_point_stays(reference) -> None:
    sale = _sale()
    sale.raw_payload["geocode"] = _stored("74056")
    sale.latitude, sale.longitude = Decimal("45.905"), Decimal("6.125")

    assert restore_accepted_geocode(sale) is False

    assert sale.raw_payload["geocode"]["accepted"] is False
    assert (sale.latitude, sale.longitude) == (Decimal("45.905"), Decimal("6.125"))


def test_the_competent_court_never_uses_a_commune_code_that_contradicts_the_sale(reference) -> None:
    # Vente relue sans passer par le géocodage (file des pièces) : la preuve n'a pas encore été relue.
    wrong = _served(_stored("74056"))
    right = _served(_stored("74010"))

    assert verified_sale_insee_code(wrong) is None
    assert verified_sale_insee_code(right) == "74010"

"""Audit du 07/12/2026, n° 53 (N-D10) : une preuve BAN déjà acceptée est relue avec la règle d'un résultat neuf.

Communes, adresses et URL fictives.
"""

from __future__ import annotations

import logging
from datetime import timedelta
from decimal import Decimal

import pytest

from src import court_competence, geocode, municipality_location, recompute_scoring, tribunal
from src.commune_insee import resolve_sale_commune
from src.court_competence import verified_sale_insee_code
from src.geocode import (
    geocode_sale,
    locate_sale_by_cadastre,
    reject_incoherent_stored_geocode,
    restore_accepted_geocode,
)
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


def _stored(
    citycode: str,
    *,
    latitude: float = 45.91,
    longitude: float = 6.13,
    type_: str = "housenumber",
    attempted_at: str = "2026-06-01T08:00:00Z",
) -> dict:
    return {
        "provider": "ban_geoplateforme",
        "query": "5 rue du Château Fictif 74000 Annecy",
        "accepted": True,
        "attempted_at": attempted_at,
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
        assert reject_incoherent_stored_geocode(sale) is True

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
    # La preuve refusée reste la trace BAN (cache négatif), comme après geocode_sale : un seul repli.
    assert sale.raw_payload["geocode"]["provider"] == "ban_geoplateforme"
    assert sale.raw_payload["geocode"]["accepted"] is False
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

    assert reject_incoherent_stored_geocode(sale) is True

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

    assert reject_incoherent_stored_geocode(sale) is True

    assert sale.raw_payload["geocode"]["accepted"] is False
    assert (sale.latitude, sale.longitude) == (Decimal("45.905"), Decimal("6.125"))
    # Le point affiché ne vient pas de la preuve refusée : aucun doute posé sur lui.
    assert not {"geocode_commune_mismatch", "geocode_outside_department"} & set(sale.quality_flags)


def test_restoring_never_copies_an_incoherent_stored_point_and_refuses_nothing(reference) -> None:
    sale = _sale()
    sale.raw_payload["geocode"] = _stored("74056")

    assert restore_accepted_geocode(sale) is False

    # Le refus (drapeau, ``accepted`` faux) est le travail du recontrôle, que les appelants lancent d'abord.
    assert sale.raw_payload["geocode"]["accepted"] is True
    assert sale.latitude is None and sale.longitude is None


def test_the_competent_court_never_uses_a_commune_code_that_contradicts_the_sale(reference) -> None:
    # Vente relue sans passer par le géocodage (file des pièces) : la preuve n'a pas encore été relue.
    wrong = _served(_stored("74056"))
    right = _served(_stored("74010"))

    assert verified_sale_insee_code(wrong) is None
    assert verified_sale_insee_code(right) == "74010"


def _ban_answering(monkeypatch, citycode: str) -> list[dict]:
    """La BAN (simulée) répond toujours le même numéro, dans la commune ``citycode`` ; renvoie la liste des appels."""
    calls: list[dict] = []

    def fake_get(url, params, timeout):
        calls.append(dict(params))
        feature = {
            "properties": {
                "score": 0.92,
                "label": STREET_LABEL,
                "type": "housenumber",
                "city": "Autre-Commune",
                "citycode": citycode,
                "postcode": "74000",
                "street": "Rue du Château Fictif",
            },
            "geometry": {"coordinates": [6.13, 45.91]},
        }
        return _Response([feature])

    monkeypatch.setattr(geocode.httpx, "get", fake_get)
    monkeypatch.setattr(geocode, "resolve_sale_cadastre", lambda *args, **kwargs: False)
    monkeypatch.setattr(
        geocode,
        "load_settings",
        lambda: {"geocode_enabled": True, "geocode_api_url": "https://ban.test", "geocode_min_score": 0.45},
    )
    return calls


def _position(sale) -> tuple:
    return (
        sale.latitude,
        sale.longitude,
        sale.raw_payload.get("geo_precision"),
        dict(sale.raw_payload["geocode"]),
        sale.raw_payload.get("commune"),
        list(sale.quality_flags),
    )


def _assert_commune_centre(sale) -> None:
    assert (sale.latitude, sale.longitude) == (Decimal("45.9"), Decimal("6.12"))
    assert sale.raw_payload["geo_precision"] == "municipality"
    assert sale.raw_payload["commune"]["insee"] == "74010"
    assert "mismatch" not in sale.raw_payload["commune"]
    assert sale.quality_flags.count("geocode_commune_mismatch") == 1


def test_when_the_ban_answers_the_other_commune_again_the_sale_gets_its_commune_centre(reference, monkeypatch) -> None:
    calls = _ban_answering(monkeypatch, "74056")
    sale = _served(_stored("74056"))

    geocode_sale(sale)

    assert len(calls) == 1
    _assert_commune_centre(sale)
    # La trace de la tentative BAN reste : c'est le cache négatif de 14 jours.
    assert sale.raw_payload["geocode"]["provider"] == "ban_geoplateforme"
    assert sale.raw_payload["geocode"]["accepted"] is False
    assert sale.raw_payload["geocode"]["rejection_reason"] == "commune_mismatch"

    first = _position(sale)
    geocode_sale(sale)

    assert len(calls) == 1  # cache négatif : la BAN n'est pas rappelée
    assert _position(sale) == first


def test_a_recent_refused_attempt_gives_the_commune_centre_without_calling_the_ban(reference, monkeypatch) -> None:
    calls = _ban_answering(monkeypatch, "74056")
    recent = (geocode._utc_now() - timedelta(days=2)).isoformat().replace("+00:00", "Z")
    sale = _served(_stored("74056", attempted_at=recent))

    geocode_sale(sale)

    assert calls == []
    _assert_commune_centre(sale)
    assert sale.raw_payload["geocode"]["attempted_at"] == recent

    first = _position(sale)
    geocode_sale(sale)

    assert calls == []
    assert _position(sale) == first


def test_the_recompute_without_geocoding_gives_the_commune_centre_too(reference, monkeypatch) -> None:
    monkeypatch.setattr(geocode, "load_settings", lambda: {"geocode_enabled": True})
    cadastre_calls: list[bool] = []
    monkeypatch.setattr(
        geocode, "resolve_sale_cadastre", lambda *args, **kwargs: cadastre_calls.append(kwargs["network"]) or False
    )
    monkeypatch.setattr(recompute_scoring, "sale_from_storage_row", lambda row: _served(_stored("74056")))
    monkeypatch.setattr(recompute_scoring, "derive_sale_facts", lambda sale: None)

    sale = recompute_scoring._recomputed_sale_from_storage_row({}, geocode=False)

    assert (sale.latitude, sale.longitude) == (Decimal("45.9"), Decimal("6.12"))
    assert sale.raw_payload["geo_precision"] == "municipality"
    assert sale.raw_payload["geocode"]["rejection_reason"] == "commune_mismatch"
    assert sale.raw_payload["commune"]["insee"] == "74010"
    # Le recalcul sans géocodage n'interroge jamais le cadastre, même quand le géocodage est actif.
    assert cadastre_calls == [False]


# Commune de l'Ain dont le point tient dans la boîte de la Haute-Savoie (les boîtes se chevauchent).
AIN_EVIDENCE = {"citycode": "01173", "postcode": "01170", "latitude": 46.20, "longitude": 6.05}


def test_a_code_of_another_department_is_refused_by_the_position_the_commune_and_the_court(reference, caplog) -> None:
    # La ville n'est pas dans la table de référence : seul le département du code peut refuser la preuve.
    def ain_sale():
        return _served({**_stored("01173"), **AIN_EVIDENCE}, city="Hameau-Fictif")

    with caplog.at_level(logging.INFO):
        assert verified_sale_insee_code(ain_sale()) is None
        assert resolve_sale_commune(ain_sale()) is None

        sale = ain_sale()
        assert reject_incoherent_stored_geocode(sale) is True
    assert sale.raw_payload["geocode"]["rejection_reason"] == "outside_department"
    assert "geocode_outside_department" in sale.quality_flags
    assert sale.latitude is None


def test_the_tribunal_reads_the_verified_commune_code_once(reference, monkeypatch, caplog) -> None:
    monkeypatch.setattr(court_competence, "_configured_reference", lambda: None)
    sale = _served(_stored("74056"))

    with caplog.at_level(logging.INFO, logger="src.court_competence"):
        tribunal.fill_tribunal(sale)

    refused = [record for record in caplog.records if "not used for the competent court" in record.getMessage()]
    assert len(refused) == 1


def test_a_recent_ban_attempt_survives_the_recompute_and_spares_the_next_geocoding(reference, monkeypatch) -> None:
    calls = _ban_answering(monkeypatch, "74010")
    monkeypatch.setattr(recompute_scoring, "derive_sale_facts", lambda sale: None)
    recent = (geocode._utc_now() - timedelta(days=2)).isoformat().replace("+00:00", "Z")

    def without_point():
        sale = _sale()
        sale.raw_payload["geocode"] = {
            "provider": "ban_geoplateforme",
            "query": geocode._build_query(sale),
            "accepted": False,
            "attempted_at": recent,
            "rejection_reason": "no_result",
        }
        return sale

    monkeypatch.setattr(recompute_scoring, "sale_from_storage_row", lambda row: without_point())

    sale = recompute_scoring._recomputed_sale_from_storage_row({}, geocode=False)

    assert (sale.latitude, sale.longitude) == (Decimal("45.9"), Decimal("6.12"))
    assert sale.raw_payload["geocode"]["attempted_at"] == recent
    geocode_sale(sale)
    assert calls == []  # le cache négatif de moins de 14 jours tient toujours


# Commune fictive du 05 dont le code postal commence par 04 (cela existe) ; son point tient dans les deux boîtes.
CROSS_COMMUNE = {
    "code_insee": "05998",
    "name_normalized": "villefictive",
    "department_code": "05",
    "postal_codes": ["04998"],
    "latitude": 44.44,
    "longitude": 5.94,
}
CROSS_EVIDENCE = {"citycode": "05998", "postcode": "04998", "latitude": 44.45, "longitude": 5.95}


def test_a_commune_whose_postal_code_names_another_department_keeps_its_position_and_court(monkeypatch) -> None:
    monkeypatch.setattr(municipality_location, "load_communes", lambda: [CROSS_COMMUNE])
    municipality_location.reset_cache()
    try:
        # Le département de la vente vient du code postal (04), celui du code INSEE est 05.
        fields = {"city": "Villefictive", "postal_code": "04998", "department": "04", "address": "5 rue Fictive"}
        fresh = _sale(**fields)
        result = geocode.GeocodeResult(
            latitude=Decimal("44.45"), longitude=Decimal("5.95"), score=0.9, label="x",
            result_type="housenumber", city="Villefictive", citycode="05998", postcode="04998",
        )
        assert fresh.department == "04"
        assert geocode._accept_result(fresh, query="q", result=result) is True

        stored = _served({**_stored("05998"), **CROSS_EVIDENCE}, **fields)
        assert reject_incoherent_stored_geocode(stored) is False
        assert stored.raw_payload["geocode"]["accepted"] is True
        assert not {"geocode_outside_department", "geocode_commune_mismatch"} & set(stored.quality_flags)
        assert resolve_sale_commune(stored)["insee"] == "05998"
        assert verified_sale_insee_code(stored) == "05998"
    finally:
        municipality_location.reset_cache()


def test_an_unreadable_reference_table_never_breaks_the_check_of_a_new_result(monkeypatch) -> None:
    # Pourquoi aucune garde autour du contrôle de commune : la table illisible donne un index vide
    # (src.municipality_location._index), la commune n'est alors pas certaine et rien n'est contredit.
    def unreadable():
        raise OSError("reference_communes unavailable")

    monkeypatch.setattr(municipality_location, "load_communes", unreadable)
    municipality_location.reset_cache()
    try:
        sale = _sale()
        result = geocode.GeocodeResult(
            latitude=Decimal("45.91"), longitude=Decimal("6.13"), score=0.9, label="x",
            result_type="housenumber", city="Annecy", citycode="74010", postcode="74000",
        )
        assert geocode._accept_result(sale, query="q", result=result) is True
        assert reject_incoherent_stored_geocode(sale) is False
    finally:
        municipality_location.reset_cache()


@pytest.mark.parametrize("rows", [[], [SALE_COMMUNE]], ids=["empty_table", "postal_code_unknown_to_the_table"])
def test_without_reference_for_the_postal_code_another_department_code_is_not_refused(monkeypatch, rows) -> None:
    # Mode dégradé : la table ne dit pas si 05998 est une commune du 04998 ; seule la boîte juge le point.
    monkeypatch.setattr(municipality_location, "load_communes", lambda: rows)
    municipality_location.reset_cache()
    try:
        fields = {"city": "Villefictive", "postal_code": "04998", "department": "04", "address": "5 rue Fictive"}
        result = geocode.GeocodeResult(
            latitude=Decimal("44.45"),
            longitude=Decimal("5.95"),
            score=0.9,
            label="x",
            result_type="housenumber",
            city="Villefictive",
            citycode="05998",
            postcode="04998",
        )
        assert geocode._accept_result(_sale(**fields), query="q", result=result) is True

        stored = _served({**_stored("05998"), **CROSS_EVIDENCE}, **fields)
        assert reject_incoherent_stored_geocode(stored) is False
        assert not {"geocode_outside_department", "geocode_commune_mismatch"} & set(stored.quality_flags)
        assert verified_sale_insee_code(stored) == "05998"

        # La boîte du département de la vente s'applique toujours : un point de la Gironde reste refusé.
        far = _served({**_stored("05998"), **CROSS_EVIDENCE, "latitude": 44.84, "longitude": -0.58}, **fields)
        assert reject_incoherent_stored_geocode(far) is True
        assert far.raw_payload["geocode"]["rejection_reason"] == "outside_department"
    finally:
        municipality_location.reset_cache()

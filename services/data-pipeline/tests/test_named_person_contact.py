"""Personne qui suit la vente : adresse relevée sans autre contact, gardée dans le seul registre interne (fictif)."""

from __future__ import annotations

import json
from typing import Any

import pytest

from src import source_reconciliation_audit
from src.normalize import normalize_sale
from src.sources import notaires
from src.sources.agrasc_operators import parse_agora_operator_detail, parse_immo_operator_json
from src.sources.named_person_contact import sole_named_person
from src.storage import internal_contacts as registry
from tests.test_agrasc_extraction import URL as AGORA_URL
from tests.test_agrasc_extraction import agora_page
from tests.test_notaires_extraction import VNI_URL, vni_payload

NEGOTIATOR = "nego@office-fictif.test"
SUPERVISOR = "immo-ventes@agorastore.fr"
SALE_ID = "11111111-1111-4111-8111-111111111111"
NOW = "2027-01-01T10:00:00+00:00"


def _notarial(contact: dict[str, Any] | None = None, **transaction: Any) -> dict[str, Any]:
    payload = json.loads(vni_payload(**transaction))
    if contact is not None:
        payload["contact"] = contact
    return notaires.parse_notaires_detail_json(
        json.dumps(payload), fallback={"source_url": VNI_URL, "source_blocks": {}}
    )


def _person(**changes: Any) -> list[dict[str, str]]:
    values = {"name": "Camille DURAND", "email": "camille.durand@office.test", "published_text": "Appartement"}
    return sole_named_person(role="notary", source_name="notaires", **{**values, **changes})


def test_the_negotiator_is_kept_when_the_listing_gives_no_office_address() -> None:
    assert _notarial()["internal_contacts"] == [
        {"email": NEGOTIATOR, "name": "Négociatrice fictive", "role": "notary", "source_name": "notaires"}
    ]


@pytest.mark.parametrize("name", ["Office notarial du Port", "Maître Paul FICTIF", "Service immobilier", None])
def test_the_office_contact_or_a_nameless_one_gives_no_named_person(name: str | None) -> None:
    assert _notarial({"nom": name, "mail": "contact@office-fictif.test"})["internal_contacts"] == []


def test_an_office_address_in_the_text_is_enough() -> None:
    text = {"langue": "fr", "descLongue": "Renseignements : etude@office-fictif.test"}
    assert _notarial(descriptions=[text])["internal_contacts"] == []


@pytest.mark.parametrize(
    "changes",
    [
        {"name": "Madame Exemple"},
        {"name": "Camille DURAND, propriétaire"},
        {"name": "Camille DURAND (occupante)"},
        {"name": "Vendeur : Camille DURAND"},
        {"name": "Camille DURAND, particulier"},
        {"name": "Camille DURAND (fille du défunt)"},
        {"name": "Camille DURAND (sœur)"},
        {"name": "Camille DURAND – neveu"},
        {"name": "Mère de Camille DURAND"},
        {"name": "Camille DURAND, veuve FICTIF"},
        {"name": "Camille DURAND, héritière"},
        {"email": None},
        {"email": "pas une adresse"},
        {"email": "dpo@office.test"},
        {"published_text": "Écrire à accueil@office.test"},
    ],
)
def test_a_private_party_or_an_unusable_address_is_never_kept(changes: dict[str, Any]) -> None:
    assert _person(**changes) == []


@pytest.mark.parametrize("name", ["Camille PARENT", "Camille DURAND-COUSIN", "Camille NEVEU, négociatrice"])
def test_a_surname_is_not_a_family_tie(name: str) -> None:
    assert [contact["name"] for contact in _person(name=name)] == [name]


def test_an_address_the_agent_never_writes_to_does_not_count_as_another_contact() -> None:
    assert _person(published_text="Données personnelles : dpo@office.test") == _person() != []


def test_the_agorastore_sale_supervisor_is_the_organizer() -> None:
    detail = parse_agora_operator_detail(agora_page(), AGORA_URL)
    assert detail["internal_contacts"] == [
        {"email": SUPERVISOR, "name": "Contact fictif", "role": "organizer", "source_name": "agrasc"}
    ]


@pytest.mark.parametrize("supervisor", ["null", '{"fullName": null, "email": null}', "[]"])
def test_an_agorastore_page_without_a_supervisor_is_read_as_before(supervisor: str) -> None:
    page = agora_page().replace(json.dumps({"fullName": "Contact fictif", "email": SUPERVISOR}), supervisor)
    assert SUPERVISOR not in page
    assert parse_agora_operator_detail(page, AGORA_URL)["internal_contacts"] == []


def test_the_negotiator_of_an_agrasc_sale_is_its_organizer() -> None:
    payload = {**json.loads(vni_payload()), "id": 9000002}
    [contact] = parse_immo_operator_json(json.dumps(payload), "9000002")["internal_contacts"]
    assert (contact["email"], contact["role"], contact["source_name"]) == (NEGOTIATOR, "organizer", "agrasc")


@pytest.mark.parametrize(
    ("source", "url", "email", "role"),
    [("notaires", VNI_URL, NEGOTIATOR, "notary"), ("agrasc", AGORA_URL, SUPERVISOR, "organizer")],
)
def test_the_address_only_goes_to_the_registry(source: str, url: str, email: str, role: str) -> None:
    detail = _notarial() if source == "notaires" else parse_agora_operator_detail(agora_page(), url)
    sale = normalize_sale({**detail, "source_name": source, "source_url": url})

    assert email not in json.dumps(sale.to_storage_dict(), default=str)
    assert email not in repr(sale)
    [row] = registry.contact_rows([sale], {url: SALE_ID}, NOW)
    assert (row["email"], row["role"], row["source_name"], row["source_url"]) == (email, role, source, url)
    assert row["metadata"]["observation_channel"] == "listing_named_person"
    assert row["provenance"][0]["field"] == "contact"


def test_a_notarial_page_read_without_an_address_says_so() -> None:
    card = {"source_name": "notaires", "source_url": VNI_URL, "source_blocks": {}}
    assert normalize_sale(dict(card)).internal_contact_readings == []

    notaires._merge_detail(card, _notarial({"nom": "Office notarial du Port", "mail": "contact@office-fictif.test"}))

    assert normalize_sale(card).internal_contact_readings == [
        {"source_name": "notaires", "source_url": VNI_URL, "emails": []}
    ]


def test_the_source_audit_report_never_holds_the_address(tmp_path, monkeypatch: pytest.MonkeyPatch) -> None:
    class Client:
        def __init__(self, **_kwargs: Any) -> None: ...

        def get(self, _url: str) -> str:
            return agora_page()

    targets, details = tmp_path / "targets.json", tmp_path / "details.json"
    targets.write_text(json.dumps([{"source_name": "agrasc", "source_url": AGORA_URL}]))
    monkeypatch.setattr(source_reconciliation_audit, "TARGETS", targets)
    monkeypatch.setattr(source_reconciliation_audit, "PoliteHttpClient", Client)
    source_reconciliation_audit.audit("agrasc", tmp_path / "report.json", details=details)
    written = details.read_text(encoding="utf-8")
    assert "operator_details" in written and "60000" in written
    assert SUPERVISOR not in written

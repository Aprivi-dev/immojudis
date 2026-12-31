import json
from pathlib import Path

import pytest

from src.extraction_profiles import (
    attach_source_property_features,
    build_procedure_profile,
    build_source_field_observations,
)


def test_judicial_profile_keeps_technical_evidence_and_occupancy_scopes() -> None:
    sale = attach_source_property_features(
        {
            "source_name": "info_encheres",
            "source_url": "https://example.test/judicial/6051",
            "title": "Appartement T4 rez-de-jardin",
            "description": (
                "Tribunal judiciaire de Bordeaux. 3 chambres, 1 salle de bains, "
                "chauffage individuel au gaz par radiateurs. DPE : D, GES : B. "
                "Occupé par un locataire mais libre juridiquement. "
                "Consignation par chèque de banque 10%. Orientation sud. "
                "Charges de copropriété 120 € par mois."
            ),
            "tribunal": "Tribunal Judiciaire de Bordeaux",
            "lawyer_name": "SELARL Exemple",
            "sale_date": "03/12/2026",
            "documents": [{"label": "Cahier des conditions de vente"}],
        }
    )

    features = sale["source_property_features"]
    assert features["floor"]["value"] == "rez-de-jardin"
    assert features["floor"]["subject_scope"] == "asset"
    assert features["heating"]["value"] == {
        "mode": "individual",
        "energy": "gas",
        "distribution": "radiators",
    }
    assert features["rooms_count"]["value"] == 4
    assert features["rooms_count"]["provenance"] == "explicit"
    assert features["bedrooms_count"]["value"] == 3
    assert features["occupancy_physical"]["value"] == "tenant_occupied"
    assert features["legal_possession"]["value"] == "free"
    assert features["coownership_charges"]["value"]["period"] == "par mois"
    assert features["dpe_class"]["value"] == "D"
    assert features["ges_class"]["value"] == "B"

    profile = sale["source_procedure_profile"]
    assert profile["family"] == "judicial"
    assert profile["verification_status"] == "explicit_text"
    assert profile["fields"]["tribunal"]["value"] == "Tribunal Judiciaire de Bordeaux"
    assert profile["fields"]["eligible_lawyer"]["value"]["name"] == "SELARL Exemple"
    assert profile["fields"]["consignation"]["value"]["rate_pct"] == 10
    assert profile["fields"]["conditions_documents"]["state"] == "present"

    observation = sale["source_field_observations"]["heating_mode"]
    assert observation["state"] == "observed"
    assert observation["value"] == "individual"
    assert observation["evidence"][0]["source_url"] == "https://example.test/judicial/6051"
    assert observation["evidence"][0]["grade"] == "A"
    assert sale["source_field_observations"]["heating_energy"]["value"] == "gas"
    assert sale["source_field_observations"]["heating_distribution"]["value"] == "radiators"
    audience_observation = sale["source_field_observations"]["sale_date"]
    assert audience_observation["evidence"][0]["grade"] == "B"


def test_plural_occupancy_and_legal_vacancy_keep_separate_states() -> None:
    sale = attach_source_property_features(
        {
            "source_url": "https://example.test/judicial/occupancy",
            "description": "Les biens sont occupés par le propriétaire et sa famille, mais libres juridiquement de toute occupation.",
        }
    )

    assert sale["source_property_features"]["occupancy_physical"]["value"] == "owner_occupied"
    assert sale["source_property_features"]["legal_possession"]["value"] == "free"


def test_conflicting_physical_occupancy_phrases_are_not_collapsed() -> None:
    sale = attach_source_property_features(
        {
            "source_url": "https://example.test/avoventes/occupancy",
            "description": "Le procès-verbal indique que les lieux ne sont pas occupés. La fiche indique actuellement occupée.",
        }
    )

    claim = sale["source_property_features"]["occupancy_physical"]
    assert claim["state"] == "conflict"
    assert claim["values"] == ["vacant", "occupied"]


def test_inferred_parser_room_count_retains_provenance() -> None:
    sale = attach_source_property_features(
        {
            "source_url": "https://example.test/rooms",
            "title": "Appartement avec séjour",
            "description": "Résidence proche des commerces.",
            "rooms_count": 5,
        }
    )

    claim = sale["source_property_features"]["rooms_count"]
    assert claim["value"] == 5
    assert claim["state"] == "inferred"
    assert claim["provenance"] == "inferred"
    observation = sale["source_field_observations"]["rooms_count"]
    assert observation["evidence"][0]["grade"] == "C"
    assert observation["inference"] == {
        "method": "parser_field_without_explicit_source_text",
        "input_fields": ["rooms_count"],
        "confidence": 0.6,
    }


def test_verified_procedure_decides_family_over_source_name() -> None:
    profile = build_procedure_profile(
        {
            "source_name": "info_encheres",
            "source_url": "https://example.test/notarial/1",
            "title": "Vente immobilière",
            "sale_procedure": {
                "venue_type": "notary",
                "verification_status": "verified",
            },
        }
    )

    assert profile["family"] == "notarial"
    assert profile["verification_status"] == "verified_metadata"
    assert profile["source_hint"] == "info_encheres"
    assert profile["priorities"] == ["notary_study", "sale_window", "bid", "visits", "coownership"]


def test_verified_state_framework_keeps_notarial_venue_as_complement() -> None:
    profile = build_procedure_profile(
        {
            "source_name": "cessions_etat",
            "source_url": "https://example.test/state/13c",
            "sale_procedure": {
                "venue_type": "notary",
                "legal_framework": "state_sale",
                "verification": {"status": "verified"},
            },
        }
    )

    assert profile["family"] == "state"
    assert profile["complementary_families"] == ["notarial"]
    assert profile["fields"]["notarial_modality"]["value"] == {"venue_type": "notary"}
    assert profile["priorities"][0] == "sale_method"


def test_legal_framework_observation_uses_only_verified_canonical_values() -> None:
    cases = (
        (
            {
                "source_name": "cessions_etat",
                "source_url": "https://example.test/state/13c",
                "sale_procedure": {
                    "venue_type": "notary",
                    "legal_framework": "state_sale",
                    "verification": {"status": "verified"},
                },
            },
            "state",
            "state_sale",
        ),
        (
            {
                "source_name": "avoventes",
                "source_url": "https://example.test/judicial/partition",
                "sale_procedure": {
                    "venue_type": "tribunal",
                    "legal_framework": "judicial_partition",
                    "verification": {"status": "cross_checked"},
                },
            },
            "judicial",
            "judicial_partition",
        ),
        (
            {
                "source_name": "notaires",
                "source_url": "https://example.test/notarial/unknown-framework",
                "sale_procedure": {
                    "venue_type": "notary",
                    "legal_framework": "unknown",
                    "verification": {"status": "verified"},
                },
            },
            "notarial",
            None,
        ),
    )

    for raw_sale, expected_family, expected_framework in cases:
        sale = attach_source_property_features(raw_sale)
        assert sale["source_procedure_profile"]["family"] == expected_family
        observation = sale["source_field_observations"].get("sale_legal_framework")
        if expected_framework is None:
            assert observation is None
        else:
            assert observation["state"] == "observed"
            assert observation["value"] == expected_framework


def test_source_name_alone_does_not_create_a_procedure() -> None:
    profile = build_procedure_profile(
        {
            "source_name": "cessions_etat",
            "source_url": "https://example.test/unknown/1",
            "title": "Terrain à vendre",
            "description": "Surface cadastrale à confirmer.",
        }
    )

    assert profile["family"] == "unknown"
    assert profile["verification_status"] == "pending_verification"
    assert profile["priorities"] == []


def test_diagnostic_document_does_not_satisfy_judicial_sale_conditions() -> None:
    sale = attach_source_property_features(
        {
            "source_url": "https://example.test/judicial/diagnostic-only",
            "description": "Tribunal judiciaire de Bordeaux. Diagnostic énergétique annexé.",
            "documents": [{"label": "Diagnostic de performance énergétique.pdf"}],
        }
    )

    profile = sale["source_procedure_profile"]
    assert profile["family"] == "judicial"
    assert profile["fields"]["conditions_documents"]["state"] == "unknown"
    assert sale["source_field_observations"]["conditions_sale"]["state"] == "unknown"


def test_recompute_reads_preserved_nested_raw_payload() -> None:
    sale = attach_source_property_features(
        {
            "raw_payload": {
                "source_url": "https://example.test/raw/1",
                "description": "Appartement T2, chauffage collectif au gaz, DPE C.",
                "source_blocks": {"tribunal": "Tribunal Judiciaire de Lille"},
                "tribunal": "Tribunal Judiciaire de Lille",
            }
        }
    )

    assert sale["source_property_features"]["heating"]["value"]["mode"] == "collective"
    assert sale["source_property_features"]["dpe_class"]["value"] == "C"
    assert sale["source_procedure_profile"]["family"] == "judicial"


def test_existing_typed_feature_tree_is_preserved_and_projected() -> None:
    sale = attach_source_property_features(
        {
            "source_url": "https://example.test/notaires/1",
            "description": "Appartement API",
            "source_property_features": {
                "floor": 4,
                "building_floors_count": 6,
                "energy": {
                    "dpe": {"class": "C", "value": 146, "unit": "kWh/m²/an"},
                    "ges": {"class": "A", "value": 5, "unit": "kgCO2/m²/an"},
                },
                "property_tax": {"amount_eur": 2941},
                "coownership": {"annual_charges_eur": 3956, "is_coownership": True},
                "surfaces": {
                    "aggregate_carrez_m2": 117.58,
                    "assets": [{"asset_id": "lot_1", "carrez_surface_m2": 117.58}],
                },
                "annexes": {"garage": True, "terrace": True},
                "media": {"images": ["https://example.test/photo.jpg"], "document_count": 3},
            },
            "source_evidence": {
                "dpe": {"source": "notaires_detail_api", "field": "consommation"},
            },
        }
    )

    features = sale["source_property_features"]
    observations = sale["source_field_observations"]
    assert features["floor"] == 4
    assert features["energy"]["dpe"]["value"] == 146
    assert observations["floor_number"]["value"] == 4
    assert observations["building_floor_count"]["value"] == 6
    assert observations["dpe_class"]["value"] == "C"
    assert observations["energy_consumption_kwh_m2_year"]["value"] == 146
    assert observations["emissions_kg_co2_m2_year"]["value"] == 5
    assert observations["property_tax_eur"]["value"] == 2941
    assert observations["coownership_charges_eur"]["value"] == 3956
    assert observations["surface_carrez_m2"]["value"] == 117.58
    assert observations["garage"]["value"] is True
    assert observations["terrace"]["value"] is True
    block = sale["source_blocks"]["listing_completeness"]
    assert "media" not in block["source_property_features"]
    assert "energy_consumption_kwh_m2_year" in block["source_field_observations"]

    catalogue_ids = {
        field["id"]
        for field in json.loads(
            (Path(__file__).resolve().parents[3] / "src/lib/listing-completeness-runtime.json").read_text()
        )["fields"]
    }
    assert set(observations).issubset(catalogue_ids)


def test_contact_channels_are_structured_without_false_conflict() -> None:
    sale = attach_source_property_features(
        {
            "source_url": "https://example.test/notaires/contact",
            "description": "Appartement API",
            "source_property_features": {
                "contact": {
                    "phone": "05 00 00 00 00",
                    "email": "office@example.test",
                },
            },
        }
    )

    observation = sale["source_field_observations"]["lawyer_contact"]
    assert observation["state"] == "observed"
    assert observation["value"] == {
        "phone": "05 00 00 00 00",
        "email": "office@example.test",
    }
    assert set(observation["channels"]) == {"phone", "email"}
    assert observation["channels"]["phone"]["provenance"] == "parser_field"
    assert observation["channels"]["email"]["provenance"] == "parser_field"
    assert any(item["quote"] == "contact.phone=05 00 00 00 00" for item in observation["evidence"])
    assert any(item["quote"] == "contact.email=office@example.test" for item in observation["evidence"])
    assert "conflicts" not in observation


def test_inferred_contact_channel_keeps_the_inference_contract() -> None:
    observations = build_source_field_observations(
        {"source_url": "https://example.test/notaires/contact-inferred"},
        {
            "contact": {
                "email": {
                    "value": "office@example.test",
                    "state": "inferred",
                    "provenance": "inferred",
                    "evidence": "contact email extracted from source field",
                    "inference": {
                        "method": "parser_field_without_explicit_source_text",
                        "input_fields": ["contact.email"],
                        "confidence": 0.6,
                    },
                },
            },
        },
    )

    observation = observations["lawyer_contact"]
    assert observation["state"] == "inferred"
    assert observation["channels"]["email"]["state"] == "inferred"
    assert observation["inference"] == {
        "method": "parser_field_without_explicit_source_text",
        "input_fields": ["contact.email"],
        "confidence": 0.6,
    }


def test_mixed_contact_channels_keep_per_channel_state_and_conservative_inference() -> None:
    observations = build_source_field_observations(
        {"source_url": "https://example.test/notaires/contact-mixed"},
        {
            "contact": {
                "phone": "05 00 00 00 00",
                "email": {
                    "value": "office@example.test",
                    "state": "inferred",
                    "provenance": "inferred",
                    "evidence": "contact email inferred",
                    "inference": {
                        "method": "email_from_parser_field",
                        "input_fields": ["contact.email"],
                        "confidence": 0.7,
                    },
                },
            },
        },
    )

    observation = observations["lawyer_contact"]
    assert observation["state"] == "inferred"
    assert observation["channels"]["phone"]["state"] == "observed"
    assert observation["channels"]["email"]["state"] == "inferred"
    assert observation["inference"] == {
        "method": "structured_contact_channels",
        "input_fields": ["lawyer_contact.email"],
        "confidence": 0.7,
    }


def test_same_contact_channel_conflict_is_retained() -> None:
    observations = build_source_field_observations(
        {"source_url": "https://example.test/notaires/contact-conflict"},
        {"contact": {"phone": "05 00 00 00 00"}},
        {
            "fields": {
                "eligible_lawyer": {
                    "value": {"contact": "06 00 00 00 00"},
                    "state": "present",
                    "provenance": "explicit",
                    "evidence": "profile contact",
                },
            },
        },
    )

    observation = observations["lawyer_contact"]
    assert observation["state"] == "conflict"
    assert observation["channels"]["phone"]["state"] == "conflict"
    assert set(observation["channels"]["phone"]["values"]) == {
        "05 00 00 00 00",
        "06 00 00 00 00",
    }
    assert len(observation["conflicts"]) >= 2
    assert all(row["channel"] == "phone" for row in observation["conflicts"])


def test_profile_lawyer_name_does_not_become_phone_evidence() -> None:
    sale = attach_source_property_features(
        {
            "source_url": "https://example.test/judicial/contact-proof",
            "description": "Tribunal judiciaire de Bordeaux. Vente aux enchères.",
            "lawyer_name": "SELARL Exemple",
            "lawyer_contact": "05 58 90 02 26",
        }
    )

    observation = sale["source_field_observations"]["lawyer_contact"]
    phone = observation["channels"]["phone"]
    assert phone["provenance"] == "parser_field"
    assert all(item["quote"] != "SELARL Exemple" for item in phone["evidence"])
    assert all(
        not (item["grade"] == "A" and "SELARL Exemple" in item["quote"])
        for item in phone["evidence"]
    )


def test_patio_is_preserved_without_being_projected_as_terrace() -> None:
    sale = attach_source_property_features(
        {
            "source_url": "https://example.test/notaires/patio",
            "description": "Maison avec patio intérieur.",
            "source_property_features": {
                "annexes": {"terrace": False, "patio": True},
            },
        }
    )

    assert sale["source_property_features"]["annexes"]["patio"] is True
    assert sale["source_field_observations"]["terrace"]["state"] == "observed"
    assert sale["source_field_observations"]["terrace"]["value"] is False
    assert "patio" not in sale["source_field_observations"]


def test_conflicting_structured_feature_values_are_retained_without_hashing() -> None:
    sale = attach_source_property_features(
        {
            "source_url": "https://example.test/notaires/bordeaux",
            "description": "Appartement avec chauffage individuel au gaz par radiateurs.",
            "source_property_features": {
                "technical": {"heating": "pompe à chaleur"},
            },
        }
    )

    observation = sale["source_field_observations"]["heating_energy"]
    assert observation["state"] == "conflict"
    assert "heat_pump" in observation["values"]
    assert "gas" in observation["values"]
    assert len(observation["conflicts"]) >= 2
    assert all(
        {"source_url", "excerpt", "captured_at", "value"}.issubset(row)
        for row in observation["conflicts"]
    )


@pytest.mark.parametrize(
    "technical",
    [{"heating_api": "INDIVIDUEL"}, {"energy_api": "INDIVIDUEL"}, {"heating": {"energy": "INDIVIDUEL"}}],
)
def test_heating_mode_never_becomes_an_energy(technical: dict) -> None:
    observations = attach_source_property_features(
        {
            "source_url": "https://example.test/notaires/bordeaux",
            "description": "Appartement avec chauffage individuel au gaz.",
            "source_property_features": {"technical": technical},
        }
    )["source_field_observations"]

    assert (observations["heating_mode"]["value"], observations["heating_mode"]["state"]) == ("individual", "observed")
    assert (observations["heating_energy"]["value"], observations["heating_energy"]["state"]) == ("gas", "observed")


@pytest.mark.parametrize(
    ("value", "field", "expected"),
    [
        (" Chauffage  individuel ", "heating_mode", "individual"),
        ("Collective", "heating_mode", "collective"),
        ("INDIVIDUELLES", "heating_mode", "individual"),
        ("collectif, réseau de chaleur urbain", "heating_energy", None),
        ("Collectif au propane", "heating_energy", None),
        ("individuel géothermie", "heating_energy", None),
        ("non collectif", "heating_energy", None),
        ("individuel ou collectif", "heating_energy", None),
        ("individuel gaz", "heating_energy", "gas"),
    ],
)
def test_only_a_bare_heating_mode_leaves_the_energy_field(value: str, field: str, expected: str | None) -> None:
    observations = attach_source_property_features(
        {
            "source_url": "https://example.test/notaires/bordeaux",
            "source_property_features": {"technical": {"heating_api": value}},
        }
    )["source_field_observations"]

    heating = {key: row["value"] for key, row in observations.items() if key.startswith("heating_")}
    assert heating == {field: expected or value}


def test_heating_modes_that_disagree_conflict_on_the_mode() -> None:
    observations = attach_source_property_features(
        {
            "source_url": "https://example.test/notaires/bordeaux",
            "description": "Appartement avec chauffage individuel au gaz.",
            "source_property_features": {"technical": {"heating_api": "COLLECTIF"}},
        }
    )["source_field_observations"]

    assert observations["heating_mode"]["state"] == "conflict"
    assert set(observations["heating_mode"]["values"]) == {"individual", "collective"}
    assert observations["heating_energy"]["state"] == "observed"


def test_text_evidence_is_projected_when_typed_feature_has_same_value() -> None:
    sale = attach_source_property_features(
        {
            "source_url": "https://example.test/notaires/floor",
            "description": "Appartement situé au 4e étage.",
            "source_property_features": {"floor": 4},
        }
    )

    observation = sale["source_field_observations"]["floor_number"]
    assert observation["value"] == 4
    assert any(item["grade"] == "A" for item in observation["evidence"])


def test_annex_rdc_does_not_override_asset_floor() -> None:
    sale = attach_source_property_features(
        {
            "source_url": "https://example.test/notaires/annex-floor",
            "description": "Celliers au RDC. Appartement situé au 4ème étage.",
            "source_property_features": {"floor": 4},
        }
    )

    observation = sale["source_field_observations"]["floor_number"]
    assert observation["state"] == "observed"
    assert observation["value"] == 4
    assert "values" not in observation


def test_previous_profile_claims_do_not_replace_missing_source_text() -> None:
    sale = attach_source_property_features(
        {
            "source_url": "https://example.test/recompute/without-text",
            "description": "Appartement T3, 2 chambres. DPE C.",
        }
    )
    sale.pop("description")
    sale.pop("raw_text", None)
    sale.pop("title", None)

    attach_source_property_features(sale)

    assert "bedrooms_count" not in sale["source_property_features"]
    assert "dpe_class" not in sale["source_property_features"]
    assert "bedrooms_count" not in sale["source_field_observations"]
    assert "dpe_class" not in sale["source_field_observations"]


def test_non_mapping_source_blocks_are_preserved() -> None:
    sale = attach_source_property_features(
        {
            "source_url": "https://example.test/source-blocks",
            "source_blocks": ["retained raw block"],
            "description": "Maison.",
        }
    )

    assert sale["source_blocks"] == ["retained raw block"]


def test_attach_is_idempotent_and_does_not_reextract_its_projection() -> None:
    sale = attach_source_property_features(
        {
            "source_url": "https://example.test/idempotent",
            "title": "Appartement T2",
            "description": "DPE C. 2 pièces.",
        }
    )
    first = {
        key: sale[key]
        for key in (
            "source_property_features",
            "source_property_feature_evidence",
            "source_field_observations",
            "source_procedure_profile",
            "source_blocks",
        )
    }
    attach_source_property_features(sale)
    second = {key: sale[key] for key in first}
    assert second == first


def test_state_profile_only_uses_explicit_state_facts() -> None:
    profile = build_procedure_profile(
        {
            "source_name": "unrelated_aggregator",
            "source_url": "https://example.test/state/1",
            "title": "Cession de l'État - parcelle",
            "description": (
                "Appel d'offres de l'État. Service des domaines. "
                "Section AB parcelle 42. PLU zone N. Date limite : 12/11/2026."
            ),
            "documents": [{"label": "Cahier des conditions de cession"}],
            "source_blocks": {"cadastre": "Section AB parcelle 42", "urbanisme": "PLU zone N"},
        }
    )

    assert profile["family"] == "state"
    assert profile["fields"]["sale_method"]["state"] == "present"
    assert profile["fields"]["manager"]["value"] == "Service des domaines"
    assert profile["fields"]["cadastre"]["state"] == "present"
    assert profile["fields"]["urbanism"]["state"] == "present"
    assert profile["fields"]["deadline"]["state"] == "present"
    assert profile["fields"]["conditions"]["state"] == "present"


def test_combined_phone_and_email_scalar_is_split_by_channel_without_conflict() -> None:
    # ``lawyer_contact`` « téléphone · email · site » (colonne historique) et ``contact.*`` séparés décrivent
    # les mêmes canaux : ni téléphone perdu, ni conflit sur le canal email.
    for features in (None, {"contact": {"phone": "01 40 00 00 00", "email": "cabinet@exemple.test"}}):
        raw_sale = {
            "source_url": "https://example.test/judicial/combined-contact",
            "description": "Tribunal judiciaire de Paris. Vente aux enchères.",
            "lawyer_name": "Maître Jean EXEMPLE",
            "lawyer_contact": "01 40 00 00 00 · cabinet@exemple.test · https://cabinet.exemple.test",
        }
        if features:
            raw_sale["source_property_features"] = features
        observation = attach_source_property_features(raw_sale)["source_field_observations"]["lawyer_contact"]

        assert observation["value"] == {"phone": "01 40 00 00 00", "email": "cabinet@exemple.test"}
        assert observation["state"] == "observed"
        assert "conflicts" not in observation


def test_single_channel_scalar_contact_keeps_its_channel() -> None:
    for contact, channel in (("01 40 00 00 00", "phone"), ("cabinet@exemple.test", "email")):
        observation = attach_source_property_features(
            {
                "source_url": "https://example.test/judicial/one-channel",
                "description": "Tribunal judiciaire de Paris. Vente aux enchères.",
                "lawyer_name": "Maître Jean EXEMPLE",
                "lawyer_contact": contact,
            }
        )["source_field_observations"]["lawyer_contact"]
        assert observation["value"] == {channel: contact}

"""Audit du 07/12/2026, n° 57 (N-D14) : nue-propriété, usufruit et quote-part indivise repérés dans l'annonce.

Textes, noms et URL fictifs.
"""

from __future__ import annotations

import pytest

from src.normalize import normalize_sale
from src.property_rights import (
    BARE_OWNERSHIP,
    FIELD,
    UNDIVIDED_SHARE,
    USUFRUCT,
    detect_partial_rights,
    record_property_rights,
)
from src.sale_finalization import derive_sale_facts


def _kinds(text: str) -> list[str]:
    rights = detect_partial_rights([("description", text)])
    return rights["kinds"] if rights else []


@pytest.mark.parametrize(
    ("text", "kinds"),
    [
        ("Nue-propriété d'un appartement de 3 pièces", [BARE_OWNERSHIP]),
        ("Vente de la nue propriete d'une maison", [BARE_OWNERSHIP]),
        ("NUE‑PROPRIÉTÉ D'UN STUDIO", [BARE_OWNERSHIP]),
        ("Les nues-propriétés de deux lots", [BARE_OWNERSHIP]),
        ("Le nu-propriétaire sera l'adjudicataire", [BARE_OWNERSHIP]),
        ("La vente porte sur l’usufruit d'une maison", [USUFRUCT]),
        ("Maison vendue en usufruit", [USUFRUCT]),
        (
            "La vente porte sur la nue-propriété ; l'usufruitière, âgée de 92 ans, réside dans les lieux.",
            [BARE_OWNERSHIP, USUFRUCT],
        ),
        ("Les droits indivis portant sur une maison d'habitation", [UNDIVIDED_SHARE]),
        ("Les droits et parts indivis d'un appartement", [UNDIVIDED_SHARE]),
        ("La moitié indivise d'un appartement", [UNDIVIDED_SHARE]),
        ("1/2 indivis d'une maison avec cour", [UNDIVIDED_SHARE]),
        ("Les 2/3 indivis d'un terrain à bâtir", [UNDIVIDED_SHARE]),
        ("50 % indivis d'un local commercial", [UNDIVIDED_SHARE]),
        ("Deux tiers indivis d'une grange", [UNDIVIDED_SHARE]),
        ("Une quote-part indivise de la maison", [UNDIVIDED_SHARE]),
        ("Une quote-part de 50 % d'un immeuble de rapport", [UNDIVIDED_SHARE]),
        ("Une quote‑part d’un tiers d'une maison", [UNDIVIDED_SHARE]),
    ],
)
def test_partial_rights_are_read_whatever_the_accents_dashes_and_case(text: str, kinds: list[str]) -> None:
    assert _kinds(text) == kinds


@pytest.mark.parametrize(
    "text",
    [
        # Copropriété : la quote-part ou l'indivis porte sur les parties communes, le sol ou les charges.
        "Quote-part des charges de copropriété : 1 200 € par an.",
        "Un appartement avec la quote-part indivise des parties communes générales.",
        "Lot n° 12 et les 125/1000èmes indivis de la propriété du sol et des parties communes.",
        "Et une quote-part dans la propriété du sol : indéterminée.",
        "Une quote-part de 50 % des charges d'entretien.",
        "Quote-part indivise de 250/10000èmes.",
        "Lot n° 4 et les droits indivis y attachés.",
        "Maison et un tiers indivis du chemin d'accès.",
        "Appartement, cave et parties communes.",
        # L'indivision seule : la licitation vend le bien entier.
        "Vente sur licitation entre consorts indivisaires.",
        "Bien détenu en indivision par trois frères.",
        "Un mur indivisible sépare les deux jardins.",
        # Négations.
        "Le bien est vendu libre de tout usufruit.",
        "Le bien n'est grevé d'aucun usufruit.",
        "Vente en pleine propriété, sans usufruit.",
        "Il n'y a pas d'usufruit sur ce bien.",
        # Pleine propriété, terrain nu.
        "Maison vendue en pleine propriété.",
        "Un terrain nu propriété de la commune jouxte la parcelle.",
    ],
)
def test_coownership_shares_indivision_and_negations_are_not_partial_rights(text: str) -> None:
    assert detect_partial_rights([("description", text)]) is None


def test_the_evidence_names_the_field_and_quotes_the_original_text() -> None:
    rights = detect_partial_rights(
        [
            ("title", "Maison de ville"),
            ("description", "Vente de la nue‑propriété d’une maison. L'usufruitier occupe les lieux."),
        ]
    )

    assert rights["kinds"] == [BARE_OWNERSHIP, USUFRUCT]
    assert rights["evidence"][0] == {
        "kind": BARE_OWNERSHIP,
        "field": "description",
        "quote": "Vente de la nue‑propriété d’une maison. L'usufruitier occupe les lieux.",
    }
    assert rights["evidence"][1]["kind"] == USUFRUCT


def test_the_quote_carries_no_personal_name() -> None:
    rights = detect_partial_rights([("description", "Les droits indivis de Monsieur Jean FICTIVAL sur une maison.")])

    assert rights["kinds"] == [UNDIVIDED_SHARE]
    assert "FICTIVAL" not in rights["evidence"][0]["quote"]
    assert "droits indivis" in rights["evidence"][0]["quote"]


def _sale(**fields):
    return normalize_sale(
        {
            "source_name": "vench",
            "source_url": "https://example.test/vente/droits",
            "city": "Ville-Fictive",
            "property_type": "apartment",
            **fields,
        }
    )


def test_record_reads_title_description_and_source_description() -> None:
    sale = _sale(title="Appartement T2", description="Bel appartement lumineux.")
    sale.raw_payload["source_description"] = "La vente porte sur la moitié indivise du bien."

    record_property_rights(sale)

    assert sale.raw_payload[FIELD]["kinds"] == [UNDIVIDED_SHARE]
    assert sale.raw_payload[FIELD]["evidence"][0]["field"] == "source_description"


def test_nothing_read_leaves_no_field_and_a_stale_reading_is_removed() -> None:
    sale = _sale(title="Appartement T2", description="Bel appartement lumineux.")
    sale.raw_payload[FIELD] = {"kinds": [USUFRUCT], "evidence": []}

    record_property_rights(sale)

    # Aucune mention : l'information reste inconnue, jamais « pleine propriété ».
    assert FIELD not in sale.raw_payload


def test_derived_sale_facts_carry_the_partial_rights() -> None:
    sale = _sale(title="Nue-propriété d'un appartement", description="Appartement de 45 m² occupé par l'usufruitier.")

    derive_sale_facts(sale)

    assert sale.raw_payload[FIELD]["kinds"] == [BARE_OWNERSHIP, USUFRUCT]
    assert sale.raw_payload[FIELD]["evidence"][0]["field"] == "title"

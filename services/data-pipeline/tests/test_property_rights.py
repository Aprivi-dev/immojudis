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


@pytest.mark.parametrize(
    "text",
    [
        # Copropriété : la quote-part du lot dans les parties communes.
        "Un appartement et la quote-part indivise afférente à ce lot dans les parties communes.",
        "Un appartement et la quote-part indivise correspondante.",
        "Un appartement ainsi que la quote-part indivise attachée au lot.",
        "Les droits indivis afférents au lot.",
        "Les droits indivis dépendant de la copropriété.",
        # Licitation sans fraction : le bien indivis est vendu, rien ne dit qu'une part seulement l'est.
        "Vente sur licitation des droits indivis entre les héritiers.",
        "Licitation : les droits indivis des parties sont vendus pour le tout.",
        # Usufruit éteint ou nié.
        "L'usufruitier est décédé, la vente porte sur la pleine propriété.",
        "Maison, usufruit éteint.",
        "Bien non grevé d'usufruit.",
        "Le bien est libre de toute occupation et de tout usufruit.",
        "Usufruit : néant.",
        "Par la réunion de l'usufruit à la nue-propriété, pleine propriété.",
        "Le bien n'est pas vendu en nue-propriété.",
    ],
)
def test_coownership_lots_licitations_and_ended_usufructs_are_not_partial_rights(text: str) -> None:
    assert detect_partial_rights([("description", text)]) is None


@pytest.mark.parametrize(
    ("text", "kinds"),
    [
        # Les tantièmes d'un lot, plus loin dans la phrase, ne chiffrent pas la part vendue.
        ("La moitié indivise d'un appartement (lot 7) et des 85/1000èmes des parties communes", [UNDIVIDED_SHARE]),
        ("Les droits indivis portant sur le lot 4 (125/1000èmes des parties communes)", [UNDIVIDED_SHARE]),
        # Des centièmes sont une part du bien, pas des tantièmes de copropriété.
        ("Les 50/100èmes indivis d'une maison", [UNDIVIDED_SHARE]),
        ("Une demie indivise d'une maison", [UNDIVIDED_SHARE]),
        ("Un demi indivis d'une maison", [UNDIVIDED_SHARE]),
        ("Vente de la nue\u00adpropriété d'une maison", [BARE_OWNERSHIP]),
        # Une licitation qui dit la fraction vendue.
        ("Vente sur licitation de la moitié indivise d'une maison", [UNDIVIDED_SHARE]),
        ("Licitation : les droits indivis (1/2) de l'un des héritiers sur une maison", [UNDIVIDED_SHARE]),
    ],
)
def test_shares_named_by_their_own_fraction_are_read(text: str, kinds: list[str]) -> None:
    assert _kinds(text) == kinds


@pytest.mark.parametrize(
    ("text", "kinds"),
    [
        # « : aucun » qui ne clôt pas la rubrique ne nie rien.
        ("Vente en nue-propriété : aucune visite possible", [BARE_OWNERSHIP]),
        ("Nature des droits : nue-propriété : aucun occupant", [BARE_OWNERSHIP]),
        # L'adjectif suivi d'autre chose qu'un lot de copropriété, ou une fraction dite : une vraie part.
        ("Les droits indivis correspondant à la moitié d'une maison", [UNDIVIDED_SHARE]),
        ("Les droits indivis afférents à la succession, soit la moitié de la maison", [UNDIVIDED_SHARE]),
        ("La moitié indivise correspondant aux droits du débiteur", [UNDIVIDED_SHARE]),
        ("Les 1/2 indivis afférents au lot 3 d'un immeuble", [UNDIVIDED_SHARE]),
        # Licitation : une fraction rattachée à la mention.
        ("Licitation : droits indivis à concurrence de la moitié", [UNDIVIDED_SHARE]),
        ("Vente sur licitation de la moitié des droits indivis d'une maison", [UNDIVIDED_SHARE]),
    ],
)
def test_a_heading_a_lot_adjective_or_a_licitation_keeps_a_stated_share(text: str, kinds: list[str]) -> None:
    assert _kinds(text) == kinds


@pytest.mark.parametrize(
    "text",
    [
        # Licitation : une fraction de passage n'est pas la part vendue.
        "Vente sur licitation des droits indivis d'une maison, audience du 12/03/2027",
        "Vente sur licitation des droits indivis d'une maison, section AB 12/13",
        "Vente sur licitation des droits indivis, opposable aux tiers",
        "Licitation : droits indivis sur une maison avec demi-niveau",
        "Licitation : droits indivis, consignation de 10 % du prix",
        # Une mention éteinte invalide les suivantes de la même phrase.
        "L'usufruit est éteint par le décès de l'usufruitière",
        "Quote-part indivise : néant",
    ],
)
def test_passing_fractions_and_ended_mentions_prove_nothing(text: str) -> None:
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


def test_a_name_whose_civility_falls_outside_the_quote_is_removed_too() -> None:
    # « Monsieur » tombe avant les 80 caractères de l'extrait, le nom dedans : le texte entier est filtré d'abord.
    text = (
        "Saisie contre Monsieur Jean FICTIVAL, demeurant à Ville-Fictive, rue des Lilas, qui détient ici "
        "la nue-propriété d'une maison de village."
    )
    assert text.index("nue-propriété") - text.index("Jean") < 80 < text.index("nue-propriété") - text.index("Monsieur")

    rights = detect_partial_rights([("description", text)])

    assert rights["kinds"] == [BARE_OWNERSHIP]
    quote = rights["evidence"][0]["quote"]
    assert "FICTIVAL" not in quote and "Jean" not in quote
    assert "nue-propriété d'une maison" in quote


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

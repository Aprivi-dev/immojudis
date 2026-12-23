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
from src.sale_finalization import derive_sale_facts, finalize_sale_for_app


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


@pytest.mark.parametrize(
    "text",
    [
        # Une part d'annexe à côté d'un bien vendu en entier.
        "Une maison et la moitié indivise d'une cour",
        "Une maison d'habitation et le 1/3 indivis d'un parking",
        "Appartement T3 avec droits indivis sur un puits",
        "Pavillon. 1/12 indivis de la voirie du lotissement.",
        "Un appartement ainsi que 1/8ème indivis de l'aire de stationnement",
        "Maison et une quote-part d'un tiers d'une petite cour",
        "Une maison et la moitié indivise d'un chemin desservant la maison voisine",
        "Une maison. La moitié indivise d'une parcelle à usage de passage.",
        "Une maison et la moitié indivise d'un terrain",
        "Immeuble et 1/4 indivis du local à vélos",
        "La moitié indivise d'une cour et une maison",
        # Un usufruit éteint, une pleine propriété reformée.
        "L'usufruit s'est éteint au décès de l'usufruitière.",
        "L'usufruit s'est éteint au décès. Les nus-propriétaires vendent la maison.",
        "L'usufruit de la mère s'est éteint en 2020.",
        "Maison libre, l'usufruit ayant pris fin.",
        "L'usufruit a pris fin.",
        "Suite à l'extinction de l'usufruit, la maison est libre.",
        "Après renonciation à l'usufruit, la maison est vendue libre.",
        "Suite au décès de l'usufruitier, maison libre.",
        "Par la réunion de l'usufruit et de la nue-propriété",
        "Par la réunion de la nue-propriété et de l'usufruit",
        # Les titulaires des droits vendent ensemble le bien entier.
        "Les nus-propriétaires et l'usufruitier vendent la pleine propriété.",
        "L'usufruitière et le nu-propriétaire vendent ensemble la maison en pleine propriété.",
        # Licitation : la part de chaque propriétaire, pas ce qui est vendu.
        "Licitation d'une maison appartenant à deux héritiers, chacun pour moitié indivise",
        "Vente d'une maison détenue par deux frères, chacun pour la moitié indivise",
        "Vente sur licitation d'une maison, propriétaires pour 1/2 indivis",
    ],
)
def test_a_right_that_is_not_on_the_property_sold_is_not_a_partial_right(text: str) -> None:
    assert detect_partial_rights([("description", text)]) is None


@pytest.mark.parametrize(
    ("text", "kinds"),
    [
        ("La nue-propriété d'un appartement", [BARE_OWNERSHIP]),
        ("Maison de ville : la moitié indivise d'une maison", [UNDIVIDED_SHARE]),
        ("1/2 en indivision d'un immeuble", [UNDIVIDED_SHARE]),
        ("La moitié indivise d'un terrain à bâtir", [UNDIVIDED_SHARE]),
        ("La moitié indivise d'une spacieuse maison", [UNDIVIDED_SHARE]),
        ("Maison. La moitié indivise d'une cour et d'une maison", [UNDIVIDED_SHARE]),
        ("Appartement. La moitié indivise d'une parcelle à usage d'habitation", [UNDIVIDED_SHARE]),
        ("Maison. Vente de la moitié indivise de la succession", [UNDIVIDED_SHARE]),
        ("Maison dont la moitié indivise appartient au débiteur", [UNDIVIDED_SHARE]),
        # L'annexe est elle-même le bien vendu.
        ("Garage. La moitié indivise d'un garage", [UNDIVIDED_SHARE]),
        # Un vrai droit à côté d'une part d'annexe.
        ("La moitié indivise d'une maison et 1/3 indivis d'un parking", [UNDIVIDED_SHARE]),
        # Un usufruit qui dure, ou qui s'éteindra.
        ("La nue-propriété, l'acquéreur aura la pleine propriété au décès de l'usufruitier", [BARE_OWNERSHIP, USUFRUCT]),
        ("Maison vendue en usufruit, qui s'éteint au décès du vendeur", [USUFRUCT]),
        ("Nue-propriété d'une maison jusqu'à l'extinction de l'usufruit", [BARE_OWNERSHIP]),
        ("La nue-propriété de la maison de feu l'exploitant décédé", [BARE_OWNERSHIP]),
        # Le quart en pleine propriété est lui-même une part.
        (
            "Vente d'un quart en pleine propriété et de trois quarts en nue-propriété",
            [BARE_OWNERSHIP, UNDIVIDED_SHARE],
        ),
        ("La vente porte sur la pleine propriété du lot 1 et la nue-propriété du lot 2", [BARE_OWNERSHIP]),
        ("La nue-propriété du lot 1 et la vente en pleine propriété du lot 2", [BARE_OWNERSHIP]),
    ],
)
def test_a_right_on_the_property_sold_or_a_doubt_keeps_the_mention(text: str, kinds: list[str]) -> None:
    assert _kinds(text) == kinds


def test_the_property_sold_is_known_from_another_field_or_from_its_type() -> None:
    annex = ("description", "1/3 indivis d'un parking")

    assert detect_partial_rights([("title", "Maison de village"), annex]) is None
    assert detect_partial_rights([annex]) is not None  # le parking est peut-être le bien vendu

    sale = _sale(title="Vente aux enchères", description="1/3 indivis d'un parking")
    record_property_rights(sale)
    assert FIELD not in sale.raw_payload  # type de bien : appartement


# Phrase, type de la vente, natures lues par la règle publiée, natures attendues.
_SHARE, _NONE = [UNDIVIDED_SHARE], []
_TABLE = [
    # Un nom absent de la liste des annexes : la part porte sur le bien vendu, même à côté d'une « maison ».
    *(
        (f"La moitié indivise {named}. Maison de 200 m².", kind, _SHARE, _SHARE)
        for kind in ("house", "commercial", None)
        for named in (
            "d'une bastide provençale avec piscine",
            "d'un mas",
            "d'un mazet",
            "d'une échoppe",
            "d'une résidence secondaire",
            "d'un penthouse",
            "d'un corps de bâtiment",
            "d'un plateau de bureaux",
            "d'une surface commerciale",
            "du volume n° 3",
            "d'un rez-de-chaussée",
            "du premier étage",
            "d'une exploitation agricole",
            "des murs d'une boutique",
            "d'un garage automobile",
        )
    ),
    # Le nom d'une personne, masqué avant la lecture, n'est jamais une annexe.
    ("Les droits indivis de Monsieur DUPONT, soit la moitié, sur un appartement", "apartment", _SHARE, _SHARE),
    ("La quote-part indivise de Monsieur MARTIN dans une maison", "house", _SHARE, _SHARE),
    (
        "Maison de village de 90 m² sur deux niveaux, avec jardin clos et cave voûtée, proche des commerces. "
        "La vente porte sur la quote-part indivise de Monsieur MARTIN dans une maison. Visite sur rendez-vous.",
        "house",
        _SHARE,
        _SHARE,
    ),
    ("Licitation : les droits indivis de Monsieur DUPONT, soit la moitié, sur une maison", "house", _NONE, _SHARE),
    # Le garage, le box ou la cave est le bien vendu.
    ("La moitié indivise d'un garage", "parking", _SHARE, _SHARE),
    ("Appartement voisin. La moitié indivise d'un box", "parking", _SHARE, _SHARE),
    ("La moitié indivise d'un garage dans un ensemble immobilier", None, _SHARE, _SHARE),
    ("La moitié indivise d'un box au sous-sol du bâtiment A", "other", _SHARE, _SHARE),
    ("La moitié indivise d'une cave. L'immeuble est en bon état.", "unknown", _SHARE, _SHARE),
    ("La moitié indivise d'une cave. Immeuble en bon état.", "unknown", _SHARE, _SHARE),
    ("La moitié indivise d'un garage situé sous une maison", None, _SHARE, _SHARE),
    ("Vente de la moitié indivise d'un garage d'un immeuble", None, _SHARE, _SHARE),
    # Un type « building » ou « commercial » peut venir du lieu : le texte doit nommer le bâtiment comme bien vendu.
    *(
        (text, kind, _SHARE, _SHARE)
        for kind in ("building", "commercial")
        for text in (
            "La moitié indivise d'un garage",
            "La moitié indivise d'un garage dans un immeuble en copropriété, lot n° 45",
            "Immeuble en copropriété. La moitié indivise d'une cave",
            "Un box au sous-sol d'un immeuble et la moitié indivise d'un garage",
        )
    ),
    ("Immeuble de rapport. 1/2 indivis d'une cour", "building", _SHARE, _NONE),
    ("Local commercial et la moitié indivise d'une cave", "commercial", _SHARE, _NONE),
    ("La moitié indivise d'une cave viticole", "house", _SHARE, _SHARE),
    # Une annexe à côté d'un bien vendu en entier, connu par son type ou nommé comme bien vendu.
    ("La moitié indivise d'un garage", "apartment", _SHARE, _NONE),
    ("Un appartement et la moitié indivise d'une cave", None, _SHARE, _NONE),
    ("Vente aux enchères publiques d'une maison. 1/2 indivis d'un garage", None, _SHARE, _NONE),
    ("Bastide et la moitié indivise de deux places de parking", "house", _SHARE, _NONE),
    ("Maison et 1/2 indivis du mur mitoyen", "house", _SHARE, _NONE),
    ("Appartement et 1/50 indivis des espaces verts, de la piscine et des équipements", "apartment", _SHARE, _NONE),
    ("Maison et la moitié indivise d'une cour, d'une contenance de 50 m²", "house", _SHARE, _NONE),
    ("Terrain à bâtir et 1/4 indivis du chemin d'accès", "land", _NONE, _NONE),
    # L'annexe et le bien : la part porte aussi sur le bien.
    ("La moitié indivise d'une cour et d'un mazet", "house", _SHARE, _SHARE),
    ("La moitié indivise d'un garage, d'une cave et d'une maison de village en pierre", "house", _SHARE, _SHARE),
    ("La moitié indivise d'un garage surmonté d'un appartement", "apartment", _SHARE, _SHARE),
    ("La moitié indivise d'un garage aménagé en studio", "apartment", _SHARE, _SHARE),
    # Une vente de parking garde la mention, même quand le texte nomme une maison ; un chemin d'accès n'est jamais vendu.
    ("Une maison et la moitié indivise d'un garage", "parking", _SHARE, _SHARE),
    ("Un garage et 1/10 indivis du chemin d'accès", "parking", _NONE, _NONE),
    # Licitation : la part vendue, ou celle de chaque propriétaire.
    ("Licitation partielle : vente pour moitié indivise d'une maison", "house", _SHARE, _SHARE),
    ("Vente sur licitation d'une maison, propriétaires pour 1/2 indivis", "house", _SHARE, _NONE),
    (
        "Licitation. M. X, propriétaire indivis, vend pour moitié indivise la maison",
        "house",
        _SHARE,
        _SHARE,
    ),
    # Plusieurs lots : chacun se lit seul.
    ("Lot 1 : une maison. Lot 2 : la moitié indivise d'un garage.", "house", _SHARE, _SHARE),
    ("Premier lot : une maison. Deuxième lot : la moitié indivise d'une cave.", "building", _SHARE, _SHARE),
    ("Lot 1 : une maison et la moitié indivise d'une cour. Lot 2 : un terrain.", "house", _SHARE, _NONE),
    # Usufruit éteint : pour son lot et la phrase qui suit, pas pour toute l'annonce.
    (
        "Lot 1 : l'usufruit s'est éteint. Lot 2 : le nu-propriétaire vend ses droits sur un terrain.",
        "house",
        [BARE_OWNERSHIP, USUFRUCT],
        [BARE_OWNERSHIP],
    ),
    (
        "L'usufruit du lot 1 s'est éteint, la nue-propriété du lot 2 est vendue.",
        "house",
        [BARE_OWNERSHIP, USUFRUCT],
        [BARE_OWNERSHIP],
    ),
    (
        "L'usufruit du terrain a pris fin. Maison libre. Visite le mardi. Le nu-propriétaire vend ses droits.",
        "house",
        [BARE_OWNERSHIP, USUFRUCT],
        [BARE_OWNERSHIP],
    ),
    (
        "L'usufruit de la mère s'est éteint. L'usufruitier survivant occupe la maison.",
        "house",
        [USUFRUCT],
        [USUFRUCT],
    ),
    (
        "L'usufruitier est décédé pour la moitié, l'usufruit du survivant subsiste.",
        "house",
        _NONE,
        [USUFRUCT],
    ),
    # Formes courantes que la règle publiée ne lit pas.
    ("La moitié (1/2) indivise d'un appartement", "apartment", _NONE, _SHARE),
    ("Appartement vendu à hauteur de la moitié en pleine propriété", "apartment", _NONE, _SHARE),
    ("La moitié en pleine propriété d'une maison", "house", _NONE, _SHARE),
    ("Maison appartenant à deux frères pour moitié en pleine propriété", "house", _NONE, _NONE),
    ("1/2 en indivision d'un immeuble", "building", _NONE, _SHARE),
    # Une fraction en pleine propriété qui ne dit pas la part vendue.
    ("Maison à M. X (1/2 en pleine propriété) et Mme Y (1/2 en pleine propriété)", "house", _NONE, _NONE),
    ("M. DUPONT (1/3 en pleine propriété) et Mme DUPONT (deux tiers en pleine propriété)", "house", _NONE, _NONE),
    ("Une maison, les époux étant propriétaires chacun de la moitié en pleine propriété", "house", _NONE, _NONE),
    ("Maison cadastrée AB 12/13 en pleine propriété", "house", _NONE, _NONE),
    ("Maison cadastrée section AB n° 12/13 en pleine propriété", "house", _NONE, _NONE),
    ("M. DUPONT pour 1/3 en pleine propriété et Mme DUPONT pour 2/3 en pleine propriété", "house", _NONE, _NONE),
    ("M. X, 25 % en pleine propriété, Mme Y, 25 % en pleine propriété, et M. Z, 1/2 en pleine propriété", "house",
     _NONE, _NONE),
    ("Maison, les deux frères étant chacun propriétaire de la moitié en pleine propriété", "house", _NONE, _NONE),
    ("Les époux détiennent chacun la moitié en pleine propriété de la maison", "house", _NONE, _NONE),
    # Plusieurs fractions dans la phrase, mais une part vendue : dans le doute, la mention reste.
    ("Les droits de M. X (1/2 en pleine propriété) sur un appartement", "apartment", _NONE, _SHARE),
    *(
        (text, "house", _NONE, _SHARE)
        for text in (
            "Lot 1 : la moitié en pleine propriété d'une maison, lot 2 : la moitié en pleine propriété d'un appartement.",
            "Vente de la moitié en pleine propriété appartenant à M. X, l'autre moitié en pleine propriété restant à "
            "Mme Y.",
            "Vente de la moitié en pleine propriété appartenant à M. DUPONT, l'autre moitié en pleine propriété restant "
            "à Mme MARTIN.",
            "50 % en pleine propriété, soit la moitié en pleine propriété, d'un appartement.",
            "Les trois quarts en pleine propriété d'une maison et le quart en pleine propriété d'un garage.",
            "Les droits de M. DUPONT (1/2 en pleine propriété), conjoint de Mme DUPONT (1/2 en pleine propriété).",
            "Vente des droits de M. DUPONT (1/2 en pleine propriété), Mme DUPONT (1/2 en pleine propriété) conservant "
            "les siens.",
            "M. DUPONT (1/2 en pleine propriété) vend sa part à Mme MARTIN (1/2 en pleine propriété).",
            "M. DUPONT (1/2 en pleine propriété) du lot 1 et Mme MARTIN (1/2 en pleine propriété) du lot 2.",
            "M. DUPONT (1/4 en pleine propriété) et Mme DUPONT (1/4 en pleine propriété) vendent.",
            "Une maison pour les deux tiers en pleine propriété et un terrain pour le tiers en pleine propriété.",
        )
    ),
    ("Lots 1 et 2, vendus chacun pour la moitié indivise", "house", _SHARE, _SHARE),
    # Le tout, ou la part de chaque propriétaire : le bien est vendu en entier.
    ("Maison vendue à hauteur de 100 % en pleine propriété", "house", _NONE, _NONE),
    ("Les 100/100 en pleine propriété d'une maison", "house", _NONE, _NONE),
    ("Maison vendue par ses deux propriétaires, 1/2 indivis chacun", "house", _SHARE, _NONE),
]


@pytest.mark.parametrize(("text", "property_type", "published", "kinds"), _TABLE)
def test_the_share_of_a_listed_annex_is_the_only_one_left_out(
    text: str, property_type: str | None, published: list[str], kinds: list[str]
) -> None:
    """``published`` : ce que lisait la règle d'avant ; un écart avec ``kinds`` est un changement voulu."""
    rights = detect_partial_rights([("description", text)], property_type=property_type)
    assert (rights["kinds"] if rights else []) == kinds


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


@pytest.mark.parametrize(
    ("facts", "kinds"),
    [
        (
            {
                "title": "Un garage dans un immeuble",
                "description": "La moitié indivise d'un garage dans un immeuble en copropriété, lot n° 45",
            },
            _SHARE,
        ),
        (
            {
                "title": "Une cave dans un immeuble en copropriété",
                "description": "La moitié indivise d'une cave. Immeuble en copropriété de six étages.",
            },
            _SHARE,
        ),
        (
            {"title": "Un box au sous-sol du bâtiment B", "description": "1/2 indivis d'un box au sous-sol du bâtiment B"},
            _SHARE,
        ),
        (
            {
                "title": "Garage avec bureaux",
                "property_type": "Local commercial",
                "description": "La moitié indivise d'un garage avec bureaux",
            },
            _SHARE,
        ),
        (
            {
                "title": "Un appartement de 50 m² et 1/2 indivis d'une cave",
                "description": "Un appartement de 50 m² et 1/2 indivis d'une cave",
            },
            _NONE,
        ),
    ],
)
def test_the_collected_sale_keeps_the_share_of_an_annex_sold_alone(facts: dict[str, str], kinds: list[str]) -> None:
    sale = normalize_sale({"source_name": "licitor", "source_url": "https://www.licitor.com/annonce/1", **facts})

    finalize_sale_for_app(sale, geocode=False)

    assert sale.raw_payload.get(FIELD, {}).get("kinds", []) == kinds

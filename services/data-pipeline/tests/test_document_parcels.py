"""Référence cadastrale lue dans les pièces : ce qui est retenu, ce qui est refusé et pourquoi (textes inventés)."""

from __future__ import annotations

import pytest

from src.document_parcels import DocumentParcels, SaleContext, read_document_parcels
from src.document_reading import ReadingDocument

SALE = SaleContext("Exempleville", "33999", multi_lot=False)
TITLE = "DÉSIGNATION DU BIEN. "


def _document(*pages: str, kind: str = "cahier_conditions_vente", index: int = 1) -> ReadingDocument:
    url = f"https://pieces.example/{index}.pdf"
    return ReadingDocument(index, "Pièce", url, kind, dict(enumerate(pages, start=1)))


def _read(*pages: str, sale: SaleContext = SALE, **options) -> tuple[str, DocumentParcels | None]:
    reading = read_document_parcels(sale, [_document(*pages, **options)])
    return reading.outcome, reading.parcels


def _refs(parcels: DocumentParcels | None) -> list[str]:
    assert parcels is not None
    return [f"{'' if ref.prefix == '000' else ref.prefix + ' '}{ref.label()}" for ref in parcels.refs]


def _outcome(*pages: str, **options) -> str:
    outcome, parcels = _read(*pages, **options)
    assert (outcome == "found") == (parcels is not None)
    return outcome


@pytest.mark.parametrize("text,refs,area", [
    ("Une maison cadastrée section AB n° 12 pour 06 a 40 ca.", ["AB 12"], 640),
    ("Une maison cadastrée section AB n° 12, lieudit Le Bourg, d'une contenance de 00 ha 06 a 40 ca.", ["AB 12"], 640),
    ("Une maison cadastrée section AB n° 12.", ["AB 12"], None),
    ("Une maison cadastrée AB 12 pour une contenance de 640 m².", ["AB 12"], 640),
    ("Une maison cadastrée section AB n° 12 pour 06 a 40 ca, soit 640 m².", ["AB 12"], 640),
    ("Un terrain, section ab numéro 0012.", ["AB 12"], None),
    ("Un terrain cadastré section 0A n° 12.", ["A 12"], None),
    ("Un terrain cadastré section AB sous le n° 12 « 14 rue de la Gare » pour 06 a 40 ca.", ["AB 12"], 640),
    ("Un terrain cadastré section AB n° 12, acte publié volume 2019 P n° 1234.", ["AB 12"], None),
    ("Parcelles cadastrées section AB n° 12 et 13.", ["AB 12", "AB 13"], None),
    ("Terrains figurant au cadastre : AB 12, 13 et 14.", ["AB 12", "AB 13", "AB 14"], None),
    ("Trois parcelles cadastrées section AB n° 12 à 14.", ["AB 12", "AB 13", "AB 14"], None),
    ("Le tout cadastré section AB n° 12, n° 13 et section AC n° 5.", ["AB 12", "AB 13", "AC 5"], None),
    ("Cadastrées section AB n° 12, 13 et 14, pour une contenance totale de 12 a 30 ca.", ["AB 12", "AB 13", "AB 14"], 1230),
    ("Cadastrées section AB n° 12 et 13 pour 12 a 30 ca.", ["AB 12", "AB 13"], None),
    (
        "Cadastré : section AB n° 12 pour 05 a 20 ca, section AB n° 13 pour 02 a 10 ca.",
        ["AB 12", "AB 13"], 730,
    ),
])  # fmt: skip
def test_a_plain_designation_is_read(text, refs, area):
    outcome, parcels = _read(TITLE + text)
    assert (outcome, _refs(parcels), parcels.total_area_m2) == ("found", refs, area)


@pytest.mark.parametrize("rows,refs,area", [
    (
        "AB 12 LE BOURG 00 ha 05 a 20 ca AB 13 LE BOURG 00 ha 02 a 10 ca Total surface : 00 ha 07 a 30 ca",
        ["AB 12", "AB 13"], 730,
    ),
    ("AB 12 LE BOURG 00 ha 05 a 20 ca 13 LE BOURG 00 ha 02 a 10 ca", ["AB 12", "AB 13"], 730),
    ("AB 12 14 RUE DU BAC 00 ha 05 a 20 ca AC 3 16 RUE DU BAC 00 ha 02 a 10 ca", ["AB 12", "AC 3"], 730),
    ("123 AB 12 LE BOURG 00ha05a20ca 123 AC 13 LE BOURG 00ha02a10ca", ["123 AB 12", "123 AC 13"], 730),
])  # fmt: skip
def test_a_table_of_parcels_is_read_with_its_areas(rows, refs, area):
    outcome, parcels = _read(TITLE + f"Figurant au cadastre de la manière suivante : Section N° Lieudit Surface {rows}")
    assert (outcome, _refs(parcels), parcels.total_area_m2) == ("found", refs, area)


@pytest.mark.parametrize("text,refs", [
    ("Une maison cadastrée sect. AB n° 12.", ["AB 12"]),
    ("Une maison cadastrée sect AB n° 12.", ["AB 12"]),
    ("Une maison, sect. AB n° 12.", ["AB 12"]),
    ("Une maison cadastrée sect.AB n°12.", ["AB 12"]),
    ("Une maison cadastrée Sect. : AB, n° 12.", ["AB 12"]),
    ("Une maison cadastrée SECT. AB N° 12 et 13, sect. AC n° 5.", ["AB 12", "AB 13", "AC 5"]),
    ("Parcelle cadastrée AB 12.", ["AB 12"]),
    ("Parcelles cadastrées AB 12, 13 et 14.", ["AB 12", "AB 13", "AB 14"]),
    ("Parcelle cadastrée AB n° 12 pour 06 a 40 ca.", ["AB 12"]),
    ("Une maison cadastrée AB n° 12.", ["AB 12"]),
    ("Une maison figurant au cadastre AB 12 et 13.", ["AB 12", "AB 13"]),
])  # fmt: skip
def test_usual_abbreviations_are_read(text, refs):
    assert _refs(_read(TITLE + text)[1]) == refs


@pytest.mark.parametrize("text,outcome", [
    ("Une maison cadastrée sect. AB n° l2.", "unreadable_reference"),
    ("Une maison cadastrée secton AB n° 12.", "unreadable_reference"),
    ("Une maison cadastrée secteur AB n° 12.", "unreadable_reference"),
    ("Une maison cadastrée sect. 12.", "unreadable_reference"),
    ("Une maison cadastrée sect. AB n° 12 et sect. AC.", "unreadable_reference"),
    ("Une maison cadastrée sect. AB n° 12 lieudit Le Bourg et sect. AC n° 5.", "unreadable_reference"),
    ("Une maison cadastrée sect. AB n° 12 pour partie.", "partial_parcel"),
    ("Une maison. La parcelle voisine cadastrée AC 45.", "refused_context"),
    ("Une maison. Le fonds voisin est cadastré sect. AC n° 45.", "refused_context"),
    ("Une maison à AUTREVILLE, parcelle cadastrée AB 12.", "other_commune"),
    ("Une maison, parcelle AB 12.", "unproven_reference"),
    ("Une maison cadastrée, bâtiment A 12.", "no_reference"),
    ("Une maison cadastrée en zone UB 3.", "no_reference"),
    ("Une maison. Parcelle cadastrée en zone UB 3.", "no_reference"),
    ("Parcelle cadastrée lot A 12.", "no_reference"),
    ("Seule une partie du terrain est vendue. Un terrain cadastré section AB n° 12.", "partial_parcel"),
    ("Une partie du terrain est en pente. Un terrain cadastré section AB n° 12.", "found"),
])  # fmt: skip
def test_an_abbreviation_lifts_no_refusal(text, outcome):
    assert _outcome(TITLE + text) == outcome


@pytest.mark.parametrize(
    "text",
    [
        "Maison cadastrée section AB n° 12, 14 rue des Lilas.",
        "Maison cadastrée section AB n° 12, 14 bis, avenue des Lilas.",
        "Maison cadastrée section AB n° 12, 14 mars 2026.",
        "Maison cadastrée section AB n° 12, 14/03/2026.",
        "Maison cadastrée section AB n° 12, article 14 du cahier.",
        "Maison cadastrée section AB n° 12, page 14.",
        "Maison cadastrée section AB n° 12, 33999 Exempleville.",
        "Maison cadastrée section AB n° 12, 3ème étage.",
        "Maison cadastrée section AB n° 12, 90 m² habitables.",
    ],
)
def test_a_street_number_a_date_an_article_or_a_page_is_not_a_parcel(text):
    assert _refs(_read(TITLE + text)[1]) == ["AB 12"]


@pytest.mark.parametrize(
    "text",
    [
        "Section II. Article 12 : les enchères. Section A - Article 14.",
        "Plan cadastral au 1/500. Le bien longe la RD 12.",
        "Maison cadastrée, bâtiment A 12.",
        "La section AB du plan est en zone UB 12.",
    ],
)
def test_text_without_a_designation_gives_no_reference(text):
    assert _outcome(TITLE + text) == "no_reference"


@pytest.mark.parametrize(
    "text",
    [
        "Maison cadastrée section AB n° 12 et 3 caves.",
        "Maison cadastrée section AB n° 12 - 13.",
        "Maison cadastrée section AB n° 12, 2025.",
        "Maison cadastrée section AB n° 12. 13 et 14.",
        "Maison cadastrée sous les numéros 12 et 13 de la section AB.",
        "Maison cadastrée section AB n° 12/5.",
        "MAISON CADASTREE SECTION AB N° 12 A 15.",
        "Maison cadastrée section 12 n° 45.",
        "Maison cadastrée n° 125 section AB.",
        "Maison cadastrée section A1 n° 25.",
        "Maison cadastrée section AB n° 12 lieudit Le Bourg et n° 13 lieudit La Croix.",
        "Maison cadastrée section AB n° 12 et section 5 n° 10.",
        "Terrain cadastré section AB et AC n° 12.",
        "Cadastré : AB 12 5 a 00 ca Total section AB 5 a 00 ca AC 4 10 a 00 ca Total section AC 10 a 00 ca.",
        "Cadastré : AB 12 LE BOURG 2 00 ha 05 a 20 ca AB 13 LE BOURG 2 00 ha 02 a 10 ca.",
        "Terrain cadastré 123 AB 45 et AC 12.",
        "Terrain cadastré section AB n° 12 à 400.",
    ],
)
def test_a_list_that_cannot_be_read_to_its_end_gives_nothing(text):
    assert _outcome(TITLE + text) in {"unreadable_reference", "partial_parcel"}


@pytest.mark.parametrize(
    "text",
    [
        "Section 123 AB n° 45.",
        "Terrain cadastré 123 AB 45.",
        "Terrain cadastré préfixe 123 section AB numéro 45.",
        "Terrain cadastré section 123 AB n° 45.",
    ],
)
def test_the_prefix_of_a_merged_commune_is_kept(text):
    _, parcels = _read(TITLE + text)
    assert [(ref.prefix, ref.section, ref.number) for ref in parcels.refs] == [("123", "AB", "45")]


@pytest.mark.parametrize(
    "text",
    [
        "ORIGINE DE PROPRIETE. Le bien cadastré section AB n° 12 a été acquis.",
        "Terrain anciennement cadastré section AB n° 12.",
        "Terrain cadastré section AB n° 12, devenue la parcelle nouvelle.",
        "Terrain provenant de la parcelle cadastrée section AB n° 12.",
        "Terrain issu de la division de la parcelle cadastrée section AB n° 12.",
        "Le mur longe la propriété voisine cadastrée section AB n° 12.",
        "La maison confronte au nord la parcelle cadastrée section AB n° 12.",
        "Tenants et aboutissants : parcelle cadastrée section AB n° 12.",
        "Servitude de passage sur la parcelle cadastrée section AB n° 12.",
        "La parcelle cadastrée section AB n° 12 est le fonds servant.",
        "Relevé de propriété : biens cadastrés section AB n° 12.",
    ],
)
def test_another_plot_or_a_former_reference_is_left_aside(text):
    assert _outcome(TITLE + text) == "refused_context"
    # Une vraie désignation, plus loin dans la pièce, reste lisible.
    assert _refs(_read(TITLE + text, TITLE * 6 + "Le bien vendu est cadastré section AC n° 3.")[1]) == ["AC 3"]


def test_the_context_at_the_bottom_of_the_previous_page_counts():
    assert _outcome(TITLE + "ORIGINE DE PROPRIETE", "Maison cadastrée section AB n° 12.") == "refused_context"


def test_the_new_reference_replaces_the_former_one():
    text = "Maison cadastrée section E n° 717, devenue section AA n° 12."
    assert _refs(_read(TITLE + text)[1]) == ["AA 12"]


@pytest.mark.parametrize(
    "text",
    [
        "Terrain cadastré section AB n° 12 pour partie.",
        "Terrain cadastré section AB n° 12 (pour partie).",
        "Terrain cadastré section AB n° 12, pour partie.",
        "Terrain cadastré section AB n° 12p.",
        "Terrain cadastré section AB n° 12 pour 06 a 40 ca, en partie.",
        "Une partie de la parcelle cadastrée section AB n° 12.",
    ],
)
def test_a_part_of_a_parcel_gives_nothing(text):
    assert _outcome(TITLE + text) == "partial_parcel"


@pytest.mark.parametrize(
    "text",
    [
        "Premier lot : une maison cadastrée section AB n° 12.",
        "Lot n° 1 : une maison cadastrée section AB n° 12. Lot n° 2 : un garage.",
        "Lot A : une maison cadastrée section AB n° 12. Lot B : un garage.",
        "Vente aux enchères publiques en deux lots. Maison cadastrée section AB n° 12.",
    ],
)
def test_several_lots_of_the_sale_give_nothing(text):
    assert _outcome(TITLE + text) == "several_lots"


def test_a_sale_of_a_listing_with_several_lots_gives_nothing():
    sale = SaleContext("Exempleville", "33999", multi_lot=True)
    assert _outcome("Maison cadastrée section AB n° 12.", sale=sale) == "several_lots"


@pytest.mark.parametrize(
    "lots",
    [
        "Les lots n° 12 et 45 de l'état descriptif de division.",
        "Lot n° 1 : un appartement et les 120/1000èmes des parties communes. Lot n° 2 : une cave.",
        "Le lot numéro 45 : un appartement. Immeuble divisé en 12 lots.",
    ],
)
def test_co_ownership_lots_keep_the_reference_of_the_building(lots):
    text = TITLE + f"Dans un ensemble immobilier en copropriété cadastré section AB n° 12 pour 06 a 40 ca. {lots}"
    assert _refs(_read(text)[1]) == ["AB 12"]


@pytest.mark.parametrize(
    "text",
    [
        "Maison sise à Autreville, cadastrée section AB n° 12.",
        "Maison, commune d'Autreville, cadastrée section AB n° 12.",
        "Maison, 33998 AUTREVILLE, cadastrée section AB n° 12.",
        "Maison à Autreville (33998), cadastrée section AB n° 12.",
        "Maison sise à Exempleville-les-Bains, cadastrée section AB n° 12.",
    ],
)
def test_another_commune_next_to_the_reference_gives_nothing(text):
    assert _outcome(TITLE + text) == "other_commune"


@pytest.mark.parametrize(
    "text",
    [
        "Maison sise à Exempleville, cadastrée section AB n° 12.",
        "MAISON SUR LA COMMUNE D'EXEMPLEVILLE (33999), cadastrée section AB n° 12.",
        "Maison, 3 rue du Bac, 33999 EXEMPLEVILLE, cadastrée section AB n° 12.",
    ],
)
def test_the_commune_of_the_sale_is_recognised(text):
    assert _outcome(TITLE + text) == "found"


def test_a_sale_without_a_commune_gives_nothing():
    assert _outcome("Maison cadastrée section AB n° 12.", sale=SaleContext(None, None, False)) == "commune_unknown"


@pytest.mark.parametrize(
    "city,postal,text,expected",
    [
        ("Paris 8ème", "75008", "Appartement à Paris 8ème, 75008 PARIS, cadastré section AB n° 12.", "found"),
        ("Paris", "75016", "Appartement sis à Paris 16ème, 75116 PARIS, cadastré section AB n° 12.", "found"),
        ("Paris 8ème", "75008", "Appartement, 75009 PARIS, cadastré section AB n° 12.", "other_commune"),
        ("Lyon", "69003", "Appartement, 69003 LYON, cadastré section AB n° 12.", "found"),
        ("Lyon", "69003", "Appartement sis à Lyon 7ème, cadastré section AB n° 12.", "other_commune"),
        ("Marseille", "13013", "Maison sise à Marseille (13013), cadastrée section 813 B n° 12.", "found"),
        ("Marseille 13e", None, "Maison sise à Marseille 14ème, cadastrée section 813 B n° 12.", "other_commune"),
    ],
)
def test_arrondissements_are_compared(city, postal, text, expected):
    assert _outcome(TITLE + text, sale=SaleContext(city, postal, False)) == expected


def test_documents_must_agree():
    first = _document("Maison cadastrée section AB n° 12.")
    same = _document("Maison cadastrée section AB n° 12 pour 06 a 40 ca.", kind="pv_huissier", index=2)
    other = _document("Maison cadastrée section AB n° 21.", kind="pv_huissier", index=2)
    reading = read_document_parcels(SALE, [first, same])
    parcels = reading.parcels
    # La page qui écrit aussi la contenance sert de preuve.
    assert (
        reading.outcome,
        parcels.document_type,
        parcels.document_url,
        parcels.page_number,
        parcels.total_area_m2,
    ) == (
        "found",
        "pv_huissier",
        "https://pieces.example/2.pdf",
        1,
        640,
    )
    assert read_document_parcels(SALE, [first, other]).outcome == "references_disagree"


def test_a_parcel_named_without_the_cadastre_contradicts_but_never_proves():
    assert _outcome(TITLE + "Maison et jardin, parcelle AB 12.") == "unproven_reference"
    designation = TITLE + "Maison cadastrée section AB n° 12. "
    assert _outcome(designation + "La parcelle AB 12 est close de murs.") == "found"
    assert _outcome(designation + "La parcelle n° 12 est close de murs.") == "found"
    assert _outcome(designation + "Ainsi que la parcelle AC 5.") == "references_disagree"
    assert _outcome(designation + "La parcelle n° 13 est vendue avec.") == "references_disagree"
    assert _outcome(designation + "Un mur la sépare de la parcelle voisine n° 13 et de la parcelle n° 14.") == "found"


@pytest.mark.parametrize(
    "pages",
    [
        (TITLE + "Maison cadastrée section AB n° 12 pour 06 a 40 ca.", "Maison cadastrée AB 12 pour 08 a 40 ca."),
        (TITLE + "Cadastré : AB 12 LE BOURG 05 a 20 ca AB 13 LE BOURG 02 a 10 ca Total : 09 a 30 ca",),
    ],
)
def test_contradicting_areas_give_nothing(pages):
    assert _outcome(*pages) == "areas_disagree"


@pytest.mark.parametrize(
    "text",
    [
        "Trois parcelles cadastrées section AB n° 12 et 13.",
        "Les parcelles cadastrées section AB n° 12.",
    ],
)
def test_the_announced_number_of_parcels_must_be_read(text):
    assert _outcome(TITLE + text) == "parcel_count_mismatch"


def test_more_than_twelve_parcels_give_nothing():
    listed = ", ".join(str(number) for number in range(1, 14))
    assert _outcome(f"Cadastrées section AB n° {listed}.") == "too_many_parcels"


def test_a_list_cut_at_the_bottom_of_a_page_proves_nothing_alone():
    cut = TITLE + "Maison cadastrée section AB n° 12, 13"
    assert _outcome(cut, "et 14, avec ses dépendances, libre de toute occupation.") == "unproven_reference"
    whole = "Le bien est cadastré section AB n° 12, 13 et 14."
    assert _refs(_read(cut, "et 14, avec ses dépendances.", whole)[1]) == ["AB 12", "AB 13", "AB 14"]


@pytest.mark.parametrize(
    "kind",
    [
        "bail",
        "diagnostics_techniques",
        "titre_propriete",
        "copropriete",
        "procedure_saisie",
        "cadastre",
        "other",
    ],
)
def test_other_documents_are_never_read(kind):
    assert _outcome("Maison cadastrée section AB n° 12.", kind=kind) == "no_document"


@pytest.mark.parametrize(
    "kind",
    [
        "cahier_conditions_vente",
        "conditions_vente",
        "pv_huissier",
        "pv_notaire",
        "proces_verbal",
        "annonce_vente",
    ],
)
def test_documents_that_describe_the_property_are_read(kind):
    assert _outcome(TITLE + "Maison cadastrée section AB n° 12.", kind=kind) == "found"


# --- ce qui entoure la désignation --------------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "text,expected",
    [
        ("Le lot 12 de la copropriété cadastrée section AB n° 12.", "AB 12"),
        ("Un appartement dans un immeuble en copropriété cadastré section AB n° 12.", "AB 12"),
        ("Une maison située en zone UB du PLU, cadastrée section AB n° 12.", "AB 12"),
        ("Une maison cadastrée section AB n° 12, en zone UB du PLU.", "AB 12"),
        ("Une maison cadastrée section AB n° 12. Ce bien est occupé par un tiers.", "AB 12"),
        ("Une maison cadastrée section AB n° 12. Elle est louée à un tiers.", "AB 12"),
        ("Une maison cadastrée section AB n° 12. Elle comprend trois chambres et un séjour.", "AB 12"),
        ("Une maison cadastrée section AB n° 12. Ce bien appartient au débiteur.", "AB 12"),
        ("Une maison cadastrée section AB n° 12. La parcelle voisine est bâtie.", "AB 12"),
        ("Une maison cadastrée section AB n° 12. Ce bien est situé à Exempleville.", "AB 12"),
        ("Une maison sise 3 chemin des Pins, cadastrée section AB n° 12.", "AB 12"),
        ("Une maison sise RUE DU BAC n° 3, cadastrée section AB n° 12.", "AB 12"),
        ("Une maison. Cadastre. Section AB : 12. Section AC : 7.", "AB 12, AC 7"),
        ("Une maison. Cadastre. Section AB : 12. Section AC : 7. Section B : 3.", "AB 12, AC 7, B 3"),
    ],
)
def test_ordinary_words_around_a_designation_do_not_hide_it(text, expected):
    outcome, parcels = _read(TITLE + text)
    assert (outcome, ", ".join(_refs(parcels))) == ("found", expected)


@pytest.mark.parametrize(
    "text,outcome",
    [
        ("Une maison cadastrée section AB n° 12. Un jardin, même section, numéro 13.", "unreadable_reference"),
        ("Une maison cadastrée section AB n° 12 et un jardin, même section numéro treize.", "unreadable_reference"),
        ("Une maison. Cadastre. Section AB : 12. Section AC : l7.", "unreadable_reference"),
        ("Une maison. Cadastre. Section AB : 12. AC : 7.", "unreadable_reference"),
        ("Une maison, section A n° 12 du rôle.", "refused_context"),
        ("Une maison cadastrée section AB n° 12. Cette parcelle a été retirée de la vente.", "refused_context"),
        ("Une maison cadastrée section AB n° 12 et section AC n° 7. Cette dernière est exclue.", "refused_context"),
        ("Une maison cadastrée section AB n° 12. Ce terrain est situé à Autreville.", "other_commune"),
    ],
)
def test_what_the_rest_says_refuses_the_designation(text, outcome):
    assert _outcome(TITLE + text) == outcome

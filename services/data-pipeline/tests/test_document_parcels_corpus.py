"""Corpus de non-régression de la référence cadastrale lue dans les pièces : extraits inventés, résultat exact attendu.

Une parcelle fausse est le seul défaut grave. Un extrait qui change de résultat se vérifie à la main avant d'être corrigé ici ;
un extrait sans parcelle ne doit jamais se mettre à en rendre une.
"""

from __future__ import annotations

import pytest

from src.document_parcels import SaleContext, read_document_parcels
from src.document_reading import ReadingDocument

SALE = SaleContext("Exempleville", "33999", multi_lot=False)
TITLE = "DÉSIGNATION DU BIEN. "
NEUTRAL = "Le présent document décrit le bien mis en vente par le tribunal. "
HOUSE = "Une maison cadastrée section AB n° 12 pour 06 a 40 ca. "
SEVERAL_SENTENCES = "Le bien a été transmis par donation suivant acte notarié publié dans les délais. " * 5


def _result(*pages: str, kind: str = "cahier_conditions_vente") -> str:
    document = ReadingDocument(1, "Pièce", "https://pieces.example/1.pdf", kind, dict(enumerate(pages, start=1)))
    reading = read_document_parcels(SALE, [document])
    parcels = reading.parcels
    if parcels is None:
        return reading.outcome
    refs = ", ".join(f"{'' if ref.prefix == '000' else ref.prefix + ' '}{ref.label()}" for ref in parcels.refs)
    return f"{refs} ({parcels.total_area_m2} m²)" if parcels.total_area_m2 else refs


@pytest.mark.parametrize(
    "text,expected",
    [
        (
            "DESIGNATION DES BIENS MIS EN VENTE Sur la commune de EXEMPLEVILLE (33999), 3 rue du Bac, une maison élevée sur "
            "sous-sol, comprenant un garage, avec jardin, figurant au cadastre sous les références suivantes : section AB "
            "n° 12, lieudit Le Bourg, pour une contenance de 06 a 40 ca.",
            "AB 12 (640 m²)",
        ),
        (
            "II - DÉSIGNATION\nÀ EXEMPLEVILLE (Gironde), 3 rue du Bac :\nUne maison édifiée sur une parcelle cadastrée "
            "section AB n° 12 pour 06 a 40 ca.",
            "AB 12 (640 m²)",
        ),
        (
            "Il sera procédé à la vente aux enchères publiques d'une maison sise à Exempleville (33999), cadastrée section "
            "AB n° 12.",
            "AB 12",
        ),
        ("Le bien saisi est une maison cadastrée section AB n° 12.", "AB 12"),
        ("PROCES VERBAL DE DESCRIPTION. L'immeuble est cadastré section AB n° 12 pour 06 a 40 ca.", "AB 12 (640 m²)"),
        (
            "DÉSIGNATION : Un appartement situé dans un ensemble immobilier sis à EXEMPLEVILLE (33999), 3 avenue Foch, "
            "cadastré section AB n° 12 pour 24 a 00 ca, lot n° 45.",
            "AB 12 (2400 m²)",
        ),
        (TITLE + "Les lots 12 et 45 d'un ensemble immobilier en copropriété cadastré section AB n° 12.", "AB 12"),
        (TITLE + "La moitié indivise d'une maison cadastrée section AB n° 12.", "AB 12"),
        (TITLE + "Une maison de plain-pied, sise 3 av. Foch, cadastrée AB 12.", "AB 12"),
        (TITLE + "Un ensemble comprenant une maison et des terres, le tout cadastré section AB n° 12 et 13.", "AB 12, AB 13"),
        (
            TITLE + "Références cadastrales : Section N° Lieudit Surface AB 12 Le Bourg 00 ha 06 a 40 ca AB 13 Le Bourg 00 ha "
            "01 a 10 ca",
            "AB 12, AB 13 (750 m²)",
        ),
        (TITLE + "Une maison cadastrée 123 AB 45 et 123 AC 12.", "123 AB 45, 123 AC 12"),
        (TITLE + HOUSE + "Acte publié le 12 avril 2012, volume 2012 P n° 1234.", "AB 12 (640 m²)"),
    ],
)  # fmt: skip
def test_the_designation_of_the_sold_property_is_kept(text, expected):
    assert _result(text) == expected


@pytest.mark.parametrize(
    "text,expected",
    [
        # Numéro mal reconnu : rien pour toute la vente, même quand une autre référence se lit.
        ('Une maison cadastrée section AB n" 12. Un jardin cadastré section AC n° 45.', "unreadable_reference"),
        ("Une maison cadastrée section AB n° l2. Un jardin cadastré section AC n° 45.", "unreadable_reference"),
        ("Une maison cadastrée section AB n° I2. Un jardin cadastré section AC n° 45.", "unreadable_reference"),
        ("Une maison cadastrée AB l2. Un jardin cadastré section AC n° 45.", "unreadable_reference"),
        ("Une maison cadastrée section AB n° 1O2.", "unreadable_reference"),
        ("Une maison cadastrée section AB n° 12' pour 06 a 40 ca.", "unreadable_reference"),
        ("Une maison cadastrée section AB n° 1,2 pour 06 a 40 ca.", "unreadable_reference"),
        ("Maison et terrain cadastrés section AB n° 12 et l3.", "unreadable_reference"),
        ('Maison cadastrée section AB n° 12 et n" 13.', "unreadable_reference"),
        (HOUSE + 'Jardin cadastré section AC n" 45.', "unreadable_reference"),
        ("Cadastre : AB 12 Le Bourg 06 a 40 ca. AB l3 Le Bourg 01 a 10 ca.", "unreadable_reference"),
        ("Maison cadastrée section AB n° 12, I3 et 14.", "unreadable_reference"),
        ("Maison cadastrée section AB n° 12, O5 et 16.", "unreadable_reference"),
        ("Maison cadastrée section AB n° 12 et dépendances situées sur la 13.", "unreadable_reference"),
        ("Maison cadastrée section AB n° 12, B3 et 14.", "unreadable_reference"),
        ("Maison cadastrée section AB n° 12 et n° S3.", "unreadable_reference"),
        ("Maison cadastrée sect. AB n° 12. Jardin cadastré section AC n° 45.", "references_disagree"),
        ("Maison cadastrée secton AB n° 12. Jardin cadastré section AC n° 45.", "unreadable_reference"),
        # Une lettre et un nombre qui ne sont pas une parcelle.
        ("Immeuble cadastré, place G n° 12.", "no_reference"),
        ("Immeuble cadastré, cave C 12.", "no_reference"),
        ("Immeuble cadastré, cage C n° 3.", "no_reference"),
        ("Immeuble cadastré, emplacement P 12.", "no_reference"),
        ("Terrain figurant au cadastre et classé UB 12 au plan local.", "no_reference"),
        ("Maison figurant au cadastre, classée D 210 au diagnostic.", "no_reference"),
        ("Maison cadastrée, jugement minute B n° 45.", "no_reference"),
        ("Extrait du cadastre, feuille 000 AB 01, échelle 1/1000.", "no_reference"),
        # Le terrain d'un autre.
        ("Le jardin jouxte la parcelle cadastrée section AC n° 45.", "refused_context"),
        ("Le terrain est contigu à la parcelle cadastrée section AC n° 45.", "refused_context"),
        ("Le mur est mitoyen avec la maison cadastrée section AC n° 45.", "refused_context"),
        ("Le terrain est bordé à l'est par la parcelle cadastrée section AC n° 45.", "refused_context"),
        ("Au nord : un chemin. Au sud : parcelle cadastrée section AC n° 45.", "unproven_reference"),
        ("Le bien donne sur la parcelle cadastrée section AC n° 45.", "unproven_reference"),
        ("Une maison séparée par un chemin du terrain cadastré section AC n° 45.", "unproven_reference"),
        ("Le puits est commun avec la parcelle cadastrée section AC n° 45.", "unproven_reference"),
        ("D'après l'extrait, le débiteur possède les immeubles cadastrés section AC n° 45 et AD n° 7.", "unproven_reference"),
        ("Le preneur exploite aussi un terrain cadastré section AC n° 45 loué par un tiers.", "refused_context"),
        ("La parcelle cadastrée section AC n° 45 est louée.", "unproven_reference"),
        ("Les parcelles en face, cadastrées section AC n° 45 et 46.", "unproven_reference"),
        ("Une maison et le garage du frère, cadastré section AC n° 45.", "unproven_reference"),
        ("La maison cadastrée section AC n° 45 appartient à un tiers.", "refused_context"),
        # Servitudes et accès.
        ("Un droit de passage est accordé sur la parcelle cadastrée section AC n° 45.", "refused_context"),
        ("On accède à la maison par la parcelle cadastrée section AC n° 45.", "refused_context"),
        ("Le garage empiète sur la parcelle cadastrée section AC n° 45.", "refused_context"),
        ("La canalisation traverse le terrain cadastré section AC n° 45.", "refused_context"),
        ("Une maison avec accès sur un terrain cadastré section AC n° 45.", "unproven_reference"),
        # Hors de la vente.
        ("Est exclue de la présente vente la parcelle cadastrée section AC n° 45.", "refused_context"),
        ("Le garage édifié sur la parcelle cadastrée section AC n° 45 n'est pas saisi.", "refused_context"),
        ("Un garage cadastré section AC n° 45, non compris dans la vente.", "refused_context"),
        ("Un terrain cadastré section AC n° 45 appartenant à la commune.", "refused_context"),
        # Ancien état.
        ("Le terrain a été détaché de la parcelle cadastrée section AC n° 45.", "refused_context"),
        ("Ce terrain dépendait d'un plus grand ensemble cadastré section AC n° 45.", "refused_context"),
        ("Une parcelle résultant de la réunion des parcelles cadastrées section AC n° 45 et 46.", "refused_context"),
        ("Maison autrefois cadastrée section E n° 717.", "refused_context"),
        ("Maison précédemment cadastrée section E n° 717.", "refused_context"),
        ("Maison cadastrée section E n° 717 avant remaniement du cadastre.", "refused_context"),
        ("Le lot n° 4 du lotissement, cadastré section AB n° 12 pour 2 ha 40 a 00 ca.", "refused_context"),
        # Autre commune.
        ("Terrain à AUTREVILLE cadastré section AC n° 45.", "other_commune"),
        ("Terrain sur le territoire d'Autreville, cadastré section AC n° 45.", "other_commune"),
        ("Commune : AUTREVILLE. Cadastré section AC n° 45.", "other_commune"),
        ("Terrain, lieudit La Lande, AUTREVILLE, cadastré section AC n° 45.", "other_commune"),
        ("Maison sise 3 rue du Bac AUTREVILLE cadastrée section AC n° 45.", "other_commune"),
        ("Un bois cadastré section AC n° 45, à Autreville.", "other_commune"),
        ("Terrain - AUTREVILLE (33) - cadastré section AC n° 45.", "other_commune"),
        ("Commune de AUTREVILLE. " + "Le bien est clos de murs et planté d'arbres. " * 9 + HOUSE, "other_commune"),
        # Plusieurs lots de vente.
        ("LOT I : " + HOUSE + "LOT II : un bois.", "several_lots"),
        ("LOT UN : " + HOUSE + "LOT DEUX : un garage.", "several_lots"),
        ("Il sera procédé à l'adjudication de deux lots distincts. " + HOUSE, "several_lots"),
        ("Lot n° 10 : " + HOUSE + "Lot n° 11 : un garage.", "several_lots"),
        ("Lot n° 1 : " + HOUSE + "Lot n° 2 : un appartement et les 120 tantièmes.", "several_lots"),
    ],
)  # fmt: skip
def test_nothing_is_kept_even_under_the_title_of_the_designation(text, expected):
    assert _result(TITLE + text) == expected


@pytest.mark.parametrize(
    "pages,expected",
    [
        ((NEUTRAL + HOUSE,), "unproven_reference"),
        (("ORIGINE DE PROPRIETE. " + SEVERAL_SENTENCES + "Ce bien, cadastré section AC n° 45, a été partagé.",), None),
        (("ORIGINE DE PROPRIETE. " + SEVERAL_SENTENCES, SEVERAL_SENTENCES + "La maison est cadastrée AC 45."), None),
        (("ORIGINE DE PROPRIETE. " + SEVERAL_SENTENCES, "CONDITIONS DE VENTE. " + SEVERAL_SENTENCES + HOUSE), None),
        ((TITLE + "SERVITUDES. " + SEVERAL_SENTENCES + "La maison est cadastrée section AC n° 45.",), None),
        ((TITLE + "O R I G I N E  D E  P R O P R I E T E. " + SEVERAL_SENTENCES + HOUSE,), None),
        ((TITLE + "OCCUPATION. " + SEVERAL_SENTENCES + HOUSE,), "unproven_reference"),
        ((TITLE, SEVERAL_SENTENCES + HOUSE), "AB 12 (640 m²)"),
        (("ORIGINE DE PROPRIETE. " + SEVERAL_SENTENCES, TITLE + HOUSE), "AB 12 (640 m²)"),
        ((TITLE + "Maison cadastrée section AB n° 12.", "34 pour 06 a 40 ca, libre de toute occupation."), None),
    ],
)
def test_a_rubric_lasts_until_the_next_title_across_pages(pages, expected):
    result = _result(*pages)
    assert result == expected or (expected is None and result in {"unproven_reference", "refused_context"})


def test_an_announcement_only_describes_the_sold_property():
    assert _result(HOUSE, kind="annonce_vente") == "AB 12 (640 m²)"


@pytest.mark.parametrize(
    "kind,text,expected",
    [
        ("pv_huissier", HOUSE, "found"),
        ("cahier_conditions_vente", HOUSE, "unproven_reference"),  # la même pièce deux fois ne prouve pas davantage
        ("pv_huissier", "La maison jouxte la parcelle cadastrée section AC n° 45.", "unproven_reference"),
    ],
)
def test_without_a_title_two_documents_of_different_types_must_agree(kind, text, expected):
    documents = [
        ReadingDocument(1, "Pièce", "https://pieces.example/1.pdf", "cahier_conditions_vente", {1: NEUTRAL + HOUSE}),
        ReadingDocument(2, "Pièce", "https://pieces.example/2.pdf", kind, {1: NEUTRAL + text}),
    ]
    assert read_document_parcels(SALE, documents).outcome == expected

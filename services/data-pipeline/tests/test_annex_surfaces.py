"""Terrain ou annexe d'un bien : leur mesure n'est pas la surface du bien, et une tournure ambiguë garde sa valeur."""

from __future__ import annotations

from decimal import Decimal

import pytest
from merged_sale_rounds import ALPHA, BETA, Catalogue, page

from src.normalize import normalize_sale
from src.sale_finalization import finalize_sale_for_app
from src.sources import encheres_immobilieres, vench
from src.sources.common import extract_surface


def _final_surface(text: str, source_name: str) -> Decimal | None:
    """Surface affichée d'une annonce dont la source lit la surface avec ``extract_surface``."""
    sale = normalize_sale(
        {
            "source_name": source_name,
            "source_url": "https://example.test/annonce/1",
            "title": text,
            "description": text,
            "raw_text": text,
            "surface_m2": extract_surface(text),
        }
    )
    finalize_sale_for_app(sale, geocode=False)
    return sale.app_surface_m2


@pytest.mark.parametrize("source_name", ["licitor", "vench", "petites_affiches", "info_encheres"])
@pytest.mark.parametrize(
    ("text", "surface"),
    [
        ("Appartement 60 m², terrasse de 20 m²", 60),
        ("Maison 110 m² et cour de 40 m²", 110),
        ("Maison d'environ 110 m² avec une cour de 40 m²", 110),
        ("Appartement avec terrasse de 20 m², surface habitable 60 m²", 60),
        ("Maison avec cour de 40 m²", None),
        ("Appartement avec balcon de 12 m²", None),
        ("Appartement avec terrasse de 20 m², cuisine de 10 m²", None),
        # Déjà justes : le bien « sur cour », un lot dont la surface suit la liste.
        ("Appartement sur cour de 40 m²", 40),
        ("Appartement T2, cave, parking d'une surface de 45 m²", 45),
        ("Maison de 100 m² avec garage de 20 m²", 100),
    ],
)
def test_the_displayed_surface_is_the_property_one(text, surface, source_name) -> None:
    assert _final_surface(text, source_name) == surface


@pytest.mark.parametrize(
    ("text", "surface"),
    [
        ("Maison avec jardin sur terrain de 483 m², libre.\n89 m²", "89"),
        ("Maison sur terrain de 500 m², d'une surface de 110 m²", "110"),
        ("Appartement deux pièces avec combles aménagés : 28 m² Carrez et 47 m² au sol", "28"),
        ("Deux lots (appartement et cave) font 54 m² au total", "54"),
        # Le bien vendu est lui-même un terrain ou une annexe.
        ("Terrain de 500 m²", "500"),
        ("Garage de 15 m²", "15"),
        ("Maison sur un terrain de 800 m². Titre : 48 256 m² au total.", None),
    ],
)
def test_a_listing_surface_skips_the_annex_of_a_named_property(text, surface) -> None:
    assert extract_surface(text) == surface


# Tournures relevées en relecture : la valeur est celle du bien, ou le texte ne dit pas clairement le contraire.
KEPT = [
    ("Une maison d'habitation avec garage d'une surface habitable d'environ 104 m²", "104"),
    ("Une maison d'habitation avec garage attenant d'une superficie habitable de 104 m²", "104"),
    ("Appartement avec cave d'une superficie loi Carrez de 45,30 m²", "45.30"),
    ("Maison avec garage d'une surface privative de 95 m²", "95"),
    ("Appartement avec cave Surface 62 m² Etage 2", "62"),
    ("Appartement avec parking Superficie 62 m² Mise à prix 50 000 euros", "62"),
    ("Maison avec cour\nd'une superficie de 95 m²", "95"),
    ("UN APPARTEMENT DE QUATRE PIECES AVEC BALCON ET CAVE D'UNE SUPERFICIE DE 78,42 M²", "78.42"),
    ("Appartement avec cave d'une superficie de 62,30 m²", "62.30"),
    ("Appartement avec parking d'une contenance de 54 m²", "54"),
    ("Local commercial avec réserve et cave de 85 m²", "85"),
    # Trop grande pour l'annexe nommée (30 ou 60 m² selon laquelle).
    ("Un appartement au 2ème étage avec balcon de 45,30 m²", "45.30"),
    ("Appartement 3 pièces avec cave de 62 m²", "62"),
    ("Maison d'habitation avec sous-sol de 140 m²", "140"),
    ("Local commercial avec atelier de 220 m²", "220"),
    # … et une surface du bien annoncée ensuite l'emporte.
    ("Maison avec cour de 200 m². Surface de 95 m²", "95"),
    ("Appartement avec terrasse de 80 m². Surface : 45 m²", "45"),
    ("Appartement T4 avec balcon de 82 m² et cave d'une surface de 6 m²", "82"),
    ("Appartement T4 avec balcon de 82 m². Surface de la cave : 6 m²", "82"),
]
KEPT_IN_LISTINGS_ONLY = [
    ("Appartement avec cave et parking 62 m²", "62"),
    ("Maison d'habitation avec garage 95 m²", "95"),
    ("Maison d'habitation avec dépendances 140 m²", "140"),
    ("Maison d'habitation avec combles aménagés 130 m²", "130"),
]


@pytest.mark.parametrize(("text", "surface"), KEPT + KEPT_IN_LISTINGS_ONLY)
def test_an_ambiguous_measure_stays_the_property_one(text, surface) -> None:
    assert extract_surface(text) == surface
    assert _final_surface(text, "licitor") == Decimal(surface)


@pytest.mark.parametrize(("text", "surface"), KEPT)
def test_an_ambiguous_measure_stays_in_the_encheres_immobilieres_collector(text, surface) -> None:
    html = f"""<article><h1>Bien à BORDEAUX (33)</h1><p>Annonce n° 9001</p><p>MISE À PRIX</p><p>80 000 €</p>
      <h2>Descriptif du bien</h2><p>{text}.</p><p>Avocat poursuivant</p></article>"""
    raw = encheres_immobilieres.parse_encheres_immobilieres_detail_html(
        html, f"{encheres_immobilieres.BASE_URL}/ventes/9001-bien-bordeaux-33"
    )
    sale = normalize_sale(raw)
    finalize_sale_for_app(sale, geocode=False)
    assert sale.app_surface_m2 == Decimal(surface)
    assert Decimal(raw["surface_m2"].replace(",", ".")) == Decimal(surface)


@pytest.mark.parametrize(
    "text",
    [
        "Maison avec cour de 40 m². Surface cadastrale : 320 m²",
        "Maison avec cour de 40 m². Superficie du terrain : 320 m²",
        "Appartement avec cave de 8 m². Surface de la copropriété : 900 m²",
        "Appartement avec cave de 8 m². Local technique de 5 m²",
        "Appartement avec une grande terrasse de 20 m²",
        "Appartement avec terrasse de 20 m² non habitable",
        "Appartement avec terrasse de 20 m² privatifs",
        "Maison avec garage de 30 m² (surface non habitable)",
        "Appartement avec cave 8 m²",
        "Maison avec atelier de 40 m²",
        "Maison avec sous-sol de 60 m²",
        "Maison avec place de stationnement de 12 m²",
    ],
)
def test_a_clear_annex_or_another_area_is_never_the_property_surface(text) -> None:
    assert extract_surface(text) is None
    assert _final_surface(text, "licitor") is None


@pytest.mark.parametrize(
    ("text", "surface"),
    [
        ("UN APPARTEMENT avec cave d'une superficie de 62,30 m²", Decimal("62.30")),
        ("Maison d'habitation avec garage 95 m²", 95),
        ("Appartement<br>avec cave<br>Surface : 62 m²", 62),
        ("Maison avec cour de 40 m²", None),
        ("Appartement 60 m², terrasse de 20 m²", 60),
    ],
)
def test_a_vench_page_gives_the_property_surface(text, surface) -> None:
    html = f"""<html><body><section id="page-heading"><h1>UN APPARTEMENT • Argenteuil</h1></section>
      <div class="description"><h2>Description</h2><p>{text}</p></div>
      <p>Mise à prix : 80 000 €</p></body></html>"""
    sale = normalize_sale(vench.parse_vench_detail_html(html, "https://www.vench.fr/vente-1.html"))
    finalize_sale_for_app(sale, geocode=False)
    assert sale.app_surface_m2 == surface


def _page(url, text):
    return page(url, title=text, description=text, raw_text=text, surface_m2=extract_surface(text))


def test_a_right_surface_already_stored_survives_the_next_reading() -> None:
    text, _ = KEPT[0]
    catalogue = Catalogue()
    catalogue.read(_page(BETA, text))
    catalogue.settle_documents()
    assert catalogue.read(_page(BETA, text)).surface_m2 == 104
    assert not catalogue.stored().raw_payload.get("source_content_changed")


def test_a_wrong_surface_stored_by_the_former_rule_leaves_the_sale() -> None:
    """La source secondaire avait donné la cour avec l'ancienne règle ; seule la principale est relue ensuite."""
    catalogue = Catalogue()
    catalogue.read(_page(ALPHA, "Maison"))
    catalogue.read(_page(BETA, "Maison avec cour de 40 m²"))
    former = {"surface_m2": "40", "app_surface_m2": "40", "app_surface_kind": "habitable"}
    catalogue.row.update(former)
    stored = next(item["reading"] for item in catalogue.row["observations"] if item["source_url"] == BETA)
    stored["facts"].update(former)
    stored["version"] = 2

    sale = catalogue.read(_page(ALPHA, "Maison"))

    assert sale.surface_m2 is None
    assert sale.app_surface_m2 is None

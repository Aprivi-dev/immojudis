"""Terrain ou annexe d'un bien : leur mesure n'est jamais la surface affichée, quelle que soit la source."""

from __future__ import annotations

from decimal import Decimal

import pytest

from src.normalize import normalize_sale
from src.sale_finalization import finalize_sale_for_app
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

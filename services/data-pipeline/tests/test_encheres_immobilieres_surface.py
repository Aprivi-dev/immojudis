"""Surface d'une fiche Enchères Immobilières, de la page à la surface affichée (``app_surface_m2``)."""

from __future__ import annotations

import time
from decimal import Decimal

import pytest

from src.normalize import normalize_sale, parse_surface
from src.sale_finalization import finalize_sale_for_app
from src.sources import encheres_immobilieres as source
from src.title_surface import surface_confirmed_by_title


def _read(title: str, description: str = "Vente sur saisie."):
    """Valeur du collecteur et vente prête pour l'application."""
    html = f"""
    <article>
      <h1>{title} à BORDEAUX (33)</h1>
      <p>Annonce n° 9001</p>
      <p>Adresse du bien</p><p>2 rue du Detail, 33000 BORDEAUX</p>
      <p>MISE À PRIX</p><p>80 000 €</p>
      <h2>Descriptif du bien</h2>
      <p>{description}</p>
      <p>Avocat poursuivant</p>
    </article>
    """
    raw = source.parse_encheres_immobilieres_detail_html(html, f"{source.BASE_URL}/ventes/9001-bien-bordeaux-33")
    collected = raw["surface_m2"]
    sale = normalize_sale(raw)
    finalize_sale_for_app(sale, geocode=False)
    return collected, sale


@pytest.mark.parametrize(
    ("kind", "phrase", "surface", "land"),
    [
        ("Maison", "Une maison d'environ 110 m² sur un terrain de 500 m²", 110, 500),
        ("Villa", "Villa d'environ 140 m² avec terrain de 800 m²", 140, 800),
        ("Appartement", "Appartement d'environ 60 m² avec terrasse de 20 m²", 60, None),
        ("Maison", "Maison d'environ 110 m² avec garage de 25 m² et terrain de 500 m²", 110, 500),
        ("Maison", "Une maison de 100 m² avec garage de 20 m²", 100, None),
    ],
)
def test_land_or_annex_never_replaces_the_property_surface(kind, phrase, surface, land) -> None:
    collected, sale = _read(kind, f"{phrase}.")

    assert parse_surface(collected) == surface
    assert sale.app_surface_m2 == surface
    assert sale.land_surface_m2 == land

    # Même phrase dans le titre de la fiche.
    collected, sale = _read(phrase)
    assert parse_surface(collected) == surface
    assert sale.app_surface_m2 == surface


@pytest.mark.parametrize(
    "phrase",
    [
        "Maison avec cour de 40 m²",
        "Maison avec véranda de 15 m²",
        "Maison avec dépendance de 45 m²",
        "Appartement, cave de 8 m²",
        "Appartement avec balcon de 12 m²",
        "Appartement et cave de 8 m²",
        "Maison sur un terrain d'une surface totale de 500 m²",
        "Maison avec terrain : 500 m²",
        "Maison 1 200 m² de terrain",
        "Maison 500 m² terrain",
    ],
)
def test_a_lone_annex_or_land_measure_is_not_collected(phrase) -> None:
    for title, description in ((phrase, "Vente sur saisie."), ("Bien", f"{phrase}.")):
        collected, sale = _read(title, description)
        assert collected is None
        assert sale.app_surface_m2 is None


@pytest.mark.parametrize(
    ("phrase", "surface"),
    [
        ("Maison d'environ 110 m² avec une cour de 40 m²", "110"),
        ("Appartement d'environ 60 m², terrasse de 20 m²", "60"),
        ("Maison avec jardin, d'une surface de 90 m²", "90"),
        ("Maison avec jardin : surface 90 m²", "90"),
        ("Appartement avec cave, surface habitable 62,50 m²", "62.5"),
        ("Immeuble de 1 500 m²", "1500"),
    ],
)
def test_the_property_surface_is_kept_next_to_an_annex(phrase, surface) -> None:
    assert parse_surface(_read("Bien", f"{phrase}.")[0]) == Decimal(surface)


@pytest.mark.parametrize(
    ("title", "land"),
    [("Terrain de 500 m²", 500), ("Parcelle de terrain 1 200 m²", 1200), ("Terrain d'une surface totale de 1500 m²", 1500)],
)
def test_a_land_sale_keeps_its_land_surface(title, land) -> None:
    _, sale = _read(title)

    assert sale.property_type == "land"
    assert sale.app_surface_m2 == sale.land_surface_m2 == land


def test_several_lots_give_no_surface() -> None:
    collected, sale = _read(
        "Maison et appartement",
        "Lot 1 : maison d'environ 110 m² sur terrain de 500 m². "
        "Lot 2 : appartement d'environ 60 m² avec terrasse de 20 m².",
    )

    assert collected is None
    assert sale.app_surface_m2 is None


@pytest.mark.parametrize(
    ("title", "surface"),
    [
        ("Studio 18 m²", "18"),
        ("Appartement 3 pièces 62,5 m²", "62.5"),
        ("Maison d'habitation 120 m2", "120"),
        ("Local commercial 80 m²", "80"),
        ("Appartement 60 m², terrasse de 20 m²", "60"),
        ("Maison 110 m² et cour de 40 m²", "110"),
        ("Maison 120 m² sur terrain 500 m²", "120"),
        ("Maison 120 m² terrain 500 m²", "120"),
        ("APPARTEMENT T3 - 65 m² + terrasse 12 m²", "65"),
        ("Immeuble 1 200 m²", "1200"),
    ],
)
def test_a_title_gives_type_then_surface(title, surface) -> None:
    _, sale = _read(title)

    assert sale.app_surface_m2 == Decimal(surface)
    # La même forme dans la description serait souvent une pièce ou un autre local.
    assert _read("Bien", f"{title}.")[0] is None


@pytest.mark.parametrize(
    "title",
    [
        "Maison avec terrain 500 m²",
        "Appartement cour 40 m²",
        "Appartement avec cave 8 m²",
        "Appartement 45 m² et 60 m²",
        "Appartement 45 m² et studio 18 m²",
        "2 appartements 45 m²",
        "Immeuble comprenant studio 18 m²",
    ],
)
def test_a_title_surface_that_may_not_be_the_property_is_left_out(title) -> None:
    collected, sale = _read(title)

    assert collected is None
    assert sale.app_surface_m2 is None


@pytest.mark.parametrize(
    ("title", "description", "written"),
    [
        ("Appartement", "Appartement de 70 m².", "7E+1"),
        ("Appartement", "Appartement de 62,50 m² avec cave.", "62,5"),
        ("Immeuble", "Immeuble de 1 500 m².", "1,5E+3"),
        ("Maison", "Surface habitable : 90 m². Garage de 20 m².", "9E+1"),
        ("Maison", "Maison : surface 90 m².", "90"),
        ("Maison", "Maison. Superficie de 90,50 m².", "90,50"),
        ("Terrain", "Terrain d'une surface totale de 1500 m².", "1,5E+3"),
        ("Propriété", "Propriété d'une superficie totale de 2 464,70 m², libre.", "2464,7"),
        ("Maison", "Surface habitable : 54 m² (mesurage de 2004, avant la création de la mezzanine).", "54"),
        ("Maison", "Maison d'habitation sur cave partielle de 152,64 m² comprenant séjour et chambres.", "152,64"),
        ("Maison", "Maison avec piscine, pool-house, dépendances et terrain attenant d'une superficie de 202,96 m².", "202,96"),
        ("Appartement avec jardin", "Surface de 62 m².", "62"),
    ],
)
def test_a_surface_already_right_keeps_its_exact_writing(title, description, written) -> None:
    # Cette chaîne entre dans ``fingerprint`` et ``evidence_fingerprint`` (src.freshness) : l'écrire autrement (« 70 »
    # pour « 7E+1 ») relancerait l'extraction payante des faits de chaque vente concernée, sans corriger une valeur.
    assert _read(title, description)[0] == written


@pytest.mark.parametrize(
    ("title", "description", "surface"),
    [
        ("Maison 84 m²", "Une maison à étage, cadastrée section ZZ n° 12 pour 94ca, d'une superficie de 83,80 m².", "83.8"),
        ("Maison 84 m²", "Une maison cadastrée section ZZ n° 12 pour 94ca. Superficie : 83,80 m². Libre.", "83.8"),
        ("Maison 84 m²", "Une maison. Le certificat de mesurage conclut à une superficie de 83,80 m².", "83.8"),
        ("Maison 84 m²", "Une maison de 4 pièces (83,80 m²) avec garage.", "83.8"),
        ("Maison 84 m²", "Une maison avec cour, 83,80 m² environ.", "83.8"),
        ("Maison 84 m²", "Une maison avec séjour et cuisine. Superficie 83,80 m².", "83.8"),
        ("Maison de 84 m²", "Une maison à usage d'habitation, d'une superficie de 83,80 m².", "83.8"),
        ("Maison de 84 m²", "L'ensemble représente 83,80 m².", "83.8"),
        ("Immeuble 1 200 m²", "Un immeuble. Total des niveaux : 1 199,60 m².", "1199.6"),
        ("Appartement 62,5 m²", "Un appartement. Superficie : 62,48 m².", "62.48"),
        # Une pièce, une annexe ou un terrain ne précise pas la surface du bien.
        ("Studio 20 m²", "Un studio comprenant séjour de 20,30 m².", "20"),
        ("Studio 20 m²", "Un studio comprenant un séjour d'une superficie de 20,30 m².", "20"),
        ("Studio 20 m²", "Séjour : 20,30 m². Cave : 19,80 m².", "20"),
        ("Studio 20 m²", "Libre. 20,30 m² de séjour.", "20"),
        ("Maison 84 m²", "Une maison avec terrain de 84,20 m².", "84"),
        ("Maison 84 m²", "Une maison. Emprise au sol : 84,40 m². Superficie : 83,80 m².", "83.8"),
        ("Maison 84 m²", "Une maison. Surface au sol de 84,40 m². Superficie : 83,80 m².", "83.8"),
        # Deux mesures différentes s'arrondissent au titre : rien ne dit laquelle est la bonne.
        ("Maison 84 m²", "Une maison. Relevé : 84,40 m². Superficie : 83,80 m².", "84"),
        ("Maison 84 m²", "Une maison. Relevé : 83,8 m². Superficie : 83,80 m².", "83.8"),
        # Rien ne s'arrondit au titre : 156,99 fait 157.
        ("Maison 156 m²", "Une maison. Superficie : 156,99 m².", "156"),
        ("Maison 84 m²", "Une maison à étage.", "84"),
    ],
)
def test_a_title_never_replaces_the_exact_value_it_rounds(title, description, surface) -> None:
    _, sale = _read(title, description)

    assert sale.surface_m2 == sale.app_surface_m2 == Decimal(surface)


def test_a_title_surface_leaves_the_collected_value_alone() -> None:
    # Valeur brute inchangée : l'empreinte de la page aussi, donc aucune relecture payante (``src.freshness``).
    assert _read("Maison 84 m²")[0] is None


def _titled(title: str) -> Decimal | None:
    return surface_confirmed_by_title("encheres_immobilieres", title, title, None)


def test_a_repetitive_title_is_read_in_linear_time() -> None:
    """« de 3 p » répété se lisait de 2ⁿ façons : 24 fois prenaient 22 s."""
    started = time.process_time()
    assert _titled("Maison" + " de 3 p" * 2000 + " à vendre") is None
    assert time.process_time() - started < 5
    assert _titled("Maison de type 3 de 4 pièces 95 m²") == 95

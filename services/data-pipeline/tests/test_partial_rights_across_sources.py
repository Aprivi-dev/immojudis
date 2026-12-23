"""Droits partiels d'une vente lue par deux sources : la mention suit la dernière lecture de chacune. Données fictives."""

from __future__ import annotations

import pytest
from merged_sale_rounds import ALPHA, BETA, Catalogue, page

from src import sale_finalization
from src.dedupe import merge_duplicate_sales
from src.property_rights import FIELD
from src.publication_identity import merge_revision

_FINALIZE = sale_finalization.finalize_sale_for_app
SHARE = "La moitié indivise d'un appartement de trois pièces au premier étage."
SILENT = "Appartement de trois pièces au premier étage, avec une entrée, une cuisine et deux chambres."
# La page donne sa description en clair, dans un bloc, ou ne dit la part que dans son titre.
SAID = {
    "description": lambda text: {"description": text},
    "bloc": lambda text: {"source_blocks": {"description": text}},
    "titre": lambda text: {"title": text},
}


@pytest.fixture(autouse=True)
def _light_finalization(monkeypatch):
    monkeypatch.setattr(sale_finalization, "finalize_sale_for_app", lambda _sale, **_kwargs: None)


def _kinds(sale) -> list[str]:
    return sale.raw_payload.get(FIELD, {}).get("kinds", [])


@pytest.mark.parametrize("said", SAID.values(), ids=SAID)
@pytest.mark.parametrize(("speaking", "silent"), [(ALPHA, BETA), (BETA, ALPHA)])
@pytest.mark.parametrize("first", ["speaking", "silent"])
def test_the_mention_of_one_source_lasts_until_that_source_drops_it(said, speaking, silent, first) -> None:
    catalogue = Catalogue()
    mention, nothing = page(speaking, **said(SHARE)), page(silent, **said(SILENT))
    for raw in (mention, nothing) if first == "speaking" else (nothing, mention):
        sale = catalogue.read(raw)
    assert _kinds(sale) == ["undivided_share"]

    # L'autre source relue, à l'identique ou changée, par la collecte ou par la tâche de détail.
    changed = page(silent, **said(SILENT + " Balcon."), starting_price_eur="90000")
    assert _kinds(catalogue.read(nothing)) == ["undivided_share"]
    assert _kinds(catalogue.read(changed)) == ["undivided_share"]
    assert _kinds(catalogue.reread_detail(changed)) == ["undivided_share"]

    # La source retire la mention : elle disparaît, et ne revient pas à la relecture de l'autre.
    assert _kinds(catalogue.read(page(speaking, **said(SILENT)))) == []
    assert _kinds(catalogue.read(changed)) == []


@pytest.mark.parametrize("said", SAID.values(), ids=SAID)
def test_a_row_without_stored_readings_keeps_the_mention_of_the_other_source(said) -> None:
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, **said(SILENT)))
    catalogue.read(page(BETA, **said(SHARE)))
    for observation in catalogue.row["observations"]:
        observation.pop("reading", None)
    catalogue.row["raw_payload"].pop(FIELD)  # ligne d'avant la règle

    assert _kinds(catalogue.read(page(ALPHA, **said(SILENT)))) == ["undivided_share"]
    assert _kinds(catalogue.read(page(BETA, **said(SILENT)))) == []


def test_a_page_reread_without_its_observation_is_no_longer_believed() -> None:
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, title=SILENT))
    catalogue.read(page(BETA, title=SHARE))
    catalogue.lose_reading(BETA)

    assert _kinds(catalogue.read(page(ALPHA, title=SILENT))) == []
    assert _kinds(catalogue.read(page(BETA, title=SHARE))) == ["undivided_share"]


def test_the_source_description_borrowed_from_another_page_does_not_outlive_it() -> None:
    """``source_description`` retient le plus long texte de toutes les sources, au dernier calcul de la vente."""
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, description=SILENT))
    catalogue.read(page(BETA, description=SHARE + " Chauffage collectif, double vitrage, gardien et ascenseur."))
    catalogue.row["raw_payload"]["source_description"] = SHARE

    assert _kinds(catalogue.read(page(BETA, description=SILENT))) == []


# Chaîne réelle, finalisation comprise : elle pose sur la vente le plus long texte de toutes les sources.

LONG = SILENT + " Chauffage collectif, double vitrage, gardien, ascenseur, local à vélos et vue dégagée sur un parc."


class _Collection(Catalogue):
    def __init__(self, monkeypatch, finalize) -> None:
        super().__init__()
        monkeypatch.setattr(sale_finalization, "finalize_sale_for_app", finalize)

    def collect(self, *pages: dict) -> list[str]:
        """Un passage de la collecte : les pages lues ensemble, réunies, préparées puis publiées."""
        merged = merge_duplicate_sales([self.reading(raw) for raw in pages])
        assert len(merged) == 1
        for sale in merged:
            sale_finalization.finalize_sale_for_app(sale, geocode=False)
            self.store(merge_revision(self.stored(), sale) if self.row else sale)
        return _kinds(self.stored())


@pytest.fixture
def collection(monkeypatch) -> _Collection:
    return _Collection(monkeypatch, _FINALIZE)


@pytest.mark.parametrize(("speaking", "silent"), [(ALPHA, BETA), (BETA, ALPHA)])
def test_the_longest_text_of_another_source_does_not_hide_the_mention(collection, speaking, silent) -> None:
    pages = page(speaking, source_blocks={"description": SHARE}), page(silent, description=LONG)

    assert [collection.collect(*pages) for _ in range(3)] == [["undivided_share"]] * 3


@pytest.mark.parametrize("together", [True, False])
@pytest.mark.parametrize(("speaking", "silent"), [(ALPHA, BETA), (BETA, ALPHA)])
def test_the_longest_text_does_not_outlive_its_own_source(collection, speaking, silent, together) -> None:
    said = page(speaking, description=f"{SHARE} {LONG}", source_blocks={"nature": "Appartement"})
    other = page(silent, description=SILENT, source_blocks={"nature": "Appartement"})
    for _ in range(2):
        kinds = collection.collect(said, other) if together else (collection.collect(said), collection.collect(other))[1]
        assert kinds == ["undivided_share"]

    dropped = {**said, "description": SILENT}
    assert collection.collect(dropped) == []
    assert collection.collect(other) == []
    assert _kinds(collection.reread_detail(other)) == []


def test_a_page_known_by_its_text_alone_is_still_read(collection) -> None:
    """Sans description ni bloc, la description choisie vient du texte de la page, encore lu sans elle."""
    collection.collect(page(ALPHA, description=LONG))

    assert collection.collect(page(BETA, raw_text=SHARE)) == ["undivided_share"]
    assert collection.collect(page(ALPHA, description=LONG)) == ["undivided_share"]

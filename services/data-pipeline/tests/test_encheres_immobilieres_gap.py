"""Une vente annoncée de plus que la liste n'en montre : passage réussi, sans jamais compter une absence."""

from __future__ import annotations

import json

import httpx
import pytest

from src.normalize import normalize_sale
from src.sources import encheres_immobilieres as source
from src.sources.encheres_immobilieres_gap import STOP_REASON, ListPage, only_one_listing_never_shown

ANNOUNCED = 9


def _page(ids, *, total: int | None = ANNOUNCED, last_page: int | None = None, department: str = "33") -> str:
    items = [
        {"id": number, "titre": "Maison", "url": f"{number}-maison", "ville": "BORDEAUX", "departement": department,
         "codePostal": f"{department}000", "adresse": "1 rue de la Vente", "prix": 90_000}
        for number in ids
    ]
    scripts = "".join(json.dumps(item).replace('"', '\\"') for item in items)
    counter = f"<p>{total} biens en vente</p>" if total is not None else ""
    pager = f'<a rel="last" href="{source.LIST_URL}?page={last_page}">Dernière page</a>' if last_page else ""
    return f'{counter}{pager}<script>self.__next_f.push([1,"{scripts}"])</script>'


# Neuf annoncées, huit montrées sur trois pages de trois, puis une page vide.
FIRST, SECOND, THIRD, EMPTY = _page([1, 2, 3]), _page([4, 5, 6]), _page([7, 8]), _page([])


def _coverage(monkeypatch, pages) -> dict:
    return _result(monkeypatch, pages).coverage


def _result(monkeypatch, pages):
    class Client:
        def __init__(self, **kwargs) -> None:
            pass

        def get(self, url: str) -> str:
            page = pages[int(url.partition("page=")[2] or 1) - 1]
            if isinstance(page, Exception):
                raise page
            return page

    monkeypatch.setattr(source, "PoliteHttpClient", Client)
    monkeypatch.setattr(source, "load_settings", lambda: {
        "user_agent": "test", "request_delay_seconds": 0, "request_timeout_seconds": 1,
    })
    monkeypatch.setattr(source, "TARGET_DEPARTMENTS", ("33",))
    monkeypatch.setattr(source, "_enrich_sale_from_detail", lambda *args, **kwargs: None)
    return source.scrape_encheres_immobilieres_aquitaine_result(max_pages=len(pages))


@pytest.mark.parametrize("last_page", [None, 3])
def test_one_listing_never_shown_is_a_successful_reading_but_not_a_complete_inventory(monkeypatch, last_page) -> None:
    pages = [_page(ids, last_page=last_page) for ids in ([1, 2, 3], [4, 5, 6], [7, 8], [])]

    coverage = _coverage(monkeypatch, pages)

    assert coverage["scoped_inventory_complete"] is True
    assert coverage["coverage_complete"] is False  # aucune absence ne se compte
    assert coverage["stop_reason"] == STOP_REASON
    assert (coverage["advertised_total"], coverage["unique_listings_seen"]) == (9, 8)
    assert [page["listings"] for page in coverage["list_pages"]] == [3, 3, 2, 0]


def test_a_list_which_shows_every_listing_stays_a_complete_inventory(monkeypatch) -> None:
    coverage = _coverage(monkeypatch, [FIRST, SECOND, _page([7, 8, 9])])

    assert coverage["coverage_complete"] is True
    assert "scoped_inventory_complete" not in coverage


@pytest.mark.parametrize(
    "pages",
    [
        pytest.param([FIRST, SECOND, _page([7]), EMPTY], id="deux annonces manquent"),
        pytest.param([FIRST, SECOND, THIRD], id="page vide jamais lue"),
        pytest.param([FIRST, SECOND, THIRD, _page([], total=None)], id="page vide sans le total : blocage possible"),
        pytest.param([FIRST, SECOND, THIRD, _page([], total=8)], id="total changé sur la page vide"),
        pytest.param([FIRST, _page([4, 5, 6], total=10), THIRD, EMPTY], id="total changé puis revenu"),
        pytest.param([FIRST, _page([4, 5]), _page([6, 7, 8]), EMPTY], id="page courte au milieu"),
        pytest.param([FIRST, SECOND, _page([6, 7, 8]), EMPTY], id="annonce montrée deux fois"),
        pytest.param([*(_page(ids, last_page=4) for ids in ([1, 2, 3], [4, 5, 6], [7, 8], []))], id="page vide annoncée"),
        pytest.param([_page([1, 2], total=5), _page([3, 4], total=5), _page([], total=5)], id="page vide attendue pleine"),
        pytest.param([FIRST, httpx.ReadTimeout("x"), SECOND, THIRD, EMPTY], id="page en erreur"),
        pytest.param([FIRST, SECOND, THIRD, httpx.ReadTimeout("x")], id="page finale en erreur"),
        pytest.param([FIRST, SECOND, _page([7, 8], department=""), EMPTY], id="département illisible"),
        pytest.param([EMPTY], id="liste vide"),
    ],
)
def test_any_other_gap_still_fails(monkeypatch, pages) -> None:
    coverage = _coverage(monkeypatch, pages)

    assert coverage["coverage_complete"] is False
    assert "scoped_inventory_complete" not in coverage
    assert coverage["stop_reason"] != STOP_REASON


def _pages(*listings, total=ANNOUNCED, indices=None):
    indices = indices or range(1, len(listings) + 1)
    return [
        ListPage(index, frozenset(map(str, ids)), total, ()) for index, ids in zip(indices, listings, strict=True)
    ]


@pytest.mark.parametrize(
    ("pages", "accepted"),
    [
        pytest.param(_pages([1, 2, 3], [4, 5, 6], [7, 8], []), True, id="une seule manque"),
        pytest.param(_pages([1, 2, 3], [4, 5, 6], [6, 7], []), False, id="montrée deux fois, somme égale au total moins un"),
        pytest.param(_pages([1, 2, 3], [4, 5, 6], [7, 8], [8]), False, id="page finale non vide"),
        pytest.param(_pages([1, 2, 3], [4, 5, 6], [7, 8], [], indices=[1, 2, 4, 5]), False, id="suite trouée"),
        pytest.param(_pages([1, 2, 3], [4, 5, 6], [7, 8], [], total=None), False, id="total absent partout"),
        pytest.param(_pages([], [], total=1), False, id="aucune annonce"),
    ],
)
def test_each_condition_of_the_gap_alone(pages, accepted) -> None:
    assert only_one_listing_never_shown(pages) is accepted


def test_an_inventory_error_refuses_the_gap(monkeypatch) -> None:
    def validate(name, sales, errors):
        errors.append("annonce refusée")
        return sales

    monkeypatch.setattr(source, "validate_raw_sales", validate)

    assert "scoped_inventory_complete" not in _coverage(monkeypatch, [FIRST, SECOND, THIRD, EMPTY])


# --- Une annonce montrée que nous ne savons pas lire n'est pas une annonce jamais montrée ----------------------


@pytest.mark.parametrize(
    ("broken", "number", "reason"),
    [
        (lambda page: page.replace('url\\": \\"9-maison', 'url\\": \\"'), "9", "missing_url"),
        (lambda page: page.replace('9, \\"titre', '9,, \\"titre'), "9", "invalid_json"),
        (lambda page: page.replace("</script>", "</script><a href='/ventes/12-maison'>Voir</a>"), "12", "unreadable_link"),
    ],
)
def test_a_shown_listing_we_cannot_read_refuses_the_gap_and_says_why(monkeypatch, broken, number, reason) -> None:
    last = broken(_page([7, 8] if number == "12" else [7, 8, 9]))

    coverage = _coverage(monkeypatch, [FIRST, SECOND, last, EMPTY])

    assert "scoped_inventory_complete" not in coverage
    assert coverage["coverage_complete"] is False
    page = coverage["list_pages"][2]
    assert (page["listings"], page["listings_on_page"], page["skipped_listings"]) == (2, 3, {number: reason})


def _untitled(address: str) -> str:
    return _page([7, 8, 9]).replace('9, \\"titre\\": \\"Maison', '9, \\"titre\\": \\"').replace("9-maison", address)


@pytest.mark.parametrize("address", ["9-terrain-lot-2-350-m2", "9-maison-t4-terrain-45-5-m2"])
def test_an_untitled_listing_is_read_without_any_fact_from_its_address(monkeypatch, address) -> None:
    result = _result(monkeypatch, [FIRST, SECOND, _untitled(address)])

    assert result.coverage["coverage_complete"] is True
    sale = result.sales[-1]
    assert sale["source_url"].endswith(address)
    normalized = normalize_sale(sale)
    for facts in (sale.get, lambda name: getattr(normalized, name)):
        assert [facts(name) for name in ("title", "surface_m2", "land_surface_m2", "rooms_count")] == [None] * 4


@pytest.mark.parametrize(("heading", "title", "land"), [
    ("<h1>Terrain de 350 m²</h1>", "Terrain de 350 m²", "350"), ("", None, None),
])
def test_the_page_of_an_untitled_listing_gives_its_real_title(heading, title, land) -> None:
    class Client:
        def get(self, url: str) -> str:
            return f"<article>{heading}<p>Annonce n° 9</p><p>Mise à prix : 80 000 €</p></article>"

    sale = source.parse_encheres_immobilieres_html(_untitled("9-terrain-lot-2-350-m2"))[-1]
    source._enrich_sale_from_detail(Client(), sale, [])

    assert (sale["title"], sale["land_surface_m2"]) == (title, land)


def test_an_untitled_object_without_a_numbered_address_is_no_listing(monkeypatch) -> None:
    other = {"id": 77, "url": "maison-gironde", "departement": "33", "typeVente": "Maison"}
    escaped = json.dumps(other).replace('"', '\\"')
    third = THIRD.replace('push([1,"', f'push([1,"{escaped}')

    coverage = _coverage(monkeypatch, [FIRST, SECOND, third, EMPTY])

    assert (coverage["coverage_complete"], coverage["listings_emitted"]) == (False, 8)
    assert coverage["list_pages"][2]["skipped_listings"] == {"77": "untitled_without_numbered_url"}


@pytest.mark.parametrize("cut", ["titre", "9-maison", "codePostal"])
def test_a_listing_split_between_two_blocks_of_the_page_is_read(monkeypatch, cut) -> None:
    last = _page([7, 8, 9])
    at = last.rindex(cut) + 2
    last = f'{last[:at]}"])</script><script nonce="x">self.__next_f.push([1,"{last[at:]}'

    result = _result(monkeypatch, [FIRST, SECOND, last])

    assert result.coverage["coverage_complete"] is True
    assert [sale["external_id"] for sale in result.sales][-1] == "9"


def test_a_listing_whose_number_follows_a_closed_object_is_read() -> None:
    item = {"avocat": {"nom": "X"}, "id": 9, "titre": "Maison", "url": "9-maison", "departement": "33", "lots": [{"id": 1}]}
    escaped = json.dumps(item).replace('"', '\\"').replace("\\\": 9", '\\":9')

    sales = source.parse_encheres_immobilieres_html(f"<script>{escaped}</script>")

    assert [sale["external_id"] for sale in sales] == ["9"]


def test_other_numbered_objects_of_the_page_are_not_listings(monkeypatch) -> None:
    others = [{"id": 3, "nom": "Cabinet"}, {"id": 4, "titre": "Actualité"}]
    noise = "".join(json.dumps(item).replace('"', '\\"') for item in others)
    third = THIRD.replace('push([1,"', f'push([1,"{noise}')

    assert _coverage(monkeypatch, [FIRST, SECOND, third, EMPTY])["scoped_inventory_complete"] is True

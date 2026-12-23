"""Une page de liste en erreur ne cache pas les suivantes ; deux de suite, ou un refus d'accès, arrêtent la lecture."""

from __future__ import annotations

import httpx
import pytest

from src.normalize import normalize_sale
from src.sources import agrasc, cessions_etat, info_encheres


def _error(status: int) -> httpx.HTTPStatusError:
    request = httpx.Request("GET", "https://example.test/liste")
    return httpx.HTTPStatusError(f"HTTP {status}", request=request, response=httpx.Response(status, request=request))


TIMEOUT = httpx.ReadTimeout("délai dépassé")


def _links(href, last: int) -> str:
    return "".join(f'<a href="{href(index)}">{index + 1}</a>' for index in range(last + 1))


def _info_row(index: int, department: str = "33", cells: str = "<td>40.000€</td><td>25/06/2030</td><td>Cabinet</td>") -> str:
    url = f"{index}-d-vente-encheres-immobilieres-maison-villeneuve-{department.lower()}-ref-{index}.html"
    return (f'<tr><td><a href="{url}">{index}</a></td><td>VILLENEUVE</td><td>{department}</td>'
            f"<td>Maison</td>{cells}</tr>")


def _info_page(index: int, last: int) -> str:
    return f"<table>{_info_row(7000 + index)}</table>" + _links(lambda i: f"/recherche.php?1=1&cat=1&snr={i}", last)


def _cessions_page(index: int, last: int) -> str:
    return (
        f'<div id="bien-{index}" data-url="/annonces/maison-{index}">'
        f'<h3><a href="/annonces/maison-{index}">Maison - VILLENEUVE (33)</a></h3></div>'
        f'<a href="?page={last}" rel="last" title="Dernière page">»</a>'
    )


def _agrasc_page(index: int, last: int) -> str:
    href = f"https://www.agorastore.fr/vente-occasion/immobilier/maison-villeneuve-33000-{500 + index}.aspx"
    return (
        '<div class="view-liste-ventes-immobilieres"><div class="card-vente-immo">'
        f'<h3 class="fr-card__title"><a href="{href}">Maison {index}</a></h3></div>'
        + _links(lambda i: f"/ventes-aux-encheres?page={i}", last) + "</div>"
    )


SOURCES = {
    "info_encheres": (info_encheres, info_encheres.scrape_info_encheres_aquitaine_result, _info_page, "snr"),
    "cessions_etat": (cessions_etat, cessions_etat.scrape_cessions_etat_aquitaine_result, _cessions_page, "page"),
    "agrasc": (agrasc, agrasc.scrape_agrasc_aquitaine_result, _agrasc_page, "page"),
}


def _scrape(monkeypatch, source: str, failures: dict[int, Exception], *, last: int = 3):
    module, scrape, page, key = SOURCES[source]
    asked: list[int] = []

    class Client:
        def __init__(self, **kwargs):
            pass

        def get(self, url):
            index = int(httpx.URL(url).params.get(key, 0))
            asked.append(index)
            if index in failures:
                raise failures[index]
            return page(index, last)

    monkeypatch.setattr(module, "PoliteHttpClient", Client)
    for name in ("_enrich_sale_from_detail", "enrich_agrasc_operator"):
        if hasattr(module, name):
            monkeypatch.setattr(module, name, lambda *args, **kwargs: None)
    return scrape(max_pages=10), asked


@pytest.mark.parametrize("source", SOURCES)
@pytest.mark.parametrize("failure", [_error(500), TIMEOUT], ids=["http_500", "timeout"])
def test_one_failed_page_does_not_hide_the_next_ones(monkeypatch, source, failure) -> None:
    result, asked = _scrape(monkeypatch, source, {1: failure})

    assert asked == [0, 1, 2, 3]
    assert len(result.errors) == 1
    # La page manquante peut porter n'importe quelle annonce : l'inventaire n'est pas complet.
    assert result.coverage["coverage_complete"] is False
    assert not result.coverage["scoped_inventory_complete"]


@pytest.mark.parametrize("source", SOURCES)
def test_two_failed_pages_in_a_row_stop_the_reading(monkeypatch, source) -> None:
    result, asked = _scrape(monkeypatch, source, {1: TIMEOUT, 2: _error(503)})

    assert asked == [0, 1, 2]
    assert result.coverage["coverage_complete"] is False


@pytest.mark.parametrize("source", SOURCES)
def test_two_separate_failures_do_not_stop_the_reading(monkeypatch, source) -> None:
    _, asked = _scrape(monkeypatch, source, {1: TIMEOUT, 3: TIMEOUT}, last=4)

    assert asked == [0, 1, 2, 3, 4]


@pytest.mark.parametrize("source", SOURCES)
def test_a_refused_page_stops_the_reading_at_once(monkeypatch, source) -> None:
    _, asked = _scrape(monkeypatch, source, {1: _error(403)})

    assert asked == [0, 1]


@pytest.mark.parametrize("department", ["2A", "2B"])
def test_info_encheres_reads_corsican_rows(department) -> None:
    (row,) = info_encheres.parse_info_encheres_list_html(f"<table>{_info_row(8001, department)}</table>")

    assert row["department"] == department
    # La ligne seule suffit : le code postal de la fiche peut manquer.
    assert normalize_sale(row).department == department


def test_info_encheres_reads_the_corsican_department_of_a_detail_address() -> None:
    url = "https://www.info-encheres.com/8001-d-vente-encheres-immobilieres-maison-villeneuve-2b-ref-8001.html"

    assert info_encheres.parse_info_encheres_detail_html("<html></html>", url)["department"] == "2B"


def test_info_encheres_counts_the_rows_it_cannot_read(monkeypatch) -> None:
    unreadable = _info_row(7100, "Corse")
    monkeypatch.setitem(SOURCES, "info_encheres", (*SOURCES["info_encheres"][:2],
                        lambda index, last: _info_page(index, last).replace("<table>", f"<table>{unreadable}"), "snr"))

    result, _ = _scrape(monkeypatch, "info_encheres", {}, last=0)

    assert len(result.sales) == 1
    assert result.coverage["list_rows_ignored"] == 1
    assert result.coverage["coverage_complete"] is False


def test_info_encheres_has_no_ignored_row_on_a_readable_page(monkeypatch) -> None:
    result, _ = _scrape(monkeypatch, "info_encheres", {}, last=0)

    assert result.coverage["list_rows_ignored"] == 0

"""Un inventaire est complet quand toute la liste est lue, même si une fiche échoue ; jamais quand il est anormal."""

from __future__ import annotations

import json
import os
from contextlib import nullcontext
from datetime import UTC, datetime, timedelta

import httpx
import pytest

from src import autonomous_runner, main, municipality_location
from src.catalogue_proof import certify_catalogue
from src.config import FRANCE_DEPARTMENTS
from src.inventory_size import REFERENCE_KEY
from src.normalize import normalize_department
from src.sources import agrasc, cessions_etat, encheres_immobilieres, info_encheres, notaires
from src.sources.common import DetailReadError, ScrapeResult
from src.sources.encheres_immobilieres_gap import GAP_REFUSAL, GAP_SINCE_KEY, STOP_REASON
from src.storage.supabase_client import _postgres_connect
from tests.test_source_absence import _FinishDb, _presence_schema, _Result


def _info_page() -> str:
    rows = "".join(
        f'<tr><td><a href="{n}-d-vente-encheres-immobilieres-maison-villeneuve-33-ref-{n}.html">{n}</a></td>'
        "<td>VILLENEUVE</td><td>33</td><td>Maison</td><td>40.000€</td><td>25/06/2030</td><td>Cabinet</td></tr>"
        for n in (7001, 7002)
    )
    return f'<p>2 annonces</p><table>{rows}</table><a href="/recherche.php?1=1&cat=1&snr=0">1</a>'


def _cessions_page() -> str:
    cards = "".join(
        f'<div id="bien-{n}" data-url="/annonces/maison-{n}">'
        f'<h3><a href="/annonces/maison-{n}">Maison VILLENEUVE - 33</a></h3></div>'
        for n in (1, 2)
    )
    return f'{cards}<a href="?page=0" rel="last" title="Dernière page">»</a>'


SOURCES = {
    "info_encheres": (info_encheres, info_encheres.scrape_info_encheres_aquitaine_result, _info_page, "ref-7001"),
    "cessions_etat": (cessions_etat, cessions_etat.scrape_cessions_etat_aquitaine_result, _cessions_page, "maison-1"),
}


@pytest.mark.parametrize("source", SOURCES)
def test_a_detail_page_in_error_does_not_hide_the_complete_list(monkeypatch, source) -> None:
    module, scrape, page, failing = SOURCES[source]

    class Client:
        def __init__(self, **kwargs):
            pass

        def get(self, url):
            if failing in url:
                raise httpx.ReadTimeout("délai dépassé")
            return page() if "ref-" not in url and "maison-" not in url else "<h1>Maison</h1>"

    monkeypatch.setattr(module, "PoliteHttpClient", Client)

    result = scrape(max_pages=3)

    assert len(result.sales) == 2  # la vente dont la fiche échoue reste émise : elle n'est pas absente
    assert len(result.errors) == result.coverage["detail_errors"] == 1
    assert result.coverage["coverage_complete"] is True


def test_an_error_which_may_hide_a_listing_still_blocks_the_inventory() -> None:
    detail = DetailReadError("detail https://example.test/1: délai dépassé")

    assert ScrapeResult([{}], [detail], {"coverage_complete": True}).coverage["coverage_complete"] is True
    for blocking in ("https://example.test/liste?page=2: délai dépassé", "validation https://example.test/2: prix"):
        result = ScrapeResult([{}], [detail, blocking], {"coverage_complete": True})
        assert result.coverage["coverage_complete"] is False


def test_the_distinction_survives_the_collection_process() -> None:
    sent = ScrapeResult([{}], [DetailReadError("detail x: délai")], {"coverage_complete": True})
    message = json.loads(json.dumps({"errors": sent.errors, "coverage": sent.coverage}))

    received = ScrapeResult([{}], [str(error) for error in message["errors"]], message["coverage"])

    assert received.coverage["coverage_complete"] is True


@pytest.mark.parametrize("source, errors, failed", [
    ("vench", ["detail x: délai"], False),
    ("vench", ["detail x: délai", "liste: délai"], True),
    # Le passage global supprime des lignes : la moindre erreur de collecte l'en empêche, comme avant.
    ("all", ["detail x: délai"], True),
])
def test_only_an_error_of_the_list_fails_the_collection_of_one_source(source, errors, failed) -> None:
    run = main._PipelineRun(options=main.PipelineOptions(source=source), settings={}, run_id=None)
    run.errors = {"vench": errors}
    run.raw_by_source = {"vench": 3}
    run.scrape_coverage = {"vench": {"coverage_complete": len(errors) == 1, "detail_errors": 1}}

    main._assess_collection(run, {"vench": None})

    assert run.collection_failed is failed


class _Db(_FinishDb):
    def __init__(self, *, previous, **kwargs):
        super().__init__(**kwargs)
        self.previous = previous

    def execute(self, sql, params=None):
        if "select consecutive_failures" in sql:
            return _Result((0, None, self.previous))
        return super().execute(sql, params)


def _finish(monkeypatch, *, listings, previous=None, status="succeeded", complete=True):
    """(les ventes disparues sont-elles retirées, la couverture enregistrée)."""
    db = _Db(status=status, coverage={"coverage_complete": complete, "listings_emitted": listings}, previous=previous or {})
    withdrawn: list[str] = []
    monkeypatch.setattr(autonomous_runner, "record_source_presence", lambda *a, **k: None)
    monkeypatch.setattr(autonomous_runner, "withdraw_missing_sales", lambda url, source, connect: withdrawn.append(source))
    autonomous_runner.finish_source("db", "run-1", connect=lambda url: nullcontext(db))
    return bool(withdrawn), db.state_updates[-1][1].obj


def _reference(size: int, *, days: int = 1) -> dict:
    return {REFERENCE_KEY: [{"size": size, "at": (datetime.now(UTC) - timedelta(days=days)).isoformat()}]}


@pytest.mark.parametrize("listings, previous, withdraws", [
    (0, {}, False),
    (40, {}, True),
    (60, _reference(100), True),
    (49, _reference(100), False),
    # Une taille durablement réduite devient la norme.
    (49, _reference(100, days=8), True),
    # Une petite source peut perdre la moitié de ses annonces.
    (3, _reference(8), True),
])
def test_an_empty_or_abnormally_short_list_never_counts_as_complete(monkeypatch, listings, previous, withdraws) -> None:
    withdrawn, coverage = _finish(monkeypatch, listings=listings, previous=previous)

    assert withdrawn is withdraws
    assert coverage["coverage_complete"] is withdraws
    assert ("inventory_incomplete" in coverage["publication_blockers"]) is not withdraws
    if withdraws:
        assert coverage[REFERENCE_KEY][-1]["size"] == listings
    else:
        # La référence ne descend pas avec le passage refusé : le suivant est jugé sur la même.
        assert coverage.get(REFERENCE_KEY) == previous.get(REFERENCE_KEY)


def test_a_list_which_shrinks_step_by_step_is_compared_with_the_largest_recent_one(monkeypatch) -> None:
    previous: dict = {}
    accepted = []
    for listings in (100, 60, 35, 18):
        withdrawn, previous = _finish(monkeypatch, listings=listings, previous=previous)
        accepted.append(withdrawn)

    assert accepted == [True, True, False, False]


@pytest.mark.parametrize("cards, complete", [((10, 10, 3), True), ((10, 7, 10), False), ((10, 0, 10), False), ((4,), True)])
def test_a_truncated_page_in_the_middle_of_the_list_is_not_a_complete_inventory(cards, complete) -> None:
    pages = [
        {"partition": "cessions_etat", "page_index": index,
         "public_urls": [f"https://a.test/{index}-{n}" for n in range(count)], "outside_scope_urls": [],
         "advertised_totals": [], "unlinked_cards": 0, "card_nodes": count,
         "advertised_last_pages": [len(cards) - 1]}
        for index, count in enumerate(cards)
    ]
    urls = {url for page in pages for url in page["public_urls"]}

    certificate = certify_catalogue("cessions_etat", pages, {"cessions_etat": urls}, urls, [], False, {})

    assert certificate["all_discovered_announcements_emitted"] is complete


@pytest.mark.parametrize("kwargs", [{"status": "failed"}, {"complete": False}])
def test_a_partial_run_keeps_the_reference_of_the_last_complete_one(monkeypatch, kwargs) -> None:
    previous = _reference(100)

    withdrawn, coverage = _finish(monkeypatch, listings=90, previous=previous, **kwargs)

    assert not withdrawn
    assert coverage[REFERENCE_KEY] == previous[REFERENCE_KEY]


def test_a_merged_sale_is_present_through_its_secondary_page() -> None:
    url = os.getenv("PIPELINE_TEST_DB_URL")
    if not url:
        pytest.skip("Requires disposable PostgreSQL")
    seen, gone = "42800000-0000-4000-8000-000000000011", "42800000-0000-4000-8000-000000000012"
    with _postgres_connect(url) as db:
        try:
            _presence_schema(db)
            for sale_id, name in ((seen, "vue"), (gone, "disparue")):
                db.execute(
                    """insert into public.auction_sales(id, source_url, source_name, source_urls, observations)
                       values (%s, %s, 'licitor', jsonb_build_array(%s::text, %s::text), '[{"source_name": "vench"}]')""",
                    (sale_id, f"https://a.test/{name}", f"https://a.test/{name}", f"https://b.test/{name}"),
                )
            # Annonce listée, non publiée à ce passage : seule sa propre adresse est enregistrée.
            db.execute(
                "insert into public.auction_collection_items(run_id, source_url, canonical_source_url)"
                " values ('run-1', 'https://b.test/vue', 'https://b.test/vue')"
            )

            autonomous_runner.record_source_presence(db, "run-1", "vench", "available", True)

            states = dict(db.execute(
                "select sale_id::text, state from app_private.auction_sale_source_presence where source_name = 'vench'"
            ).fetchall())
            assert states == {seen: "present", gone: "absent"}
        finally:
            db.rollback()


def _agrasc_card_page(second: str) -> str:
    cards = "".join(
        f'<div class="card-vente-immo"><h3 class="fr-card__title"><a href="/vente/maison-{n}">Maison</a></h3>'
        f'<p class="fr-card__detail">Villeneuve ({code})</p></div>'
        for n, code in ((1, "33"), (2, second))
    )
    last = '<a class="fr-pagination__link--last" href="/ventes-aux-encheres?page=0">Dernière page</a>'
    return f'<div class="view-liste-ventes-immobilieres">{cards}{last}</div>'


def _encheres_immobilieres_card_page(second: str) -> str:
    items = "".join(
        json.dumps({
            "id": n, "titre": "Maison", "prix": 90_000, "departement": code, "ville": "VILLENEUVE",
            "url": f"{n}-maison-villeneuve", "dateVente": "$D2030-10-01T09:00:00.000Z", "lots": [],
        }).replace('"', '\\"')
        for n, code in ((9001, "33"), (9002, second))
    )
    return f'<p>2 biens en vente</p><script>self.__next_f.push([1,"{items}"])</script>'


def _notaires_card_page(second: str) -> str:
    rows = [
        {"annonceId": n, "urlDetailAnnonceFr": f"{notaires.BASE_URL}/fr/annonce-immo/maison-{n}", "titre": "Maison",
         "commune": "Villeneuve", "inseeDepartement": code, "typeTransaction": "VNI", "seanceDate": "2030-06-24"}
        for n, code in ((1, "33"), (2, second))
    ]
    return json.dumps({"nbTotalAnnonces": 2, "nbPages": 1, "annonceResumeDto": rows})


# La seconde annonce de chaque page porte le département demandé.
SECOND_CARD = {
    "info_encheres": (info_encheres, info_encheres.scrape_info_encheres_aquitaine_result,
                      lambda code: f"<td>{code}</td>".join(_info_page().rsplit("<td>33</td>", 1))),
    "cessions_etat": (cessions_etat, cessions_etat.scrape_cessions_etat_aquitaine_result,
                      lambda code: f"- {code}".join(_cessions_page().rsplit("- 33", 1))),
    "agrasc": (agrasc, agrasc.scrape_agrasc_aquitaine_result, _agrasc_card_page),
    "encheres_immobilieres": (encheres_immobilieres, encheres_immobilieres.scrape_encheres_immobilieres_aquitaine_result,
                              _encheres_immobilieres_card_page),
    "notaires": (notaires, notaires.scrape_notaires_aquitaine_result, _notaires_card_page),
}


@pytest.mark.parametrize("zone, code, emitted, complete", [
    (("33",), "33", 2, True),
    (("33",), "75", 1, True),
    (("33",), "99", 1, True),
    (("33",), "", 1, False),
    (("33",), "00", 1, False),
    # Toute la France : une annonce non située en fait partie, son département se trouve plus tard.
    (FRANCE_DEPARTMENTS, "00", 2, True),
    (FRANCE_DEPARTMENTS, "99", 1, True),
])
@pytest.mark.parametrize("detail_read", [True, False])
@pytest.mark.parametrize("source", SECOND_CARD)
def test_a_listed_sale_without_a_readable_department_never_passes_for_withdrawn(
    monkeypatch, source, detail_read, zone, code, emitted, complete
) -> None:
    module, scrape, page = SECOND_CARD[source]

    class Client:
        def __init__(self, **kwargs):
            pass

        def get(self, url):
            return page(code)

        def coverage_metrics(self):
            return {}

    def enrich(client, sale, errors, *args):
        if not detail_read:
            errors.append(DetailReadError("fiche: délai dépassé"))
        return detail_read

    monkeypatch.setattr(module, "PoliteHttpClient", Client)
    monkeypatch.setattr(module, "TARGET_DEPARTMENTS", zone)
    if source == "agrasc":
        monkeypatch.setattr(module, "enrich_agrasc_operator", lambda *args: None)
    else:
        monkeypatch.setattr(module, "_enrich_sale_from_detail", enrich)
    if source == "notaires":
        monkeypatch.setattr(module, "TRANSACTION_TYPES", ("VNI",))
        monkeypatch.setattr(module, "_department_filters", lambda: (None,))

    result = scrape(max_pages=1)

    assert len(result.sales) == emitted
    assert result.coverage["coverage_complete"] is complete


FRENCH_COMMUNE = {"code_insee": "33999", "name_normalized": "villeneuve", "department_code": "33", "postal_codes": ["33990"],
                  "latitude": 44.8, "longitude": -0.5}


@pytest.mark.parametrize("zone, communes, city, postal_code, emitted, complete", [
    # À l'étranger : le code postal n'est pas un département français.
    (FRANCE_DEPARTMENTS, [FRENCH_COMMUNE], "Madrid", "28001", 1, True),
    (FRANCE_DEPARTMENTS, [FRENCH_COMMUNE], "Monaco", "98000", 1, True),
    (FRANCE_DEPARTMENTS, [FRENCH_COMMUNE], "Bruxelles", "1000", 1, True),
    # En France, le département manque seulement sur la carte.
    (FRANCE_DEPARTMENTS, [FRENCH_COMMUNE], "Villeneuve", "33990", 2, True),
    (FRANCE_DEPARTMENTS, [FRENCH_COMMUNE], "Villeneuve", None, 2, True),
    (("33",), [FRENCH_COMMUNE], "Villeneuve", "33990", 2, True),
    (("75",), [FRENCH_COMMUNE], "Villeneuve", "33990", 0, True),
    # Rien ne tranche : non gardée, sans faire douter du reste de la liste.
    (FRANCE_DEPARTMENTS, [FRENCH_COMMUNE], "Madrid", "33990", 1, True),
    (FRANCE_DEPARTMENTS, [FRENCH_COMMUNE], "Bruxelles", None, 1, True),
    (FRANCE_DEPARTMENTS, [FRENCH_COMMUNE], "Gustavia", "97133", 1, True),
    # Table des communes illisible : l'inventaire reste incomplet.
    (FRANCE_DEPARTMENTS, [], "Madrid", "28001", 1, False),
])
def test_a_notary_sale_abroad_is_left_out(monkeypatch, zone, communes, city, postal_code, emitted, complete) -> None:
    listed = json.loads(_notaires_card_page(""))
    listed["annonceResumeDto"][1].update(communeNom=city, codePostal=postal_code)

    class Client:
        def __init__(self, **kwargs):
            pass

        def get(self, url):
            return json.dumps(listed)

        def coverage_metrics(self):
            return {}

    municipality_location.reset_cache()
    monkeypatch.setattr(municipality_location, "load_communes", lambda: communes)
    monkeypatch.setattr(notaires, "PoliteHttpClient", Client)
    monkeypatch.setattr(notaires, "TARGET_DEPARTMENTS", zone)
    monkeypatch.setattr(notaires, "TRANSACTION_TYPES", ("VNI",))
    monkeypatch.setattr(notaires, "_department_filters", lambda: (None,))
    monkeypatch.setattr(notaires, "_enrich_sale_from_detail", lambda *args: True)

    result = notaires.scrape_notaires_aquitaine_result(max_pages=1)

    assert (len(result.sales), result.coverage["coverage_complete"]) == (emitted, complete)


@pytest.mark.parametrize("code, department", [("33", "33"), ("2a", "2A"), ("974", "974"), ("00", None), ("97", None), ("99", None),
     ("2B", "2B"), ("Corse-du-Sud", "2A"), ("haute corse", "2B"), ("Gironde", "33"), ("Corse", None), ("Orglandes", None)])
def test_only_a_known_department_is_kept_on_the_sale(code, department) -> None:
    assert normalize_department(code) == department


# --- Enchères Immobilières : une annonce jamais montrée ----------------------------------------------------------


def _finish_gap(monkeypatch, previous, *, listings=132, advertised=133, complete=False, status="succeeded"):
    """(les ventes disparues sont-elles retirées, la source est-elle fraîche, la couverture enregistrée)."""
    coverage = {
        "coverage_complete": complete, "listings_emitted": listings,
        "unique_listings_seen": listings, "advertised_total": advertised,
        **({} if complete else {"scoped_inventory_complete": True, "stop_reason": STOP_REASON}),
    }
    db = _Db(status=status, coverage=coverage, previous=previous)
    source = "encheres_immobilieres"
    db.row = (source, status, {"scrape_coverage": {source: coverage}}, *db.row[3:])
    withdrawn: list[str] = []
    monkeypatch.setattr(autonomous_runner, "record_source_presence", lambda *a, **k: None)
    monkeypatch.setattr(autonomous_runner, "withdraw_missing_sales", lambda url, source, connect: withdrawn.append(source))
    autonomous_runner.finish_source("db", "run-1", connect=lambda url: nullcontext(db))
    return bool(withdrawn), db.state_updates[-1][-4], db.state_updates[-1][1].obj


def _since(days: float) -> str:
    return (datetime.now(UTC) - timedelta(days=days)).isoformat()


def test_a_lasting_gap_is_dated_then_refused_after_fourteen_days(monkeypatch) -> None:
    _, fresh, first = _finish_gap(monkeypatch, {})
    assert fresh is True and first[GAP_SINCE_KEY]

    recent = {GAP_SINCE_KEY: _since(13.9)}
    withdrawn, fresh, coverage = _finish_gap(monkeypatch, recent)
    assert (withdrawn, fresh, coverage[GAP_SINCE_KEY]) == (False, True, recent[GAP_SINCE_KEY])

    withdrawn, fresh, coverage = _finish_gap(monkeypatch, {GAP_SINCE_KEY: _since(14.1)})
    assert (withdrawn, fresh) == (False, False)
    assert coverage["scoped_inventory_complete"] is False
    assert coverage["publication_blocker_details"]["inventory_incomplete"]["stop_cause"] == GAP_REFUSAL
    # Refusé, l'écart garde sa date : le passage suivant est refusé aussi.
    assert _finish_gap(monkeypatch, coverage)[1] is False


def test_the_gap_date_survives_a_failed_run_and_ends_when_the_total_matches(monkeypatch) -> None:
    since = {GAP_SINCE_KEY: _since(3)}

    failed = _finish_gap(monkeypatch, since, status="failed")[2]
    withdrawn, _, matching = _finish_gap(monkeypatch, since, listings=133, complete=True)

    assert failed[GAP_SINCE_KEY] == since[GAP_SINCE_KEY]
    assert withdrawn is True and GAP_SINCE_KEY not in matching


def test_a_tolerated_gap_keeps_a_size_reference_so_a_collapsed_list_is_still_refused(monkeypatch) -> None:
    # La référence du dernier inventaire complet a plus de sept jours ; celle de l'écart toléré la remplace.
    coverage = _finish_gap(monkeypatch, _reference(132, days=8))[2]
    assert [known["size"] for known in coverage[REFERENCE_KEY]] == [132]

    withdrawn, fresh, collapsed = _finish_gap(monkeypatch, coverage, listings=5, advertised=6)

    assert (withdrawn, fresh) == (False, False)
    assert collapsed["inventory_refusal"] == "inventory_too_short"
    assert [known["size"] for known in collapsed[REFERENCE_KEY]] == [132]

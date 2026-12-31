"""La même vente annoncée par deux sites, reconnue à la publication (``src.hearing_twin``). Données fictives."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
from fake_sale_base import FakeSaleBase
from merged_sale_rounds import hearing

from src import municipality_location
from src.freshness import record_source_checks
from src.hearing_twin import find_twin, is_masked, is_set_aside, whole_run
from src.models import AuctionSale
from src.normalize import normalize_sale
from src.publication_identity import resolve_publication_identities
from src.reviewed_aliases import registry_from_rows
from src.source_readings import remember_reading
from src.storage.duplicate_sweep import build_plan, markdown_summary

COURT = "justice_tj_1_06"
LICITOR = "https://www.licitor.com/annonce/10/20/30/vente/un-appartement/villeneuve/99/1001.html"
AVOVENTES = "https://avoventes.fr/enchere/2002"
VENCH = "https://www.vench.fr/vente-170001-un-appartement-villeneuve.html"
SITES = {LICITOR: "licitor", AVOVENTES: "avoventes", VENCH: "vench"}


@pytest.fixture(autouse=True)
def _no_reference(monkeypatch):
    monkeypatch.setenv("IMMOJUDIS_INFORMATION_SUFFICIENCY_GATE", "on")
    monkeypatch.setattr(municipality_location, "_INDEX", municipality_location._Index([]))
    monkeypatch.setattr("src.publication_identity.load_reviewed_aliases", lambda _connection: registry_from_rows([]))
    monkeypatch.setattr("src.publication_identity.record_sale_decisions", lambda *_args, **_kwargs: None)


def _sale(url: str, *, court: str | None = COURT, hours: int = 0, source: str | None = None, **facts) -> AuctionSale:
    raw = {
        "source_name": source or SITES[url], "source_url": url, "title": "Appartement", "city": "Villeneuve",
        "postal_code": "99100", "property_type": "apartment", "starting_price_eur": "60000", "sale_date": hearing(30),
        "source_detail_status": "complete", "documents": [],
        "_checkpoint_checked_at": (datetime.now(UTC) - timedelta(days=3) + timedelta(hours=hours)).isoformat(),
        **facts,
    }
    raw = {key: value for key, value in raw.items() if value is not None}
    record_source_checks([raw], {})
    sale = normalize_sale(raw)
    sale.tribunal_code = court
    remember_reading(sale)
    return sale


STREET = {"address": "12 rue Pasteur, 99100 Villeneuve"}
NO_STREET = {"address": "Villeneuve"}
SURFACE = {"surface_m2": "52,30"}
LAWYER = {"lawyer_name": "Maître Claire Durand"}
STRONG = {**STREET, **SURFACE}


def _joined(first: dict, second: dict, *others: AuctionSale) -> bool:
    """L'annonce ``second`` d'Avoventes rejoint-elle la vente ``first`` de Licitor ? Et l'inverse, à l'identique."""
    stored, incoming = _sale(LICITOR, **first), _sale(AVOVENTES, **second)
    joined = find_twin(incoming, [stored, *others], [incoming]) is stored
    assert joined == (find_twin(stored, [incoming, *others], [stored]) is incoming)
    return joined


@pytest.mark.parametrize(
    "other",
    [
        "12 r. Pasteur, 99100 Villeneuve",
        "12 rue Pastuer, 99100 Villeneuve",
        "12 rue Pastour, 99100 Villeneuve",
        "12 bis rue Pasteur, 99100 Villeneuve",
        "12/14 rue Pasteur, 99100 Villeneuve",
        "rue Pasteur, 99100 Villeneuve",
        "10/12 rue Pasteur, 99100 Villeneuve",
        "Résidence Les Lilas, 12 rue Pasteur, 99100 Villeneuve",
        "12 rue Pasteur, bâtiment B, 99100 Villeneuve",
        "12 rue Pasteur, résidence Les Lilas, 99100 Villeneuve",
    ],
)
def test_the_same_street_written_otherwise_is_a_clue(other):
    assert _joined(STRONG, {"address": other, **SURFACE})
    assert not _joined(STREET, {"address": other})  # tous les lots d'un immeuble ont la même voie


def test_an_initial_stands_for_a_first_name():
    first, second = "5 rue Victor Hugo, 99100 Villeneuve", "5 rue V. Hugo, 99100 Villeneuve"
    assert _joined({"address": first, **SURFACE}, {"address": second, **SURFACE})


@pytest.mark.parametrize(
    "other",
    [
        "14 rue Pasteur, 99100 Villeneuve",
        "12 rue Voltaire, 99100 Villeneuve",
        "12 avenue Pasteur, 99100 Villeneuve",
        "11/13 rue Pasteur, 99100 Villeneuve",
        "rue Pastour, 99100 Villeneuve",
        "Résidence Les Lilas, 99100 Villeneuve",
    ],
)
def test_another_street_or_number_keeps_two_sales_whatever_else_agrees(other):
    same = {**SURFACE, **LAWYER}
    assert not _joined({**STREET, **same}, {"address": other, **same})


def test_two_suffixes_of_one_number_are_two_buildings():
    first, second = "12 bis rue Pasteur, 99100 Villeneuve", "12 ter rue Pasteur, 99100 Villeneuve"
    assert not _joined({"address": first, **SURFACE}, {"address": second, **SURFACE})


@pytest.mark.parametrize(
    "clue",
    [
        ({"description": "Cadastré section AB n° 123."}, {"description": "Parcelle cadastrée AB 123."}),
        (LAWYER, {"lawyer_name": "Me Durand"}),
        ({"description": "RG n° 26/00123"}, {"description": "Affaire R.G. 26/123"}),
    ],
    ids=["cadastre", "avocat", "rôle"],
)
def test_a_file_shared_by_all_its_lots_joins_only_with_the_same_surface(clue):
    first, second = clue
    assert _joined({**STRONG, **first}, {**NO_STREET, **SURFACE, **second})
    assert not _joined({**STREET, **first}, {**NO_STREET, **second})
    assert not _joined({**STRONG, **first}, {**NO_STREET, **second})
    assert not _joined({**STREET, **first}, {**NO_STREET, **SURFACE, **second})


@pytest.mark.parametrize(
    ("first", "second", "joined"), [("52,30", "52", True), ("100", "98,5", True), ("100", "98", True), ("100", "97", False)]
)
def test_the_surfaces_agree_within_two_per_cent(first, second, joined):
    assert _joined({**STREET, **LAWYER, "surface_m2": first}, {**NO_STREET, **LAWYER, "surface_m2": second}) is joined


def test_two_files_at_a_round_price_with_close_surfaces_stay_apart():
    price = {"starting_price_eur": "50000"}
    first = {**STREET, **LAWYER, **price, "surface_m2": "50"}
    assert not _joined(first, {**NO_STREET, **price, "surface_m2": "49,2"})
    assert not _joined(first, {**NO_STREET, **price, "surface_m2": "50"})


@pytest.mark.parametrize("deduced", ["surface_calculated_from_rooms", "partial_surface_measurement"])
def test_a_deduced_surface_is_not_a_known_one(deduced):
    stored, incoming = _sale(LICITOR, **STRONG), _sale(AVOVENTES, **STRONG)
    assert find_twin(incoming, [stored], []) is stored
    incoming.quality_flags = [deduced]
    assert find_twin(incoming, [stored], []) is None


def test_a_plot_is_compared_on_its_land():
    plot = {**STREET, "property_type": "land", "title": "Terrain"}
    assert _joined({**plot, "land_surface_m2": "800"}, {**plot, "land_surface_m2": "805"})
    assert not _joined({**plot, "land_surface_m2": "800"}, plot)
    premises = {**STREET, "property_type": "commercial", "title": "Local", "land_surface_m2": "800"}
    assert not _joined(premises, premises)  # le terrain d'un local n'est pas sa surface


@pytest.mark.parametrize("kind", [{"property_type": "Autre", "title": "Vente"}, {"property_type": "Autre", "title": "Cave"}])
def test_an_unknown_kind_of_property_joins_nothing(kind):
    same = {"description": "Cadastré section AB n° 123.", **LAWYER}
    assert not _joined({**STRONG, **same}, {**STRONG, **same, **kind})


def test_court_day_price_and_commune_alone_never_join():
    assert not _joined(STREET, NO_STREET)
    assert not _joined(STREET, {**NO_STREET, "documents": [{"url": "https://avoventes.fr/pv.pdf", "label": "PV"}]})


@pytest.mark.parametrize(
    ("first", "second", "joined"),
    [
        ("Premier lot : un appartement", "Deuxième lot : un appartement", False),
        ("1er lot : appartement", "2ème lot : appartement", False),
        ("Lot n° 1", "Lot n° 2", False),
        ("Lot un", "Lot deux", False),
        ("Lot unique", "Premier lot", False),
        ("Un appartement", "Lot n° 2 de la vente", False),
        ("Un appartement", "2ème lot", False),
        ("Un appartement", "Lot unique", False),
        ("Lots 1 et 2", "Lot 1", False),
        ("Premier lot : un appartement", "Lot n° 1", True),
        ("Vente en un seul lot", "Lot unique", True),
        ("Un appartement", "Lot n° 45 de la copropriété", True),
    ],
)
def test_the_lots_must_be_cited_alike(first, second, joined):
    same = {**STRONG, **LAWYER}
    assert _joined({**same, "description": first}, {**same, "description": second}) is joined


@pytest.mark.parametrize(
    "difference",
    [
        {"sale_date": hearing(60)},
        {"starting_price_eur": "61000"},
        {"court": "justice_tj_2_13"},
        {"court": None},
        {"surface_m2": "61"},
        {"surface_m2": "52,90"},
        {"property_type": "house", "title": "Maison"},
        {"city": "Autreville", "postal_code": "99200", "address": "12 rue Pasteur, 99200 Autreville"},
        {"department": "13", "postal_code": None, "address": "12 rue Pasteur, Villeneuve"},
        {"lot_number": "2"},
        {"lot_count": 2},
        {"lawyer_name": "Maître Paul Martin"},
        {"rooms_count": 5},
        {"description": "Cadastré section AB n° 456."},
        {"description": "RG n° 26/00999"},
        {"address": "12 rue Pasteur, bâtiment C, 99100 Villeneuve"},
    ],
    ids=lambda value: "-".join(value),
)
def test_one_known_difference_keeps_two_sales(difference):
    known = {
        **LAWYER, "rooms_count": 2, "department": "99",
        "description": "Cadastré section AB n° 123. RG n° 26/00123",
        "address": "12 rue Pasteur, bâtiment B, 99100 Villeneuve",
    }
    lot = {**STRONG, "lot_number": "1"}
    assert _joined({**lot, **known}, lot)
    assert not _joined({**lot, **known}, {**lot, **difference})


@pytest.mark.parametrize("status", ["quarantined", "withdrawn", "cancelled", "adjudicated", "past", "postponed"])
def test_a_masked_or_closed_sale_is_still_the_twin(status):
    stored = _sale(LICITOR, **STRONG)
    stored.status = status
    assert is_set_aside(stored)
    assert find_twin(_sale(AVOVENTES, **STRONG), [stored], []) is stored
    assert find_twin(_sale(AVOVENTES, **STRONG, description="Deuxième lot", lot_number="2"), [stored], []) is None


@pytest.mark.parametrize(
    "marker",
    [
        {"publication_quarantine": "operator_hold"},
        {"publication_quarantine": "source_detail_excluded"},
        {"publication_quarantine": "source_withdrawn"},
        {"publication_identity_conflict": {"reason": "revue"}},
        {"source_identity_mismatch": {"expected": "1"}},
    ],
    ids=lambda marker: "-".join(map(str, marker)),
)
def test_a_marker_sets_a_sale_aside_whatever_its_status_says(marker):
    stored, incoming = _sale(LICITOR, **STRONG), _sale(AVOVENTES, **STRONG)
    assert not is_set_aside(stored)
    stored.raw_payload.update(marker)
    assert is_masked(stored) and is_set_aside(stored) and find_twin(incoming, [stored], []) is stored


def test_a_masked_listing_does_not_reach_the_sale_of_another_site():
    base = FakeSaleBase()
    _publish(base, _sale(LICITOR, **STRONG))
    masked = _sale(AVOVENTES, **STRONG | {"address": "12 bis rue Pasteur, 99100 Villeneuve"}, documents=[_piece("a")])
    masked.raw_payload["source_identity_mismatch"] = {"expected": "1"}
    _publish(base, masked)
    assert base.rows[LICITOR]["source_urls"] == [LICITOR]


def test_two_lots_at_the_same_price_are_never_joined():
    second_lot = LICITOR.replace("1001", "1002")
    stored = [_sale(LICITOR, **STRONG), _sale(second_lot, source="licitor", **STREET, surface_m2="70")]
    assert find_twin(_sale(AVOVENTES, **STRONG), stored, []) is None


def test_two_listings_of_the_arriving_site_are_never_told_apart():
    stored, first = _sale(LICITOR, **STRONG), _sale(AVOVENTES, **STRONG)
    second = _sale("https://avoventes.fr/enchere/2003", source="avoventes", **NO_STREET)
    assert find_twin(first, [stored], [first]) is stored
    assert find_twin(first, [stored], [first, second]) is None
    assert find_twin(first, [stored, second], [first]) is None


def test_another_property_of_the_same_site_blocks_even_in_another_commune():
    elsewhere = _sale(
        LICITOR.replace("1001", "1002"), source="licitor", city="Autreville", postal_code="99200",
        address="3 rue Haute, 99200 Autreville",
    )
    assert find_twin(_sale(AVOVENTES, **STRONG), [_sale(LICITOR, **STRONG), elsewhere], []) is None


def test_three_candidates_join_nothing():
    stored = [_sale(LICITOR, **STRONG), _sale(VENCH, **NO_STREET)]
    assert find_twin(_sale(AVOVENTES, **STRONG), stored, []) is None


def test_a_third_site_in_another_commune_is_no_candidate():
    third = _sale(VENCH, city="Autreville", postal_code="99200", address="Autreville")
    stored = _sale(LICITOR, **STRONG)
    assert find_twin(_sale(AVOVENTES, **STRONG), [stored, third], []) is stored


def test_two_arrondissements_are_two_communes():
    def paris(url, postal_code):
        return _sale(url, city="Paris", postal_code=postal_code, address=f"12 rue Pasteur, {postal_code} Paris", surface_m2="52,30")

    assert find_twin(paris(AVOVENTES, "75011"), [paris(LICITOR, "75011")], [])
    assert find_twin(paris(AVOVENTES, "75011"), [paris(LICITOR, "75012")], []) is None
    assert find_twin(paris(AVOVENTES, "75000"), [paris(LICITOR, "75011")], []) is None


# --- Publication --------------------------------------------------------------------------------


def _publish(base: FakeSaleBase, *sales: AuctionSale, run: tuple[AuctionSale, ...] | None = None) -> list[AuctionSale]:
    """``run`` : tout ce que le passage a collecté, si ``sales`` n'en est qu'un paquet."""
    with whole_run(run or sales):
        return _write(base, *sales)


def _write(base: FakeSaleBase, *sales: AuctionSale) -> list[AuctionSale]:
    written = resolve_publication_identities(base, list(sales))
    for sale in written:
        known = base.rows.get(sale.source_url)
        base.insert({**sale.to_storage_dict(exclude_none=False), "id": known["id"] if known else f"id-{len(base.rows)}"})
    return written


def _piece(site: str) -> dict:
    return {"url": f"https://{site}.test/cahier.pdf", "label": "Cahier des conditions"}


def test_a_join_loses_no_document_photo_surface_nor_lawyer():
    base = FakeSaleBase()
    _publish(base, _sale(
        AVOVENTES, **STREET, **LAWYER, surface_m2="52", documents=[_piece("a")], image_urls=["https://a.test/1.jpg"],
    ))

    [sale] = _publish(base, _sale(
        LICITOR, hours=5, address="12 bis rue Pasteur, 99100 Villeneuve", surface_m2="52,30", documents=[_piece("b")],
        image_urls=["https://b.test/2.jpg"], **LAWYER, lawyer_contact="contact@durand.example",
    ))

    assert list(base.rows) == [AVOVENTES]
    assert set(sale.source_urls) == {AVOVENTES, LICITOR}
    assert {piece["url"] for piece in sale.documents} == {_piece("a")["url"], _piece("b")["url"]}
    photos = [url for item in sale.observations for url in item["raw_payload"].get("image_urls", [])]
    assert photos == ["https://a.test/1.jpg", "https://b.test/2.jpg"]
    assert float(sale.app_surface_m2) == 52
    assert (sale.lawyer_name, sale.lawyer_contact) == ("Maître Claire Durand", "contact@durand.example")
    assert sale.address.startswith("12 rue Pasteur")
    noted = {conflict["field"]: conflict["alternative"] for conflict in sale.raw_payload["source_conflicts"]}
    assert noted["address"].startswith("12 bis rue Pasteur") and noted["app_surface_m2"] == "52.30"


def test_a_first_join_overwrites_nothing_and_notes_every_difference():
    """L'annonce entrante est plus récente et plus complète : elle ne fait pourtant que remplir."""
    base = FakeSaleBase()
    _publish(base, _sale(
        LICITOR, **STRONG, lawyer_name="Me Durand", description="Un appartement.",
        sale_date=hearing(30).replace("14h00", "9h30"), documents=[_piece("a")],
    ))
    before = dict(base.rows[LICITOR])
    [sale] = _publish(base, _sale(
        AVOVENTES, hours=5, address="12 bis rue Pasteur, 99100 Villeneuve", surface_m2="53", **LAWYER,
        lawyer_contact="contact@durand.example", title="Bel appartement", description="Vue dégagée, cave au sous-sol.",
        rooms_count=2, documents=[_piece("b")],
    ))

    after = base.rows[LICITOR]
    # Le titre affiché se compose ensuite d'après toute la vente.
    kept = ("address", "app_surface_m2", "surface_m2", "lawyer_name", "description", "sale_date", "status",
            "starting_price_eur", "property_type")
    assert {name: after[name] for name in kept} == {name: before[name] for name in kept}
    assert after["lawyer_contact"] is None  # rien ne prouve que « Me Durand » est Claire Durand
    assert after["rooms_count"] == 2 and len(after["documents"]) == 2
    noted = {conflict["field"] for conflict in sale.raw_payload["source_conflicts"]}
    assert {"address", "app_surface_m2", "lawyer_name", "title", "description", "sale_date"} <= noted
    # Relire les deux mêmes pages n'y change rien.
    _publish(base, _sale(
        AVOVENTES, hours=10, address="12 bis rue Pasteur, 99100 Villeneuve", surface_m2="53", **LAWYER,
        lawyer_contact="contact@durand.example", title="Bel appartement", description="Vue dégagée, cave au sous-sol.",
        rooms_count=2, documents=[_piece("b")],
    ))
    assert {name: base.rows[LICITOR][name] for name in kept} == {name: before[name] for name in kept}


def test_two_lots_of_one_file_published_in_two_batches_never_mix():
    """Seul le lot 1 est en ligne ; l'autre site publie les deux, l'un après l'autre."""
    base = FakeSaleBase()
    _publish(base, _sale(LICITOR, **STRONG, **LAWYER, documents=[_piece("a")]))
    second_url = "https://avoventes.fr/enchere/2003"
    for surface in ({}, {"surface_m2": "70"}):
        second = _sale(second_url, source="avoventes", hours=5, **NO_STREET, **LAWYER, **surface,
                       documents=[_piece("lot2")], description="Deuxième lot : un appartement")
        first = _sale(AVOVENTES, hours=5, **NO_STREET, **LAWYER, **SURFACE, documents=[_piece("lot1")],
                      description="Premier lot : un appartement")
        for sale in (second, first):
            _publish(base, sale, run=(second, first))
    row = base.rows[LICITOR]
    assert (row["source_urls"], row["app_surface_m2"]) == ([LICITOR], 52.3)
    assert [piece["url"] for piece in row["documents"]] == [_piece("a")["url"]]
    assert set(base.rows) == {LICITOR, AVOVENTES, second_url}


def test_a_rival_in_a_later_batch_of_the_run_blocks_the_join():
    def pages():
        first = _sale(AVOVENTES, hours=5, **NO_STREET, **LAWYER, **SURFACE, documents=[_piece("b")])
        return first, _sale("https://avoventes.fr/enchere/2003", source="avoventes", hours=5, **NO_STREET, documents=[_piece("c")])

    for sees_the_run, urls in ((False, [LICITOR, AVOVENTES]), (True, [LICITOR])):
        base = FakeSaleBase()
        _publish(base, _sale(LICITOR, **STRONG, **LAWYER))
        first, rival = pages()
        _publish(base, first, run=(first, rival) if sees_the_run else None)
        assert set(base.rows[LICITOR]["source_urls"]) == set(urls)


def test_nothing_joins_before_the_end_of_the_collection():
    """Une autre annonce du site peut encore arriver : la vente attend, sans fiche à part."""
    base = FakeSaleBase()
    _publish(base, _sale(LICITOR, **STRONG))
    listing = {**STRONG, "address": "12 bis rue Pasteur, 99100 Villeneuve"}
    assert _write(base, _sale(AVOVENTES, hours=5, **listing)) == []
    assert (list(base.rows), base.rows[LICITOR]["source_urls"]) == ([LICITOR], [LICITOR])
    _publish(base, _sale(AVOVENTES, hours=5, **listing))
    assert set(base.rows[LICITOR]["source_urls"]) == {LICITOR, AVOVENTES}


def test_a_join_never_replaces_a_surface_read_in_a_document():
    base = FakeSaleBase()
    stored = _sale(LICITOR, surface_m2="52,30", **STREET)
    stored.surface_source = "pdf"
    _publish(base, stored)

    [sale] = _publish(base, _sale(AVOVENTES, hours=5, surface_m2="53", **STREET))

    assert (float(sale.app_surface_m2), sale.surface_source) == (52.3, "pdf")


def test_a_listing_refused_alone_completes_the_sale_of_another_site():
    alone = {**NO_STREET, **LAWYER, **SURFACE, "rooms_count": 2}
    assert _publish(FakeSaleBase(), _sale(VENCH, **alone)) == []

    base = FakeSaleBase()
    _publish(base, _sale(LICITOR, **STRONG, **LAWYER))
    [sale] = _publish(base, _sale(VENCH, hours=5, **alone))

    assert sale.source_url == LICITOR and sale.address.startswith("12 rue Pasteur") and sale.rooms_count == 2


def test_a_street_reaches_a_sale_that_had_none():
    base = FakeSaleBase()
    _publish(base, _sale(VENCH, **NO_STREET, **SURFACE, **LAWYER, documents=[_piece("a")]))
    [sale] = _publish(base, _sale(LICITOR, hours=5, **STRONG, **LAWYER))
    assert sale.source_url == VENCH and sale.address.startswith("12 rue Pasteur")


def test_a_listing_whose_page_was_not_read_joins_nothing():
    base = FakeSaleBase()
    _publish(base, _sale(LICITOR, **STRONG))
    _publish(base, _sale(AVOVENTES, **STRONG | {"address": "12 bis rue Pasteur, 99100 Villeneuve"}, _detail_fetch_failed=True))
    assert base.rows[LICITOR]["source_urls"] == [LICITOR]


def test_a_listing_removed_by_retention_does_not_come_back_through_another_site(monkeypatch):
    base = FakeSaleBase()
    _publish(base, _sale(LICITOR, **STRONG))
    monkeypatch.setattr("src.publication_identity.is_retired", lambda _connection, sale, _twin: sale.source_url == AVOVENTES)
    _publish(base, _sale(AVOVENTES, **STRONG | {"address": "12 bis rue Pasteur, 99100 Villeneuve"}))
    assert base.rows[LICITOR]["source_urls"] == [LICITOR]


def test_a_reviewed_alias_is_never_the_twin(monkeypatch):
    base = FakeSaleBase()
    _publish(base, _sale(LICITOR, **STRONG, **LAWYER))
    canonical = "https://avoventes.fr/enchere/9"
    alias = {
        "alias_sale_id": base.rows[LICITOR]["id"], "canonical_sale_id": "autre", "alias_source_url": LICITOR,
        "canonical_source_url": canonical, "review_key": "revue", "evidence": {},
    }
    monkeypatch.setattr("src.publication_identity.load_reviewed_aliases", lambda _connection: registry_from_rows([alias]))
    _publish(base, _sale(VENCH, **NO_STREET, **SURFACE, **LAWYER, documents=[_piece("a")]))
    assert set(base.rows) == {LICITOR, VENCH}


@pytest.mark.parametrize("change", [{"starting_price_eur": "45000"}, {"sale_date": hearing(75)}])
def test_a_joined_sale_stays_one_when_a_site_announces_a_change_first(change):
    """Un seul site est lu par passage : l'autre est forcément en retard, et ne ramène pas l'ancienne valeur."""
    base = FakeSaleBase()
    _publish(base, _sale(LICITOR, **STRONG))
    bis = {**STRONG, "address": "12 bis rue Pasteur, 99100 Villeneuve"}
    _publish(base, _sale(AVOVENTES, hours=5, **bis))

    [changed] = _publish(base, _sale(AVOVENTES, hours=10, **{**bis, **change}))
    [late] = _publish(base, _sale(LICITOR, hours=15, **STRONG))

    field = "starting_price_eur" if "starting_price_eur" in change else "sale_date"
    assert list(base.rows) == [LICITOR]
    assert getattr(changed, field) == getattr(late, field) == getattr(_sale(AVOVENTES, **{**bis, **change}), field)
    assert any(conflict["field"] == field for conflict in late.raw_payload["source_conflicts"])


# --- Paires à valider ---------------------------------------------------------------------------


def _plan(*sales: AuctionSale, **options):
    for number, sale in enumerate(sales):
        sale.id = f"id-{number}"
    return build_plan(list(sales), registry_from_rows([]), **{"to_review": True, **options})


BIS = {"address": "12 bis rue Pasteur, 99100 Villeneuve"}
NO_CLUE = "aucun indice de dossier ni d'adresse"


@pytest.mark.parametrize(
    ("first", "second", "detail"),
    [
        (STREET, BIS, "même voie ; à vérifier : surface inconnue"),
        (STRONG, {**BIS, **SURFACE}, "même voie"),
        (STRONG, {**BIS, "surface_m2": "54"}, "même voie ; à vérifier : surfaces à plus de 2 %"),
        ({**STREET, **LAWYER}, {**BIS, "lawyer_name": "Me Durand"}, "même voie, même avocat ; à vérifier : surface inconnue"),
        (STRONG, {**BIS, **SURFACE, "description": "Lot unique"}, "même voie ; à vérifier : lots cités différemment"),
        (STRONG, {"address": "rue du Docteur Pasteur, 99100 Villeneuve", **SURFACE}, NO_CLUE),
        (STREET, {"address": "rue du Docteur Pasteur, 99100 Villeneuve", "property_type": "Autre", "title": "Vente"},
         f"{NO_CLUE}, type de bien inconnu, surface inconnue"),
    ],
)
def test_the_report_proposes_the_pair_with_its_clues_and_doubts_and_no_name(first, second, detail):
    sales = _sale(LICITOR, **first), _sale(VENCH, **second)
    [group] = _plan(*sales).groups
    assert (group.reason, group.detail) == ("hearing_twin", detail)
    assert not {"pasteur", "durand"} & set(markdown_summary(_plan(*sales)).lower().split())


@pytest.mark.parametrize("facts", [{"description": "Deuxième lot"}, {"status": "annulée"}])
def test_the_report_proposes_neither_another_lot_nor_a_cancelled_sale(facts):
    first = {**STRONG, "description": "Premier lot"} if "description" in facts else STRONG
    assert _plan(_sale(LICITOR, **first), _sale(AVOVENTES, **BIS, **SURFACE, **facts)).groups == []


def test_a_listing_with_no_street_is_proposed_under_the_sale_with_the_address():
    [group] = _plan(_sale(VENCH, **NO_STREET), _sale(LICITOR, **STREET)).groups
    assert group.primary.source_url == LICITOR


def test_only_the_reviewed_report_proposes_a_pair_with_a_doubt():
    def pair():
        return _sale(LICITOR, **STREET), _sale(AVOVENTES, address="12 bis rue Pasteur, 99100 Villeneuve", property_type="house")

    assert _plan(*pair()).groups == []
    [sure] = _plan(_sale(LICITOR, **STRONG), _sale(AVOVENTES, **BIS, **SURFACE), to_review=False).groups
    assert (sure.reason, sure.detail) == ("hearing_twin", "même voie")
    close = _sale(LICITOR, **STREET, property_type="house"), _sale(AVOVENTES, address="12 bis rue Pasteur, 99100 Villeneuve")
    assert _plan(*close, to_review=False).groups == []

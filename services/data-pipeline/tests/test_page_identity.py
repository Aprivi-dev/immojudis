"""La même page relue : une précision met la vente à jour, un autre bien la masque, et le masquage se lève seul."""

from copy import deepcopy
from types import SimpleNamespace

import pytest
from merged_sale_rounds import ALPHA, BETA, Catalogue, hearing, page, pdf

from src import sale_finalization, source_detail
from src.admission import QUARANTINE_PAYLOAD_KEYS
from src.dedupe import _normalize_street_text
from src.hearing_twin import whole_run
from src.normalize import normalize_sale
from src.publication_identity import conflicting_identity, resolve_publication_identities, take_merge_counts
from src.reviewed_aliases import registry_from_rows

FACTS = {"habitable_surface_m2": "65", "property_type": "appartement"}


@pytest.fixture(autouse=True)
def isolate(monkeypatch):
    monkeypatch.setattr("src.publication_identity.load_reviewed_aliases", lambda _connection: registry_from_rows([]))
    monkeypatch.setattr("src.publication_identity.drop_retired", lambda _connection, resolved, _sales: resolved)
    monkeypatch.setattr("src.collection_evidence.record_sale_decisions", lambda *_args, **_kwargs: None)
    monkeypatch.setattr(sale_finalization, "finalize_sale_for_app", lambda sale, **_kwargs: None)


class Base:
    """Lignes publiées, lues sous verrou ; ``updates`` compte les ventes que la résolution masque en base."""

    def __init__(self, *rows):
        self.rows = {str(index): {**row, "id": str(index)} for index, row in enumerate(rows, 1)}
        self.updates = []
        self.evidence = []

    def execute(self, statement, params=None):
        text = str(statement)
        if text.lstrip().startswith("update"):
            self.updates.append(params[-1])
            self.evidence.append(params[0].obj)
            return SimpleNamespace(fetchall=list)
        if "for no key update" in text:
            return SimpleNamespace(fetchall=lambda: [(key,) for key in self.rows])
        return SimpleNamespace(fetchall=lambda: [(deepcopy(row),) for row in self.rows.values()])


def _contradicts(before, after):
    return conflicting_identity(normalize_sale(page(ALPHA, **before)), normalize_sale(page(ALPHA, **after)))


@pytest.mark.parametrize(
    ("before", "after"),
    [
        ("12 rue des Tilleuls", "12 bis rue des Tilleuls"),
        ("12 bis rue des Tilleuls", "12 rue des Tilleuls"),
        ("12 rue du Gal Exemple", "12 rue du Général Exemple"),
        ("12 rue des Tilleuls", "Résidence Les Acacias, 12 rue des Tilleuls"),
        ("12 rue des Tilleuls", "12-14 rue des Tilleuls"),
        ("12 à 16 rue des Tilleuls", "14 rue des Tilleuls"),
        ("12 rue des Tilleuls", "12 rue Jean des Tilleuls"),
        ("Villeneuve", "12 rue des Tilleuls"),
        ("rue des Tilleuls", "12 rue des Tilleuls"),
    ],
)
def test_a_page_that_details_its_address_is_the_same_sale(before, after):
    assert not _contradicts({"address": before, **FACTS}, {"address": after, **FACTS, "starting_price_eur": "90000"})


def test_a_corrected_number_is_accepted_when_every_other_fact_is_the_same():
    before, after = {"address": "12 rue des Tilleuls", **FACTS}, {"address": "21 rue des Tilleuls", **FACTS}
    assert not _contradicts(before, after)
    assert _contradicts(before, {**after, "starting_price_eur": "90000"})
    assert _contradicts({**before, "habitable_surface_m2": None}, {**after, "habitable_surface_m2": None})


@pytest.mark.parametrize(
    "after",
    [
        {"address": "40 avenue du Port", "starting_price_eur": "55000"},
        {"address": "12 avenue des Tilleuls", "starting_price_eur": "55000"},
        {"address": "88 rue des Tilleuls", "starting_price_eur": "55000"},
        {"city": "Hauteville", "postal_code": "98200", "address": "12 rue des Tilleuls"},
        {"city": "Hauteville", "postal_code": "98200", "address": None},
        {"lot_number": "2"},
        {"habitable_surface_m2": "140", "starting_price_eur": "55000"},
        {"property_type": "maison", "title": "Maison", "starting_price_eur": "55000"},
    ],
)
def test_a_page_reused_for_another_property_is_a_contradiction(after):
    before = {"lot_number": "1", "address": "12 rue des Tilleuls", **FACTS, "raw_text": None}
    assert _contradicts(before, {**before, **after})


@pytest.mark.parametrize(
    ("before", "after"),
    [
        ("12 rue des Tilleuls, appartement 3", "12 rue des Tilleuls, appartement 7"),
        ("12 rue des Tilleuls, appt n° 3", "12 rue des Tilleuls, appartement 7"),
        ("12 rue des Tilleuls Bâtiment A lot 3", "12 rue des Tilleuls Bâtiment B lot 14"),
        ("12 rue des Tilleuls, bât. A", "12 rue des Tilleuls, bâtiment B"),
        ("Lot 3, 12 rue des Tilleuls", "Lot 3, 8 rue des Tilleuls"),
    ],
)
def test_two_known_and_different_places_in_the_address_are_two_properties(before, after):
    assert _contradicts({"address": before}, {"address": after, "starting_price_eur": "55000"})


@pytest.mark.parametrize(
    ("before", "after"),
    [
        ("12 rue des Tilleuls", "12 rue des Tilleuls, appartement 7"),
        ("12 rue des Tilleuls, appt 7", "12 rue des Tilleuls, Appartement n° 7, bâtiment B"),
        ("Lot 3, 12 rue des Tilleuls", "12 rue des Tilleuls"),
    ],
)
def test_an_unknown_place_in_the_address_contradicts_nothing(before, after):
    assert not _contradicts({"address": before}, {"address": after, "starting_price_eur": "55000"})


def test_a_longer_commune_name_in_another_postal_code_is_another_commune():
    before = {"address": "12 rue de la Gare", "city": "Saint-Exemple", "postal_code": "99200"}
    after = {"address": "12 rue de la Gare", "city": "Saint-Exemple-en-Val", "postal_code": "98560"}
    assert _contradicts(before, after)
    assert not _contradicts(before, {**after, "postal_code": "99200"})
    assert not _contradicts(before, {**before, "postal_code": "99210"})


@pytest.mark.parametrize(
    ("text", "expected"),
    [
        ("12 rue des Prés", "12 rue pres"),
        ("4 chemin du Mal", "4 chemin mal"),
        ("4 rue du Mal Exemple", "4 rue marechal exemple"),
        ("4 rue du Pres. Exemple", "4 rue president exemple"),
    ],
)
def test_a_rank_is_only_spelled_out_before_a_name(text, expected):
    assert _normalize_street_text(text) == expected


def test_a_new_price_or_a_corrected_surface_alone_is_the_same_property():
    assert not _contradicts(FACTS, {**FACTS, "starting_price_eur": "55000"})
    assert not _contradicts(FACTS, {**FACTS, "habitable_surface_m2": "95"})
    shared = {"documents": [pdf("https://avoventes.fr/doc/cahier.pdf", "Cahier")]}
    assert not _contradicts(
        {**FACTS, **shared}, {**FACTS, **shared, "habitable_surface_m2": "95", "starting_price_eur": "55000"}
    )


def test_another_page_keeps_the_strict_rule():
    stored = normalize_sale(page(ALPHA, address="12 rue des Tilleuls"))
    assert conflicting_identity(stored, normalize_sale(page(BETA, address="12 bis rue des Tilleuls")))


def _published(url=ALPHA, **facts):
    catalogue = Catalogue()
    catalogue.read(page(url, **facts))
    return catalogue


def _resolve(catalogue, raw):
    base = Base(catalogue.row)
    incoming = catalogue.reading(raw)
    return base, incoming, resolve_publication_identities(base, [incoming])


def _is_visible(sale):
    masked = any(sale.raw_payload.get(key) for key in QUARANTINE_PAYLOAD_KEYS)
    return sale.status != "quarantined" and not masked and "property_identity_conflict" not in sale.quality_flags


def _hold(catalogue, reason, source_url):
    catalogue.row["status"] = "quarantined"
    catalogue.row["quality_flags"] = ["property_identity_conflict"]
    catalogue.row["raw_payload"]["publication_identity_conflict"] = {"source_url": source_url, "reason": reason}


def test_a_precise_address_updates_the_published_sale():
    base, _, [result] = _resolve(_published(), page(ALPHA, address="12 bis rue des Tilleuls, 99100 Villeneuve"))
    assert result.address.startswith("12 bis") and _is_visible(result) and not base.updates


def test_a_reused_page_masks_the_sale_and_gives_it_nothing():
    base, _, results = _resolve(_published(**FACTS), page(ALPHA, address="3 quai Neuf", city="Hauteville", postal_code="98200"))
    assert results == [] and base.updates == [[ALPHA]]


@pytest.mark.parametrize("reason", ["ambiguous_persisted_identity", "verified_detail_identity_conflict"])
@pytest.mark.parametrize("held_by", [ALPHA, "https://www.vench.fr/vente-9-studio.html"])
def test_a_sale_masked_by_mistake_returns_at_the_next_collection(reason, held_by):
    catalogue = _published()
    _hold(catalogue, reason, held_by)
    _, _, [result] = _resolve(catalogue, page(ALPHA, address="12 bis rue des Tilleuls, 99100 Villeneuve"))
    assert _is_visible(result) and result.status == "upcoming"


@pytest.mark.parametrize("address", ["12 rue des Tilleuls", "12 bis rue des Tilleuls"])
def test_a_sale_masked_by_mistake_returns_at_the_next_detail_reading(address):
    raw = page(ALPHA)
    existing = source_detail.prepare_source_revision(normalize_sale(deepcopy(raw)), deepcopy(raw))
    existing.status = "quarantined"
    existing.quality_flags = ["property_identity_conflict"]
    existing.raw_payload["publication_identity_conflict"] = {
        "source_url": ALPHA, "reason": "verified_detail_identity_conflict"
    }
    result = source_detail.prepare_source_revision(existing, page(ALPHA, address=address))
    assert _is_visible(result) and result.status == "upcoming"


def test_a_masked_sale_stays_masked_while_the_page_still_contradicts_it():
    catalogue = _published(**FACTS)
    _hold(catalogue, "ambiguous_persisted_identity", ALPHA)
    _, _, results = _resolve(catalogue, page(ALPHA, address="3 quai Neuf", city="Hauteville", postal_code="98200"))
    assert results == []


@pytest.mark.parametrize("path", ["collection", "detail"])
def test_a_reviewed_mask_is_never_replaced_by_one_that_lifts_itself(path):
    catalogue = _published()
    _hold(catalogue, "reviewed_alias_identity_conflict", "https://exemple.test/alias")
    other = page(ALPHA, address="3 quai Neuf", city="Hauteville", postal_code="98200")
    if path == "detail":
        catalogue.store(source_detail.prepare_source_revision(catalogue.stored(), other))
    else:
        base, _, results = _resolve(catalogue, other)
        assert results == [] and base.evidence[0]["reason"] == "reviewed_alias_identity_conflict"
        catalogue.row["raw_payload"]["publication_identity_conflict"] = base.evidence[0]
    _, _, [result] = _resolve(catalogue, page(ALPHA))
    assert not _is_visible(result)


@pytest.mark.parametrize("reason", ["reviewed_alias_identity_conflict", "verified_detail_identity_conflict"])
def test_an_unchanged_detail_keeps_the_manual_corrections_of_a_masked_sale(reason):
    catalogue = _published()
    catalogue.row.update(rooms_count=5, occupancy_status="occupied")
    catalogue.row["raw_payload"]["qualification_review"] = {"rooms_count": 5}
    _hold(catalogue, reason, ALPHA)
    sale = catalogue.reread_detail(page(ALPHA))
    assert (sale.rooms_count, sale.occupancy_status) == (5, "occupied")
    assert _is_visible(sale) == (reason == "verified_detail_identity_conflict")


def test_only_the_page_in_question_lifts_the_mask_of_a_merged_sale():
    catalogue = _published()
    catalogue.read(page(BETA))
    _hold(catalogue, "ambiguous_persisted_identity", BETA)
    _, _, [result] = _resolve(catalogue, page(ALPHA))
    assert not _is_visible(result)
    _, _, [result] = _resolve(catalogue, page(BETA))
    assert _is_visible(result)


def test_neither_a_card_nor_a_reviewed_decision_is_lifted():
    catalogue = _published()
    _hold(catalogue, "ambiguous_persisted_identity", ALPHA)
    _, _, [result] = _resolve(catalogue, {**page(ALPHA), "_detail_fetch_failed": True})
    assert not _is_visible(result)
    _hold(catalogue, "reviewed_alias_identity_conflict", ALPHA)
    _, _, [result] = _resolve(catalogue, page(ALPHA))
    assert not _is_visible(result)


def test_a_masked_sale_that_returns_keeps_the_cancellation_of_the_other_source():
    catalogue = _published()
    catalogue.read(page(BETA, status="cancelled"))
    _hold(catalogue, "ambiguous_persisted_identity", ALPHA)
    _, _, [result] = _resolve(catalogue, page(ALPHA))
    assert result.status == "cancelled" and "publication_identity_conflict" not in result.raw_payload


VAGUE = "https://www.vench.fr/vente-77-appartement.html"


def _two_lots():
    lots = []
    for number in (1, 2):
        catalogue = Catalogue()
        url = f"https://avoventes.fr/enchere/lot-{number}"
        lots.append(catalogue.read(page(url)).to_storage_dict(exclude_none=False))
    return lots


def test_a_listing_too_vague_to_choose_waits_for_the_whole_run_then_has_a_sale_of_its_own(monkeypatch):
    monkeypatch.setattr("src.publication_identity.has_excluded_page", lambda *_args: False)
    base = Base(*_two_lots())
    vague = normalize_sale(page(VAGUE, source_name="vench"))
    other = normalize_sale(page(ALPHA, address="7 rue Neuve", documents=[pdf("https://avoventes.fr/doc/a.pdf", "PV")]))
    other.internal_contacts = [{"email": "contact@exemple.test", "name": "Maître Exemple"}]
    results = resolve_publication_identities(base, [vague, other])
    assert [sale.source_url for sale in results] == [ALPHA]
    with whole_run([vague, other]):
        results = resolve_publication_identities(base, [vague, other])
    assert {sale.source_url: sale.source_urls for sale in results}[VAGUE] == [VAGUE]
    assert vague.status == "upcoming"
    assert base.updates == []


def test_the_listing_set_aside_returns_once_it_is_precise():
    rows = _two_lots()
    rows[1]["address"] = "30 rue des Tilleuls"
    [result] = resolve_publication_identities(Base(*rows), [normalize_sale(page(VAGUE, source_name="vench"))])
    assert result.source_url == rows[0]["source_url"] and VAGUE in result.source_urls


def test_the_sales_masked_with_a_vague_listing_return_at_their_next_reading():
    rows = _two_lots()
    for row in rows:
        row.update(status="quarantined", quality_flags=["property_identity_conflict"])
        row["raw_payload"]["publication_identity_conflict"] = {
            "source_url": VAGUE, "reason": "ambiguous_persisted_identity"
        }
    readings = [normalize_sale(page(row["source_url"])) for row in rows]
    results = resolve_publication_identities(Base(*rows), readings)
    assert len(results) == 2 and all(_is_visible(sale) for sale in results)


def test_a_page_listed_by_two_sales_updates_the_one_it_founded():
    rows = _two_lots()
    rows[1]["source_urls"] = [rows[1]["source_url"], rows[0]["source_url"]]
    base = Base(*rows)
    [result] = resolve_publication_identities(
        base, [normalize_sale(page(rows[0]["source_url"], sale_date=hearing(31)))]
    )
    assert result.id == "1" and base.updates == []


def test_each_sale_is_counted_once_by_the_way_it_was_published():
    row = normalize_sale(page(ALPHA)).to_storage_dict(exclude_none=False)
    again = normalize_sale(page(ALPHA))
    elsewhere = normalize_sale(page(BETA))
    elsewhere.source_urls = [BETA, ALPHA]
    take_merge_counts()

    resolve_publication_identities(Base(row), [again, elsewhere])
    resolve_publication_identities(Base(), [normalize_sale(page(ALPHA))])

    assert take_merge_counts() == {"stored_row": 0, "same_source": 1, "other_page": 1, "new": 1}
    assert not any(take_merge_counts().values())

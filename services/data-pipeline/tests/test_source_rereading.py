"""Relire une source ne remplace que ce que cette source avait apporté à la vente."""

from contextlib import nullcontext
from copy import deepcopy
from decimal import Decimal

import pytest
from merged_sale_rounds import ALPHA, BETA, Catalogue, day_in, hearing, page, pdf

from src.admission import MAIN_SOURCE_LOTS_KEY, quarantine_reason
from src.dedupe import _mergeable_fields, merge_duplicate_sales
from src.enrichment.surface_reasoning import extract_and_apply_deterministic_surface_reasoning
from src.normalize import normalize_sale
from src.publication_identity import conflicting_identity, merge_revision, readings_ahead
from src.sale_finalization import derive_sale_facts
from src.source_readings import READING_VERSION, SOURCED_COLUMNS

ALPHA_PDF = pdf("https://avoventes.fr/doc/cahier.pdf", "Cahier")
BETA_PDF = pdf("https://www.licitor.com/doc/pv.pdf", "PV")
BETA_FACTS = {
    "habitable_surface_m2": "65",
    "occupancy_status": "libre",
    "lawyer_name": "Maître Exemple",
    "lawyer_contact": "01 00 00 00 02",
    "rooms_count": 3,
    "documents": [BETA_PDF],
    "latitude": "45.75",
    "longitude": "4.85",
}
ALPHA_PAGE = {"documents": [ALPHA_PDF], "title": "Appartement"}


def _facts(sale):
    return {
        "habitable": sale.habitable_surface_m2,
        "app": sale.app_surface_m2,
        "kind": sale.app_surface_kind,
        "occupancy": sale.occupancy_status,
        "lawyer": (sale.lawyer_name, sale.lawyer_contact),
        "rooms": sale.rooms_count,
        "documents": sorted(item["url"] for item in sale.documents),
        "latitude": sale.latitude,
    }


def _merged() -> Catalogue:
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, **ALPHA_PAGE))
    catalogue.read(page(BETA, **BETA_FACTS))
    catalogue.settle_documents()
    return catalogue


def test_rereading_the_main_source_keeps_what_the_other_brought_round_after_round():
    catalogue = _merged()
    expected = _facts(catalogue.stored())
    assert expected["latitude"] == Decimal("45.75") and expected["habitable"] == 65 and expected["lawyer"] == ("Maître Exemple", "01 00 00 00 02")

    for url, facts in ((ALPHA, ALPHA_PAGE), (BETA, BETA_FACTS)) * 3:
        sale = catalogue.read(page(url, **facts))
        assert _facts(sale) == expected
        assert sale.raw_payload.get("document_analysis") == {"profiles": []}
        assert sale.raw_payload.get("document_facts_version") == "v-test"
        assert not sale.raw_payload.get("source_content_changed")


def test_the_stored_row_is_stable_once_both_sources_repeat_themselves():
    catalogue = _merged()
    stable = []
    for _ in range(3):
        catalogue.read(page(ALPHA, **ALPHA_PAGE))
        sale = catalogue.read(page(BETA, **BETA_FACTS))
        stable.append((sale.raw_text, sale.documents, sale.quality_flags, sale.raw_payload.get("source_conflicts")))
    assert stable[0] == stable[1] == stable[2]


@pytest.mark.parametrize("retired", ["habitable_surface_m2", "occupancy_status", "rooms_count"])
def test_a_value_retired_by_its_own_source_disappears(retired):
    catalogue = _merged()
    sale = catalogue.read(page(BETA, **{**BETA_FACTS, retired: None}))
    assert getattr(sale, retired) is None
    if retired == "habitable_surface_m2":
        assert sale.app_surface_m2 is None and sale.app_surface_kind is None
    assert sale.lawyer_name == "Maître Exemple"
    sale = catalogue.read(page(ALPHA, **ALPHA_PAGE))
    assert getattr(sale, retired) is None


def test_a_value_given_by_both_sources_survives_the_retreat_of_one():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, occupancy_status="libre"))
    catalogue.read(page(BETA, occupancy_status="libre"))
    assert catalogue.read(page(BETA)).occupancy_status == "vacant"
    assert catalogue.read(page(ALPHA)).occupancy_status is None


def test_the_main_source_can_retire_its_own_value():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, occupancy_status="libre", bathrooms_count=2))
    catalogue.read(page(BETA, rooms_count=3))
    sale = catalogue.read(page(ALPHA, occupancy_status="libre"))
    assert (sale.bathrooms_count, sale.occupancy_status, sale.rooms_count) == (None, "vacant", 3)


def test_a_source_that_repeats_its_set_aside_value_does_not_flip_the_sale_back():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, rooms_count=2))
    assert catalogue.read(page(BETA, rooms_count=3)).rooms_count == 3
    for _ in range(2):
        assert catalogue.read(page(ALPHA, rooms_count=2)).rooms_count == 3
        assert catalogue.read(page(BETA, rooms_count=3)).rooms_count == 3


def test_a_price_really_changed_by_a_source_is_the_newest_information():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA))
    catalogue.read(page(BETA))
    assert catalogue.read(page(ALPHA, starting_price_eur="80000")).starting_price_eur == 80000
    assert catalogue.read(page(BETA)).starting_price_eur == 80000
    assert catalogue.read(page(BETA, starting_price_eur="80000")).starting_price_eur == 80000


def test_a_document_retired_by_its_source_leaves_and_the_reading_is_redone():
    catalogue = _merged()
    sale = catalogue.read(page(BETA, **{**BETA_FACTS, "documents": []}))
    assert [item["url"] for item in sale.documents] == [ALPHA_PDF["url"]]
    assert sale.raw_payload["source_content_changed"] is True
    assert "document_facts_version" not in sale.raw_payload


def test_a_new_document_of_the_main_source_keeps_the_documents_of_the_other():
    catalogue = _merged()
    added = pdf("https://avoventes.fr/doc/diagnostics.pdf", "Diagnostics")
    sale = catalogue.read(page(ALPHA, **{**ALPHA_PAGE, "documents": [ALPHA_PDF, added]}))
    assert {item["url"] for item in sale.documents} == {ALPHA_PDF["url"], BETA_PDF["url"], added["url"]}
    assert sale.raw_payload["source_content_changed"] is True
    assert sale.habitable_surface_m2 == 65


def test_a_value_established_by_a_document_survives_both_rereadings():
    catalogue = _merged()
    catalogue.row.update(carrez_surface_m2=61, surface_source="pdf")
    catalogue.row["raw_payload"]["surface_extraction"] = {"source": "pdf"}
    for url, facts in ((ALPHA, ALPHA_PAGE), (BETA, BETA_FACTS)) * 2:
        sale = catalogue.read(page(url, **facts))
        assert sale.carrez_surface_m2 == 61
        assert sale.raw_payload["surface_extraction"] == {"source": "pdf"}


def test_a_stored_row_without_the_reading_of_the_other_source_loses_nothing():
    """Lignes d'avant : la lecture de la seconde source manque, ou n'est que la première de ses lectures."""
    for damage in ("missing", "stale"):
        catalogue = _merged()
        expected = _facts(catalogue.stored())
        if damage == "missing":
            catalogue.row["observations"] = [
                item for item in catalogue.row["observations"] if item["source_url"] != BETA
            ]
        else:
            catalogue.lose_reading(BETA)
            for item in catalogue.row["observations"]:
                if item["source_url"] == BETA:
                    for key in ("habitable_surface_m2", "source_factual_snapshot", "lawyer_name", "lawyer_contact"):
                        item["raw_payload"].pop(key, None)
        assert _facts(catalogue.read(page(ALPHA, **ALPHA_PAGE))) == expected


def test_a_value_nobody_known_gives_is_kept_while_the_reading_of_a_source_is_lost():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA))
    catalogue.read(page(BETA))
    catalogue.row["occupancy_status"] = "vacant"
    catalogue.lose_reading(BETA)
    assert catalogue.read(page(ALPHA)).occupancy_status == "vacant"


def test_a_repeated_value_does_not_replace_one_whose_reading_is_lost():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, rooms_count=2))
    catalogue.read(page(BETA))
    catalogue.row["rooms_count"] = 3
    catalogue.lose_reading(BETA)
    assert catalogue.read(page(ALPHA, rooms_count=2)).rooms_count == 3


def test_a_stored_row_without_any_observation_loses_nothing():
    catalogue = _merged()
    expected = _facts(catalogue.stored())
    catalogue.row["observations"] = []
    assert _facts(catalogue.read(page(ALPHA, **ALPHA_PAGE))) == expected
    assert _facts(catalogue.read(page(BETA, **BETA_FACTS))) == expected


def test_the_embedded_reading_of_a_secondary_source_follows_its_last_reading():
    catalogue = _merged()
    sale = catalogue.read(page(BETA, **{**BETA_FACTS, "rooms_count": 4}))
    readings = [item for item in sale.observations if item["source_url"] == BETA]
    assert len(readings) == 1
    assert readings[0]["raw_payload"]["rooms_count"] == 4


def test_a_card_whose_detail_was_not_read_again_brings_no_reading():
    """Une fiche non relue est complétée avec la ligne stockée : ces valeurs ne sont pas les siennes."""
    catalogue = _merged()
    before = [item["raw_payload"].get("lawyer_name") for item in catalogue.row["observations"]]
    skipped = {**page(ALPHA, **ALPHA_PAGE), "_known_unchanged": True, "lawyer_name": "Maître Exemple",
               "lawyer_contact": "01 00 00 00 02", "habitable_surface_m2": "65"}
    sale = catalogue.read(skipped)
    assert [item["raw_payload"].get("lawyer_name") for item in sale.observations] == before


def test_the_old_text_of_a_secondary_source_is_replaced_not_stacked():
    catalogue = _merged()
    for number in range(3):
        sale = catalogue.read(page(BETA, **BETA_FACTS, raw_text=f"Texte version {number}"))
    assert sale.raw_text.count("--- SOURCE LICITOR ---") == 1
    assert "Texte version 2" in sale.raw_text and "Annonce avoventes" in sale.raw_text


def test_a_sale_with_a_single_source_is_still_replaced_as_a_whole():
    first = normalize_sale(page(ALPHA, rooms_count=3, occupancy_status="libre"))
    second = normalize_sale(page(ALPHA))
    result = merge_revision(first, second)
    assert result.rooms_count is None and result.occupancy_status is None


# --- une valeur vague ne remplace pas une valeur précise -----------------------------------------------------------


def test_a_vague_value_never_replaces_a_precise_one_of_another_source():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, property_type="appartement", occupancy_status="libre"))
    vague = {"title": "Bien immobilier", "property_type": "autre", "occupancy_status": "inconnu"}
    sale = catalogue.read(page(BETA, **vague))
    assert (sale.property_type, sale.occupancy_status, sale.title) == ("apartment", "vacant", "Appartement Les Tilleuls")
    assert not sale.raw_payload.get("source_conflicts")


def test_a_precise_value_replaces_a_vague_one_even_when_it_is_only_repeated():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, property_type="appartement", occupancy_status="libre"))
    catalogue.read(page(BETA))
    catalogue.row.update(property_type="other", occupancy_status="unknown", title="Bien immobilier")
    sale = catalogue.read(page(ALPHA, property_type="appartement", occupancy_status="libre"))
    assert (sale.property_type, sale.occupancy_status, sale.title) == ("apartment", "vacant", "Appartement Les Tilleuls")


@pytest.mark.parametrize("title", ["Autre", "Vente aux enchères", "BIEN IMMOBILIER", "Vente immobilière", "Annonce"])
def test_generic_titles_do_not_replace_a_title(title):
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, title="Maison de village"))
    assert catalogue.read(page(BETA, title=title)).title == "Maison de village"


def test_two_vague_values_leave_the_first():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, title="Bien", occupancy_status="inconnu"))
    assert catalogue.read(page(BETA, title="Bien immobilier")).occupancy_status == "unknown"


# --- avocat : un seul bloc ------------------------------------------------------------------------------------------


def _lawyer(catalogue, url, name, contact, **facts):
    sale = catalogue.read(page(url, lawyer_name=name, lawyer_contact=contact, **facts))
    return sale.lawyer_name, sale.lawyer_contact


def test_the_name_of_a_lawyer_never_goes_with_the_contact_of_another():
    alpha, beta = ("Maître Alpha", "01 00 00 00 01"), ("Maître Beta", "01 00 00 00 02")
    catalogue = Catalogue()
    assert _lawyer(catalogue, ALPHA, *alpha) == alpha
    # Une fiche sans contact ne remplace pas une fiche complète, et ne la complète pas.
    assert _lawyer(catalogue, BETA, beta[0], None) == alpha
    assert _lawyer(catalogue, BETA, *beta) == beta
    assert _lawyer(catalogue, ALPHA, *alpha) == beta


def test_a_contact_without_a_name_does_not_borrow_the_name_of_another_source():
    catalogue = Catalogue()
    _lawyer(catalogue, ALPHA, "Maître Alpha", None)
    assert _lawyer(catalogue, BETA, None, "01 00 00 00 02") in {("Maître Alpha", None), (None, "01 00 00 00 02")}


def test_two_sources_naming_the_same_lawyer_complete_each_other():
    catalogue = Catalogue()
    _lawyer(catalogue, ALPHA, "Maître Jeanne EXEMPLE", None)
    name, contact = _lawyer(catalogue, BETA, "Me Jeanne Exemple", "01 00 00 00 02")
    assert name in {"Maître Jeanne EXEMPLE", "Me Jeanne Exemple"} and contact == "01 00 00 00 02"


def test_a_mixed_block_already_stored_is_repaired_by_the_next_reading():
    catalogue = Catalogue()
    _lawyer(catalogue, ALPHA, "Maître Alpha", "01 00 00 00 01")
    _lawyer(catalogue, BETA, "Maître Beta", None)
    catalogue.row.update(lawyer_name="Maître Beta", lawyer_contact="01 00 00 00 01")
    assert _lawyer(catalogue, ALPHA, "Maître Alpha", "01 00 00 00 01") == ("Maître Alpha", "01 00 00 00 01")


def test_an_internal_address_keeps_the_name_of_its_own_lawyer():
    existing = normalize_sale(page(ALPHA, lawyer_name="Maître Alpha", lawyer_contact="01 00 00 00 01"))
    incoming = normalize_sale(
        page(BETA, lawyer_name="Maître Beta", internal_contacts=[{"email": "beta@exemple.test", "name": ""}])
    )
    result = merge_revision(existing, incoming)
    assert result.lawyer_name == "Maître Alpha"
    assert [(item["email"], item["name"]) for item in result.internal_contacts] == [("beta@exemple.test", "Maître Beta")]


def test_an_internal_address_of_nobody_known_is_not_lent_to_another_lawyer():
    existing = normalize_sale(page(ALPHA, lawyer_name="Maître Alpha", lawyer_contact="01 00 00 00 01"))
    incoming = normalize_sale(page(BETA, internal_contacts=[{"email": "beta@exemple.test", "name": ""}]))
    assert merge_revision(existing, incoming).internal_contacts == []


def test_a_surface_disagreement_is_still_recorded_with_both_sources():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, habitable_surface_m2="60"))
    sale = catalogue.read(page(BETA, habitable_surface_m2="65"))
    conflict = next(item for item in sale.raw_payload["source_conflicts"] if item["field"] == "habitable_surface_m2")
    assert Decimal(conflict["selected"]) == 65 and conflict["selected_source"] == BETA
    assert Decimal(conflict["alternative"]) == 60 and conflict["alternative_source"] == ALPHA


def test_a_source_changing_its_own_value_is_not_a_disagreement_between_sources():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA))
    catalogue.read(page(BETA, rooms_count=3))
    sale = catalogue.read(page(BETA, rooms_count=4))
    assert sale.rooms_count == 4
    assert not [item for item in sale.raw_payload.get("source_conflicts") or [] if item["field"] == "rooms_count"]


# --- la lecture d'une source se juge sur son contenu ---------------------------------------------------------------


@pytest.fixture
def light_finalization(monkeypatch):
    monkeypatch.setattr("src.sale_finalization.finalize_sale_for_app", lambda _sale, **_kwargs: None)


def _round(catalogue, **beta):
    return [catalogue.read(page(ALPHA)), catalogue.read(page(BETA, **beta))][-1]


def test_an_unchanged_detail_task_does_not_make_a_repeating_source_look_new(light_finalization):
    catalogue = Catalogue()
    _round(catalogue)
    changed = {"starting_price_eur": "80000", "sale_date": hearing(58)}
    expected = catalogue.read(page(BETA, **changed))
    for _ in range(2):
        catalogue.reread_detail(page(ALPHA))
        for sale in (catalogue.read(page(ALPHA)), catalogue.read(page(BETA, **changed))):
            assert (sale.starting_price_eur, sale.sale_date) == (80000, expected.sale_date)


def test_a_value_retired_after_an_unchanged_detail_task_disappears(light_finalization):
    catalogue = Catalogue()
    _round(catalogue, occupancy_status="libre", lawyer_name="Maître Beta", lawyer_contact="01 00 00 00 02")
    catalogue.read(page(ALPHA))
    catalogue.reread_detail(page(ALPHA))
    sale = catalogue.read(page(BETA))
    assert (sale.occupancy_status, sale.lawyer_name, sale.lawyer_contact) == (None, None, None)


def test_the_first_reading_of_a_late_source_does_not_replace_a_value_another_still_gives():
    catalogue = Catalogue()
    _round(catalogue)
    catalogue.lose_reading(BETA)
    expected = catalogue.read(page(ALPHA, starting_price_eur="80000", sale_date=hearing(58))).sale_date
    for url, facts in ((BETA, {}), (ALPHA, {"starting_price_eur": "80000", "sale_date": hearing(58)})) * 2:
        sale = catalogue.read(page(url, **facts))
        assert (sale.starting_price_eur, sale.sale_date) == (80000, expected)


def test_what_a_source_retires_leaves_even_when_the_other_source_is_dead():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, occupancy_status="libre", lawyer_name="Maître Alpha", lawyer_contact="01 00 00 00 01"))
    catalogue.read(page(BETA))
    catalogue.lose_reading(BETA)
    catalogue.row["quality_flags"] = ["sale_procedure_conflict"]
    sale = catalogue.read(page(ALPHA))
    assert (sale.occupancy_status, sale.lawyer_name, sale.lawyer_contact, sale.quality_flags) == (None, None, None, [])


def test_a_card_whose_detail_failed_still_brings_its_new_price_and_date():
    catalogue = Catalogue()
    _round(catalogue)
    card = {**page(ALPHA, starting_price_eur="70000", sale_date=hearing(58), title="Appartement", rooms_count=9),
            "_detail_fetch_failed": True}
    expected = normalize_sale(page(ALPHA, sale_date=hearing(58))).sale_date
    for sale in (catalogue.read(card), catalogue.read(page(BETA)), catalogue.read(card)):
        assert (sale.starting_price_eur, sale.sale_date, sale.title) == (70000, expected, "Appartement Les Tilleuls")
    assert catalogue.read(page(ALPHA, starting_price_eur="70000", sale_date=hearing(58))).starting_price_eur == 70000


@pytest.mark.parametrize("beta", [{}, {"lawyer_contact": "01 00 00 00 02"}])
def test_an_internal_address_never_takes_the_name_of_the_lawyer_of_another_source(beta):
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, lawyer_name="Maître Alpha", lawyer_contact="01 00 00 00 01"))
    raw = page(BETA, **beta, internal_contacts=[{"email": "beta@exemple.test", "name": ""}])
    for _ in range(2):
        result = merge_revision(catalogue.stored(), catalogue.reading(raw))
        assert "Maître Alpha" not in [item["name"] for item in result.internal_contacts]
        catalogue.store(result)


def test_a_repeated_internal_address_keeps_the_name_of_its_own_lawyer():
    catalogue = Catalogue()
    catalogue.read(page(ALPHA, lawyer_name="Maître Alpha", lawyer_contact="01 00 00 00 01"))
    raw = page(BETA, lawyer_name="Maître Beta", internal_contacts=[{"email": "beta@exemple.test", "name": ""}])
    for _ in range(2):
        result = merge_revision(catalogue.stored(), catalogue.reading(raw))
        assert [item["name"] for item in result.internal_contacts] == ["Maître Beta"]
        catalogue.store(result)


def test_a_sale_in_several_lots_stays_masked_whatever_the_other_source_calls_it():
    lots = {"title": "Vente en 3 lots : un appartement, une cave et un parking",
            "description": "Lot 1 : un appartement. Lot 2 : une cave. Lot 3 : un parking."}
    catalogue = Catalogue()
    for title in ("Appartement avec balcon", "Appartement avec grand balcon"):
        for url, facts in ((ALPHA, lots), (BETA, {"title": title, "description": title}), (ALPHA, lots)):
            sale = catalogue.read(page(url, **facts))
            assert quarantine_reason(sale) == "multi_lot_first_lot_values"
    # La source principale ne vend plus qu'un bien : la vente revient.
    assert quarantine_reason(catalogue.read(page(ALPHA))) is None


LOTS = {"title": "Vente en 2 lots : un appartement et une cave", "description": "Vente en 2 lots."}
ONE_FLAT = {"title": "Appartement", "description": "Un appartement."}


def _written_again(catalogue: Catalogue):
    """La vente entière, réécrite telle que la base la rend : publication finale, pièces, modèle."""
    sale = catalogue.stored()
    return catalogue.store(merge_revision(catalogue.stored(), sale))


def test_the_lots_of_the_main_source_are_judged_again_when_it_is_read_again():
    catalogue = Catalogue()
    for url, facts in ((ALPHA, LOTS), (BETA, ONE_FLAT)):
        catalogue.read(page(url, **facts))
    assert quarantine_reason(_written_again(catalogue)) == "multi_lot_first_lot_values"

    assert quarantine_reason(catalogue.read(page(ALPHA, **ONE_FLAT))) is None
    assert quarantine_reason(_written_again(catalogue)) is None
    assert quarantine_reason(catalogue.read(page(ALPHA, **LOTS))) == "multi_lot_first_lot_values"


def test_both_sources_read_in_one_run_judge_the_main_one_again():
    catalogue = Catalogue()
    for url, facts in ((ALPHA, LOTS), (BETA, ONE_FLAT)):
        catalogue.read(page(url, **facts))

    [both] = merge_duplicate_sales([catalogue.reading(page(url, **ONE_FLAT)) for url in (ALPHA, BETA)])
    assert len(both.observations) == 2
    sale = catalogue.store(merge_revision(catalogue.stored(), both))

    assert sale.source_url == ALPHA and quarantine_reason(sale) is None


def test_the_uncertain_lot_of_a_main_licitor_page_stays_masked_when_the_sale_is_written_again():
    catalogue = Catalogue()
    catalogue.read(page(BETA, source_lots=[{"number": 1}, {"number": 2}], quality_flags=["multi_lot_sale"]))
    for sale in (catalogue.read(page(ALPHA, **ONE_FLAT)), _written_again(catalogue)):
        assert sale.source_url == BETA and quarantine_reason(sale) == "licitor_multi_lot_first_lot_values"


def test_a_lots_verdict_whose_page_cannot_be_read_again_is_kept():
    catalogue = Catalogue()
    for url, facts in ((ALPHA, LOTS), (BETA, ONE_FLAT)):
        catalogue.read(page(url, **facts))
    catalogue.lose_reading(ALPHA)

    assert quarantine_reason(catalogue.read(page(BETA, **ONE_FLAT))) == "multi_lot_first_lot_values"


def test_a_lots_verdict_does_not_outlive_its_main_source_nor_the_second_source():
    catalogue = Catalogue()
    for url, facts in ((ALPHA, LOTS), (BETA, ONE_FLAT)):
        catalogue.read(page(url, **facts))
    row = deepcopy(catalogue.row)

    catalogue.row.update(source_url=BETA, source_name="licitor")
    assert quarantine_reason(_written_again(catalogue)) is None

    catalogue.row = {**row, **ONE_FLAT, "source_urls": [ALPHA], "observations": row["observations"][:1]}
    assert MAIN_SOURCE_LOTS_KEY not in _written_again(catalogue).raw_payload


def test_every_merged_column_is_decided_source_by_source_or_recomputed():
    recomputed = {"investment_score", "investment_summary", "score_version", "score_confidence", "score_factors",
                  "quality_flags", "raw_payload"}
    assert set(SOURCED_COLUMNS) == set(_mergeable_fields()) - recomputed


def test_merging_a_known_sale_does_not_normalize_any_page_again(monkeypatch):
    catalogue = Catalogue()
    _round(catalogue)
    incoming = catalogue.reading(page(ALPHA, starting_price_eur="70000"))
    monkeypatch.setattr("src.source_readings.normalize_sale", lambda _raw: pytest.fail("page normalisée sous verrou"))
    assert not conflicting_identity(catalogue.stored(), incoming)
    assert merge_revision(catalogue.stored(), incoming).starting_price_eur == 70000


def test_a_new_reading_rule_on_an_unchanged_page_is_not_news_from_the_source():
    catalogue = Catalogue()
    _round(catalogue, rooms_count=3)
    raw = page(ALPHA, rooms_count=2)
    catalogue.read(raw)
    catalogue.read(page(BETA, rooms_count=4))
    [reading] = [item["reading"] for item in catalogue.row["observations"] if item["source_url"] == ALPHA]
    reading["facts"]["rooms_count"] = 7
    assert catalogue.read(raw).rooms_count == 4


def test_the_readings_kept_on_the_sale_hold_no_internal_address():
    catalogue = Catalogue()
    contacts = [{"email": "interne@exemple.test", "name": "Maître Exemple"}]
    sale = catalogue.read(page(ALPHA, internal_contacts=contacts, description="Écrire à visite@exemple.test"))
    assert "@exemple.test" not in str([item["reading"] for item in sale.observations])


# --- une lecture enregistrée inutilisable est refaite ---------------------------------------------------------------


def _facts_of_another_type(reading):
    return {**reading, "facts": {**reading["facts"], "rooms_count": "Maître Exemple"}}


@pytest.mark.parametrize("damage", [
    lambda _reading: "x",
    lambda _reading: [1],
    lambda _reading: None,
    lambda _reading: {},
    lambda reading: {name: value for name, value in reading.items() if name != "facts"},
    lambda reading: {**reading, "raw": None},
    lambda reading: {**reading, "relayed": 3},
    lambda reading: {**reading, "absent": ["x"]},
    _facts_of_another_type,
])
def test_an_unusable_stored_reading_is_read_again(damage, caplog):
    catalogue = _merged()
    expected = [item["reading"]["facts"] for item in catalogue.row["observations"]]
    for item in catalogue.row["observations"]:
        item["reading"] = damage(item["reading"])
    sale = catalogue.read(page(ALPHA, **ALPHA_PAGE, starting_price_eur="90000"))
    assert sale.starting_price_eur == 90000
    catalogue.read(page(BETA, **BETA_FACTS))
    readings = [item["reading"]["facts"] for item in catalogue.row["observations"]]
    assert [facts.keys() for facts in readings] == [facts.keys() for facts in expected]
    assert "Exemple" not in caplog.text


def test_a_reading_of_another_version_is_read_again():
    catalogue = _merged()
    catalogue.read(page(BETA, **BETA_FACTS))
    for item in catalogue.row["observations"]:
        item["reading"].update(version=READING_VERSION + 1, facts={"starting_price_eur": 1})
    catalogue.read(page(ALPHA, **ALPHA_PAGE, starting_price_eur="90000"))
    readings = {item["source_url"]: item["reading"] for item in catalogue.row["observations"]}
    assert {reading["version"] for reading in readings.values()} == {READING_VERSION}
    assert Decimal(readings[BETA]["facts"]["starting_price_eur"]) == 100000


# --- un fait momentanément absent -----------------------------------------------------------------------------------


def _price(catalogue, url, price):
    return catalogue.read(page(url, starting_price_eur=price)).starting_price_eur


def test_a_price_back_after_an_absence_does_not_cancel_the_drop_of_the_other_source():
    catalogue = Catalogue()
    _price(catalogue, ALPHA, "100000")
    _price(catalogue, BETA, "100000")
    assert _price(catalogue, BETA, "80000") == 80000
    for _ in range(2):
        assert _price(catalogue, ALPHA, None) == 80000
    assert _price(catalogue, ALPHA, "100000") == 80000
    # Un prix différent, lui, est une nouvelle.
    assert _price(catalogue, ALPHA, None) == 80000
    assert _price(catalogue, ALPHA, "70000") == 70000


def test_a_drop_during_the_absence_is_not_cancelled_either():
    catalogue = Catalogue()
    _price(catalogue, BETA, "90000")
    assert _price(catalogue, ALPHA, "100000") == 100000
    assert _price(catalogue, ALPHA, None) == 90000
    assert _price(catalogue, BETA, "80000") == 80000
    assert _price(catalogue, ALPHA, "100000") == 80000


def test_a_price_only_its_source_gave_leaves_then_comes_back():
    catalogue = Catalogue()
    _price(catalogue, BETA, "90000")
    assert _price(catalogue, ALPHA, "100000") == 100000
    assert _price(catalogue, ALPHA, None) == 90000
    assert _price(catalogue, ALPHA, "100000") == 100000


# --- texte des pages ------------------------------------------------------------------------------------------------


@pytest.mark.parametrize("beta_text", [None, "Annonce avoventes"])
def test_the_section_of_a_page_leaves_with_its_text(beta_text):
    catalogue = _merged()
    assert "Annonce licitor" in catalogue.stored().raw_text
    sale = catalogue.read(page(BETA, **BETA_FACTS, raw_text=beta_text))
    assert sale.raw_text == "Annonce avoventes"


def test_two_pages_of_one_source_keep_their_own_section():
    catalogue = _merged()
    second = BETA.replace("1002", "1003")
    pages = {BETA: "Texte de la première page", second: "Texte de la seconde page"}
    for _ in range(2):
        for url, text in pages.items():
            sale = catalogue.read(page(url, **BETA_FACTS, source_name="licitor", raw_text=text))
    assert [sale.raw_text.count(text) for text in pages.values()] == [1, 1]
    assert sale.raw_text.count("--- SOURCE LICITOR") == 2 and "http" not in sale.raw_text


# --- relectures faites avant la transaction -------------------------------------------------------------------------


def _old_rows(catalogue):
    for item in catalogue.row["observations"]:
        item.pop("reading", None)
    return [(catalogue.row,)]


class _Rows:
    def __init__(self, rows):
        self.rows = rows

    def execute(self, _query, _params=None):
        return self

    def fetchall(self):
        if isinstance(self.rows, Exception):
            raise self.rows
        return self.rows


@pytest.fixture
def normalized(monkeypatch):
    urls = []

    def counted(raw):
        urls.append(raw["source_url"])
        return normalize_sale(raw)

    monkeypatch.setattr("src.source_readings.normalize_sale", counted)
    return urls


def test_old_pages_are_read_again_before_the_lock_and_not_under_it(normalized):
    catalogue = _merged()
    rows = _old_rows(catalogue)
    incoming = catalogue.reading(page(ALPHA, **ALPHA_PAGE, starting_price_eur="90000"))
    with readings_ahead(lambda: nullcontext(_Rows(deepcopy(rows))), [incoming]):
        assert normalized
        normalized.clear()
        merged = merge_revision(catalogue.stored(), incoming)
        assert normalized == []
        # Le contenu a changé entre-temps : la relecture faite d'avance ne vaut plus pour cette page.
        catalogue.row["observations"][1]["raw_payload"]["rooms_count"] = 7
        merge_revision(catalogue.stored(), incoming)
        assert normalized == [BETA]
    assert merged.starting_price_eur == 90000


def test_a_failed_reading_ahead_never_stops_the_publication(normalized, caplog):
    catalogue = _merged()
    _old_rows(catalogue)
    incoming = catalogue.reading(page(ALPHA, **ALPHA_PAGE, starting_price_eur="90000"))
    with readings_ahead(lambda: nullcontext(_Rows(RuntimeError("Maître Exemple"))), [incoming]):
        assert merge_revision(catalogue.stored(), incoming).starting_price_eur == 90000
    assert "Exemple" not in caplog.text


# --- une montée de version des lectures -----------------------------------------------------------------------------


def _stored_by_the_former_rules(catalogue):
    """Les surfaces sont le seul fait dont la règle a changé en version 3."""
    for item in catalogue.row["observations"]:
        item["reading"]["version"] = 2


def test_a_new_version_remembers_a_price_a_source_stopped_giving():
    catalogue = Catalogue()
    for url, price in ((ALPHA, "100000"), (BETA, "100000"), (BETA, None), (ALPHA, "80000")):
        _price(catalogue, url, price)
    _stored_by_the_former_rules(catalogue)
    assert _price(catalogue, BETA, "100000") == 80000
    assert _price(catalogue, ALPHA, "80000") == 80000


def test_a_new_version_remembers_a_date_a_source_stopped_giving():
    catalogue = Catalogue()
    for raw in (page(ALPHA), page(BETA), page(BETA, sale_date=None), page(ALPHA, sale_date=hearing(60))):
        postponed = catalogue.read(raw).sale_date
    _stored_by_the_former_rules(catalogue)
    assert catalogue.read(page(BETA)).sale_date == postponed


def test_a_new_version_remembers_a_price_only_announced_on_a_card():
    catalogue = Catalogue()
    _price(catalogue, BETA, "100000")
    _price(catalogue, ALPHA, "100000")
    card = page(ALPHA, starting_price_eur="80000", _known_unchanged=True)
    assert catalogue.read(card).starting_price_eur == 80000
    _stored_by_the_former_rules(catalogue)
    assert _price(catalogue, BETA, "100000") == 80000


def test_a_new_version_forgets_the_surfaces_only():
    catalogue = Catalogue()
    both = {"starting_price_eur": "100000", "surface_m2": "60"}
    neither = dict.fromkeys(both)
    for raw in (page(ALPHA, **both), page(BETA, **both), page(BETA, **neither),
                page(ALPHA, starting_price_eur="80000", surface_m2="55")):
        catalogue.read(raw)
    _stored_by_the_former_rules(catalogue)
    sale = catalogue.read(page(BETA, **both))
    assert (sale.starting_price_eur, sale.surface_m2) == (80000, 60)
    assert {item["reading"]["version"] for item in catalogue.row["observations"]} == {READING_VERSION}


@pytest.mark.parametrize("former", [
    {"source_sale_schedule": {"starts_at": f"{day_in(30)}T08:00:00+00:00", "ends_at": f"{day_in(31)}T08:00:00+00:00"}},
    {"status": "postponed"},
], ids=["cloture", "statut"])
def test_a_new_version_does_not_bring_back_a_schedule_erased_by_a_card(former):
    catalogue = Catalogue()
    catalogue.read(page(ALPHA))
    catalogue.read(page(BETA, **former))
    catalogue.read(page(BETA, sale_date=hearing(60), _known_unchanged=True))
    _stored_by_the_former_rules(catalogue)
    catalogue.read(page(ALPHA, sale_date=hearing(45)))
    sale = catalogue.read(page(ALPHA, sale_date=None))
    assert sale.sale_date.date().isoformat() == day_in(60)
    assert sale.status == "upcoming"
    assert not sale.raw_payload.get("source_sale_schedule")
    assert sale.raw_payload.get("status") != "postponed"


@pytest.mark.parametrize("version", [[2], "2", {"version": 2}, None])
def test_an_unreadable_version_counts_as_unknown(version):
    catalogue = _merged()
    for item in catalogue.row["observations"]:
        item["reading"].update(version=version, facts={"starting_price_eur": 1})
    catalogue.read(page(ALPHA, **ALPHA_PAGE, starting_price_eur="90000"))
    readings = {item["source_url"]: item["reading"] for item in catalogue.row["observations"]}
    assert Decimal(readings[BETA]["facts"]["starting_price_eur"]) == 100000


EI = "https://www.encheres-immobilieres.fr/ventes/9001-maison"


def _titled(title="Maison 84 m²", **facts):
    return page(EI, source_name="encheres_immobilieres", title=title, **facts)


def _surfaces(sale):
    return float(sale.surface_m2), float(sale.app_surface_m2)


def test_a_rounded_title_keeps_the_exact_value_the_page_gave_before():
    c = Catalogue()
    c.read(_titled(description="Une maison. Superficie : 83,80 m²."))
    for read in (c.read, c.reread_detail):
        sale = read(_titled(description="Une maison."))
        assert _surfaces(sale) == (83.8, 83.8)


@pytest.mark.parametrize("first", ["title", "exact"])
def test_a_rounded_title_keeps_the_exact_value_of_another_source(first):
    c = Catalogue()
    pages = [_titled(), page(BETA, title="Maison", surface_m2="83,80")]
    for raw in (pages if first == "title" else pages[::-1]) * 2:
        sale = c.read(raw)
    assert _surfaces(sale) == (83.8, 83.8)
    assert not [item for item in sale.raw_payload.get("source_conflicts", []) if "surface" in item["field"]]


def test_a_rounded_title_keeps_the_exact_value_of_a_document():
    c = Catalogue()
    sale = c.read(_titled())
    c.settle_documents()
    c.row.update(surface_m2=83.8, app_surface_m2=83.8, app_surface_kind="habitable", surface_source="pdf")
    for price in ("100000", "90000"):
        sale = c.read(_titled(starting_price_eur=price))
        assert _surfaces(sale) == (83.8, 83.8)
        assert sale.app_surface_kind == "habitable"


def test_recomputing_a_sale_with_a_rounded_title_keeps_its_exact_surface():
    sale = normalize_sale(page(EI, source_name="encheres_immobilieres", title="Maison de 84 m²", surface_m2="84"))
    sale.surface_m2 = sale.app_surface_m2 = Decimal("83.80")
    derive_sale_facts(sale)
    assert _surfaces(sale) == (83.8, 83.8)


def test_recomputing_a_sale_never_takes_its_land_for_the_exact_surface_of_the_house():
    sale = normalize_sale(page(ALPHA, title="Maison", description="Maison de 84 m²."))
    sale.surface_m2, sale.app_surface_m2, sale.app_surface_kind = None, Decimal("84.20"), "land"
    sale.land_surface_m2 = Decimal("84.20")
    extract_and_apply_deterministic_surface_reasoning(sale, "Maison de 84 m².")
    assert sale.surface_m2 == 84


def test_a_title_surface_reaches_a_sale_stored_by_the_former_rules_without_a_new_document_reading():
    c = Catalogue()
    c.read(_titled())
    c.settle_documents()
    _stored_by_the_former_rules(c)
    c.row.update(surface_m2=83.8, app_surface_m2=83.8)
    sale = c.read(_titled())
    assert _surfaces(sale) == (83.8, 83.8)
    assert not sale.raw_payload.get("source_content_changed")


def test_two_sources_merged_in_one_run_keep_the_exact_surface():
    c = Catalogue()
    rounded, exact = c.reading(_titled()), c.reading(page(BETA, title="Maison", surface_m2="83,80"))
    for sales in ([rounded, exact], [exact, rounded]):
        merged, = merge_duplicate_sales([sale.model_copy(deep=True) for sale in sales])
        assert _surfaces(merged) == (83.8, 83.8)


_SURFACE_COLUMNS = (
    "surface_m2", "app_surface_m2", "app_surface_kind", "surface_scope", "surface_source", "surface_confidence",
    "surface_evidence",
)


def _surface_block(sale):
    """Valeur, genre et preuve : ils viennent toujours de la même lecture."""
    return {name: getattr(sale, name) for name in _SURFACE_COLUMNS}


EXACT = {"title": "Appartement", "surface_m2": "83,80"}


@pytest.mark.parametrize("url", [ALPHA, BETA])
@pytest.mark.parametrize(("before", "after", "kind"), [
    (EXACT, {"title": "Appartement", "carrez_surface_m2": "84"}, "carrez"),
    (EXACT, {"title": "Appartement", "habitable_surface_m2": "84"}, "habitable"),
    ({"title": "Maison", "habitable_surface_m2": "83,80"}, {"title": "Maison", "habitable_surface_m2": "84"}, "habitable"),
    ({"title": "Terrain", "land_surface_m2": "84,20"}, {"title": "Maison", "habitable_surface_m2": "84"}, "habitable"),
    # Un local reste « built » même mesuré Carrez : le genre seul ne dit pas que 84 est qualifiée.
    ({"title": "Local commercial", "surface_m2": "83,80"},
     {"title": "Local commercial", "surface_m2": "84", "carrez_surface_m2": "84"}, "built"),
])
def test_a_named_round_measure_is_not_the_rounding_of_an_exact_one(url, before, after, kind):
    c = Catalogue()
    c.read(page(ALPHA, **before))
    heard = c.reading(page(url, **after))
    sale = c.read(page(url, **after))
    assert (sale.app_surface_m2, sale.app_surface_kind) == (84, kind)
    # Une surface générique que la seconde source ne donne pas reste celle de la première.
    generic = {"surface_m2": sale.surface_m2} if heard.surface_m2 is None and url != ALPHA else {}
    assert _surface_block(sale) == {**_surface_block(heard), **generic}


@pytest.mark.parametrize("source", ["pdf", "llm_explicit_verified", "notaires.surface"])
def test_a_round_measure_with_its_own_proof_replaces_the_exact_one(source):
    c = Catalogue()
    c.read(page(ALPHA, **EXACT))
    proven = c.reading(page(ALPHA, title="Appartement", surface_m2="84")).model_copy(
        update={"surface_source": source, "surface_confidence": Decimal("0.95"), "surface_evidence": "surface de 84 m²"}
    )
    assert _surface_block(merge_revision(c.stored(), proven)) == _surface_block(proven)


@pytest.mark.parametrize("exact", [
    {"title": "Appartement", "surface_m2": "83,80"},
    {"title": "Appartement", "carrez_surface_m2": "83,80", "raw_text": "Surface Carrez : 83,80 m²"},
])
def test_an_exact_surface_brings_its_kind_and_its_proof(exact):
    c = Catalogue()
    rounded, precise = c.reading(_titled(title="Appartement 84 m²")), c.reading(page(BETA, **exact))
    for sales in ([rounded, precise], [precise, rounded]):
        merged, = merge_duplicate_sales([sale.model_copy(deep=True) for sale in sales])
        assert _surface_block(merged) == _surface_block(precise)
    for first, second in ((_titled(title="Appartement 84 m²"), page(BETA, **exact)),
                          (page(BETA, **exact), _titled(title="Appartement 84 m²"))):
        c = Catalogue()
        c.read(first)
        assert _surface_block(c.read(second)) == _surface_block(precise)


def test_a_land_measure_and_a_dwelling_measure_are_never_mixed():
    c = Catalogue()
    land = c.reading(page(ALPHA, title="Terrain", land_surface_m2="84,20"))
    house = c.reading(page(BETA, title="Maison", habitable_surface_m2="84"))
    for sales in ([land, house], [house, land]):
        merged, = merge_duplicate_sales([sale.model_copy(deep=True) for sale in sales])
        assert (merged.app_surface_m2, merged.app_surface_kind) in {
            (sale.app_surface_m2, sale.app_surface_kind) for sale in (land, house)
        }


def test_a_kept_value_never_borrows_the_proof_of_another():
    c = Catalogue()
    c.read(page(BETA, title="Maison", surface_m2="83,80"))
    c.read(_titled())
    for _ in range(2):
        assert c.read(page(BETA, title="Maison", surface_m2="90")).surface_evidence is None
        sale = c.read(_titled())
        assert _surfaces(sale) == (90, 90)
        assert sale.surface_evidence is None


@pytest.mark.parametrize("source", ["built_surface_text", "notaires.description.surface_batie", "carrez_surface_m2"])
@pytest.mark.parametrize("rounded_first", [True, False])
def test_every_provenance_read_in_the_page_text_can_be_a_rounding(source, rounded_first):
    exact = page(ALPHA, title="Maison", surface_m2="83,80")
    rounded = page(BETA, title="Maison", surface_m2="84", surface_source=source, surface_evidence="Bâti : 84 m²")
    pages = [rounded, exact] if rounded_first else [exact, rounded]
    c = Catalogue()
    expected = _surface_block(c.reading(exact))
    merged, = merge_duplicate_sales([c.reading(raw) for raw in pages])
    assert _surface_block(merged) == expected
    c.read(pages[0])
    for raw in (pages[1], *pages, *pages):
        assert _surface_block(c.read(raw)) == expected


def test_the_text_reading_of_a_recomputed_sale_is_one_of_these_provenances():
    sale = normalize_sale(page(BETA, title="Maison", description="Surface au sol 84 m²."))
    derive_sale_facts(sale)
    assert (sale.app_surface_m2, sale.surface_source) == (84, "built_surface_text")


FULLER = {"rooms_count": 4, "bedrooms_count": 3, "lawyer_name": "Maître Exemple", "occupancy_status": "libre"}


@pytest.mark.parametrize("bare_is_fuller", [True, False])
@pytest.mark.parametrize("bare_is_last", [True, False])
def test_a_merge_never_leaves_a_value_with_the_proof_of_a_different_one(bare_is_fuller, bare_is_last):
    c = Catalogue()
    # La fusion garde la vente la plus complète, et la valeur lue en dernier.
    bare = page(ALPHA, title="Maison", surface_m2="83,80", **(FULLER if bare_is_fuller else {}))
    proven = page(BETA, title="Maison", surface_m2="84", surface_source="notaires.surface", surface_confidence="0.8",
                  surface_evidence="surface: 84 m²", **({} if bare_is_fuller else FULLER))
    sales = [c.reading(raw) for raw in ([proven, bare] if bare_is_last else [bare, proven])]
    expected = _surface_block(sales[-1])
    merged, = merge_duplicate_sales(sales)
    assert _surface_block(merged) == expected

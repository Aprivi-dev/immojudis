"""Recherche du DPE dans la base de l'ADEME : ce qui est retenu, ce qui est gardé, quand le passage s'arrête."""

from __future__ import annotations

import re
from contextlib import nullcontext
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace

import httpx
import pytest

from src import dpe
from src.config import load_settings
from src.dpe_match import MATCH_RULE_VERSION, REQUIRED_FIELDS, match_input_key, match_target, retained_diagnostic
from src.models import AuctionSale

TODAY = date(2026, 12, 31)
NOW = datetime(2026, 12, 31, 9, tzinfo=UTC)
API = "https://ademe.test/datasets/dpe03existant/lines"


def _sale(address: str = "10 rue Exemple, 33000 Bordeaux", *, commune: dict | None = None, **fields) -> AuctionSale:
    payload = {
        "geo_precision": "address",
        "commune": {"insee": "33063", "arrondissement_insee": None} if commune is None else commune,
        **fields.pop("raw_payload", {}),
    }
    return AuctionSale(
        **{
            "id": "sale-1", "source_name": "avoventes", "source_url": "https://example.test/vente", "address": address,
            "city": "Bordeaux", "postal_code": "33000", "department": "33", "latitude": 44.8378, "longitude": -0.5792,
            "property_type": "house", "raw_payload": payload, **fields,
        }
    )


def _flat(surface: float | None = 45, **fields) -> AuctionSale:
    return _sale(property_type="apartment", habitable_surface_m2=surface, **fields)


def _row(number: str = "2133E0000001A", address: str = "10 Rue Exemple 33000 Bordeaux", **fields) -> dict:
    return {
        "numero_dpe": number, "etiquette_dpe": "E", "etiquette_ges": "C", "date_etablissement_dpe": "2025-05-10",
        "date_fin_validite_dpe": "2035-05-09", "adresse_ban": address, "code_postal_ban": "33000",
        "nom_commune_ban": "Bordeaux", "code_insee_ban": "33063", "type_batiment": "maison",
        "surface_habitable_logement": 82.4, "score_ban": 0.9, **fields,
    }


def _flat_row(number: str = "2133E0000001A", surface: float | None = 45, **fields) -> dict:
    return _row(number, type_batiment="appartement", surface_habitable_logement=surface, **fields)


def _decide(sale: AuctionSale, *rows: dict):
    target = match_target(sale)
    if target is None:
        return "not_searchable", None
    return retained_diagnostic(sale, target, rows, today=TODAY)


def _outcome(sale: AuctionSale, *rows: dict) -> str:
    return _decide(sale, *rows)[0]


# --- règle : l'adresse ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "sale_address,ademe_address",
    [
        ("10 rue Exemple, 33000 Bordeaux", "10 Rue Exemple 33000 Bordeaux"),
        ("10 rue Exemple Bordeaux", "10 Rue Exemple 33000 Bordeaux"),
        ("N° 10, av. du Gal Leclerc", "10 Avenue du Général Leclerc 33000 Bordeaux"),
        ("10 bis rue Exemple", "10bis Rue Exemple 33000 Bordeaux"),
        ("10 A rue Exemple", "10a Rue Exemple 33000 Bordeaux"),
        ("Résidence Les Pins, 10 rue Exemple, bâtiment B", "10 Rue Exemple 33000 Bordeaux"),
        ("10 rue de Bordeaux", "10 Rue de Bordeaux 33000 Bordeaux"),
        ("10 rue St Exemple", "10 Rue Saint-Exemple 33000 Bordeaux"),
        ("Bât 3 - 10 rue Exemple", "10 Rue Exemple 33000 Bordeaux"),
        ("10 Grande Rue", "10 Grande Rue 33000 Bordeaux"),
    ],
)
def test_the_same_address_matches(sale_address, ademe_address):
    assert _outcome(_sale(sale_address), _row(address=ademe_address)) == "matched"


@pytest.mark.parametrize(
    "sale_address,ademe_address",
    [
        ("10 rue Exemple", "10 Rue Autre 33000 Bordeaux"),
        ("10 rue Exemple", "12 Rue Exemple 33000 Bordeaux"),
        ("10 rue Exemple", "10bis Rue Exemple 33000 Bordeaux"),
        ("10 bis rue Exemple", "10 Rue Exemple 33000 Bordeaux"),
        ("10 bis rue Exemple", "10ter Rue Exemple 33000 Bordeaux"),
        ("10 rue du Château", "10 Rue du Château d'Eau 33000 Bordeaux"),
        ("10 rue Exemple", "10 Chemin Exemple 33000 Bordeaux"),
        ("10 rue Exemple", "Rue Autre 33000 Bordeaux"),
    ],
)
def test_another_address_never_matches(sale_address, ademe_address):
    assert _outcome(_sale(sale_address), _row(address=ademe_address)) == "none_at_address"


@pytest.mark.parametrize("address", ["rue Exemple", "Lieu-dit Le Moulin", "12 lieu-dit Le Moulin", "Bordeaux", None,
                                     "10 rue Exemple, 5 rue Autre", "5, 12 rue Exemple", "12/2 rue Exemple", "14-12 rue Exemple"])
def test_an_address_that_names_no_single_building_is_never_searched(address):
    assert match_target(_sale(address)) is None


@pytest.mark.parametrize("address", ["12-14 rue Exemple", "12 et 14 rue Exemple", "12 - 14 rue Exemple"])
def test_a_sale_with_several_numbers_accepts_one_of_them_and_says_which(address):
    outcome, diagnostic = _decide(_sale(address), _row(address="14 Rue Exemple 33000 Bordeaux"))
    assert (outcome, diagnostic.address_number) == ("matched", "14")
    # Le 13 n'est pas écrit dans l'annonce ; deux maisons, au 12 et au 14, restent ambiguës.
    assert _outcome(_sale(address), _row(address="13 Rue Exemple 33000 Bordeaux")) == "none_at_address"
    both = [_row("A", "12 Rue Exemple 33000 Bordeaux"), _row("B", "14 Rue Exemple 33000 Bordeaux")]
    assert _outcome(_sale(address), *both) == "ambiguous"


@pytest.mark.parametrize("fields", [
    {"adresse_ban": None}, {"adresse_ban": "Rue Exemple 33000 Bordeaux"}, {"numero_dpe": None},
    # L'adresse écrite par le diagnostiqueur dit autre chose que celle rangée par la BAN.
    {"adresse_brut": "10 bis rue Exemple"}, {"adresse_ban": "12 Rue Exemple 33000 Bordeaux", "adresse_brut": "10 rue Exemple"},
])
def test_a_diagnostic_that_could_be_at_the_address_is_a_doubt(fields):
    assert _outcome(_sale(), _row(**fields)) == "ambiguous"
    assert _outcome(_sale(), _row("SURE"), _row(**{"numero_dpe": "DOUBT", **fields})) == "ambiguous"


def test_a_diagnostic_written_elsewhere_is_no_doubt():
    elsewhere = _row("ELSEWHERE", None, adresse_brut="25 rue Autre")
    assert _outcome(_sale(), _row("SURE", adresse_brut="10, rue Exemple"), elsewhere) == "matched"


def test_a_single_number_is_not_repeated():
    assert _decide(_sale(), _row())[1].address_number is None


# --- règle : la commune --------------------------------------------------------------------------


@pytest.mark.parametrize(
    "sale_fields,ademe_insee,ademe_postal,expected",
    [
        ({"city": "Paris 8ème", "postal_code": "75008"}, "75108", "75008", "matched"),
        ({"city": "Paris", "postal_code": "75008"}, "75056", "75008", "matched"),
        ({"city": "Paris", "postal_code": "75016"}, "75116", "75116", "matched"),
        ({"city": "Paris", "postal_code": "75008"}, "75109", "75009", "none_at_address"),
        # Arrondissement inconnu : la même rue peut exister dans un autre.
        ({"city": "Paris", "postal_code": None}, "75108", "75008", "none_at_address"),
    ],
)
def test_arrondissements_are_compared(sale_fields, ademe_insee, ademe_postal, expected):
    sale = _sale("10 rue Exemple", commune={"insee": "75056"}, **sale_fields)
    row = _row(address=f"10 Rue Exemple {ademe_postal} Paris", code_insee_ban=ademe_insee,
               code_postal_ban=ademe_postal, nom_commune_ban="Paris")
    assert _outcome(sale, row) == expected


@pytest.mark.parametrize("name,postal,expected",
                         [("Bordeaux", "33000", "matched"), ("Bordeaux", "33100", "none_at_address"),
                          ("Commune Nouvelle", "33000", "none_at_address")])
def test_a_merged_commune_needs_the_same_name_and_postal_code(name, postal, expected):
    row = _row(code_insee_ban="33999", nom_commune_ban=name, code_postal_ban=postal)
    assert _outcome(_sale(), row) == expected


# --- règle : le logement -------------------------------------------------------------------------


def test_two_known_postal_codes_must_be_the_same():
    """Commune nouvelle : même code INSEE, deux rues du même nom."""
    assert _outcome(_sale(), _row(code_postal_ban="33800")) == "none_at_address"
    assert _outcome(_sale(postal_code=None), _row(code_postal_ban="33800")) == "matched"
    assert _outcome(_sale(), _row(code_postal_ban=None)) == "matched"


def test_a_house_needs_a_single_valid_diagnostic():
    outcome, diagnostic = _decide(_sale(), _row())
    assert (outcome, diagnostic.dpe_class, diagnostic.confidence) == ("matched", "E", 0.9)
    assert _outcome(_sale(), _row("A"), _row("B")) == "ambiguous"
    assert _outcome(_sale(), _flat_row()) == "type_mismatch"
    # Une maison divisée en logements n'est plus « la maison ».
    assert _outcome(_sale(), _row("A"), _flat_row("B")) == "ambiguous"


def test_the_known_surfaces_of_a_house_must_agree():
    assert _outcome(_sale(habitable_surface_m2=100), _row(surface_habitable_logement=110)) == "matched"
    assert _outcome(_sale(habitable_surface_m2=100), _row(surface_habitable_logement=110.5)) == "surface_mismatch"
    assert _outcome(_sale(habitable_surface_m2=100), _row(surface_habitable_logement=None)) == "matched"
    assert _outcome(_sale(), _row(surface_habitable_logement=20)) == "matched"


def test_an_apartment_needs_its_surface_and_a_single_candidate():
    outcome, diagnostic = _decide(_flat(45), _flat_row("A", 46), _flat_row("B", 92))
    assert (outcome, diagnostic.diagnostic_number, diagnostic.confidence) == ("matched", "A", 0.8)
    assert _outcome(_flat(100), _flat_row(surface=105)) == "matched"
    assert _outcome(_flat(100), _flat_row(surface=105.1)) == "surface_mismatch"
    assert _outcome(_flat(20), _flat_row(surface=85)) == "surface_mismatch"  # studio contre T4
    assert _outcome(_flat(45), _row(surface_habitable_logement=45)) == "type_mismatch"
    assert match_target(_flat(None)) is None


@pytest.mark.parametrize("text,ademe", [
    ("bâtiment B", {"complement_adresse_batiment": "A"}), ("bâtiment B", {"complement_adresse_batiment": "Bâtiment A"}),
    ("situé au 3ème étage", {"numero_etage_appartement": 1}), ("porte 12", {"complement_adresse_logement": "Porte 14"}),
])
def test_another_floor_or_building_is_another_home(text, ademe):
    assert _outcome(_flat(description=f"Un appartement {text}."), _flat_row(**ademe)) == "unit_mismatch"
    # Inconnu d'un côté : rien ne contredit.
    assert _outcome(_flat(), _flat_row(**ademe)) == "matched"
    assert _outcome(_flat(description=f"Un appartement {text}."), _flat_row()) == "matched"


def test_a_residence_with_several_buildings_needs_the_building_of_the_sale():
    rows = [_flat_row("A", 45, complement_adresse_batiment="A"), _flat_row("B", 45, complement_adresse_batiment="B")]
    assert _outcome(_flat(45), *rows) == "ambiguous"
    named = _flat(45, address="Résidence Les Pins, bâtiment B, 10 rue Exemple")
    assert _decide(named, *rows)[1].diagnostic_number == "B"


def test_a_home_without_surface_is_a_doubt():
    rows = [_flat_row("A", 45), _flat_row("B", None)]
    assert [_outcome(_flat(45), *rows), _outcome(_flat(45), rows[1])] == ["ambiguous", "ambiguous"]


def test_two_diagnostics_of_the_same_home_are_told_apart_only_by_a_replacement():
    old, new = _row("OLD", etiquette_dpe="G"), _row("NEW", etiquette_dpe="D", numero_dpe_remplace="OLD")
    assert _outcome(_sale(), old, _row("NEW")) == "ambiguous"
    assert _decide(_sale(), old, new)[1].diagnostic_number == "NEW"
    assert _outcome(_sale(), _row("SAME"), _row("SAME")) == "matched"


def test_an_expired_or_undated_diagnostic_is_left_out():
    assert _outcome(_sale(), _row(date_fin_validite_dpe="2026-12-30")) == "expired"
    assert _outcome(_sale(), _row(date_fin_validite_dpe=None)) == "expired"
    assert _outcome(_sale(), _row(date_fin_validite_dpe="2026-12-31")) == "matched"
    assert _decide(_sale(), _row("OLD", date_fin_validite_dpe="2026-01-01"), _row("NEW"))[1].diagnostic_number == "NEW"


@pytest.mark.parametrize("fields", [{"etiquette_dpe": None}, {"etiquette_dpe": "N"}, {"score_ban": 0.4},
                                    {"date_etablissement_dpe": None}])
def test_an_unusable_diagnostic_is_not_retained(fields):
    assert _outcome(_sale(), _row(**fields)) == "unusable"


@pytest.mark.parametrize("fields", [
    {"property_type": "building"}, {"property_type": "land"}, {"property_type": None}, {"latitude": None},
    {"quality_flags": ["multi_lot_sale"]}, {"raw_payload": {"geo_precision": "street"}},
    {"raw_payload": {"invalid_address_evidence": {"reason": "price"}}},
])
def test_other_sales_are_never_searched(fields):
    assert match_target(_sale(**fields)) is None


def test_the_land_surface_is_never_the_surface_of_the_home():
    assert match_target(_flat(None, app_surface_m2=300, app_surface_kind="land")) is None
    assert match_target(_flat(None, app_surface_m2=45, app_surface_kind="built")).surface_m2 == 45


# --- lecture de l'ADEME --------------------------------------------------------------------------


class Ademe:
    """Réponses de l'API : l'état du jeu, puis une réponse par vente."""

    def __init__(self, *answers, **dataset) -> None:
        self.answers = list(answers)
        self.metadata = {
            "slug": "dpe03existant", "title": "DPE Logements existants (depuis juillet 2021)", "count": 9,
            "dataUpdatedAt": "2026-12-14T05:00:00Z", "schema": [{"key": key} for key in REQUIRED_FIELDS], **dataset,
        }
        self.calls: list[tuple[str, dict]] = []

    def __call__(self, url, *, params, headers, timeout):
        self.calls.append((url, params))
        answer = self.answers.pop(0) if url.endswith("/lines") else self.metadata
        if isinstance(answer, Exception):
            raise answer
        if isinstance(answer, httpx.Response):
            return answer
        if isinstance(answer, list):
            answer = {"total": len(answer), "results": answer}
        return httpx.Response(200, json=answer)


class Database:
    """Les lignes lues par le passage, et les écritures qu'il fait."""

    def __init__(self, *sales: AuctionSale, stored: dict | None = None, paused_until=None) -> None:
        self.rows = []
        for sale in sales:
            state = (stored or {}).get(sale.id, (None, None, None))
            self.rows.append((*(getattr(sale, column) for column in dpe.SALE_COLUMNS), *state))
        self.paused_until = paused_until
        self.pauses: list = []
        self.written: list[dict] = []
        self.failures: list[tuple] = []

    def execute(self, sql, params=None):
        if sql == dpe.CANDIDATES_SQL:
            return SimpleNamespace(fetchall=lambda: self.rows)
        if sql == dpe.PAUSED_UNTIL_SQL:
            return SimpleNamespace(fetchone=lambda: (self.paused_until,))
        if sql == dpe.WRITE_PAUSE_SQL:
            self.pauses.append(*params)
        elif sql == dpe.WRITE_FAILURE_SQL:
            self.failures.append(params)
        else:
            assert sql == dpe.WRITE_RESULT_SQL
            self.written.append(dict(zip(("sale_id", *dpe._RESULT_COLUMNS), params, strict=True)))
        return SimpleNamespace()


def _run(database: Database, ademe, **options):
    client = dpe.AdemeClient(API, timeout_seconds=9, get=ademe)
    return dpe.run_pass(lambda: nullcontext(database), client, sleep=lambda _: None, now=NOW, **options)


def test_only_the_retained_diagnostic_is_kept():
    database = Database(_sale())
    ademe = Ademe([_row(), _row("NEIGHBOUR", "12 Rue Exemple 33000 Bordeaux", _geopoint="44.8,-0.5")])
    assert _run(database, ademe) == {"read": 1, "due": 1, "calls": 2, "matched": 1, "unmatched": 0}
    assert database.written == [{
        "sale_id": "sale-1", "rule_version": MATCH_RULE_VERSION, "input_key": match_input_key(_sale()),
        "outcome": "matched", "next_check_at": NOW + timedelta(days=90), "diagnostic_number": "2133E0000001A",
        "established_at": date(2025, 5, 10), "valid_until": date(2035, 5, 9), "dpe_class": "E", "ges_class": "C",
        "surface_m2": 82.4, "property_type": "maison", "floor": None, "address_number": None, "confidence": 0.9,
        "dataset_updated_on": date(2026, 12, 14),
    }]
    metadata, lines = ademe.calls
    assert metadata[0] == "https://ademe.test/datasets/dpe03existant"
    assert lines[1]["geo_distance"] == "-0.5792:44.8378:60"


def test_an_empty_answer_is_a_result_and_is_not_asked_again_too_soon():
    database = Database(_sale())
    assert _run(database, Ademe([]))["unmatched"] == 1
    written = database.written[0]
    assert (written["outcome"], written["diagnostic_number"]) == ("none_at_address", None)
    assert written["next_check_at"] == NOW + timedelta(days=14)
    stored = {"sale-1": (written["input_key"], written["next_check_at"], None)}
    ademe = Ademe()
    assert _run(Database(_sale(), stored=stored), ademe)["due"] == 0
    assert ademe.calls == []


def test_a_truncated_answer_proves_nothing():
    database = Database(_sale())
    _run(database, Ademe({"total": 501, "results": [_row()]}))
    assert (database.written[0]["outcome"], database.written[0]["diagnostic_number"]) == ("too_many_results", None)


@pytest.mark.parametrize("answer,code,delay", [
    (httpx.Response(503), "unavailable", timedelta(hours=6)),
    (httpx.ConnectTimeout("late"), "unavailable", timedelta(hours=6)),
    (httpx.Response(200, text="<html>"), "unreadable", timedelta(hours=6)),
    ({"results": []}, "unreadable", timedelta(hours=6)),
])
def test_a_failure_stops_the_pass_and_is_never_no_diagnostic(answer, code, delay):
    first, second = _sale(), _sale(id="sale-2")
    ademe = Ademe(answer, [_row()])
    database = Database(first, second)
    result = _run(database, ademe)
    assert (result["stopped"], result["calls"], result["unmatched"]) == (code, 2, 0)
    assert [(row["sale_id"], row["outcome"], row["next_check_at"]) for row in database.written] == [
        ("sale-1", code, NOW + delay)
    ]


@pytest.mark.parametrize("headers,delay", [
    ({}, timedelta(hours=1)), ({"Retry-After": "7200"}, timedelta(hours=2)), ({"Retry-After": "99999999"}, timedelta(days=1)),
])
def test_a_rate_limit_is_kept_apart_from_the_sales(headers, delay):
    database = Database(_sale(), _sale(id="sale-2"))
    assert _run(database, Ademe(httpx.Response(429, headers=headers)))["stopped"] == "rate_limited"
    assert (database.pauses, database.written, database.failures) == ([NOW + delay], [], [])


def test_an_implausible_total_stops_the_pass():
    """Le filtre de distance ignoré : l'API rend tout le jeu, et ne dit rien de l'adresse."""
    database = Database(_sale(), _sale(id="sale-2"))
    result = _run(database, Ademe({"total": dpe.IMPLAUSIBLE_TOTAL + 1, "results": [_row()]}))
    assert (result["stopped"], result["calls"]) == ("distance_filter_ignored", 2)
    assert (database.written, database.failures) == ([], [])


def test_a_failure_keeps_the_diagnostic_of_an_unchanged_sale():
    stored = {"sale-1": (match_input_key(_sale()), NOW, "2133E0000001A")}
    database = Database(_sale(), stored=stored)
    _run(database, Ademe(httpx.Response(503)))
    assert database.written == []
    assert database.failures == [("unavailable", NOW + timedelta(hours=6), "sale-1")]


def test_a_rate_limit_silences_the_following_passes():
    ademe = Ademe([_row()])
    result = _run(Database(_sale(), paused_until=NOW + timedelta(minutes=1)), ademe)
    assert (result["stopped"], ademe.calls) == ("rate_limited", [])


@pytest.mark.parametrize("dataset,reason", [
    ({"slug": "dpe04"}, "dataset_moved"),
    ({"title": "DPE Logements neufs (depuis juillet 2021)"}, "dataset_moved"),
    ({"count": 0}, "dataset_empty"),
    ({"schema": [{"key": "numero_dpe"}]}, "dataset_changed"),
    ({"dataUpdatedAt": "2026-11-30T05:00:00Z"}, "dataset_stale"),
    ({"dataUpdatedAt": None}, "dataset_stale"),
])
def test_a_moved_changed_or_frozen_dataset_writes_nothing(dataset, reason):
    database, ademe = Database(_sale()), Ademe([], **dataset)
    assert _run(database, ademe)["stopped"] == reason
    assert (database.written, len(ademe.calls)) == ([], 1)


@pytest.mark.parametrize("status", [301, 404, 410])
def test_a_redirected_or_missing_dataset_stops_the_pass(status):
    database = Database(_sale())
    client = dpe.AdemeClient(API, timeout_seconds=9, get=lambda *_, **__: httpx.Response(status))
    assert dpe.run_pass(lambda: nullcontext(database), client, sleep=lambda _: None, now=NOW)["stopped"] == "dataset_moved"
    assert database.written == []


def test_optional_fields_are_asked_only_when_the_dataset_has_them():
    ademe = Ademe([], schema=[{"key": key} for key in (*REQUIRED_FIELDS, "numero_dpe_remplace")])
    _run(Database(_sale()), ademe)
    assert ademe.calls[1][1]["select"] == ",".join((*REQUIRED_FIELDS, "numero_dpe_remplace"))


# --- passage -------------------------------------------------------------------------------------


def test_a_changed_sale_loses_its_diagnostic_before_the_new_search():
    stored = {"sale-1": ("old key", NOW + timedelta(days=80), "2133E0000001A")}
    street_only = Database(_sale("rue Exemple"), stored=stored)
    assert _run(street_only, Ademe())["calls"] == 0
    assert (street_only.written[0]["outcome"], street_only.written[0]["diagnostic_number"]) == ("sale_changed", None)

    moved = Database(_sale("12 rue Exemple"), stored=stored)
    _run(moved, Ademe([_row()]))
    assert [row["outcome"] for row in moved.written] == ["sale_changed", "none_at_address"]


@pytest.mark.parametrize("fields", [{"address": "12 rue Exemple"}, {"habitable_surface_m2": 90}, {"property_type": "apartment"}])
def test_what_the_rule_reads_is_in_the_key(fields):
    assert match_input_key(_sale(**fields)) != match_input_key(_sale())


def test_the_unit_named_by_the_listing_is_in_the_key():
    assert match_input_key(_flat(description="Au 3ème étage.")) != match_input_key(_flat())
    assert match_input_key(_flat(description="Beau logement.")) == match_input_key(_flat())


def test_a_pass_is_bounded_and_keeps_the_order_of_the_hearings():
    sales = [_sale(id=f"sale-{index}") for index in range(12)]
    database, ademe, pauses = Database(*sales), Ademe(*[[]] * 12), []
    client = dpe.AdemeClient(API, timeout_seconds=9, get=ademe)
    result = dpe.run_pass(lambda: nullcontext(database), client, sleep=pauses.append, now=NOW)
    assert (result["due"], result["calls"]) == (12, 11)
    assert [row["sale_id"] for row in database.written] == [sale.id for sale in sales[:10]]
    assert pauses == [2.0] * 10

    ticks = iter([0.0, 1.0, 61.0])
    slow = _run(Database(*sales), Ademe(*[[]] * 12), clock=lambda: next(ticks))
    assert (slow["stopped"], slow["calls"]) == ("budget", 2)


def test_the_candidates_are_upcoming_precise_and_not_excluded():
    sql = dpe.CANDIDATES_SQL
    assert "document_reading_exclusions" in sql and "not exists (" in sql
    assert "order by sale.sale_date nulls last" in sql
    assert "sale.sale_date >= now()" in sql and "in ('address', 'parcel')" in sql


def test_the_search_is_off_by_default(monkeypatch):
    monkeypatch.delenv("DPE_ENRICH_ENABLED", raising=False)
    settings = load_settings()
    assert settings["dpe_enrich_enabled"] is False
    assert dpe.search_dpe(settings) == {"skipped": "DPE_ENRICH_ENABLED is off"}


def test_the_view_reads_the_rule_version_of_the_pipeline():
    migration = Path(__file__).parents[3] / "supabase/migrations/20270105002100_sale_dpe_match.sql"
    assert f"dpe.rule_version = '{MATCH_RULE_VERSION}'" in migration.read_text(encoding="utf-8")


def test_a_house_is_confident_enough_for_the_pepite_rule():
    policy = (Path(__file__).parents[3] / "src/lib/pepite-policy.ts").read_text(encoding="utf-8")
    minimum = float(re.search(r"export const PEPITE_DPE_MIN_CONFIDENCE = ([\d.]+);", policy).group(1))
    assert _decide(_sale(), _row())[1].confidence >= minimum

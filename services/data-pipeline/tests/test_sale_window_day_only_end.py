"""Fin de fenêtre publiée sans heure : la vente reste ouverte jusqu'à la fin de ce jour à Paris."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta

import pytest

from src.admission import catalogue_expiry_deadline, retention_deadline
from src.french_dates import PARIS
from src.lifecycle import mark_past_sales
from src.normalize import normalize_sale, parse_french_datetime
from src.sale_procedure import classify_sale_procedure
from src.sources.cessions_etat import BASE_URL, parse_cessions_etat_detail_html
from src.sources.notaires import parse_notaires_detail_json
from src.sources.notaires_text_terms import text_sale_date

SOURCE_URL = "https://www.immobilier.notaires.fr/fr/annonce-immo/fin-sans-heure"

# (jour annoncé, minuit de Paris qui le suit, en UTC)
DAY_ENDS = [
    pytest.param("2026-12-24", "2026-12-24T23:00:00+00:00", id="hiver"),
    pytest.param("2026-07-24", "2026-07-24T22:00:00+00:00", id="été"),
    pytest.param("2026-10-25", "2026-10-25T23:00:00+00:00", id="passage-à-l'heure-d'hiver"),
    pytest.param("2026-10-24", "2026-10-24T22:00:00+00:00", id="veille-de-l'heure-d'hiver"),
    pytest.param("2027-03-28", "2027-03-28T22:00:00+00:00", id="passage-à-l'heure-d'été"),
    pytest.param("2027-03-27", "2027-03-27T23:00:00+00:00", id="veille-de-l'heure-d'été"),
]


def _slash(day: str) -> str:
    return datetime.fromisoformat(day).strftime("%d/%m/%Y")


def _notaires(description: str = "Maison", **transaction: str) -> dict:
    return parse_notaires_detail_json(json.dumps({
        "typeTransaction": "VNI",
        "vni": {"descriptions": [{"langue": "fr", "descCourte": "Maison", "descLongue": description}],
                "codePostal": "50840", "ville": "Fermanville", **transaction},
        "bien": {"typeBien": "MAI"},
    }))


def _cessions(opening: str, closing: str) -> dict:
    return parse_cessions_etat_detail_html(
        f'<main><div id="panel-bien"><p>Maison à vendre.</p><p>Début de vente : {opening}</p>'
        f"<p>Date de fin de vente : {closing}</p></div></main>",
        BASE_URL + "/biens/maison-test",
    )


def _sale(detail: dict):
    return classify_sale_procedure(normalize_sale({**detail, "source_name": "notaires", "source_url": SOURCE_URL}))


@pytest.mark.parametrize(("day", "closes_at"), DAY_ENDS)
def test_day_only_end_closes_at_the_following_paris_midnight(day: str, closes_at: str) -> None:
    opening = (datetime.fromisoformat(day) - timedelta(days=4)).date().isoformat()
    text = _notaires(f"Réception des offres du {_slash(opening)} au {_slash(day)}")
    api = _notaires(dateDebutEncheres=opening, dateFinEncheres=day)
    state = _cessions(_slash(opening), _slash(day))

    for detail in (text, api, state):
        schedule = detail["source_sale_schedule"]
        # L'ouverture sans heure et la date de vente gardent le jour annoncé.
        assert (schedule["opens_at"], schedule["closes_at"]) == (f"{opening}T00:00:00+00:00", closes_at)
        assert parse_french_datetime(detail["sale_date"]) == datetime.fromisoformat(day).replace(tzinfo=UTC)
    midnight = datetime.fromisoformat(closes_at).astimezone(PARIS)
    assert (midnight.hour, midnight.minute) == (0, 0)
    assert (midnight.date() - timedelta(days=1)).isoformat() == day


def test_day_only_end_written_in_words() -> None:
    detail = _notaires("La réception des offres débutera le dimanche 20 décembre 2026 et se terminera le "
                       "jeudi 24 décembre 2026.")

    assert detail["source_sale_schedule"]["closes_at"] == "2026-12-24T23:00:00+00:00"
    assert detail["sale_date"] == "2026-12-24T00:00:00+00:00"


@pytest.mark.parametrize("detail", [
    pytest.param(lambda: _notaires("Réception des offres du 20/12/2026 au 24/12/2026"), id="description"),
    pytest.param(lambda: _notaires(dateDebutEncheres="2026-12-20", dateFinEncheres="2026-12-24"), id="api"),
])
def test_sale_stays_in_the_catalogue_through_its_last_day(detail) -> None:
    sale = _sale(detail())

    assert sale.sale_date == datetime(2026, 12, 24, tzinfo=UTC)
    assert sale.sale_procedure["sale_window"]["closes_at"] == "2026-12-24T23:00:00+00:00"
    assert catalogue_expiry_deadline(sale) == datetime(2026, 12, 24, 23, tzinfo=UTC)
    assert retention_deadline(sale) == datetime(2026, 12, 25, 23, tzinfo=UTC)
    mark_past_sales([sale], now=datetime(2026, 12, 24, 22, 59, tzinfo=UTC))
    assert sale.status == "upcoming"
    mark_past_sales([sale], now=datetime(2026, 12, 24, 23, 1, tzinfo=UTC))
    assert sale.status == "past"


def test_single_day_without_time_stays_a_single_day() -> None:
    for detail in (
        _notaires("Réception des offres du 24/12/2026 au 24/12/2026"),
        _notaires(dateDebutEncheres="2026-12-24", dateFinEncheres="2026-12-24"),
        _cessions("24/12/2026", "24/12/2026"),
    ):
        schedule = detail["source_sale_schedule"]
        assert (schedule["opens_at"], schedule["closes_at"]) == (
            "2026-12-24T00:00:00+00:00", "2026-12-24T23:00:00+00:00")
        assert parse_french_datetime(detail["sale_date"]) == datetime(2026, 12, 24, tzinfo=UTC)


def test_day_only_end_follows_a_timed_opening_on_the_same_day() -> None:
    detail = _notaires("Réception des offres du 24/12/2026 09:00 au 24/12/2026")

    assert detail["source_sale_schedule"]["opens_at"] == "2026-12-24T08:00:00+00:00"
    assert detail["source_sale_schedule"]["closes_at"] == "2026-12-24T23:00:00+00:00"
    assert detail["sale_date"] == "2026-12-24T00:00:00+00:00"


def test_swapped_day_only_bounds_close_at_the_end_of_the_latest_day() -> None:
    detail = _notaires("Réception des offres du 24/12/2026 au 23/12/2026")

    assert detail["source_sale_schedule"]["opens_at"] == "2026-12-23T00:00:00+00:00"
    assert detail["source_sale_schedule"]["closes_at"] == "2026-12-24T23:00:00+00:00"
    assert detail["sale_date"] == "2026-12-24T00:00:00+00:00"


@pytest.mark.parametrize(("clock", "closes_at"), [
    ("17:00", "2026-12-24T16:00:00+00:00"),
    ("00:00", "2026-12-23T23:00:00+00:00"),
])
def test_published_end_time_is_unchanged(clock: str, closes_at: str) -> None:
    for detail in (
        _notaires(f"Réception des offres du 20/12/2026 au 24/12/2026 {clock}"),
        _notaires(dateDebutEncheres="2026-12-20", dateFinEncheres=f"2026-12-24T{clock}:00"),
        _cessions("20/12/2026", f"24/12/2026 à {clock}"),
    ):
        assert detail["source_sale_schedule"]["closes_at"] == closes_at


@pytest.mark.parametrize("clock", [
    "17h", "à 17h", "17 H", "17h00", "17 h 00", "à 17h00", "à 17:00", "17:00:00", "à 17 heures",
    "17:00 - Visites sur rendez-vous", "17:00 - 2 visites", "à 17h (heure de Paris)",
])
def test_slash_end_with_an_hour_is_not_a_day_only_end(clock: str) -> None:
    detail = _notaires(f"Réception des offres du 20/12/2026 au 24/12/2026 {clock}.")

    assert detail["source_sale_schedule"]["closes_at"] == "2026-12-24T16:00:00+00:00"
    assert detail["sale_date"] == "2026-12-24T16:00:00+00:00"


def test_slash_end_written_in_hours_keeps_its_minutes() -> None:
    detail = _notaires("Réception des offres du 20/12/2026 au 24/12/2026 à 17 heures 30.")

    assert detail["source_sale_schedule"]["closes_at"] == "2026-12-24T16:30:00+00:00"


@pytest.mark.parametrize("suffix", [
    " 12 honoraires", " 24h/24 et 7j/7", " à 24h", " à 24h00", " 48h avant la visite", " 9h-12h visites",
    " 9h00 - 12h00 visites", " 9h à 12h visites", "\n14h : visite du bien", " à minuit",
])
def test_text_after_a_slash_day_is_not_its_hour(suffix: str) -> None:
    text = f"Réception des offres du 20/12/2026 au 24/12/2026{suffix}"
    detail = _notaires(text)

    assert detail["source_sale_schedule"]["closes_at"] == "2026-12-24T23:00:00+00:00"
    assert detail["sale_date"] == "2026-12-24T00:00:00+00:00"
    assert text_sale_date(text) == "2026-12-24T00:00:00+00:00"


@pytest.mark.parametrize("opening", ["2026-12-20", "2026-12-24"])
@pytest.mark.parametrize("description", [
    "Réception des offres du {slash} 09:00 au 24/12/2026 17:00",
    "La réception des offres se terminera le jeudi 24 décembre 2026 à 17h00.",
])
def test_day_only_api_end_takes_the_hour_of_the_description(opening: str, description: str) -> None:
    detail = _notaires(description.format(slash=_slash(opening)), dateDebutEncheres=opening,
                       dateFinEncheres="2026-12-24")

    assert detail["source_sale_schedule"] == {
        "opens_at": f"{opening}T00:00:00+00:00",
        "closes_at": "2026-12-24T16:00:00+00:00",
        "source": "notarial_transaction",
    }
    assert detail["sale_date"] == "2026-12-24T16:00:00+00:00"


@pytest.mark.parametrize(("api_end", "text_end", "closes_at"), [
    pytest.param("2026-12-24", "23/12/2026 17:00", "2026-12-24T23:00:00+00:00", id="autre-jour"),
    pytest.param("2026-12-24", "24/12/2026", "2026-12-24T23:00:00+00:00", id="description-sans-heure"),
    pytest.param("2026-12-24T12:00:00", "24/12/2026 17:00", "2026-12-24T11:00:00+00:00", id="api-avec-heure"),
])
def test_api_end_is_kept_without_a_more_precise_hour(api_end: str, text_end: str, closes_at: str) -> None:
    detail = _notaires(f"Réception des offres du 20/12/2026 au {text_end}", dateDebutEncheres="2026-12-20",
                       dateFinEncheres=api_end)

    assert detail["source_sale_schedule"]["closes_at"] == closes_at
    assert detail["sale_date"] == api_end


def test_display_window_of_a_single_day_matches_the_schedule() -> None:
    detail = _notaires(dateDebutEncheres="2026-12-24", dateFinEncheres="2026-12-24")
    procedure = detail["source_blocks"]["caracteristiques_bien"]["procedure"]

    assert procedure["window"] == {"opens_at": "2026-12-24", "closes_at": "2026-12-24"}
    assert procedure["deadline"] == {"at": "2026-12-24", "kind": "sale_window_close"}


def test_end_of_day_leaves_other_readings_alone() -> None:
    assert parse_french_datetime("24/12/2026") == datetime(2026, 12, 24, tzinfo=UTC)
    for value in ("24/12/2026 17:00", "24/12/2026 00:00", "2026-12-24T00:00:00Z", "sans date"):
        assert parse_french_datetime(value, end_of_day=True) == parse_french_datetime(value)
    assert parse_french_datetime("31/12/9999", end_of_day=True) is None

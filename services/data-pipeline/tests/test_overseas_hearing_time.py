"""L'heure d'une audience d'outre-mer est celle du tribunal, pas celle de Paris."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
import time_machine

from src.admission import sale_date_has_passed
from src.fact_claims import _normalized_value
from src.normalize import normalize_sale, source_sale_timezone
from src.sources import cessions_etat, notaires_text_terms
from src.sources.cessions_etat_procedure import find_dates
from src.sources.encheres_immobilieres_payload import vente_fields
from tests.merged_sale_rounds import ALPHA, BETA, TODAY, Catalogue, hearing, page

DAY = "12 mars 2030 à 14h00"
REUNION = ZoneInfo("Indian/Reunion")


@pytest.fixture
def january_2030():
    """Une audience à plus de dix-huit mois est écartée comme invraisemblable."""
    with time_machine.travel(datetime(2030, 1, 15, 8, tzinfo=UTC)):
        yield


def _raw(**extra):
    return {"source_name": "unit", "source_url": "https://example.test/vente", "sale_date": DAY, **extra}


@pytest.mark.parametrize("place, utc_hour", [
    ({"tribunal": "Tribunal Judiciaire de Saint-Denis de La Réunion"}, 10),
    ({"tribunal": "TJ Saint-Pierre", "department": "974"}, 10),
    ({"tribunal": "Tribunal Judiciaire de MAMOUDZOU"}, 11),
    ({"tribunal": "TJ Fort-de-France"}, 18),
    ({"tribunal": "Tribunal judiciaire de Pointe-à-Pitre"}, 18),
    ({"tribunal": "Tribunal judiciaire de Cayenne"}, 17),
    ({"department": "974"}, 10),
    ({"postal_code": "97200"}, 18),
    ({"source_blocks": {"tribunal": "TJ Fort-de-France"}}, 18),
    # Le tribunal qui tient l'audience l'emporte sur le département du bien.
    ({"tribunal": "Tribunal judiciaire de Paris", "department": "974"}, 13),
    ({"tribunal": "TJ Fort-de-France", "department": "75"}, 18),
    # Une commune seule n'est pas un tribunal : « Saint-Denis » existe aussi en Seine-Saint-Denis.
    ({"tribunal": "Saint-Denis", "department": "93"}, 13),
    ({"department": "33"}, 13),
    ({}, 13),
])
def test_the_hour_is_read_in_the_timezone_of_the_court(january_2030, place, utc_hour) -> None:
    assert normalize_sale(_raw(**place)).sale_date == datetime(2030, 3, 12, utc_hour, tzinfo=UTC)


@pytest.mark.parametrize("published, expected", [
    ("2030-03-12T14:00:00Z", datetime(2030, 3, 12, 14, tzinfo=UTC)),
    ("2030-03-12T14:00:00+01:00", datetime(2030, 3, 12, 13, tzinfo=UTC)),
    ("2030-03-12", datetime(2030, 3, 12, tzinfo=UTC)),
])
def test_a_published_offset_or_a_day_alone_is_not_shifted(january_2030, published, expected) -> None:
    assert normalize_sale(_raw(sale_date=published, department="974")).sale_date == expected


def test_the_timezone_is_kept_for_the_documents_and_the_screen() -> None:
    assert normalize_sale(_raw(department="974")).raw_payload["sale_timezone"] == "Indian/Reunion"
    assert "sale_timezone" not in normalize_sale(_raw(department="33")).raw_payload


def test_the_pacific_keeps_paris_time() -> None:
    assert source_sale_timezone(_raw(department="987")) == "Europe/Paris"


def test_a_local_hearing_ends_at_its_own_hour() -> None:
    now = datetime.now(UTC)
    ended = (now - timedelta(minutes=30)).astimezone(REUNION)
    sale = normalize_sale(_raw(sale_date=ended.replace(tzinfo=None).isoformat(timespec="minutes"), department="974"))

    assert sale.sale_date < now
    assert sale_date_has_passed(sale.sale_date, date_only=False)


def test_the_site_payload_hour_is_the_one_of_the_place() -> None:
    fields = vente_fields({
        "id": 1, "departement": "974", "dateVente": "$D2030-03-12T14:00:00.000Z",
        "tgi": {"name": "Tribunal Judiciaire de Saint-Denis"},
    })

    assert datetime.fromisoformat(str(fields["fields"]["sale_date"])) == datetime(2030, 3, 12, 14, tzinfo=REUNION)


def test_the_state_sale_window_is_the_one_of_the_place() -> None:
    schedule = cessions_etat._extract_sale_schedule(
        "Début de vente : 12 mars 2030 à 14h00\nDate de fin de vente : 14 mars 2030 à 14h00", "Indian/Reunion"
    )

    assert schedule is not None
    assert datetime.fromisoformat(schedule["closes_at"]) == datetime(2030, 3, 14, 14, tzinfo=REUNION)


def test_the_state_procedure_dates_are_the_ones_of_the_place() -> None:
    (found,) = find_dates("le 12 mars 2030 à 14h", zone=REUNION)

    assert datetime.fromisoformat(found.iso()) == datetime(2030, 3, 12, 14, tzinfo=REUNION)


def test_the_notary_offer_window_is_the_one_of_the_place() -> None:
    text = "Réception des offres : du 12/03/2030 14:00 au 14/03/2030 14:00"
    window = notaires_text_terms.text_offer_window(text, local_timezone="Indian/Reunion")

    assert window is not None
    assert window[1] == datetime(2030, 3, 14, 14, tzinfo=REUNION)


def test_a_source_claim_has_the_hour_of_the_sale() -> None:
    assert _normalized_value("sale_date", DAY, "Indian/Reunion") == "2030-03-12T10:00:00+00:00"


def _reunion(url: str, **facts):
    return page(url, city="Saint-Denis", postal_code="97400", address="12 rue des Tilleuls, 97400 Saint-Denis",
                sale_date=hearing(30), **facts)


def _expected() -> datetime:
    local = (TODAY + timedelta(days=30)).date()
    return datetime(local.year, local.month, local.day, 14, tzinfo=REUNION).astimezone(UTC)


def _stored_with_the_paris_hour(catalogue: Catalogue) -> None:
    """La ligne et ses lectures, telles que l'ancienne règle les a écrites."""
    paris = _expected().astimezone(REUNION).replace(tzinfo=ZoneInfo("Europe/Paris")).astimezone(UTC).isoformat()
    text = json.dumps(catalogue.row)
    for written in (_expected().isoformat(), _expected().isoformat().replace("+00:00", "Z"), str(_expected())):
        text = text.replace(written, paris)
    catalogue.row = json.loads(text)
    catalogue.row["sale_date"] = paris
    catalogue.row["raw_payload"].pop("sale_timezone", None)
    for item in catalogue.row["observations"]:
        if "reading" in item:
            item["reading"]["version"] = 1


@pytest.mark.parametrize("urls, reread", [
    ((ALPHA,), (ALPHA,)),
    ((ALPHA, BETA), (ALPHA,)),
    ((ALPHA, BETA), (BETA,)),
    ((ALPHA, BETA), (ALPHA, BETA)),
    ((ALPHA, BETA), (BETA, ALPHA)),
])
def test_a_row_written_with_the_former_rule_is_corrected(urls, reread) -> None:
    catalogue = Catalogue()
    for url in urls:
        catalogue.read(_reunion(url))
    assert catalogue.stored().sale_date == _expected()
    _stored_with_the_paris_hour(catalogue)
    assert catalogue.stored().sale_date != _expected()

    for url in reread:
        catalogue.read(_reunion(url))

    sale = catalogue.stored()
    assert sale.sale_date == _expected()
    assert sale.raw_payload["sale_timezone"] == "Indian/Reunion"
    assert not sale.raw_payload.get("source_conflicts")


def test_a_source_in_utc_agrees_with_a_local_hour() -> None:
    catalogue = Catalogue()
    catalogue.read(_reunion(ALPHA))
    sale = catalogue.read({**_reunion(BETA), "sale_date": _expected().isoformat()})

    assert sale.sale_date == _expected()
    assert not sale.raw_payload.get("source_conflicts")


def _disagreeing_with_the_former_rule() -> Catalogue:
    """BETA donne l'instant juste ; ALPHA, l'heure locale, lue autrefois à Paris : un désaccord a été enregistré."""
    catalogue = Catalogue()
    catalogue.read({**_reunion(BETA), "sale_date": _expected().isoformat()})
    catalogue.read(_reunion(ALPHA))
    former = _expected().astimezone(REUNION).replace(tzinfo=ZoneInfo("Europe/Paris")).astimezone(UTC)
    catalogue.row["raw_payload"]["source_conflicts"] = [{
        "field": "sale_date", "selected": str(_expected()), "alternative": str(former),
        "observed_primary": str(_expected()), "selected_source": BETA, "alternative_source": ALPHA,
        "observed_primary_source": BETA,
    }]
    for item in catalogue.row["observations"]:
        if "reading" in item:
            item["reading"]["version"] = 1
    return catalogue


@pytest.mark.parametrize("reread", [(ALPHA,), (BETA,), (ALPHA, BETA)])
def test_the_disagreement_made_by_the_former_rule_is_lifted(reread) -> None:
    catalogue = _disagreeing_with_the_former_rule()
    pages = {ALPHA: _reunion(ALPHA), BETA: {**_reunion(BETA), "sale_date": _expected().isoformat()}}

    for url in reread:
        catalogue.read(pages[url])

    assert catalogue.stored().sale_date == _expected()
    assert not catalogue.stored().raw_payload.get("source_conflicts")


@pytest.mark.parametrize("hours", [3, 24])
def test_a_true_disagreement_stays(hours) -> None:
    """Trois heures en hiver, c'est aussi l'écart entre Paris et La Réunion : l'autre source l'annonce toujours."""
    catalogue = Catalogue()
    for url, moment in ((ALPHA, _expected()), (BETA, _expected() + timedelta(hours=hours)), (ALPHA, _expected())):
        catalogue.read({**_reunion(url), "sale_date": moment.isoformat()})

    assert [item["field"] for item in catalogue.stored().raw_payload["source_conflicts"]] == ["sale_date"]


@pytest.mark.parametrize("tribunal, postal_code, zone", [
    ("Tribunal judiciaire de Saint-Denis", None, "Indian/Reunion"),
    ("Tribunal judiciaire de Saint-Denis", "97400", "Indian/Reunion"),
    ("Tribunal judiciaire de Saint-Denis", "93200", "Europe/Paris"),
    ("Tribunal judiciaire de Saint-Pierre", "97410", "Indian/Reunion"),
    ("Tribunal judiciaire de Saint-Pierre", "97500", "America/Miquelon"),
    ("Tribunal judiciaire de Saint-Pierre-et-Miquelon", None, "America/Miquelon"),
    ("Tribunal judiciaire de Saint-Denis de La Réunion", "75001", "Indian/Reunion"),
])
def test_a_court_name_shared_with_another_town_follows_the_property(tribunal, postal_code, zone) -> None:
    assert source_sale_timezone(_raw(tribunal=tribunal, postal_code=postal_code)) == zone


def test_the_site_reads_the_timezone_in_the_procedure() -> None:
    """Il suit la date retenue, et disparaît avec elle."""
    sale = Catalogue().read(_reunion(ALPHA))
    sale.sale_procedure = {"schema_version": "x", "sale_timezone": "America/Cayenne"}

    assert sale.to_storage_dict()["sale_procedure"] == {"schema_version": "x", "sale_timezone": "Indian/Reunion"}
    del sale.raw_payload["sale_timezone"]
    assert sale.to_storage_dict()["sale_procedure"] == {"schema_version": "x"}

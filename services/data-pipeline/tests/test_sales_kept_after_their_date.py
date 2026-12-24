"""Ventes à garder après leur date : reportée sans nouvelle date, en ligne sans fin connue, prolongée."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

import pytest
import time_machine
from merged_sale_rounds import TODAY, Catalogue, hearing, page

from src.admission import UNKNOWN_END_MARGIN, catalogue_expiry_deadline, is_catalogue_expired, retention_deadline
from src.dedupe import merge_duplicate_sales
from src.models import AuctionSale
from src.sale_finalization import finalize_sale_for_app
from src.sale_schedule import Statement, with_reread_facts
from src.sources import agrasc, cessions_etat, licitor
from src.sources.encheres_publiques import _sale_date_role, _source_sale_schedule
from src.timestamps import NEW_HEARING, OPENING, SALE_DATE_ROLE

VENCH, ONLINE = "https://www.vench.fr/vente-1.html", "https://www.encheres-publiques.com/encheres/lot-1"
OPENS, CLOSES = 1789556400, 1789642800
OPENED = datetime.fromtimestamp(OPENS, UTC)


# --- ce que la source dit de sa date ---------------------------------------------------------------------


@pytest.mark.parametrize(("lot", "event", "role"), [
    ({"type": "En ligne", "ouverture_date": OPENS}, {}, OPENING),
    ({"ouverture_date": OPENS}, {}, OPENING),
    ({"type": "En ligne"}, {"ouverture_date": OPENS}, OPENING),
    ({"type": "En ligne", "ouverture_date": CLOSES, "fermeture_date": OPENS}, {}, OPENING),
    ({"type": "En ligne", "ouverture_date": OPENS, "fermeture_date": CLOSES}, {}, None),
    ({"type": "En salle", "ouverture_date": OPENS}, {}, None),
    ({"ouverture_date": OPENS}, {"titre": "Vente au Tribunal judiciaire de Bordeaux le 9 Juin 2026"}, None),
    ({"type": "En ligne", "fermeture_date": OPENS}, {}, None),
    ({"type": "En ligne"}, {}, None),
])
def test_an_online_lot_says_when_its_date_is_only_an_opening(lot: dict, event: dict, role: str | None) -> None:
    opens = lot.get("ouverture_date") or lot.get("fermeture_date") or event.get("ouverture_date")

    assert _sale_date_role(lot, {}, event, opens, _source_sale_schedule(lot, event)) == role


@pytest.mark.parametrize(("lines", "role"), [
    (["Vente reportée"], None),
    (["Vente reportée du 10 septembre 2026"], None),
    (["Vente reportée du 10 septembre au 15 octobre 2026 à 14h"], NEW_HEARING),
    (["Vente reportée au 15 octobre 2026 à 14h", "Vente reportée"], None),
])
def test_a_postponement_says_whether_the_new_hearing_is_known(lines: list[str], role: str | None) -> None:
    assert licitor._sale_date_role(["Jeudi 10 septembre 2026 à 14h", *lines]) == role


# --- échéance --------------------------------------------------------------------------------------------


def _online_sale(raw: dict, status: str = "upcoming") -> AuctionSale:
    return AuctionSale(source_name="encheres_publiques", source_url=ONLINE, sale_date=OPENED, status=status, raw_payload=raw)


def test_a_known_opening_keeps_the_sale_for_the_margin_but_not_in_the_catalogue() -> None:
    opened, dated = _online_sale({SALE_DATE_ROLE: OPENING}), _online_sale({})

    assert retention_deadline(opened) == retention_deadline(dated) + UNKNOWN_END_MARGIN
    assert is_catalogue_expired(opened, OPENED) and is_catalogue_expired(dated, OPENED)


def test_a_readable_window_or_an_ended_sale_follows_the_ordinary_rule() -> None:
    window = {"opens_at": OPENED.isoformat(), "closes_at": (OPENED + timedelta(days=2)).isoformat()}
    with_window = _online_sale({SALE_DATE_ROLE: OPENING, "source_sale_schedule": window})

    assert retention_deadline(with_window) == OPENED + timedelta(days=3)
    assert retention_deadline(_online_sale({SALE_DATE_ROLE: OPENING}, "past")) == OPENED + timedelta(days=1)


# --- relectures ------------------------------------------------------------------------------------------


def _in(days: float) -> str:
    return (TODAY + timedelta(days=days)).replace(hour=8, minute=0).isoformat()


def _online(closes_in: float | None, **facts: object) -> dict:
    schedule = {"opens_at": _in(8), "closes_at": _in(closes_in)} if closes_in else None
    role = {} if schedule else {SALE_DATE_ROLE: OPENING}
    return page(ONLINE, **{
        "source_name": "encheres_publiques", "status": "à venir", "sale_date": _in(8), "source_sale_schedule": schedule,
        **role, **facts,
    })


class Published(Catalogue):
    """La collecte entière : la procédure de vente, que la rétention et le site lisent d'abord, est écrite avant la fusion."""

    def reading(self, raw: dict) -> AuctionSale:
        sale = super().reading(raw)
        finalize_sale_for_app(sale, geocode=False)
        return sale


def _shown_window(sale: AuctionSale) -> dict | None:
    """Le créneau que le site affiche ; les trois copies de la procédure le disent."""
    copies = [sale.sale_procedure, sale.raw_payload["sale_procedure"], sale.raw_payload["source_blocks"]["sale_procedure"]]
    assert copies[0] == copies[1] == copies[2]
    return copies[0].get("sale_window") or copies[0].get("sale_session")


def _same_day_without_time() -> dict:
    return page(VENCH, source_name="vench", sale_date=hearing(8).split(" à ")[0])


@pytest.mark.parametrize("first_pages", [
    [_same_day_without_time(), _online(12)],
    [_online(12), _same_day_without_time()],
    [_online(12)],
], ids=["secondary", "main", "alone"])
def test_a_prolonged_online_sale_takes_the_window_read_again(first_pages: list[dict]) -> None:
    catalogue = Published()
    for raw in first_pages:
        first = catalogue.read(raw)
    assert _shown_window(first)["closes_at"] == _in(12)
    sale = catalogue.read(_online(20))

    assert sale.raw_payload["source_sale_schedule"]["closes_at"] == _in(20)
    assert _shown_window(sale) == {"opens_at": _in(8), "closes_at": _in(20), "source_url": ONLINE}
    assert retention_deadline(sale) == datetime.fromisoformat(_in(21))
    assert catalogue_expiry_deadline(sale) == datetime.fromisoformat(_in(20))


def test_a_window_of_a_former_date_leaves_the_sale_with_it() -> None:
    catalogue = Published()
    catalogue.read(_same_day_without_time())
    catalogue.read(_online(12))
    sale = catalogue.read(page(ONLINE, source_name="encheres_publiques", sale_date=_in(40)))

    assert sale.sale_date == datetime.fromisoformat(_in(40))
    assert _shown_window(sale) is None
    assert retention_deadline(sale) >= datetime.fromisoformat(_in(41))


def test_duplicates_of_one_run_show_the_window_that_was_kept() -> None:
    catalogue = Published()
    dated, online = (catalogue.reading(raw) for raw in (_same_day_without_time(), _online(12)))

    [sale] = merge_duplicate_sales([dated, online])

    assert _shown_window(sale)["closes_at"] == sale.raw_payload["source_sale_schedule"]["closes_at"] == _in(12)


@pytest.mark.parametrize("reread", [_online(10), _online(None)], ids=["shorter", "unreadable"])
def test_a_window_read_again_never_closes_the_sale_earlier(reread: dict) -> None:
    catalogue = Catalogue()
    for raw in (_same_day_without_time(), _online(12), reread):
        sale = catalogue.read(raw)

    assert sale.raw_payload["source_sale_schedule"]["closes_at"] == _in(12)


def test_only_the_source_that_gave_the_window_replaces_it() -> None:
    def said(closes_in: float | None) -> Statement:
        return Statement("upcoming", OPENED, _online(closes_in))

    kept = said(12)

    assert with_reread_facts(kept, said(20), said(12)).payload["source_sale_schedule"]["closes_at"] == _in(20)
    for spoken in (None, said(None), said(15)):
        assert with_reread_facts(kept, said(20), spoken) == kept
        assert with_reread_facts(kept, said(20), spoken).payload == kept.payload


def test_a_sale_stored_before_the_fact_existed_learns_it_from_the_next_reading() -> None:
    catalogue = Catalogue()
    catalogue.read(_online(None, **{SALE_DATE_ROLE: None}))
    sale = catalogue.read(_online(None))

    assert sale.raw_payload[SALE_DATE_ROLE] == OPENING
    # Puis la fin devient lisible : elle remplace la marge, même après l'ouverture.
    with time_machine.travel(TODAY + timedelta(days=9), tick=False):
        sale = catalogue.read(_online(12))
    assert retention_deadline(sale) == datetime.fromisoformat(_in(13))


# --- date sans précision de la source ----------------------------------------------------------------------


OTHER = "https://autre-site.example/vente/1"


def _published(text: str, **facts: object) -> AuctionSale:
    return Published().read(page(OTHER, source_name="autre_site", raw_text=text, **facts))


def test_any_online_sale_without_a_window_is_kept_like_the_repair_does() -> None:
    sale = _published("Vente aux enchères en ligne")

    assert sale.raw_payload[SALE_DATE_ROLE] == OPENING
    assert retention_deadline(sale) == sale.sale_date + timedelta(days=1) + UNKNOWN_END_MARGIN


@pytest.mark.parametrize(("text", "facts"), [
    ("Vente en salle", {}),
    ("Vente à la barre du tribunal judiciaire, visite virtuelle en ligne", {"tribunal": "Tribunal judiciaire de Lyon"}),
    ("Vente en ligne", {"sale_date": None}),
    ("Vente en ligne", {"source_sale_schedule": {"opens_at": _in(8), "closes_at": _in(12)}}),
], ids=["in-person", "court", "undated", "window"])
def test_a_date_that_is_not_an_opening_keeps_the_ordinary_rule(text: str, facts: dict) -> None:
    assert SALE_DATE_ROLE not in _published(text, **facts).raw_payload


def test_a_source_that_said_what_its_date_is_has_the_last_word() -> None:
    sale = Published().reading({**page(OTHER, raw_text="Vente en ligne"), SALE_DATE_ROLE: None})

    assert sale.raw_payload[SALE_DATE_ROLE] is None


def test_the_marking_survives_a_new_reading() -> None:
    catalogue = Published()
    raw = page(OTHER, source_name="autre_site", raw_text="Vente aux enchères en ligne")
    catalogue.read(raw)
    sale = catalogue.read({**raw, "raw_text": "Vente aux enchères en ligne, photos ajoutées"})

    assert sale.raw_payload[SALE_DATE_ROLE] == OPENING


def test_state_sales_and_seized_goods_give_a_closing_date() -> None:
    card = '<div class="card-vente-immo"><h3 class="fr-card__title"><a href="/bien/1">Maison</a></h3></div>'
    [seized] = agrasc.parse_agrasc_html(card)
    state = cessions_etat.parse_cessions_etat_detail_html("<main><p>Vente en ligne</p></main>", "https://x.example/1")

    assert seized[SALE_DATE_ROLE] is None and state[SALE_DATE_ROLE] is None


# --- report dont la nouvelle date est retirée ---------------------------------------------------------------

LICITOR = "https://www.licitor.com/annonce/1/2/vente/1002.html"


def _postponed(role: str | None, days: int | None = 30) -> dict:
    sale_date = hearing(days) if days else None
    return page(LICITOR, source_name="licitor", status="postponed", sale_date=sale_date) | {SALE_DATE_ROLE: role}


@pytest.mark.parametrize("days", [30, None], ids=["same date", "no date"])
@pytest.mark.parametrize("others", [[], [page(VENCH, source_name="vench")]], ids=["alone", "merged"])
def test_a_postponement_that_loses_its_new_date_waits_for_another(others: list[dict], days: int | None) -> None:
    catalogue = Published()
    for raw in (*others, _postponed(NEW_HEARING)):
        sale = catalogue.read(raw)
    assert (sale.status, sale.raw_payload[SALE_DATE_ROLE]) == ("postponed", NEW_HEARING)

    sale = catalogue.read(_postponed(None, days))

    assert sale.status == "postponed"
    assert not sale.raw_payload.get(SALE_DATE_ROLE)


def test_a_source_does_not_take_back_what_another_one_said() -> None:
    def said(role: str | None) -> Statement:
        return Statement("postponed", OPENED, {SALE_DATE_ROLE: role})

    for spoken in (None, said(None)):
        assert with_reread_facts(said(NEW_HEARING), said(None), spoken).payload == {SALE_DATE_ROLE: NEW_HEARING}
    assert not with_reread_facts(said(NEW_HEARING), said(None), said(NEW_HEARING)).payload[SALE_DATE_ROLE]

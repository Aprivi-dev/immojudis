"""Le bloc de procédure écrit par la chaîne dans ``source_blocks`` n'est jamais lu comme un texte de l'annonce."""

from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta

import pytest

from src.enrichment.extract_structured import _all_source_fact_sections
from src.normalize import normalize_sale
from src.sale_finalization import finalize_sale_for_app

DEPOSIT = "Consignation : chèque de banque de 12 000 € à l'ordre du séquestre"


def _finalized(**fields: object):
    sale = normalize_sale({
        "source_name": "licitor",
        "source_url": "https://www.licitor.com/annonce/1.html",
        "title": "Appartement",
        "city": "Bordeaux",
        "tribunal": "Tribunal judiciaire de Bordeaux",
        "sale_date": (datetime.now(UTC) + timedelta(days=60)).isoformat(),
        "starting_price_eur": "100000",
        "raw_text": "Vente aux enchères publiques au tribunal judiciaire de Bordeaux.",
        **fields,
    })
    # La deuxième préparation relit la vente avec le bloc écrit par la première, comme une ligne de la base.
    for _ in range(2):
        finalize_sale_for_app(sale, geocode=False)
    return sale


def _fields(sale) -> dict:
    return sale.raw_payload["source_procedure_profile"]["fields"]


def test_the_generated_procedure_is_not_quoted_as_the_listing() -> None:
    sale = _finalized()
    generated = sale.raw_payload["source_blocks"]["sale_procedure"]
    assert generated["eligible_bar"].startswith("Barreau de ")

    profile = json.dumps(sale.raw_payload["source_procedure_profile"], ensure_ascii=False)
    assert "Barreau de " not in profile
    assert not _fields(sale)["consignation"]["value"]


@pytest.mark.parametrize(
    "fields", [{"raw_text": f"Audience au tribunal judiciaire de Bordeaux.\n{DEPOSIT}. Avocat inscrit au barreau de Libourne."},
               {"source_blocks": {"conditions": DEPOSIT, "avocat": "Avocat au barreau de Libourne"}}],
    ids=["texte", "bloc de la page"],
)
def test_what_the_page_says_is_still_read(fields: dict) -> None:
    read = _fields(_finalized(**fields))

    assert read["consignation"]["value"]["amount_eur"] == 12000
    assert read["eligible_lawyer"]["value"]["bar"] == "Libourne"


def test_the_text_given_to_the_paid_reading_keeps_the_generated_procedure() -> None:
    # Ce texte fait la clé de cache des lectures payantes : le changer ferait relire des ventes déjà lues.
    sale = _finalized()

    assert any("- sale_procedure]" in section for section in _all_source_fact_sections(sale))

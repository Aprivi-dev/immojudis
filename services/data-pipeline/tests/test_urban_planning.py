import re

from src import urban_planning
from src.models import AuctionSale
from src.urban_planning import build_urban_planning_signal_rows


def test_generated_questions_are_not_urban_planning_evidence() -> None:
    question = "L'occupation, les servitudes et les contraintes sont-elles maîtrisées ?"
    generated = {
        "asset_normalization": {"score_factors": [{"question": question}]},
        "investment_analysis": {"axes": [{"question": question}]},
    }
    sale = AuctionSale(
        source_name="licitor",
        source_url="https://example.test/vente-3",
        investment_summary="Usage commercial et copropriété à analyser.",
        score_factors=[{"factor_key": "legal_security", "evidence": question}],
        raw_payload=generated,
        observations=[{"raw_payload": generated}],
    )
    assert build_urban_planning_signal_rows(sale) == []
    sale.raw_payload["source_blocks"] = {"servitude": "Servitude de passage au profit du voisin."}
    rows = build_urban_planning_signal_rows(sale)
    assert any(row["signal_kind"] == "servitude" for row in rows)
    assert all("asset_normalization" not in row["excerpt"] for row in rows)


def test_urban_planning_signals_extract_pdf_permit_and_servitude() -> None:
    sale = AuctionSale(
        source_name="avoventes",
        source_url="https://example.test/vente",
        documents=[
            {
                "url": "/cahier.pdf",
                "label": "Cahier des conditions",
                "document_type": "cahier_conditions_vente",
            }
        ],
    )

    rows = build_urban_planning_signal_rows(
        sale,
        pdf_texts=[
            {
                "url": "/cahier.pdf",
                "label": "Cahier des conditions",
                "document_type": "cahier_conditions_vente",
                "pages": [
                    {
                        "page": 8,
                        "text": "Le bien est grevé d'une servitude de passage. Un permis de construire est mentionné.",
                        "confidence": 0.86,
                    }
                ],
            }
        ],
    )

    kinds = {row["signal_kind"] for row in rows}
    assert {"servitude", "permit"}.issubset(kinds)
    servitude = next(row for row in rows if row["signal_kind"] == "servitude")
    assert servitude["status"] == "documented"
    assert servitude["priority"] == "high"
    assert servitude["document_url"] == "/cahier.pdf"
    assert servitude["page_number"] == 8
    assert servitude["confidence"] == 0.86
    assert servitude["signal_key"].startswith("servitude_")


def test_urban_planning_signals_use_source_payload_as_to_verify_fallback() -> None:
    sale = AuctionSale(
        source_name="licitor",
        source_url="https://example.test/vente-2",
        raw_payload={
            "source_blocks": {
                "urbanisme": "Zone urbaine constructible avec droit de préemption à confirmer."
            }
        },
    )

    rows = build_urban_planning_signal_rows(sale)
    zoning = next(row for row in rows if row["signal_kind"] == "zoning")

    assert zoning["status"] == "to_verify"
    assert zoning["source_kind"] == "source_payload"
    assert zoning["source_name"] == "Données source"
    assert zoning["signal_key"] == build_urban_planning_signal_rows(sale)[0]["signal_key"]


def test_risk_notes_are_not_an_urban_planning_source() -> None:
    sale = AuctionSale(
        source_name="licitor",
        source_url="https://example.test/vente-risques",
        risk_notes=(
            "Risques physiques: risk_type: natural_risk; description: Risques naturels : inondation; "
            "evidence: quote: zone inondable | Servitudes: description: servitude de passage"
        ),
    )
    assert build_urban_planning_signal_rows(sale) == []


def test_a_text_already_read_is_not_normalized_again_and_gives_the_same_rows(monkeypatch) -> None:
    sale = AuctionSale(
        source_name="licitor",
        source_url="https://example.test/vente-3",
        description="Maison en zone urbaine, servitude de passage et permis de construire.",
        raw_payload={"notes": "Immeuble en copropriété, usage d'habitation."},
    )
    pages = [{"url": "/cahier.pdf", "pages": [{"page": 1, "text": "Servitude de vue au cadastre. " * 40}]}]
    whole_texts: list[str] = []
    normalize = urban_planning._normalize_text

    def counted(value: str) -> str:
        whole_texts.append(value)
        return normalize(value)

    urban_planning._matched_terms.cache_clear()
    first = build_urban_planning_signal_rows(sale, pdf_texts=pages)
    monkeypatch.setattr(urban_planning, "_normalize_text", counted)
    again = build_urban_planning_signal_rows(sale, pdf_texts=pages)

    assert again == first and {row["signal_kind"] for row in first} >= {"zoning", "servitude", "permit", "coownership"}
    # Il ne reste que les extraits (clé de la ligne, doublons), jamais le texte entier.
    assert whole_texts and max(map(len, whole_texts)) <= 320
    assert urban_planning._matched_terms.cache_info().maxsize == urban_planning._REMEMBERED_TEXTS


NAMED = "Servitude de passage consentie par Monsieur Jean TESTEUR, débiteur saisi."


def test_the_excerpt_of_a_signal_goes_through_the_text_filter() -> None:
    sale = AuctionSale(source_name="licitor", source_url="https://example.test/vente-4", description=NAMED)
    cut = "Servitude de passage. " + "x" * 280 + " Monsieur Jean TESTEUR, débiteur saisi."
    rows = build_urban_planning_signal_rows(sale, pdf_texts=[{"url": "/a.pdf", "text": NAMED}, {"url": "/b.pdf", "text": cut}])

    assert {row["source_kind"] for row in rows} == {"sale_text", "pdf"} and len(rows) == 3
    assert all("Servitude de passage" in row["excerpt"] for row in rows)
    assert not re.search("Jean|TEST", str(rows))
    assert len({row["signal_key"] for row in rows}) == 3


def test_a_kept_signal_goes_through_the_text_filter() -> None:
    sale = AuctionSale(source_name="licitor", source_url="https://example.test/vente-5")
    [written] = build_urban_planning_signal_rows(sale, pdf_texts=[{"url": "/a.pdf", "text": "Servitude de passage."}])

    [kept] = build_urban_planning_signal_rows(sale, kept_rows=[{**written, "excerpt": NAMED}])

    assert "TESTEUR" not in kept["excerpt"] and kept["signal_key"] == written["signal_key"]


def test_a_kept_signal_loses_the_capitalized_words_at_its_cut_and_a_fresh_one_does_not() -> None:
    sale = AuctionSale(source_name="licitor", source_url="https://example.test/vente-7")
    text = "Servitude de passage. " + "x" * 290 + " Jardin Fleuri"
    [fresh] = build_urban_planning_signal_rows(sale, pdf_texts=[{"url": "/a.pdf", "text": text}])
    assert fresh["excerpt"].endswith("x Jard...")

    for end, kept_end in ((" à Jean-Paul de TESTE...", " à…"), (" à Jean d'Es...", " à…"), (" à Mme J...", " à…"), (" DE LA ZONE DES BOIS...", " DE…")):
        [kept] = build_urban_planning_signal_rows(sale, kept_rows=[{**fresh, "excerpt": "Servitude" + end}])
        [again] = build_urban_planning_signal_rows(sale, kept_rows=[kept])
        assert again["excerpt"] == kept["excerpt"] == "Servitude" + kept_end


def test_an_excerpt_without_a_name_keeps_its_text_and_its_key() -> None:
    text = "Servitude de passage au profit de la parcelle AB 12."
    sale = AuctionSale(source_name="licitor", source_url="https://example.test/vente-6", description=text)

    [row] = build_urban_planning_signal_rows(sale)

    assert (row["excerpt"], row["signal_key"]) == (text, "servitude_dd0992341b043544ac0c")

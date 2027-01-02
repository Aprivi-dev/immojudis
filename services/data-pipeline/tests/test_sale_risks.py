"""Les risques d'une vente, par mots ou par constats, selon ``DOCUMENT_FINDINGS_ENABLED`` (textes inventés)."""

from __future__ import annotations

from typing import Any

import pytest

from src.asset_normalization import RISK_PATTERNS, extract_risks, normalize_asset_features, score_again
from src.catalogue_readiness import assess_catalogue_readiness
from src.document_findings import SUBJECTS
from src.models import AuctionSale
from src.sale_risks import READING_KEY, SUBJECT_RISKS, risk_reading

WORDS = "Maison en bon état, occupée par un locataire. Présence d'amiante repérée dans la toiture du garage."


def _finding(subject: str, state: str = "present", detail: str | None = None, index: int | None = 2) -> dict[str, Any]:
    return {
        "subject": subject, "state": state, "detail": detail,
        "proofs": [{"document_index": index, "document_type": "pv_huissier", "quote": "PHRASE DE LA PIÈCE"}],
    }  # fmt: skip


def _sale(findings: list[dict[str, Any]] | None = None, *, description: str = WORDS) -> AuctionSale:
    sale = AuctionSale(
        source_name="source-essai", source_url="https://annonce.example/1", title="Maison", description=description,
        documents=[{"url": "https://pieces.example/1.pdf", "label": "PV descriptif"}],
    )  # fmt: skip
    sale.raw_payload[READING_KEY] = risk_reading("v1", findings)
    return sale


@pytest.fixture
def judged(monkeypatch):
    monkeypatch.setenv("DOCUMENT_FINDINGS_ENABLED", "true")


def _labels(sale: AuctionSale) -> dict[str, int]:
    return {risk["risk_label"]: risk["severity"] for risk in extract_risks(sale)}


def test_a_judged_risk_keeps_the_family_and_the_label_of_the_rule_by_words():
    labels = {(family, label) for family, patterns in RISK_PATTERNS.items() for label in patterns}
    assert {(family, label) for family, label, _ in SUBJECT_RISKS.values()} == labels
    assert set(SUBJECT_RISKS) <= set(SUBJECTS)


def test_off_the_words_decide(monkeypatch):
    monkeypatch.delenv("DOCUMENT_FINDINGS_ENABLED", raising=False)
    sale = _sale()
    del sale.raw_payload[READING_KEY]
    assert _labels(sale) == {"occupation": 5, "amiante": 3}
    normalize_asset_features(sale)
    assert "score_status" not in sale.raw_payload


def test_only_established_findings_are_risks(judged):
    findings = [
        _finding("dpe", detail="G"), _finding("desordres"), _finding("plomb", "absent"), _finding("termites", "to_check"),
        _finding("gaz"), _finding("servitude", detail="benefit"),
    ]  # fmt: skip
    assert _labels(_sale(findings)) == {"DPE": 2, "travaux": 4}


@pytest.mark.parametrize(
    "finding,severity", [(_finding("desordres", detail="severe"), 5), (_finding("servitude", detail="burden"), 2)]
)
def test_the_detail_sets_the_severity(judged, finding, severity):
    assert list(_labels(_sale([finding])).values()) == [severity]


def test_a_risk_never_quotes_the_document(judged):
    sale = normalize_asset_features(_sale([_finding("amiante"), _finding("occupation", index=None)]))
    [occupation, asbestos] = extract_risks(sale)
    assert (asbestos["evidence"], asbestos["evidence_json"]["document_type"]) == (None, "pv_huissier")
    assert (occupation["evidence"], occupation["evidence_json"]["document_type"]) == (None, "source_listing")
    assert "PHRASE" not in str(sale.raw_payload) + str(sale.score_factors)


def test_a_sale_that_carries_judged_risks_never_returns_to_the_words(monkeypatch):
    monkeypatch.delenv("DOCUMENT_FINDINGS_ENABLED", raising=False)
    assert _labels(_sale([_finding("plomb")])) == {"plomb": 3}
    unjudged = normalize_asset_features(_sale())
    assert (extract_risks(unjudged), unjudged.investment_score) == ([], None)


def test_an_unjudged_sale_has_no_risk_and_no_score(judged):
    sale = normalize_asset_features(_sale())
    assert extract_risks(sale) == []
    assert (sale.investment_score, sale.score_factors, sale.raw_payload["score_factors"]) == (None, [], [])
    assert sale.raw_payload["score_status"] == "risks_not_judged"
    assert sale.raw_payload.get("investment_analysis") is None
    assert sale.investment_summary == "Score non calculé : les risques de la vente n'ont pas été évalués."


def test_a_sale_read_without_any_problem_is_judged(judged):
    sale = normalize_asset_features(_sale([]))
    assert "score_status" not in sale.raw_payload
    assert {factor["factor_key"]: factor["reason"] for factor in sale.score_factors}["risques"] == (
        "aucun risque contextualisé retenu"
    )


def test_a_sale_not_judged_yet_is_not_less_reliable_for_it(judged):
    """La confiance et la version décident de la visibilité d'une vente et de la relecture de ses pièces."""
    unjudged, clean = (normalize_asset_features(_sale(findings, description="Maison")) for findings in (None, []))
    assert clean.score_confidence - unjudged.score_confidence < 0.06
    assert unjudged.score_version == clean.score_version is not None
    checks = [assess_catalogue_readiness(sale).factors["analysis"]["checks"][:2] for sale in (unjudged, clean)]
    assert checks[0] == checks[1]


def test_the_score_follows_a_new_reading(judged):
    sale = normalize_asset_features(_sale([]))
    before = sale.investment_score
    sale.raw_payload[READING_KEY] = risk_reading("v1", [_finding("amiante"), _finding("plomb")])
    score_again(sale)
    assert sale.investment_score == before - 6
    assert [risk["risk_label"] for risk in sale.raw_payload["asset_normalization"]["risks"]] == ["amiante", "plomb"]
    sale.raw_payload[READING_KEY] = risk_reading("v1", None)
    score_again(sale)
    assert (sale.investment_score, sale.raw_payload["score_status"]) == (None, "risks_not_judged")
    sale.raw_payload[READING_KEY] = risk_reading("v1", [])
    score_again(sale)
    assert sale.investment_score == before
    assert "score_status" not in sale.raw_payload

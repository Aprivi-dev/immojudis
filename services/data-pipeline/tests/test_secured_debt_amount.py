"""« Créance garantie : 120 000 € » : le montant d'une dette, jamais la mise à prix."""

import pytest

from src.information_agent_evidence_facts import _starting_price_facts
from src.normalize import extract_adjudication_price, extract_starting_price
from src.pdf_starting_price import _extract_starting_price_with_evidence


def _prices(text: str) -> tuple[object, object, list[object]]:
    document = _extract_starting_price_with_evidence(text)
    return (
        document and document["value"],
        extract_starting_price({"raw_text": text}),
        [fact.value for fact in _starting_price_facts(text, 1)],
    )


@pytest.mark.parametrize(
    "text",
    [
        "Créance garantie : 120 000 €",
        "Mise à prix à fixer. Créance garantie : 120 000 €",
        "Vente sur la mise à prix du cahier. L'adjudication aura lieu le mardi. Créance garantie : 120 000 €.",
        "Adjudication sur la mise à prix fixée au cahier. Créance garantie : 120 000 €.",
    ],
)
def test_a_secured_debt_is_not_a_price(text: str) -> None:
    assert _prices(text) == (None, None, [])
    assert extract_adjudication_price({"raw_text": text}) is None


@pytest.mark.parametrize(
    "text",
    [
        "Créance garantie : 120 000 €. Mise à prix : 50 000 €",
        "Mise à prix : 50 000 €. Créance garantie : 120 000 €",
    ],
)
def test_the_price_written_beside_the_debt_is_kept(text: str) -> None:
    assert _prices(text) == (50_000, 50_000, [50_000])


def test_a_debt_named_before_the_announcement_does_not_hide_the_price() -> None:
    text = "Adjudication à la requête du titulaire d'une créance, sur la mise à prix de 50 000 €."

    assert _prices(text) == (50_000, None, [50_000])

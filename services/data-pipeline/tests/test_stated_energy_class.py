"""Classe DPE écrite en toutes lettres, lue dans les annonces et dans les pièces (mêmes phrases dans ``dpe.test.ts``)."""

import pytest

from src.extraction_profiles import _energy_class_claims
from src.pdf_fact_extraction import _extract_energy_diagnostics_with_evidence


def _in_a_document(text: str) -> object:
    return (_extract_energy_diagnostics_with_evidence(text) or {}).get("dpe_class")


def _in_a_notice(text: str) -> object:
    return next((claim["value"] for claim in _energy_class_claims(text, {}) if claim["field"] == "dpe_class"), None)


@pytest.mark.parametrize("read", [_in_a_document, _in_a_notice])
@pytest.mark.parametrize(
    "text",
    [
        "Le DPE est de classe E.",
        "Le DPE est de classe E, C'est un logement ancien.",
        "DPE de classe E. Le locataire souhaite un DPE de classe C.",
        "DPE en classe E, GES C",
        "Classe énergétique : E",
        "Étiquette énergie E et étiquette climat C",
        "Étiquette énergétique : E",
    ],
)
def test_a_class_written_in_words_is_read(read, text: str) -> None:
    assert read(text) == "E"


@pytest.mark.parametrize("read", [_in_a_document, _in_a_notice])
@pytest.mark.parametrize(
    "text",
    [
        "Le DPE n'est pas de classe E.",
        "Le DPE serait de classe E.",
        "Le DPE est de classe E après travaux.",
        "Après travaux, étiquette énergie C.",
        "Objectif : étiquette énergie B.",
        "DPE de classe F ou G.",
        "Étiquette énergie : A à G",
        "Étiquette énergie A B C D E F G",
        "Étiquette énergie E. Étiquette énergie F.",
        "Étiquette énergie a été établie.",
        "Étiquette climat E",
        "Le DPE de l'appartement voisin est de classe E.",
        "Appartement voisin : étiquette énergie E",
        "Les logements dont le DPE est de classe G sont interdits à la location.",
        "Le locataire souhaite un DPE de classe C.",
        "DPE de classe C obligatoire en 2034.",
        "DPE C exigé en 2034.",
        "DPE : D. DPE de classe E pour l'annexe.",
    ],
)
def test_another_class_is_not_that_of_the_property(read, text: str) -> None:
    assert read(text) is None

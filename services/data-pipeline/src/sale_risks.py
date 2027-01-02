"""D'où viennent les lignes de risque d'une vente : des mots trouvés dans ses textes, ou des constats lus dans ses pièces.

Une seule condition, :func:`risks_come_from_findings` : l'interrupteur ``DOCUMENT_FINDINGS_ENABLED`` est allumé, ou la vente
porte déjà des risques jugés. Sinon, la règle par mots (``src.asset_normalization``) décide. Un risque jugé est un constat
« présent » (``src.document_findings``), et une vente qui n'est pas jugée n'a aucun risque tiré d'un texte. Ne pas avoir jugé
n'est pas « aucun risque » : :func:`risks_are_unjudged` le dit à la note, qui n'est alors pas calculée.

La vente porte les risques jugés dans ``raw_payload`` (:data:`READING_KEY`), comparés aux constats en vigueur par
``src.sale_risk_readings``. Ils ne citent pas la pièce : le rapport partagé, ouvert sans compte, recopie les risques.
"""

from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from typing import Any

from src.config import load_settings
from src.models import AuctionSale

READING_KEY = "risk_reading"
# ``score_status`` d'une vente sans note parce que ses risques ne sont pas jugés. Lu aussi par ``src/lib/pepite-input.ts``.
RISKS_NOT_JUDGED = "risks_not_judged"
# Chaque constat a sa phrase retrouvée dans la page et contrôlée par règle.
JUDGED_CONFIDENCE = 0.9
DETECTOR = "document_findings"
# Sujet d'un constat : famille et libellé du risque (ceux de ``asset_normalization.RISK_PATTERNS``), gravité. L'ordre est celui
# des lignes. Un sujet qui n'est pas ici (électricité, gaz, assainissement, péril, inondation) n'entre ni dans les risques ni
# dans la note.
SUBJECT_RISKS = {
    "occupation": ("legal", "occupation", 5),
    "servitude": ("legal", "servitude", 2),
    "copropriete": ("legal", "copropriété", 1),
    "amiante": ("physical", "amiante", 3),
    "plomb": ("physical", "plomb", 3),
    "termites": ("physical", "termites", 3),
    "dpe": ("physical", "DPE", 2),
    "desordres": ("physical", "travaux", 4),
}
# Un détail qui change la gravité ; ``None`` : ce n'est pas un risque.
_SEVERITY_OF_DETAIL = {("desordres", "severe"): 5, ("servitude", "benefit"): None}


def findings_are_enabled() -> bool:
    return bool(load_settings()["document_findings_enabled"])


def risks_come_from_findings(sale: AuctionSale) -> bool:
    """La vente décide avant l'environnement : un poste où la variable manque ne lui rend pas de risques tirés des mots."""
    return READING_KEY in sale.raw_payload or findings_are_enabled()


def risk_reading(version: str, findings: Iterable[Mapping[str, Any]] | None) -> dict[str, Any]:
    """Ce que la vente garde de ses constats en vigueur ; ``None`` : elle n'est pas jugée."""
    if findings is None:
        return {"version": version, "risks": None}
    present = {finding["subject"]: finding for finding in findings if finding["state"] == "present"}
    risks = []
    for subject in SUBJECT_RISKS:
        if subject not in present:
            continue
        finding = present[subject]
        severity = _SEVERITY_OF_DETAIL.get((subject, finding["detail"]), SUBJECT_RISKS[subject][2])
        if severity is None:
            continue
        proof = finding["proofs"][0]
        document_type = "source_listing" if proof["document_index"] is None else proof["document_type"]
        risks.append({"subject": subject, "severity": severity, "document_type": document_type})
    return {"version": version, "risks": risks}


def risks_are_unjudged(sale: AuctionSale) -> bool:
    """Les mots ne décident pas et la vente n'a pas de constats en vigueur : ne rien conclure sur ses risques."""
    return risks_come_from_findings(sale) and _reading(sale).get("risks") is None


def risk_occurrences(sale: AuctionSale, by_words: Callable[[], list[dict[str, Any]]]) -> list[dict[str, Any]]:
    """Les relevés dont se tirent les lignes de risque. Retirer la règle par mots, c'est retirer ``by_words`` et ses appelants."""
    if not risks_come_from_findings(sale):
        return by_words()
    reading = _reading(sale)
    return [_occurrence(sale.source_url, risk, reading["version"]) for risk in reading.get("risks") or ()]


def _reading(sale: AuctionSale) -> Mapping[str, Any]:
    reading = sale.raw_payload.get(READING_KEY)
    return reading if isinstance(reading, Mapping) else {}


def _occurrence(source_url: str, risk: Mapping[str, Any], version: str) -> dict[str, Any]:
    risk_type, label, _ = SUBJECT_RISKS[risk["subject"]]
    return {
        "source_url": source_url,
        "risk_type": risk_type,
        "risk_label": label,
        "severity": risk["severity"],
        "document_type": risk["document_type"],
        "excerpt": None,
        "confidence": JUDGED_CONFIDENCE,
        "detector": DETECTOR,
        "detector_version": version,
        "source_kind": "sale_text" if risk["document_type"] == "source_listing" else "pdf",
    }

import { asRecord } from "@/lib/guards";
import type { OccupancyAnalysis } from "@/lib/occupation-analysis";
import { isRiskAbout } from "@/lib/pipeline-risks";
import { RISK_TEXT_SOURCE } from "@/lib/sale-risk-texts";
import type { SaleRisk } from "@/lib/types";

/**
 * Un rapport s'exporte et se partage : il dit qu'un point est relevé sur l'occupation ou la copropriété, sans
 * reprendre la phrase de la pièce, qui peut parler d'un occupant ou d'un copropriétaire.
 */
export function withoutHouseholdQuotes(risks: SaleRisk[] | null | undefined): SaleRisk[] {
  return (risks ?? []).map((risk) =>
    isRiskAbout(risk, "occupation") || isRiskAbout(risk, "condominium")
      ? {
          ...risk,
          evidence: null,
          evidence_json: { ...asRecord(risk.evidence_json), excerpt: null },
          occurrences: risk.occurrences?.map((occurrence) => ({ ...occurrence, excerpt: null })),
        }
      : risk,
  );
}

/** L'analyse d'occupation garde son statut et la provenance de chaque indice, sans l'extrait tiré d'un risque. */
export function occupancyWithoutRiskQuotes(analysis: OccupancyAnalysis): OccupancyAnalysis {
  return {
    ...analysis,
    evidence: analysis.evidence.map((item) =>
      item.source === RISK_TEXT_SOURCE ? { ...item, excerpt: "" } : item,
    ),
  };
}

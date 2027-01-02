import type { SaleRisk } from "@/lib/types";

/**
 * Les sujets de `sale.risks` : clés `risk_label` de `RISK_PATTERNS` (`asset_normalization.py`) ;
 * `pipeline-risks.test.ts` lit ce fichier et tombe si la liste change. `risk_type` ne dit que la
 * famille (`legal` ou `physical`), jamais le sujet.
 */
export const PIPELINE_RISK_LABELS = {
  occupation: "occupation",
  easement: "servitude",
  condominium: "copropriété",
  asbestos: "amiante",
  lead: "plomb",
  termites: "termites",
  energy: "DPE",
  works: "travaux",
} as const;

/**
 * Gravité la plus haute que le pipeline donne aux travaux (`_works_severity`) : gros travaux, ruine,
 * insalubrité, dégât des eaux, infiltrations.
 */
export const MAJOR_WORKS_SEVERITY = 5;

export function isRiskAbout(
  risk: Pick<SaleRisk, "risk_label">,
  subject: keyof typeof PIPELINE_RISK_LABELS,
): boolean {
  return (
    typeof risk?.risk_label === "string" &&
    risk.risk_label.trim().toLocaleLowerCase("fr-FR") ===
      PIPELINE_RISK_LABELS[subject].toLocaleLowerCase("fr-FR")
  );
}

export function isMajorWorksRisk(risk: Pick<SaleRisk, "risk_label" | "severity">): boolean {
  return (
    isRiskAbout(risk, "works") &&
    typeof risk.severity === "number" &&
    risk.severity >= MAJOR_WORKS_SEVERITY
  );
}

import type { DocumentFinding, FindingSubject } from "@/lib/document-findings";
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

/** Le sujet de « Relevé dans l’annonce et les pièces » qui juge chaque risque (`SUBJECT_RISKS`, `sale_risks.py`). */
const JUDGED_BY: Record<keyof typeof PIPELINE_RISK_LABELS, FindingSubject> = {
  occupation: "occupation",
  easement: "servitude",
  condominium: "copropriete",
  asbestos: "amiante",
  lead: "plomb",
  termites: "termites",
  energy: "dpe",
  works: "desordres",
};

/** Vrai quand un constat cité juge le sujet de ce risque : c'est alors lui qui se montre. */
export function isRiskJudged(
  risk: Pick<SaleRisk, "risk_label">,
  findings: readonly Pick<DocumentFinding, "subject" | "proofs">[],
): boolean {
  return (Object.keys(JUDGED_BY) as (keyof typeof JUDGED_BY)[]).some(
    (subject) =>
      isRiskAbout(risk, subject) &&
      findings.some(
        (finding) => finding.subject === JUDGED_BY[subject] && finding.proofs.length > 0,
      ),
  );
}

/**
 * Gravité la plus haute que le pipeline donne aux travaux : gros travaux, ruine, insalubrité, dégât
 * des eaux, infiltrations (`_works_severity`), ou désordres graves (`sale_risks.py`).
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

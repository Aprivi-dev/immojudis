import { formatPrice } from "@/lib/format";
import { asRecord, numberValue } from "@/lib/guards";
import { describeReportSimulation, isCurrentReportSimulation } from "@/lib/report-simulation";
import { reportWording } from "./report-wording";
import { formatRenovationBudgetRange } from "./serialization";

/**
 * Ce que le plafond enregistré dit de ses frais et de ses travaux, pour le PDF, le dossier de
 * financement et la page partagée. Rien n'est calculé : un plafond enregistré sans la clé de ses
 * étapes ne permet pas de savoir ce qu'il compte, et n'ajoute aucune ligne.
 */

/** Les montants des étapes d'un plafond calculé, par clé (`bid-ceiling-engine.ts`). */
function keyedStepAmounts(ceiling: Record<string, unknown>): Map<string, number> {
  const steps = ceiling.available === true && Array.isArray(ceiling.steps) ? ceiling.steps : [];
  return new Map(
    steps.flatMap((step) => {
      const { key, amount } = asRecord(step);
      const value = numberValue(amount);
      return typeof key === "string" && value ? [[key, Math.abs(value)] as const] : [];
    }),
  );
}

/** Le prix sur lequel les frais et le coût complet enregistrés reposent : « à la mise à prix ». */
export function acquisitionCostBasis(ceiling: Record<string, unknown>): string {
  const { personalSimulation } = ceiling;
  return describeReportSimulation(personalSimulation) &&
    !isCurrentReportSimulation(personalSimulation)
    ? "au prix simulé"
    : `à la ${reportWording(ceiling.regime).referencePriceLower}`;
}

/** Travaux absents des étapes du plafond, alors que le rapport en donne un budget ; sinon `null`. */
export function worksNotDeductedNote(
  analysis: Record<string, unknown>,
  ceiling: Record<string, unknown>,
): string | null {
  const steps = keyedStepAmounts(ceiling);
  if (!steps.size || steps.has("works")) return null;
  const budget = formatRenovationBudgetRange(
    asRecord(asRecord(analysis.renovationAnalysis).budgetRange),
    " à ",
  );
  return budget ? `Travaux non déduits de ce montant (budget indicatif : ${budget})` : null;
}

/** Les postes que comprend le coût total au plafond, dans l'ordre où la page les cite. */
const COST_STEP_WORDS = [
  ["fees", "frais"],
  ["works", "travaux"],
  ["contingency", "imprévus"],
  ["release", "libération"],
  ["carrying", "portage"],
] as const;

/**
 * Les frais et le coût total enregistrés à l'enchère plafond (dossier de financement) ; `null` sans
 * l'étape des frais.
 */
export function ceilingCosts(
  ceiling: Record<string, unknown>,
): { fees: string; total: string | null } | null {
  const steps = keyedStepAmounts(ceiling);
  const fees = steps.get("fees");
  if (fees == null) return null;
  const at = `à ${reportWording(ceiling.regime).ceilingTermWithArticle}`;
  const total = numberValue(ceiling.targetTotalCost);
  const included = COST_STEP_WORDS.filter(([key]) => steps.has(key)).map(([, word]) => word);
  const list = [included.slice(0, -1).join(", "), included.at(-1)].filter(Boolean).join(" et ");
  return {
    fees: `${formatPrice(fees)} ${at}`,
    total:
      total != null && total > 0
        ? `Coût total maximal ${at}: ${formatPrice(total)}, ${list} compris`
        : null,
  };
}

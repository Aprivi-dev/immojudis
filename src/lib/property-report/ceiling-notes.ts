import { estimatedItemsLabel } from "@/lib/bid-ceiling-engine";
import { formatPrice } from "@/lib/format";
import { asRecord, numberValue, textValue } from "@/lib/guards";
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
  const range = asRecord(asRecord(analysis.renovationAnalysis).budgetRange);
  // Un bas de fourchette nul : le bien peut n'avoir besoin d'aucuns travaux.
  if ((numberValue(range.lowEur) ?? numberValue(range.lowPerM2)) === 0) return null;
  const budget = formatRenovationBudgetRange(range, " à ");
  return budget ? `Travaux non déduits du plafond (budget indicatif : ${budget})` : null;
}

/** Les postes du plafond qui viennent d'une valeur par défaut, sans leur montant ; `null` : aucun. */
export function estimatedFeesNote(ceiling: Record<string, unknown>): string | null {
  const items = (Array.isArray(ceiling.estimatedFees) ? ceiling.estimatedFees : [])
    .map(asRecord)
    .filter(({ label }) => textValue(label));
  if (!items.length) return null;
  return `${estimatedItemsLabel(items)} : ${items.map(({ label }) => textValue(label)).join(", ")}.`;
}

/** Les postes que comprend le budget total du plafond, dans l'ordre où la page les cite. */
const COST_STEP_WORDS = [
  ["fees", "frais"],
  ["works", "travaux"],
  ["contingency", "imprévus"],
  ["release", "libération (départ de l’occupant)"],
  ["carrying", "portage (charges et coût de l’argent)"],
] as const;

/**
 * Les frais à l'enchère plafond et le budget total enregistrés (dossier de financement) ; `null` sans
 * l'étape des frais. Le budget dépasse un peu la somme de ses postes (`bidRoundingText`).
 */
export function ceilingCosts(
  ceiling: Record<string, unknown>,
): { fees: string; budget: { amountEur: number; included: string } | null } | null {
  const steps = keyedStepAmounts(ceiling);
  const fees = steps.get("fees");
  if (fees == null) return null;
  const total = numberValue(ceiling.targetTotalCost);
  const included = COST_STEP_WORDS.filter(([key]) => steps.has(key)).map(([, word]) => word);
  const list = [included.slice(0, -1).join(", "), included.at(-1)].filter(Boolean).join(" et ");
  return {
    fees: `${formatPrice(fees)} à ${reportWording(ceiling.regime).ceilingTermWithArticle}`,
    budget: total != null && total > 0 ? { amountEur: total, included: list } : null,
  };
}

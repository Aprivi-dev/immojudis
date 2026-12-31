import { BID_STEP } from "@/lib/bid-ceiling-engine";
import { formatPrice } from "@/lib/format";
import { asRecord, numberValue } from "@/lib/guards";
import { reportWording } from "./report-wording";

/**
 * `ceiling.targetTotalCost` est le budget dont part le calcul du plafond, pas la somme du plafond et
 * de ses postes : l'enchère est ensuite arrondie vers le bas, l'addition tombe donc un peu en dessous.
 */
export const MAX_BUDGET_LABEL = "Budget total maximal";

/** L'arrondi du plafond enregistré, sans point final ; `null` : rien ne dit qu'il est arrondi. */
export function bidRoundingText(ceiling: Record<string, unknown>): string | null {
  const maxBid = ceiling.available === true ? numberValue(ceiling.maxBid) : null;
  return ceiling.version === 2 && maxBid != null && maxBid % BID_STEP === 0
    ? `${reportWording(ceiling.regime).ceilingTermWithArticle} est arrondie aux ${formatPrice(BID_STEP)} inférieurs`
    : null;
}

const AFTER_BUDGET_KEYS = new Set([
  "fees",
  "works",
  "ceiling",
  "contingency",
  "release",
  "carrying",
]);

/**
 * La somme du plafond et des postes que le calcul retire du budget ; `null` quand elle ne serait pas
 * juste : un poste sans montant ou inconnu, ou un écart au budget que l'arrondi n'explique pas.
 */
export function ceilingTotal(ceiling: Record<string, unknown>): number | null {
  const maxBid = ceiling.available === true ? numberValue(ceiling.maxBid) : null;
  const budget = numberValue(ceiling.targetTotalCost);
  const steps = Array.isArray(ceiling.steps) ? ceiling.steps.map(asRecord) : [];
  const start = steps.findIndex(({ key }) => key === "budget");
  if (!maxBid || budget == null || start < 0) return null;
  let total = maxBid;
  for (const { key, amount } of steps.slice(start + 1)) {
    const value = numberValue(amount);
    if (value == null || typeof key !== "string" || !AFTER_BUDGET_KEYS.has(key)) return null;
    if (key !== "ceiling") total += Math.abs(value);
  }
  // Un pas d'enchère de plus, avec ses frais, dépasserait le budget ; 2 € pour les arrondis des postes.
  const step = BID_STEP * (total / maxBid);
  return total <= budget + 2 && budget - total <= step + 2 ? total : null;
}

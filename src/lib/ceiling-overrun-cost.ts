// Ce que coûte réellement une enchère au-dessus du plafond : l'écart entre le coût total de
// l'opération au plafond et au plafond plus un pas, avec les hypothèses de l'utilisateur. Les frais
// ne suivent pas le prix en ligne droite (tranches des émoluments) : le moteur (`evaluateBid`) est
// appelé aux deux prix, jamais remplacé par un taux.
import {
  BID_STEP,
  evaluateBid,
  type CeilingHypotheses,
  type CeilingPlan,
} from "@/lib/bid-ceiling-engine";

/**
 * Les pas possibles, du plus grand au plus petit. Le dernier est l'arrondi du plafond lui-même
 * (`BID_STEP`) : un pas plus fin ne se lirait pas sur un plafond arrondi.
 */
const OVERRUN_STEPS = [10_000, 5_000, 2_000, 1_000, BID_STEP] as const;
/**
 * Un pas ne dépasse pas le cinquième du plafond (20 %) : 10 000 € sur un plafond de 30 000 € serait
 * hors d'échelle.
 */
const STEP_SHARE_DIVISOR = 5;

/** Le plus grand pas rond qui ne dépasse pas 20 % du plafond (`BID_STEP` au plus petit). */
export function overrunStep(maxBid: number): number {
  return (
    OVERRUN_STEPS.find((step) => step * STEP_SHARE_DIVISOR <= maxBid) ??
    OVERRUN_STEPS[OVERRUN_STEPS.length - 1]
  );
}

/**
 * Le coût d'un dépassement se lit seulement sur un plafond chiffré, assez haut pour que le plus
 * petit pas reste à l'échelle (20 % au plus), et pas sous le prix de départ connu (mise à prix ou
 * première offre) : là, le plafond ne tient déjà pas à ce prix et la ligne parlerait d'un prix que
 * la vente n'atteint pas. Le planificateur lit la même règle pour ne pas réserver la place du bloc.
 */
export function overrunCostShown(
  plan: Pick<CeilingPlan, "available" | "reachable" | "maxBid" | "startingPriceGap">,
): boolean {
  return (
    plan.available &&
    plan.reachable &&
    BID_STEP * STEP_SHARE_DIVISOR <= plan.maxBid &&
    (plan.startingPriceGap == null || plan.startingPriceGap >= 0)
  );
}

export type CeilingOverrunCost = {
  /** L'écart d'enchère : le plafond, puis le plafond plus ce pas. */
  step: number;
  /** Coût total de l'opération en plus (`totalCost` du moteur aux deux prix) : prix, frais, portage. */
  total: number;
  /** Frais de la vente en plus (droits, émoluments, frais proportionnels du régime). */
  fees: number;
  /** Coût de l'argent en plus pendant le portage. */
  financing: number;
};

/** `null` quand `overrunCostShown` est faux (plafond absent, trop petit ou sous le prix de départ). */
export function ceilingOverrunCost(
  h: CeilingHypotheses,
  plan: CeilingPlan,
): CeilingOverrunCost | null {
  if (!overrunCostShown(plan)) return null;
  const step = overrunStep(plan.maxBid);
  const atCeiling = evaluateBid(h, plan, plan.maxBid);
  const above = evaluateBid(h, plan, plan.maxBid + step);
  const total = above.totalCost - atCeiling.totalCost;
  const financing = above.financing - atCeiling.financing;
  // Les frais sont le reste : les lignes du détail font le total par construction, sans écart
  // d'arrondi. Le reste vaut l'écart des frais arrondis à l'euro (seuls termes non entiers du coût
  // total), positif puisque chaque frais croît avec le prix.
  return { step, total, fees: total - step - financing, financing };
}

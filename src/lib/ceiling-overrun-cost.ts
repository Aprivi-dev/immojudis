// Ce que coûte réellement une enchère au-dessus du plafond : l'écart entre le coût total de
// l'opération au plafond et au plafond plus un pas, avec les hypothèses de l'utilisateur. Les frais
// ne suivent pas le prix en ligne droite (tranches des émoluments) : le moteur (`evaluateBid`) est
// appelé aux deux prix, jamais remplacé par un taux.
import { evaluateBid, type CeilingHypotheses, type CeilingPlan } from "@/lib/bid-ceiling-engine";

/**
 * Les pas possibles, du plus grand au plus petit. Le dernier (500 €) est l'arrondi du plafond
 * lui-même : un pas plus fin ne se lirait pas sur un plafond arrondi aux 500 €.
 */
const OVERRUN_STEPS = [10_000, 5_000, 2_000, 1_000, 500] as const;
/** Part du plafond qu'un pas ne dépasse pas : 10 000 € sur un plafond de 30 000 € serait hors d'échelle. */
const MAX_STEP_SHARE = 0.2;

/** Le plus grand pas rond qui ne dépasse pas 20 % du plafond (500 € au plus petit). */
export function overrunStep(maxBid: number): number {
  return (
    OVERRUN_STEPS.find((step) => step <= maxBid * MAX_STEP_SHARE) ??
    OVERRUN_STEPS[OVERRUN_STEPS.length - 1]
  );
}

export type CeilingOverrunCost = {
  /** L'enchère plafond, puis l'enchère au-dessus d'elle. */
  ceiling: number;
  step: number;
  /** Coût total de l'opération en plus (`totalCost` du moteur aux deux prix) : prix, frais, portage. */
  total: number;
  /** Frais de la vente en plus (droits, émoluments, frais proportionnels du régime). */
  fees: number;
  /** Coût de l'argent en plus pendant le portage. */
  financing: number;
};

/** `null` sans plafond chiffré (donnée manquante, aucune enchère rentable). */
export function ceilingOverrunCost(
  h: CeilingHypotheses,
  plan: CeilingPlan,
): CeilingOverrunCost | null {
  if (!plan.available || !plan.reachable) return null;
  const step = overrunStep(plan.maxBid);
  const atCeiling = evaluateBid(h, plan, plan.maxBid);
  const above = evaluateBid(h, plan, plan.maxBid + step);
  return {
    ceiling: plan.maxBid,
    step,
    total: above.totalCost - atCeiling.totalCost,
    fees:
      Math.round(above.fees.acquisitionFeesTotal) - Math.round(atCeiling.fees.acquisitionFeesTotal),
    financing: above.financing - atCeiling.financing,
  };
}

import { buildCeilingHypotheses } from "@/lib/bid-ceiling-defaults";
import { computeCeilingPlan, evaluateBid } from "@/lib/bid-ceiling-engine";
import { EXAMPLE_SALE_RECORDS, exampleCeilingChoices } from "@/lib/example-sale";

const NOTCH = 1_000;
/** Crans du curseur : de la mise à prix à 85 000 € de plus, bien au-delà du plafond. */
const NOTCHES = 85;

/**
 * L'exemple fictif de Bordeaux tel que l'accueil le raconte (points du premier écran, balance).
 * Calculé avec le moteur et les choix de `/annonce-exemple`, jamais recopié : les deux pages ne
 * peuvent pas se contredire. Réservé au serveur : les composants animés reçoivent le résultat.
 */
export function homeExample() {
  const { sale, marketEstimate } = EXAMPLE_SALE_RECORDS.bordeaux;
  const hypotheses = buildCeilingHypotheses(
    sale,
    marketEstimate,
    exampleCeilingChoices("bordeaux"),
  );
  const plan = computeCeilingPlan(hypotheses);
  const startingPrice = sale.starting_price_eur ?? 0;
  return {
    city: sale.city ?? "",
    surfaceM2: sale.app_surface_m2 ?? 0,
    startingPrice,
    marketValue: plan.valueAfterWorks,
    /** Travaux, imprévus compris. */
    works: plan.worksTotal,
    /** Libération du bien et charges jusqu'à la revente ou la location. */
    holding: plan.releaseCost + plan.carryingFixed + plan.financingAtMaxBid,
    fees: Math.round(plan.feesAtMaxBid.acquisitionFeesTotal),
    safetyMargin: plan.marginAmount,
    ceiling: plan.maxBid,
    maxTotalCost: plan.budget,
    /** Un cran du curseur de la balance, et la valeur d'un point dans le premier écran (euros). */
    notch: NOTCH,
    /** Coût total de l'opération à chaque cran du curseur, depuis la mise à prix. */
    totalCosts: Array.from({ length: NOTCHES + 1 }, (_, index) =>
      Math.round(evaluateBid(hypotheses, plan, startingPrice + index * NOTCH).totalCost),
    ),
  };
}

export type HomeExample = ReturnType<typeof homeExample>;

import { currentFilterValue } from "@/lib/legacy-filter-values";
import { activeMinYield } from "@/lib/min-yield";
import { occupancyClass } from "@/lib/occupancy-status";

/**
 * Le critère « rendement minimal » de la recherche et des alertes, et ce qu'il écarte
 * (`rentalYieldWithheldReason`). Module léger : ces écrans n'ont pas à charger le calcul du rendement.
 */
export const YIELD_CRITERIA_SCOPE_SHORT = "hors biens occupés";
export const YIELD_CRITERIA_SCOPE = `${YIELD_CRITERIA_SCOPE_SHORT} (les biens loués restent inclus)`;

/** Pourquoi un rendement minimal et cette occupation ne donnent aucune vente, ou `null`. */
export function yieldOccupancyConflict(
  minYield: number | null | undefined,
  occupancy: string | null | undefined,
): string | null {
  return activeMinYield(minYield) != null &&
    occupancy &&
    occupancyClass(currentFilterValue(occupancy)) === "occupied"
    ? "Aucune vente ne peut correspondre à «\u00a0Occupé\u00a0» avec un rendement minimal\u00a0: le rendement d’un bien occupé n’est pas estimé."
    : null;
}

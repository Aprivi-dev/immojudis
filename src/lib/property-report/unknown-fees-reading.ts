import { auctionCostState, summaryWithoutSimulatedFees } from "@/lib/auction-cost-analysis";
import { checklistProgress } from "@/lib/audience-readiness-analysis";
import { asRecord, numberValue, textValue } from "@/lib/guards";
import { computeRentabilityScore, UNKNOWN_FEES_REASON } from "@/lib/profitability";
import { NO_CEILING_REGIME_REASON } from "./ceiling-snapshot";
import { patched } from "./market-snapshot-reading";
import { withoutCeilingInstructions } from "./no-ceiling-wording";
import { opportunitySummaryWithoutFees } from "./serialization";

/**
 * Le plafond enregistré dit que la vente n'a pas de régime de frais. Un rapport antérieur aux régimes
 * n'a pas de clé `regime` : ses frais sont ceux du tribunal. Un régime fermé depuis reste écrit.
 */
function hasNoFeeRegime(ceiling: Record<string, unknown>): boolean {
  return ceiling.regime === null || ceiling.reason === NO_CEILING_REGIME_REASON;
}

/**
 * L'analyse d'une vente sans régime de frais, telle que le PDF et la page partagée la rendent : ni
 * frais, ni coût complet, ni rendement (un rapport enregistré peut en porter, au barème du tribunal),
 * aucun point « Enchère plafond » à compléter ni consigne qui renvoie à son calcul.
 * `acquisitionCosts.unknownFeesReason` dit pourquoi.
 */
export function analysisForUnknownFees(
  analysis: Record<string, unknown>,
  ceiling: Record<string, unknown>,
): Record<string, unknown> {
  if (!hasNoFeeRegime(ceiling)) return analysis;
  return withoutCeilingInstructions({
    ...analysis,
    ...patched(analysis, "opportunity", (opportunity) => ({
      ...opportunity,
      summary: opportunitySummaryWithoutFees(textValue(opportunity.summary)),
      grossYieldPct: null,
      rentReference: null,
      rentabilityScore: {
        ...computeRentabilityScore({ surface: null, price: null, acquisition: null }),
        assumptions: asRecord(opportunity.rentabilityScore).assumptions,
      },
      acquisitionCosts: {
        ...asRecord(opportunity.acquisitionCosts),
        acquisitionFeesTotal: null,
        acquisitionFeesPct: null,
        totalCost: null,
        totalCostPerM2: null,
        fpt: null,
        unknownFeesReason: UNKNOWN_FEES_REASON,
      },
    })),
    ...patched(analysis, "auctionCostAnalysis", (costs) => ({
      ...costs,
      ...auctionCostState({
        estimatedFeesEur: null,
        consignation: numberValue(asRecord(costs.consignation).amountEur) ? {} : null,
        sourceFeeSignals: listOf(costs.sourceFeeSignals),
        paymentTerms: listOf(costs.paymentTerms),
      }),
      estimatedFeesEur: null,
      estimatedFeesPct: null,
      totalCostAtStartingPriceEur: null,
      totalCostAtSimulatedPriceEur: null,
      emolumentsTtcEur: null,
      registrationDutiesEur: null,
      forfaitFraisPoursuiteEur: null,
      summary: summaryWithoutSimulatedFees(textValue(costs.summary) ?? ""),
    })),
    ...patched(analysis, "audienceReadinessAnalysis", (preparation) => {
      const saved = listOf(preparation.checklist).map(asRecord);
      const checklist = saved.filter((item) => !isCeilingPoint(item));
      if (checklist.length === saved.length) return preparation;
      const items = checklist.map((item) => ({
        ...item,
        action: typeof item.action === "string" ? item.action : "",
      }));
      return {
        ...preparation,
        checklist,
        ...checklistProgress(items as unknown as Parameters<typeof checklistProgress>[0], {
          dated: preparation.status !== "missing_date",
          daysUntilAudience: numberValue(preparation.daysUntilAudience),
        }),
      };
    }),
  });
}

/** Le point du plafond, à sa clé ou, dans un rapport sans clé, à son libellé. */
function isCeilingPoint({ key, label }: Record<string, unknown>): boolean {
  return key ? key === "bid_ceiling" : label === "Enchère plafond";
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

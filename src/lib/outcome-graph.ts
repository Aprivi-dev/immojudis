import { clamp } from "@/lib/guards";

type OutcomeGraphHorizon = "T-30" | "T-14" | "T-7" | "T-1" | "T-2h";

export type OutcomeGraphConfidenceLabel = "faible" | "moyen" | "élevé";

export type OutcomeGraphQuantiles = {
  p10Cents: number;
  p50Cents: number;
  p90Cents: number;
};

export type OutcomeGraphProbability = number | null;

export type OutcomeGraphSaleContext = {
  saleId: string;
  roundId?: string | null;
  predictionId?: string | null;
  snapshotId?: string | null;
  startingPriceCents: number | null;
  effectiveStartingPriceCents?: number | null;
  marketValueCents: number | null;
  generatedAt?: string;
  horizon?: OutcomeGraphHorizon;
  modelVersion?: string;
};

export type OutcomeGraphPressureComponent = {
  key: "discount" | "adjudication" | "qualified_demand" | "history" | "liquidity";
  label: string;
  score: number | null;
  weight: number;
};

export type OutcomeGraphForecast = {
  saleId: string;
  roundId: string | null;
  predictionId: string | null;
  snapshotId: string | null;
  status: "ready" | "insufficient_data";
  generatedAt: string | null;
  horizon: OutcomeGraphHorizon | null;
  modelVersion: string | null;
  cohort: {
    id: string;
    label: string;
    level:
      | "tribunal_procedure_type_occupation_discount"
      | "tribunal_procedure_type"
      | "region_procedure_type"
      | "national_procedure_type"
      | "national_property_type"
      | "national";
    periodStart: string;
    periodEnd: string;
  } | null;
  marketValueCents: number | null;
  startingPriceCents: number | null;
  effectiveStartingPriceCents: number | null;
  flow: {
    heldProbability: OutcomeGraphProbability;
    postponedProbability: OutcomeGraphProbability;
    cancelledOrNotRequestedProbability: OutcomeGraphProbability;
    adjudicatedIfHeldProbability: OutcomeGraphProbability;
    noBidIfHeldProbability: OutcomeGraphProbability;
  };
  initialPrice: OutcomeGraphQuantiles | null;
  /**
   * `surenchereProbability` et `ceiling` sont gardés pour le contrat public v1 (`openapi.yaml`, qui
   * les déclare requis) : ne pas les retirer sans le préavis prévu par sa politique de
   * versionnement. `ceiling` est toujours `null`. L'écran ne lit ni l'un ni l'autre.
   */
  surenchereProbability: OutcomeGraphProbability;
  finalPrice: OutcomeGraphQuantiles | null;
  ceiling: {
    amountCents: number;
    finalPriceBelowOrEqualIfAdjudicatedProbability: number;
    adjudicationAndFinalPriceBelowOrEqualProbability: number;
  } | null;
  pressure: {
    score: number;
    label: "faible" | "modérée" | "élevée";
    coverage: number;
    components: OutcomeGraphPressureComponent[];
  } | null;
  confidence: {
    label: OutcomeGraphConfidenceLabel;
    score: number;
    sampleSize: number;
    tribunalSampleSize: number;
  } | null;
  delays: {
    heldWithin30DaysProbability: OutcomeGraphProbability;
    heldWithin60DaysProbability: OutcomeGraphProbability;
    resultKnownWithin48HoursProbability: OutcomeGraphProbability;
    finalityKnownWithin15DaysProbability: OutcomeGraphProbability;
    newRoundWithin4MonthsAfterSurenchereProbability: OutcomeGraphProbability;
  } | null;
  explanationFactors: Array<{
    label: string;
    detail: string;
    direction: "up" | "down" | "neutral";
  }>;
  limitations: string[];
  refusalReason: string | null;
};

export function buildOutcomeGraphRefusal(
  context: OutcomeGraphSaleContext,
  refusalReason: string,
  limitations: string[] = [],
): OutcomeGraphForecast {
  return {
    saleId: context.saleId,
    roundId: context.roundId ?? null,
    predictionId: context.predictionId ?? null,
    snapshotId: context.snapshotId ?? null,
    status: "insufficient_data",
    generatedAt: validIsoDate(context.generatedAt) ? context.generatedAt! : null,
    horizon: context.horizon ?? null,
    modelVersion: context.modelVersion ?? null,
    cohort: null,
    marketValueCents: nullableMoney(context.marketValueCents),
    startingPriceCents: nullableMoney(context.startingPriceCents),
    effectiveStartingPriceCents: nullableMoney(
      context.effectiveStartingPriceCents ?? context.startingPriceCents,
    ),
    flow: {
      heldProbability: null,
      postponedProbability: null,
      cancelledOrNotRequestedProbability: null,
      adjudicatedIfHeldProbability: null,
      noBidIfHeldProbability: null,
    },
    initialPrice: null,
    surenchereProbability: null,
    finalPrice: null,
    ceiling: null,
    pressure: null,
    confidence: null,
    delays: null,
    explanationFactors: [],
    limitations: [refusalReason, ...limitations],
    refusalReason,
  };
}

/**
 * Où se place un plafond par rapport aux trois repères estimés du prix définitif (n° 58). Seule la
 * position est donnée, jamais une probabilité : aucune lecture du plafond n'a encore été comparée à
 * des résultats réels.
 */
export type ForecastRangePosition =
  | "below_range"
  | "lower_half"
  | "at_median"
  | "upper_half"
  | "above_range";

export function ceilingPositionInForecastRange(
  quantiles: OutcomeGraphQuantiles,
  ceilingCents: number,
): ForecastRangePosition {
  if (ceilingCents < quantiles.p10Cents) return "below_range";
  if (ceilingCents < quantiles.p50Cents) return "lower_half";
  if (ceilingCents === quantiles.p50Cents) return "at_median";
  if (ceilingCents <= quantiles.p90Cents) return "upper_half";
  return "above_range";
}

export function roundProbabilityToFivePercent(value: number): number {
  return Math.round(clamp(value, 0, 1) * 20) / 20;
}

function nullableMoney(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function validIsoDate(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(new Date(value).getTime());
}

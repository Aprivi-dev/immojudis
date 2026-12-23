import type { MarketPropertySegment } from "@/lib/market-estimation-engine";
import { loadActiveValuationModel } from "@/lib/valuation-model-registry";
import { round } from "@/lib/rounding";
import {
  predictWithValuationModel,
  type ValuationModelInput,
} from "@/lib/valuation-model-prediction";

type SupportedSegment = Exclude<MarketPropertySegment, "unsupported">;

export type HybridValuationInput = ValuationModelInput & {
  segment: SupportedSegment;
  comparableMedianPricePerM2: number;
  comparableP10PricePerM2: number;
  comparableP90PricePerM2: number;
};

export type HybridValuationResult = {
  modelVersionId: string;
  modelVersion: string;
  p10PricePerM2: number;
  p50PricePerM2: number;
  p90PricePerM2: number;
  modelWeight: number;
  /**
   * Pas de couverture annoncée (`coverageTarget` du modèle seul : 0,8) : la fourchette servie mélange le
   * modèle et les comparables, et la couverture de ce mélange n'est pas mesurée (n° 21). Elle est donc
   * présentée comme une « fourchette indicative » à l'écran, jamais comme un intervalle à 80 %.
   */
  calibrationMethod: string;
  rawModelPrediction: {
    p10PricePerM2: number;
    p50PricePerM2: number;
    p90PricePerM2: number;
  };
};

export async function applyActiveHybridModel(
  input: HybridValuationInput,
): Promise<HybridValuationResult | null> {
  const model = await loadActiveValuationModel(input.segment);
  if (!model || model.framework !== "lightgbm_quantile") return null;
  const prediction = predictWithValuationModel(model, input);
  if (!prediction) return null;

  const modelWeight = resolveModelWeight(input.comparableQualityScore, model.training_metrics);
  const p50 = geometricBlend(
    input.comparableMedianPricePerM2,
    prediction.p50PricePerM2,
    modelWeight,
  );
  const p10 = Math.min(
    p50,
    geometricBlend(input.comparableP10PricePerM2, prediction.p10PricePerM2, modelWeight),
  );
  const p90 = Math.max(
    p50,
    geometricBlend(input.comparableP90PricePerM2, prediction.p90PricePerM2, modelWeight),
  );

  return {
    modelVersionId: model.id,
    modelVersion: model.version,
    p10PricePerM2: Math.round(p10),
    p50PricePerM2: Math.round(p50),
    p90PricePerM2: Math.round(p90),
    modelWeight: round(modelWeight, 2),
    calibrationMethod: prediction.calibrationMethod,
    rawModelPrediction: {
      p10PricePerM2: prediction.p10PricePerM2,
      p50PricePerM2: prediction.p50PricePerM2,
      p90PricePerM2: prediction.p90PricePerM2,
    },
  };
}

function resolveModelWeight(qualityScore: number, metrics: unknown): number {
  const metricMap =
    metrics && typeof metrics === "object" ? (metrics as Record<string, unknown>) : {};
  const testMape = finiteNumber(metricMap.test_mape_pct);
  const qualityWeight = qualityScore >= 78 ? 0.35 : qualityScore >= 58 ? 0.45 : 0.6;
  if (testMape == null) return qualityWeight;
  const performanceAdjustment = Math.max(-0.12, Math.min(0.08, (16 - testMape) / 100));
  const performanceCap = testMape >= 35 ? 0.3 : testMape >= 25 ? 0.45 : 0.7;
  return Math.max(0.2, Math.min(performanceCap, qualityWeight + performanceAdjustment));
}

function geometricBlend(comparable: number, model: number, modelWeight: number): number {
  const comparableWeight = 1 - modelWeight;
  return Math.exp(Math.log(comparable) * comparableWeight + Math.log(model) * modelWeight);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

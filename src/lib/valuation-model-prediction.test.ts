import { describe, expect, it } from "vitest";
import { predictWithValuationModel } from "@/lib/valuation-model-prediction";

/** 2 000 €/m² quand la variable est sous le seuil, 4 000 au-dessus, 3 000 quand elle manque. */
function modelSplitOn(feature: string, threshold: number) {
  const missingFirst = {
    split_feature: 0,
    threshold: -1_000,
    decision_type: "<=",
    default_left: true,
    left_child: { leaf_value: Math.log(3_000) },
    right_child: {
      split_feature: 0,
      threshold,
      decision_type: "<=",
      left_child: { leaf_value: Math.log(2_000) },
      right_child: { leaf_value: Math.log(4_000) },
    },
  };
  const dump = { tree_info: [{ tree_structure: missingFirst }] };
  return {
    training_metrics: { comparison: { served_interval_coverage_pct: 78 } },
    artifact: {
      format: "lightgbm-json-v1",
      target: "log_price_per_m2",
      featureNames: [feature],
      models: { p10: dump, p50: dump, p90: dump },
      localMarket: {
        formatVersion: 1,
        algorithm: { minSample: 5, spreadMultiplier: 2.5, spreadFloor: 0.05, sampleSizeCap: 100 },
        resolutions: [9],
        fallback: { mean: 8.1, spread: 0.9 },
        cells: {},
      },
    },
  };
}

const house = {
  surfaceM2: 110,
  landSurfaceM2: 420 as number | null,
  roomsCount: 5,
  latitude: 48.8566,
  longitude: 2.3522,
  comparableSampleSize: 20,
  comparableQualityScore: 70,
  annualMarketTrendPct: 0,
  radiusM: 1_000,
};

describe("variables du modèle, comme à l'entraînement", () => {
  // Chaque seuil est entre log(x) et log1p(x) : avec log1p, le prix serait de 4 000.
  it("prend le logarithme de la surface", () => {
    const model = modelSplitOn("log_surface_m2", (Math.log(110) + Math.log1p(110)) / 2);
    expect(predictWithValuationModel(model, house)?.p50PricePerM2).toBe(2_000);
  });

  it("prend le logarithme du terrain d'une maison, absent quand le terrain est inconnu", () => {
    const model = modelSplitOn("log_land_surface_m2", (Math.log(420) + Math.log1p(420)) / 2);
    expect(predictWithValuationModel(model, house)?.p50PricePerM2).toBe(2_000);
    const unknownLand = predictWithValuationModel(model, { ...house, landSurfaceM2: null });
    expect(unknownLand?.p50PricePerM2).toBe(3_000);
  });
});

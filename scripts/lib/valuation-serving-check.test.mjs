import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { assertServableModel } from "./valuation-serving-check.mjs";

/** Un arbre lisible seulement quand le logarithme de la surface est au plus 4,02. */
function tree(leafValue) {
  return {
    tree_info: [
      {
        tree_structure: {
          split_feature: 0,
          threshold: 4.02,
          decision_type: "<=",
          left_child: { leaf_value: leafValue },
          right_child: {},
        },
      },
    ],
  };
}

function model(overrides = {}) {
  return {
    segment: "apartment",
    version: "v1",
    training_metrics: { comparison: { served_interval_coverage_pct: 78 } },
    artifact: {
      format: "lightgbm-json-v1",
      target: "log_price_per_m2",
      featureNames: ["log_surface_m2"],
      models: { p10: tree(8), p50: tree(8.5), p90: tree(9) },
      localMarket: {
        formatVersion: 1,
        algorithm: { minSample: 5, spreadMultiplier: 2.5, spreadFloor: 0.05, sampleSizeCap: 100 },
        resolutions: [9],
        fallback: { mean: 8.1, spread: 0.9 },
        cells: {},
      },
    },
    ...overrides,
  };
}

describe("lot de valorisation essayé comme au service", () => {
  // log(55) = 4,007 et log1p(55) = 4,025 : avec log1p, aucun prix ne sortirait.
  it("calcule le logarithme de la surface comme le service", () => {
    expect(() => assertServableModel(model())).not.toThrow();
  });

  it("refuse un lot sans la couverture mesurée par la porte", () => {
    expect(() => assertServableModel(model({ training_metrics: { test_mape_pct: 12 } }))).toThrow(
      /would not use apartment\/v1/,
    );
  });

  it("refuse un lot sans export du marché local", () => {
    const artifact = { ...model().artifact, localMarket: undefined };
    expect(() => assertServableModel(model({ artifact }))).toThrow(/localMarket/);
  });
});

describe("scripts/publish-valuation-models.mjs", () => {
  // Lancé par Node seul, sans l'alias `@/` : un import non relatif dans ces modules casse la publication.
  it("se charge et s'arrête sans lot à publier", () => {
    const script = fileURLToPath(new URL("../publish-valuation-models.mjs", import.meta.url));
    const output = execFileSync(process.execPath, [script, "--force", "--validate-only"], {
      encoding: "utf8",
    });
    expect(output).toMatch(/No deployment artifacts to publish|Validated /);
  });
});

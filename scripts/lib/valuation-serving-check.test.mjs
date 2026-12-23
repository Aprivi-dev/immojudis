import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertServableModel } from "./valuation-serving-check.mjs";

/** L'essai (un appartement de 55 m²) suit la branche de gauche ; `right` n'est vue que par le parcours complet. */
function tree(leafValue, right = { leaf_value: leafValue }) {
  return {
    tree_info: [
      {
        tree_structure: {
          split_feature: 0,
          threshold: 100,
          decision_type: "<=",
          left_child: { leaf_value: leafValue },
          right_child: right,
        },
      },
    ],
  };
}

function artifact(overrides = {}) {
  return {
    format: "lightgbm-json-v1",
    target: "log_price_per_m2",
    featureNames: ["surface_m2"],
    models: { p10: tree(8), p50: tree(8.5), p90: tree(9) },
    localMarket: {
      formatVersion: 1,
      algorithm: { minSample: 5, spreadMultiplier: 2.5, spreadFloor: 0.05, sampleSizeCap: 100 },
      resolutions: [9],
      fallback: { mean: 8.1, spread: 0.9 },
      cells: {},
    },
    ...overrides,
  };
}

function model(overrides = {}) {
  return {
    segment: "apartment",
    version: "v1",
    training_metrics: { comparison: { served_interval_coverage_pct: 78 } },
    artifact: artifact(),
    ...overrides,
  };
}

const withoutLocalMarket = artifact({ localMarket: undefined });

describe("lot de valorisation essayé comme au service", () => {
  it("accepte un lot que le service utilise", () => {
    expect(() => assertServableModel(model())).not.toThrow();
  });

  it("refuse un lot sans la couverture mesurée par la porte", () => {
    expect(() => assertServableModel(model({ training_metrics: { test_mape_pct: 12 } }))).toThrow(
      /would not use apartment\/v1/,
    );
  });

  it("refuse un lot sans export du marché local", () => {
    const refused = model({ artifact: withoutLocalMarket });
    expect(() => assertServableModel(refused)).toThrow(/localMarket/);
  });

  const leaf = { leaf_value: 9 };
  const split = { split_feature: 0, threshold: 200, left_child: leaf, right_child: leaf };
  it.each([
    ["un nœud vide", {}],
    ["un enfant manquant", { ...split, right_child: undefined }],
    ["une décision inconnue", { ...split, decision_type: "==" }],
    ["un seuil illisible", { ...split, threshold: "x" }],
    ["une variable absente", { ...split, split_feature: undefined }],
  ])("refuse un arbre où une branche que l'essai ne suit pas a %s", (_case, right) => {
    const models = { p10: tree(8), p50: tree(8.5), p90: tree(9, right) };
    expect(() => assertServableModel(model({ artifact: artifact({ models }) }))).toThrow(
      /unreadable node/,
    );
  });
});

describe("scripts/publish-valuation-models.mjs", () => {
  const repository = fileURLToPath(new URL("../../", import.meta.url));
  let root;

  // Le script lit `deployment/valuation-models/` à côté de lui : il est lancé dans une copie, par Node seul. Un
  // import en `@/` dans les modules qu'il charge casse la publication, donc ces tests.
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "valuation-publication-"));
    for (const path of ["package.json", "scripts/lib", "scripts/publish-valuation-models.mjs"]) {
      cpSync(join(repository, path), join(root, path), { recursive: true });
    }
    cpSync(join(repository, "src/lib"), join(root, "src/lib"), {
      recursive: true,
      filter: (path) => extname(path) === "" || (path.endsWith(".ts") && !path.includes(".test.")),
    });
    symlinkSync(join(repository, "node_modules"), join(root, "node_modules"));
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  function publish(bundleArtifact, options) {
    const folder = join(root, "deployment/valuation-models");
    mkdirSync(folder, { recursive: true });
    const identity = { segment: "apartment", version: "v1" };
    const bundle = {
      ...identity,
      featureNames: ["surface_m2"],
      artifact: bundleArtifact,
      calibration: {},
      metrics: {
        test_rows: 420,
        test_mape_pct: 15,
        test_median_ape_pct: 9,
        interval_coverage_pct: 80,
        interval_mean_width_pct: 60,
        comparison: { served_interval_coverage_pct: 78 },
      },
      trainingRows: 5_000,
    };
    const report = {
      ...identity,
      split: { test_rows: 420 },
      active: { status: "none" },
      coverage: { served_interval_pct: 78 },
      error_gap: { vs_naive: { ci_low_pp: -3, ci_high_pp: -1 } },
      promotion: { activate: true, reasons: [] },
    };
    writeFileSync(join(folder, "apartment-v1.json"), JSON.stringify(bundle));
    writeFileSync(join(folder, "apartment-v1.report.json"), JSON.stringify(report));
    // Environnement vide : sans adresse de base, le script ne peut rien écrire nulle part.
    return spawnSync(
      process.execPath,
      [join(root, "scripts/publish-valuation-models.mjs"), "--force", ...options],
      { encoding: "utf8", env: {} },
    );
  }

  it("valide un lot que le service utilise", () => {
    const { status, stdout, stderr } = publish(artifact(), ["--validate-only"]);
    expect(stdout, stderr).toContain("Validated apartment/v1");
    expect(status).toBe(0);
  });

  it.each([[["--validate-only"]], [[]]])(
    "refuse avant toute écriture un lot que le service ignorerait (options : %j)",
    (options) => {
      const { status, stdout, stderr } = publish(withoutLocalMarket, options);
      expect(status).toBe(1);
      expect(stderr).toContain("The service would not use apartment/v1");
      expect(stdout).not.toContain("Validated");
    },
  );
});

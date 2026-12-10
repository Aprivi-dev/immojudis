import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/integrations/supabase/types";
import type { MarketEstimate, RadiusAnalysis } from "@/lib/market-server/types";

const analyzeAtRadius = vi.hoisted(() => vi.fn());
vi.mock("@/lib/market-server/radius-analysis", () => ({ analyzeAtRadius }));
const getDvfMarketStatisticsFallback = vi.hoisted(() => vi.fn());
vi.mock("@/lib/dvf-market-statistics", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/dvf-market-statistics")>();
  return { ...actual, getDvfMarketStatisticsFallback };
});

import { buildDvfMarketStatisticsFallback } from "@/lib/dvf-market-statistics";
import { getMarketEstimate, withoutAggregateFallbackRange } from "@/lib/market.server";

type StatisticRow = Database["public"]["Tables"]["dvf_market_statistics"]["Row"];

const MEDIAN = 2_250;
const SURFACE = 70;

/** Les champs de fourchette d'une estimation : tous vides pour un repli agrégé (n° 50). */
const RANGE_FIELDS = [
  "estimatedValueLowEur",
  "estimatedValueHighEur",
  "p10PricePerM2",
  "p25PricePerM2",
  "p75PricePerM2",
  "p90PricePerM2",
  "observedP25PricePerM2",
  "observedP75PricePerM2",
  "minPricePerM2",
  "maxPricePerM2",
] as const;

function statisticRow(overrides: Partial<StatisticRow> = {}): StatisticRow {
  return {
    geography_level: "commune",
    geography_code: "65099",
    geography_label: "Bordères-Louron",
    parent_code: null,
    segment: "house",
    sales_count: 18,
    mean_price_per_m2: 2_350,
    median_price_per_m2: MEDIAN,
    source_url: "https://www.data.gouv.fr/datasets/statistiques-dvf",
    source_updated_at: "2026-04-27",
    imported_at: "2026-07-13T16:00:00Z",
    ...overrides,
  };
}

function estimate(surfaceEstimated = false) {
  return getMarketEstimate({
    lat: 42.9,
    lng: 0.4,
    propertyType: "house",
    surfaceKind: "habitable",
    surfaceScope: "total",
    surfaceM2: SURFACE,
    landSurfaceM2: null,
    surfaceEstimated,
    surfaceUncertaintyPct: surfaceEstimated ? 40 : null,
    pricePerM2Ref: 1_500,
  });
}

beforeEach(() => {
  analyzeAtRadius.mockReset();
  getDvfMarketStatisticsFallback.mockReset();
  // Aucune vente comparable : le moteur se replie sur les statistiques agrégées.
  analyzeAtRadius.mockImplementation(
    async (): Promise<RadiusAnalysis> => ({
      source: "DVF Cerema",
      candidates: [],
      addressMutations: [],
      totalNearby: 0,
      collectionComplete: true,
      missingYears: [],
    }),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json([
        { code: "65099", nom: "Bordères-Louron", codeDepartement: "65", population: 200 },
      ]),
    ),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("repli sur la médiane DVF agrégée (n° 50)", () => {
  it.each([false, true])(
    "donne la médiane seule, sans fourchette (surface estimée : %s)",
    async (surfaceEstimated) => {
      getDvfMarketStatisticsFallback.mockImplementation(async (input) =>
        buildDvfMarketStatisticsFallback({
          row: statisticRow(),
          sourceSegment: input.segment,
          surfaceEstimated: input.surfaceEstimated,
        }),
      );
      const result = (await estimate(surfaceEstimated)).estimate!;

      expect(result).toMatchObject({
        comparableMode: "geographic_aggregate",
        geographyLevel: "commune",
        medianPricePerM2: MEDIAN,
        sampleSize: 18,
        actionable: false,
        estimatedValueEur: 158_000,
      });
      for (const field of RANGE_FIELDS) expect(result[field]).toBeNull();
      expect(result.predictionInterval).toBeUndefined();
      // Aucun prix au m² autre que la médiane : pas de marge fixe autour d'elle.
      const pricesPerM2 = Object.entries(result)
        .filter(([key, value]) => typeof value === "number" && /PricePerM2$/.test(key))
        .map(([, value]) => value);
      expect(pricesPerM2).toEqual([MEDIAN]);
      expect(result.qualityWarnings.join(" ")).not.toContain("fourchette");
    },
  );

  it("ne donne aucun chiffre quand le repli est refusé et qu'aucune vente n'est comparable", async () => {
    getDvfMarketStatisticsFallback.mockResolvedValue(null);
    const result = (await estimate()).estimate!;

    expect(result.comparableMode).not.toBe("geographic_aggregate");
    expect(result.medianPricePerM2).toBeNull();
    expect(result.estimatedValueEur).toBeNull();
    expect(result.estimatedValueLowEur).toBeNull();
    expect(result.estimatedValueHighEur).toBeNull();
  });
});

describe("lecture d'une estimation de repli stockée avant le n° 50", () => {
  const legacy = {
    source: "Statistiques DVF data.gouv",
    comparableMode: "geographic_aggregate",
    geographyLevel: "epci",
    medianPricePerM2: 2_000,
    estimatedValueEur: 140_000,
    estimatedValueLowEur: 95_000,
    estimatedValueHighEur: 185_000,
    p10PricePerM2: 1_360,
    p25PricePerM2: 1_630,
    p75PricePerM2: 2_370,
    p90PricePerM2: 2_640,
    minPricePerM2: 1_360,
    maxPricePerM2: 2_640,
    predictionInterval: {
      coverageTarget: 0.8,
      method: "geographic_aggregate_fallback",
      p10PricePerM2: 1_360,
      p50PricePerM2: 2_000,
      p90PricePerM2: 2_640,
      conformalExpansionPct: 32,
    },
    radiusM: 2_000,
    yearsBack: 5,
    areaKind: "rural",
    commune: "Bordères-Louron",
    sampleSize: 40,
    parcelSampleSize: 0,
    totalNearbySampleSize: 0,
    outliersRemoved: 0,
    qualityScore: 40,
    qualityLabel: "fragile",
    qualityWarnings: [],
    surfaceMinM2: null,
    surfaceMaxM2: null,
    deviationPct: null,
    addressHistory: [],
    recentTransactions: [],
  } satisfies MarketEstimate;

  it("retire la fourchette fabriquée et garde la médiane", () => {
    const read = withoutAggregateFallbackRange(legacy);
    for (const field of RANGE_FIELDS) expect(read[field]).toBeNull();
    expect(read.predictionInterval).toBeUndefined();
    expect(read).toMatchObject({ medianPricePerM2: 2_000, estimatedValueEur: 140_000 });
  });

  it("laisse intacte une estimation par ventes comparables", () => {
    const comparables = { ...legacy, comparableMode: "surface_matched" } satisfies MarketEstimate;
    expect(withoutAggregateFallbackRange(comparables)).toBe(comparables);
  });
});

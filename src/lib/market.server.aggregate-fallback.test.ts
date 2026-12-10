import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/integrations/supabase/types";
import type { MarketEngineCandidate } from "@/lib/market-estimation-engine";
import type { MarketEstimate, RadiusAnalysis } from "@/lib/market-server/types";

const analyzeAtRadius = vi.hoisted(() => vi.fn());
vi.mock("@/lib/market-server/radius-analysis", () => ({ analyzeAtRadius }));
// Le modèle statistique, lu en base, n'est pas actif ici : seules les ventes comparables comptent.
vi.mock("@/lib/hybrid-market-valuation", () => ({
  applyActiveHybridModel: vi.fn(async () => null),
}));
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
    // Aucun indice de repli : ni source, ni méthode, ni cellule agrégées.
    const comparables = {
      ...legacy,
      source: "DVF Cerema",
      comparableMode: "surface_matched",
      marketCell: "891fb466257ffff",
      predictionInterval: { ...legacy.predictionInterval, method: "local_jackknife" },
    } satisfies MarketEstimate;
    expect(withoutAggregateFallbackRange(comparables)).toBe(comparables);
  });

  /** Une ancienne ligne de repli qui ne porte qu'un des indices, sans `geographic_aggregate`. */
  const clueless = {
    ...legacy,
    source: "DVF Cerema",
    comparableMode: "same_type_expanded",
    geographyLevel: undefined,
    marketCell: null,
    predictionInterval: { ...legacy.predictionInterval, method: "local_jackknife" },
  } satisfies MarketEstimate;

  it.each([
    ["sa source", { source: "Statistiques DVF data.gouv" }],
    [
      "la méthode de son intervalle",
      {
        predictionInterval: {
          ...legacy.predictionInterval,
          method: "geographic_aggregate_fallback",
        },
      },
    ],
    ["sa cellule de marché", { marketCell: "epci:246500482" }],
  ] as const)("reconnaît une ancienne ligne de repli par %s", (_clue, overrides) => {
    const read = withoutAggregateFallbackRange({ ...clueless, ...overrides } as MarketEstimate);
    expect(read.comparableMode).toBe("geographic_aggregate");
    for (const field of RANGE_FIELDS) expect(read[field]).toBeNull();
    expect(read.predictionInterval).toBeUndefined();
    expect(read.medianPricePerM2).toBe(2_000);
  });

  it("donne son échelle à une ancienne ligne reconnue par sa cellule", () => {
    expect(
      withoutAggregateFallbackRange({ ...clueless, marketCell: "commune:65099" }).geographyLevel,
    ).toBe("commune");
    // Une ancienne médiane départementale n'a plus d'échelle retenue.
    expect(
      withoutAggregateFallbackRange({ ...legacy, geographyLevel: "department" }).geographyLevel,
    ).toBeNull();
  });
});

describe("repli refusé, puis ventes comparables non fiables", () => {
  /** Deux ventes de maisons de surface voisine, récentes : trop peu pour une estimation fiable. */
  function candidate(id: string, pricePerM2: number, monthsAgo: number): MarketEngineCandidate {
    const date = new Date();
    date.setUTCMonth(date.getUTCMonth() - monthsAgo);
    return {
      id,
      parcelId: `parcel-${id}`,
      date: date.toISOString().slice(0, 10),
      totalPrice: pricePerM2 * SURFACE,
      builtSurfaceM2: SURFACE,
      landSurfaceM2: null,
      pricePerM2,
      propertyType: "Maison",
      segment: "house",
      distanceM: 400,
    };
  }

  it("garde la fourchette d'au moins 28 % de part et d'autre de la valeur (comportement figé)", async () => {
    analyzeAtRadius.mockImplementation(
      async (): Promise<RadiusAnalysis> => ({
        source: "DVF Cerema",
        candidates: [candidate("a", 2_000, 6), candidate("b", 2_200, 10)],
        addressMutations: [],
        totalNearby: 2,
        collectionComplete: true,
        missingYears: [],
      }),
    );
    getDvfMarketStatisticsFallback.mockResolvedValue(null);
    const result = (await estimate()).estimate!;

    expect(getDvfMarketStatisticsFallback).toHaveBeenCalled();
    expect(result.comparableMode).not.toBe("geographic_aggregate");
    expect(result.actionable).toBe(false);
    expect(result.sampleSize).toBe(2);
    const value = result.estimatedValueEur!;
    expect(value).toBeGreaterThan(0);
    // Bornes arrondies au millier, d'au moins 28 % sous et au-dessus de la valeur.
    expect(result.estimatedValueLowEur).toBeLessThanOrEqual(
      Math.round((value * 0.72) / 1_000) * 1_000,
    );
    expect(result.estimatedValueHighEur).toBeGreaterThanOrEqual(
      Math.round((value * 1.28) / 1_000) * 1_000,
    );
  });
});

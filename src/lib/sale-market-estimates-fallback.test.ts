import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Database } from "@/integrations/supabase/types";
import type { MarketContext, MarketEstimate } from "@/lib/market.server";
import type { RadiusAnalysis } from "@/lib/market-server/types";
import { NO_MARKET_PRICE_SENTENCE } from "@/lib/market-estimate-display";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  getMarketEstimate: vi.fn(),
  analyzeAtRadius: vi.fn(),
  getDvfMarketStatisticsFallback: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: mocks.rpc, from: mocks.from },
}));
vi.mock("@/lib/market.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/market.server")>()),
  getMarketEstimate: mocks.getMarketEstimate,
}));
// Pour le vrai calcul : aucune vente comparable autour du bien, statistiques agrégées sans base,
// aucun modèle statistique actif.
vi.mock("@/lib/market-server/radius-analysis", () => ({ analyzeAtRadius: mocks.analyzeAtRadius }));
vi.mock("@/lib/dvf-market-statistics", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/dvf-market-statistics")>()),
  getDvfMarketStatisticsFallback: mocks.getDvfMarketStatisticsFallback,
}));
vi.mock("@/lib/hybrid-market-valuation", () => ({
  applyActiveHybridModel: vi.fn(async () => null),
}));

import { buildDvfMarketStatisticsFallback } from "@/lib/dvf-market-statistics";
import { runSaleValuationPrecomputeBatch } from "@/lib/sale-market-estimates";

type StatisticRow = Database["public"]["Tables"]["dvf_market_statistics"]["Row"];

const SALE_ID = "11111111-1111-4111-8111-111111111111";

/** Requête Supabase factice : chaque méthode se chaîne, l'attente rend `result`. */
function query(result: unknown, updates: Record<string, unknown>[] = []) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in", "gt", "order", "insert"]) {
    chain[method] = vi.fn(() => chain);
  }
  chain.update = vi.fn((payload: Record<string, unknown>) => {
    updates.push(payload);
    return chain;
  });
  // La lecture des refus à lever, avant la réservation : aucun.
  chain.limit = vi.fn(async () => ({ data: [], error: null }));
  chain.maybeSingle = vi.fn(async () => result);
  chain.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return chain;
}

function baseEstimate(overrides: Partial<MarketEstimate>): MarketEstimate {
  return {
    source: "DVF Cerema",
    radiusM: 2_000,
    yearsBack: 5,
    areaKind: "rural",
    commune: "Bordères-Louron",
    sampleSize: 0,
    parcelSampleSize: 0,
    totalNearbySampleSize: 0,
    outliersRemoved: 0,
    qualityScore: 0,
    qualityLabel: "fragile",
    qualityWarnings: ["coordonnées déduites de l’adresse publiée"],
    comparableMode: "same_type_expanded",
    surfaceMinM2: null,
    surfaceMaxM2: null,
    medianPricePerM2: null,
    p25PricePerM2: null,
    p75PricePerM2: null,
    minPricePerM2: null,
    maxPricePerM2: null,
    deviationPct: null,
    addressHistory: [],
    recentTransactions: [],
    ...overrides,
  };
}

/** Sans estimation donnée, le vrai `getMarketEstimate` calcule. */
async function precompute(estimate?: MarketEstimate, listing: Record<string, unknown> = {}) {
  const updates: Record<string, unknown>[] = [];
  mocks.rpc.mockResolvedValue({
    data: [
      {
        auction_sale_id: SALE_ID,
        input_fingerprint: "old",
        attempt_count: 1,
        last_started_at: "2026-12-10T08:00:00Z",
        refresh_reason: "scheduled_refresh",
        status: "processing",
      },
    ],
    error: null,
  });
  mocks.from.mockImplementation((table: string) => {
    if (table === "auction_sales") {
      return query({
        data: [
          {
            id: SALE_ID,
            city: "Bordères-Louron",
            postal_code: "65590",
            property_type: "house",
            latitude: 42.9,
            longitude: 0.4,
            app_surface_m2: 70,
            app_surface_kind: "habitable",
            updated_at: "2026-12-01T00:00:00Z",
            ...listing,
          },
        ],
        error: null,
      });
    }
    if (table === "auction_sale_market_estimates") {
      return query({ data: { auction_sale_id: SALE_ID }, error: null }, updates);
    }
    return query({ data: null, error: null });
  });
  if (estimate) {
    mocks.getMarketEstimate.mockResolvedValue({
      ok: true,
      error: null,
      estimate,
      status: "ready",
      code: null,
    } satisfies MarketContext);
  } else {
    const actual =
      await vi.importActual<typeof import("@/lib/market.server")>("@/lib/market.server");
    mocks.getMarketEstimate.mockImplementation(actual.getMarketEstimate);
  }
  await runSaleValuationPrecomputeBatch();
  // La première mise à jour prépare la réservation, la seconde publie le résultat.
  return updates.at(-1)!;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe("pré-calcul d'une estimation sans fourchette (n° 50)", () => {
  it("dit qu'aucun prix de marché n'est donné quand il n'y a aucune médiane", async () => {
    const published = await precompute(baseEstimate({}));

    expect(published).toMatchObject({
      status: "insufficient_data",
      estimate: null,
      error_message: NO_MARKET_PRICE_SENTENCE,
      value_p10_eur: null,
      value_p50_eur: null,
      value_p90_eur: null,
    });
  });

  // Remplace le test qui donnait au pré-calcul une estimation déjà sans bornes : ici, l'estimation vient
  // du vrai calcul (`getMarketEstimate`, `buildDvfMarketStatisticsFallback`), sans vente comparable.
  it("stocke la médiane d'un repli agrégé, calculée, sans bornes de valeur", async () => {
    mocks.analyzeAtRadius.mockImplementation(
      async (): Promise<RadiusAnalysis> => ({
        source: "DVF Cerema",
        candidates: [],
        addressMutations: [],
        totalNearby: 0,
        collectionComplete: true,
        missingYears: [],
      }),
    );
    const commune: StatisticRow = {
      geography_level: "commune",
      geography_code: "65099",
      geography_label: "Bordères-Louron",
      parent_code: null,
      segment: "house",
      sales_count: 18,
      mean_price_per_m2: 2_350,
      median_price_per_m2: 2_250,
      source_url: "https://www.data.gouv.fr/datasets/statistiques-dvf",
      source_updated_at: "2026-04-27",
      imported_at: "2026-07-13T16:00:00Z",
    };
    mocks.getDvfMarketStatisticsFallback.mockImplementation(async (input) =>
      buildDvfMarketStatisticsFallback({
        row: commune,
        sourceSegment: input.segment,
        surfaceEstimated: input.surfaceEstimated,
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

    const published = await precompute();

    expect(mocks.getDvfMarketStatisticsFallback).toHaveBeenCalled();
    expect(published).toMatchObject({
      status: "ready",
      value_p10_eur: null,
      value_p50_eur: 158_000,
      value_p90_eur: null,
      actionable: false,
    });
    expect(published.estimate).toMatchObject({
      comparableMode: "geographic_aggregate",
      geographyLevel: "commune",
      medianPricePerM2: 2_250,
      sampleSize: 18,
      estimatedValueLowEur: null,
      estimatedValueHighEur: null,
      p25PricePerM2: null,
      p75PricePerM2: null,
    });
  });
});

describe("parcelle vendue transmise au calcul", () => {
  it("donne au calcul la référence écrite dans l'annonce, sans changer l'empreinte", async () => {
    const without = await precompute(baseEstimate({}));
    expect(mocks.getMarketEstimate.mock.lastCall![0]).not.toHaveProperty("cadastralReferences");

    const cited = await precompute(baseEstimate({}), {
      source_description: "Maison cadastrée section AB n° 12 et 13.",
    });
    expect(mocks.getMarketEstimate.mock.lastCall![0].cadastralReferences).toEqual([
      expect.objectContaining({ section: "AB", number: "12", source: "listing" }),
      expect.objectContaining({ section: "AB", number: "13", source: "listing" }),
    ]);
    expect(cited.input_fingerprint).toBe(without.input_fingerprint);
  });
});

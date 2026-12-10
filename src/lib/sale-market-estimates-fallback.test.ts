import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MarketContext, MarketEstimate } from "@/lib/market.server";
import { NO_MARKET_PRICE_SENTENCE } from "@/lib/market-estimate-display";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  getMarketEstimate: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: mocks.rpc, from: mocks.from },
}));
vi.mock("@/lib/market.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/market.server")>()),
  getMarketEstimate: mocks.getMarketEstimate,
}));

import { runSaleValuationPrecomputeBatch } from "@/lib/sale-market-estimates";

const SALE_ID = "11111111-1111-4111-8111-111111111111";

/** Requête Supabase factice : chaque méthode se chaîne, l'attente rend `result`. */
function query(result: unknown, updates: Record<string, unknown>[] = []) {
  const chain: Record<string, unknown> = {};
  for (const method of ["select", "eq", "in", "insert"]) {
    chain[method] = vi.fn(() => chain);
  }
  chain.update = vi.fn((payload: Record<string, unknown>) => {
    updates.push(payload);
    return chain;
  });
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

async function precompute(estimate: MarketEstimate) {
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
  mocks.getMarketEstimate.mockResolvedValue({
    ok: true,
    error: null,
    estimate,
    status: "ready",
    code: null,
  } satisfies MarketContext);
  await runSaleValuationPrecomputeBatch();
  // La première mise à jour prépare la réservation, la seconde publie le résultat.
  return updates.at(-1)!;
}

beforeEach(() => vi.clearAllMocks());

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

  it("stocke la médiane d'un repli agrégé sans bornes de valeur", async () => {
    const published = await precompute(
      baseEstimate({
        source: "Statistiques DVF data.gouv",
        comparableMode: "geographic_aggregate",
        geographyLevel: "commune",
        sampleSize: 18,
        medianPricePerM2: 2_250,
        estimatedValueEur: 158_000,
        estimatedValueLowEur: null,
        estimatedValueHighEur: null,
      }),
    );

    expect(published).toMatchObject({
      status: "ready",
      value_p10_eur: null,
      value_p50_eur: 158_000,
      value_p90_eur: null,
      actionable: false,
    });
  });
});

import { describe, expect, it } from "vitest";
import type { MarketEstimate } from "@/lib/market.server";
import { NO_MARKET_PRICE_SENTENCE } from "@/lib/market-estimate-display";
import {
  marketContextFromStoredRow,
  saleValuationFingerprint,
  type SaleValuationInput,
} from "@/lib/sale-market-estimates";

const input: SaleValuationInput = {
  saleId: "00000000-0000-4000-8000-000000000001",
  lat: 48.8566,
  lng: 2.3522,
  address: "1 rue de Rivoli",
  city: "Paris",
  postalCode: "75001",
  propertyType: "apartment",
  surfaceKind: "habitable",
  surfaceScope: "lot",
  surfaceM2: 50,
  landSurfaceM2: null,
  roomsCount: 2,
  surfaceEstimated: false,
  surfaceAssumption: null,
  surfaceUncertaintyPct: null,
};

describe("sale market estimates", () => {
  it("produces a stable fingerprint and invalidates it when valuation input changes", () => {
    const first = saleValuationFingerprint(input);
    const same = saleValuationFingerprint({ ...input });
    const changed = saleValuationFingerprint({ ...input, surfaceM2: 65 });

    expect(same).toBe(first);
    expect(changed).not.toBe(first);
  });

  it("withholds a cached commercial valuation after its provisional surface is removed", () => {
    const oldInput = {
      ...input,
      propertyType: "commercial",
      surfaceM2: 56,
      surfaceEstimated: true,
    };
    const currentInput = { ...oldInput, surfaceM2: null, surfaceEstimated: false };
    const row = storedRow({
      computed_at: "2026-07-14T10:00:00.000Z",
      input_fingerprint: saleValuationFingerprint(oldInput),
      estimate: { source: "DVF", sampleSize: 7, qualityScore: 40, estimatedValueEur: 119784 },
    });
    expect(marketContextFromStoredRow(row, saleValuationFingerprint(currentInput))).toMatchObject({
      estimate: null,
      status: "queued",
      ok: false,
    });
    expect(
      marketContextFromStoredRow(row, saleValuationFingerprint(oldInput)).estimate,
    ).not.toBeNull();
  });

  it("keeps serving the previous estimate while a refresh is processing", () => {
    const estimate = {
      source: "DVF normalisé",
      radiusM: 300,
      yearsBack: 6,
      areaKind: "urban",
      commune: "Paris",
      sampleSize: 12,
      parcelSampleSize: 12,
      totalNearbySampleSize: 50,
      outliersRemoved: 2,
      qualityScore: 82,
      qualityLabel: "forte",
      qualityWarnings: [],
      comparableMode: "surface_matched",
      surfaceMinM2: 40,
      surfaceMaxM2: 60,
      medianPricePerM2: 10_000,
      p25PricePerM2: 9_000,
      p75PricePerM2: 11_000,
      minPricePerM2: 8_000,
      maxPricePerM2: 12_000,
      deviationPct: null,
      addressHistory: [],
      recentTransactions: [],
    } satisfies MarketEstimate;
    const context = marketContextFromStoredRow(
      storedRow({ status: "processing", estimate, computed_at: "2026-07-13T11:00:00Z" }),
    );

    expect(context).toMatchObject({
      ok: true,
      error: null,
      estimate,
      status: "refreshing",
      code: null,
    });
  });

  it("ne sert l'historique de la parcelle qu'avec sa preuve", () => {
    const addressHistory = [
      { date: "2024-01-01", totalPrice: 100_000, surface: 50, pricePerM2: 2_000, type: "Maison" },
    ];
    const served = (proof: object) =>
      marketContextFromStoredRow(
        storedRow({
          status: "ready",
          computed_at: "2026-07-20T11:00:00Z",
          estimate: { source: "DVF", sampleSize: 7, qualityScore: 40, addressHistory, ...proof },
        }),
      ).estimate?.addressHistory;
    expect(served({ addressHistoryProven: true })).toEqual(addressHistory);
    expect(served({ addressHistoryProven: false })).toEqual([]);
    expect(served({})).toEqual([]);
  });

  it("ne sert aucun prix tiré d'un historique de parcelle", () => {
    const estimate = {
      source: "DVF",
      sampleSize: 2,
      qualityScore: 40,
      comparableMode: "address_history",
      estimatedValueEur: 100_000,
    };
    expect(
      marketContextFromStoredRow(
        storedRow({ status: "ready", computed_at: "2026-07-20T11:00:00Z", estimate }),
      ),
    ).toMatchObject({
      estimate: null,
      status: "insufficient_data",
      error: NO_MARKET_PRICE_SENTENCE,
    });
  });

  it.each([
    ["v3", 6, 5],
    ["v3", 5, 5],
    // Un moteur antérieur : sa période réelle n'est pas connue.
    ["v2", 6, 6],
  ])("moteur %s, %s ans enregistrés : %s ans servis", (engineVersion, yearsBack, served) => {
    const estimate = { source: "DVF", sampleSize: 7, qualityScore: 40, engineVersion, yearsBack };
    const row = storedRow({ status: "ready", computed_at: "2026-07-20T11:00:00Z", estimate });
    expect(marketContextFromStoredRow(row).estimate?.yearsBack).toBe(served);
  });

  it("serves a stored aggregate fallback without the fixed margin it was saved with (n° 50)", () => {
    const context = marketContextFromStoredRow(
      storedRow({
        status: "ready",
        computed_at: "2026-07-13T11:00:00Z",
        value_p10_eur: 95_000,
        value_p90_eur: 185_000,
        estimate: {
          source: "Statistiques DVF data.gouv",
          comparableMode: "geographic_aggregate",
          geographyLevel: "commune",
          sampleSize: 18,
          qualityScore: 44,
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
          predictionInterval: { method: "geographic_aggregate_fallback" },
        },
      }),
    );

    expect(context.estimate).toMatchObject({
      medianPricePerM2: 2_000,
      estimatedValueEur: 140_000,
      estimatedValueLowEur: null,
      estimatedValueHighEur: null,
      p10PricePerM2: null,
      p25PricePerM2: null,
      p75PricePerM2: null,
      p90PricePerM2: null,
      minPricePerM2: null,
      maxPricePerM2: null,
    });
    expect(context.estimate?.predictionInterval).toBeUndefined();
  });

  /** Une ligne de repli stockée avant la règle du 10/12/2026 (commune ou intercommunalité, 6 ventes). */
  function legacyFallbackRow(estimate: Record<string, unknown>) {
    return storedRow({
      status: "ready",
      computed_at: "2026-07-13T11:00:00Z",
      next_refresh_at: "2026-07-20T11:00:00Z",
      estimate: {
        source: "Statistiques DVF data.gouv",
        comparableMode: "geographic_aggregate",
        qualityScore: 30,
        medianPricePerM2: 2_000,
        estimatedValueEur: 140_000,
        ...estimate,
      },
    });
  }

  it.each([1, 2, 5])(
    "ne sert plus la médiane d'une ancienne ligne de repli à %i vente(s)",
    (sampleSize) => {
      const context = marketContextFromStoredRow(
        legacyFallbackRow({ geographyLevel: "commune", sampleSize }),
      );
      expect(context).toMatchObject({
        ok: false,
        estimate: null,
        status: "insufficient_data",
        code: "NO_COMPARABLES",
        error: NO_MARKET_PRICE_SENTENCE,
      });
    },
  );

  it("ne sert plus la médiane d'une ancienne ligne de repli départementale", () => {
    for (const estimate of [
      { geographyLevel: "department", sampleSize: 4_812 },
      // Reconnue par sa seule cellule de marché, sans mode ni échelle.
      {
        source: "DVF Cerema",
        comparableMode: "same_type_expanded",
        marketCell: "department:65",
        sampleSize: 4_812,
      },
    ]) {
      expect(marketContextFromStoredRow(legacyFallbackRow(estimate))).toMatchObject({
        estimate: null,
        status: "insufficient_data",
        error: NO_MARKET_PRICE_SENTENCE,
      });
    }
  });

  it("sert encore une ancienne ligne de repli de l'intercommunalité à 6 ventes", () => {
    expect(
      marketContextFromStoredRow(legacyFallbackRow({ geographyLevel: "epci", sampleSize: 6 }))
        .estimate,
    ).toMatchObject({ comparableMode: "geographic_aggregate", medianPricePerM2: 2_000 });
  });

  it("reports a pending precompute without calculating on demand", () => {
    const context = marketContextFromStoredRow(storedRow({ status: "pending", estimate: null }));

    expect(context.ok).toBe(false);
    expect(context.estimate).toBeNull();
    expect(context.error).toContain("préparation");
  });

  it.each(["pending", "processing", "failed", "ready"])(
    "withholds an estimate predating corrected source data (%s)",
    (status) => {
      const context = marketContextFromStoredRow(
        storedRow({
          status,
          estimate: { source: "DVF", sampleSize: 12, qualityScore: 80, estimatedValueEur: 931140 },
          computed_at: "2026-07-12T10:00:00Z",
        }),
      );
      expect(context).toMatchObject({ ok: false, estimate: null, status: "queued" });
      expect(context.error).toContain("recalculer");
    },
  );

  it("does not publish a cached valuation without a computation date", () => {
    expect(
      marketContextFromStoredRow(
        storedRow({
          estimate: { source: "DVF", sampleSize: 12, qualityScore: 80, estimatedValueEur: 931140 },
        }),
      ).estimate,
    ).toBeNull();
  });
});

function storedRow(overrides: Record<string, unknown>) {
  return {
    actionable: false,
    attempt_count: 0,
    auction_sale_id: input.saleId,
    comparable_count: 0,
    computed_at: null,
    confidence_score: null,
    created_at: "2026-07-13T10:00:00.000Z",
    engine_kind: null,
    engine_version: null,
    error_message: null,
    estimate: null,
    input_fingerprint: "pending",
    last_started_at: null,
    model_version: null,
    model_version_id: null,
    next_refresh_at: "2026-07-13T10:00:00.000Z",
    segment: null,
    source_updated_at: "2026-07-13T10:00:00.000Z",
    status: "pending",
    updated_at: "2026-07-13T10:00:00.000Z",
    value_p10_eur: null,
    value_p50_eur: null,
    value_p90_eur: null,
    ...overrides,
  } as Parameters<typeof marketContextFromStoredRow>[0];
}

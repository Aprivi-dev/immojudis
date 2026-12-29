import { describe, expect, it } from "vitest";
import {
  buildValuationBacktest,
  buildValuationBacktestForSale,
  type DvfBacktestTransaction,
} from "@/lib/valuation-backtest";

function tx(overrides: Partial<DvfBacktestTransaction> = {}): DvfBacktestTransaction {
  return {
    id: overrides.id ?? `row-${overrides.source_mutation_id ?? "1"}`,
    source_mutation_id: overrides.source_mutation_id ?? "mutation-1",
    sale_date: overrides.sale_date ?? "2026-01-15",
    total_price_eur: overrides.total_price_eur ?? 200_000,
    built_surface_m2: overrides.built_surface_m2 ?? 80,
    land_surface_m2: overrides.land_surface_m2 ?? null,
    price_per_m2: overrides.price_per_m2 ?? 2_500,
    property_type: overrides.property_type ?? "apartment",
    dvf_property_type_code: overrides.dvf_property_type_code ?? null,
    address: overrides.address ?? "10 rue Exemple",
    city: overrides.city ?? "Bordeaux",
    postal_code: overrides.postal_code ?? "33000",
    parcel_id: overrides.parcel_id ?? null,
    department: overrides.department ?? "33",
    latitude: overrides.latitude ?? 44.8378,
    longitude: overrides.longitude ?? -0.5792,
    source: overrides.source ?? "DVF",
    source_url: overrides.source_url ?? null,
  };
}

describe("valuation backtest", () => {
  it("measures observed valuation error from prior DVF transactions", () => {
    const transactions: DvfBacktestTransaction[] = [
      tx({ source_mutation_id: "t-new-1", sale_date: "2026-01-15", total_price_eur: 205_000 }),
      tx({ source_mutation_id: "t-new-2", sale_date: "2025-12-15", total_price_eur: 198_000 }),
      tx({ source_mutation_id: "t-new-3", sale_date: "2025-11-15", total_price_eur: 210_000 }),
      tx({ source_mutation_id: "t-old-1", sale_date: "2025-08-10", total_price_eur: 200_000 }),
      tx({ source_mutation_id: "t-old-2", sale_date: "2025-07-10", total_price_eur: 196_000 }),
      tx({ source_mutation_id: "t-old-3", sale_date: "2025-06-10", total_price_eur: 204_000 }),
      tx({ source_mutation_id: "t-old-4", sale_date: "2025-05-10", total_price_eur: 208_000 }),
      tx({ source_mutation_id: "t-old-5", sale_date: "2025-04-10", total_price_eur: 192_000 }),
      tx({ source_mutation_id: "t-old-6", sale_date: "2025-03-10", total_price_eur: 206_000 }),
    ];

    const backtest = buildValuationBacktest({
      transactions,
      reference: { latitude: 44.8378, longitude: -0.5792 },
      subject: { propertyType: "apartment", surfaceM2: 80 },
      options: {
        radiusM: 1_000,
        months: 36,
        maxTests: 7,
        now: new Date("2026-07-06T00:00:00.000Z"),
      },
    });

    expect(backtest.available).toBe(true);
    expect(backtest.summary).toMatchObject({
      status: "usable",
      candidateTransactions: 9,
      testedTransactions: 7,
      usableTests: 6,
    });
    expect(backtest.summary.medianAbsoluteErrorPct).toBeLessThanOrEqual(8);
    expect(backtest.points[0]).toMatchObject({
      transactionId: "t-new-1",
      comparableMode: "surface_matched",
    });
    expect(backtest.points[0]?.comparableSampleSize).toBeGreaterThanOrEqual(6);
  });

  it("returns an unavailable report-safe backtest when the sale is not geocoded", async () => {
    const backtest = await buildValuationBacktestForSale({
      sale: {
        department: "33",
        propertyType: "apartment",
        surfaceM2: 80,
        latitude: null,
        longitude: null,
      },
    });

    expect(backtest).toMatchObject({
      available: false,
      summary: {
        status: "missing",
        usableTests: 0,
      },
    });
  });
});

describe("valuation backtest : fenêtre des ventes testées", () => {
  it("compte les mois au calendrier : trois mois avant le 31 mai, c'est le 28 février", () => {
    const backtest = buildValuationBacktest({
      transactions: [
        tx({ source_mutation_id: "le-1er-mars", sale_date: "2026-03-01" }),
        tx({ source_mutation_id: "le-28-fevrier", sale_date: "2026-02-28" }),
        tx({ source_mutation_id: "le-27-fevrier", sale_date: "2026-02-27" }),
      ],
      reference: { latitude: 44.8378, longitude: -0.5792 },
      subject: { propertyType: "apartment", surfaceM2: 80 },
      options: { radiusM: 1_000, months: 3, maxTests: 10, now: new Date("2026-05-31T00:00:00Z") },
    });

    // Avant : `setUTCMonth` menait au « 31 février », soit le 3 mars, et écartait les deux premières.
    expect(backtest.points.map((point) => point.transactionId).sort()).toEqual([
      "le-1er-mars",
      "le-28-fevrier",
    ]);
  });
});

describe("interprétation du test", () => {
  it.each([
    [7, "fragile", /^Le backtest reste fragile : [3-5] tests, erreur médiane /],
    [24, "strong", /sur [12]\d tests\.$/],
  ])("%i ventes proches : %s", (count, status, interpretation) => {
    const { summary } = buildValuationBacktest({
      transactions: Array.from({ length: count }, (_, index) =>
        tx({
          source_mutation_id: `vente-${index}`,
          sale_date: new Date(Date.UTC(2026, 4 - index, 10)).toISOString().slice(0, 10),
          total_price_eur: 200_000 + (index % 5) * 2_000,
        }),
      ),
      reference: { latitude: 44.8378, longitude: -0.5792 },
      subject: { propertyType: "apartment", surfaceM2: 80 },
      options: {
        radiusM: 1_000,
        months: 48,
        maxTests: 20,
        now: new Date("2026-07-06T00:00:00.000Z"),
      },
    });
    expect(summary.status).toBe(status);
    expect(summary.interpretation).toMatch(interpretation);
  });
});

import { describe, expect, it } from "vitest";
import type { Database } from "@/integrations/supabase/types";
import {
  buildDvfMarketStatisticsFallback,
  DVF_STATISTICS_MIN_SALES,
  selectStatisticScope,
} from "@/lib/dvf-market-statistics";

type StatisticRow = Database["public"]["Tables"]["dvf_market_statistics"]["Row"];

function row(overrides: Partial<StatisticRow> = {}): StatisticRow {
  return {
    geography_level: "commune",
    geography_code: "65099",
    geography_label: "Bordères-Louron",
    parent_code: "246500482",
    segment: "house",
    sales_count: 18,
    mean_price_per_m2: 2_350,
    median_price_per_m2: 2_250,
    source_url: "https://www.data.gouv.fr/datasets/statistiques-dvf",
    source_updated_at: "2026-04-27",
    imported_at: "2026-07-13T16:00:00Z",
    ...overrides,
  };
}

describe("DVF market statistics fallback", () => {
  it("prefers a commune sample with at least five sales", () => {
    const selected = selectStatisticScope({
      commune: row({ sales_count: 6 }),
      epci: row({ geography_level: "epci", geography_code: "epci", sales_count: 200 }),
      department: row({ geography_level: "department", geography_code: "65", sales_count: 500 }),
    });

    expect(selected?.geography_level).toBe("commune");
  });

  it("falls back to EPCI when the commune sample is too small", () => {
    const selected = selectStatisticScope({
      commune: row({ sales_count: 3 }),
      epci: row({ geography_level: "epci", geography_code: "epci", sales_count: 80 }),
      department: row({ geography_level: "department", geography_code: "65", sales_count: 500 }),
    });

    expect(selected?.geography_level).toBe("epci");
  });

  it("builds an explicitly indicative building estimate on the median alone (n° 50)", () => {
    const fallback = buildDvfMarketStatisticsFallback({
      row: row({ segment: "residential", median_price_per_m2: 2_000 }),
      sourceSegment: "building",
      surfaceEstimated: false,
    });

    expect(fallback).toMatchObject({
      medianPricePerM2: 2_000,
      salesCount: 18,
      geographyLevel: "commune",
    });
    expect(fallback).not.toHaveProperty("p10PricePerM2");
    expect(fallback).not.toHaveProperty("p90PricePerM2");
    expect(fallback!.qualityScore).toBeLessThanOrEqual(54);
    expect(fallback!.qualityWarnings.join(" ")).toContain("immeuble");
    expect(fallback!.qualityWarnings.join(" ")).not.toContain("fourchette");
  });

  it.each([
    ["commune", "house", false],
    ["epci", "apartment", true],
    ["department", "building", true],
    ["department", "commercial", false],
  ] as const)(
    "applies no fixed percentage around the median (%s, %s, surface estimated: %s)",
    (level, sourceSegment, surfaceEstimated) => {
      const fallback = buildDvfMarketStatisticsFallback({
        row: row({ geography_level: level, median_price_per_m2: 2_250, sales_count: 40 }),
        sourceSegment,
        surfaceEstimated,
      });
      // Seuls prix de la sortie : la médiane. Ni borne, ni quantile tirés d'une marge fixe.
      const prices = Object.entries(fallback!)
        .filter(([key, value]) => typeof value === "number" && /price/i.test(key))
        .map(([, value]) => value);
      expect(prices).toEqual([2_250]);
    },
  );

  it("gives no median below the minimum number of sales", () => {
    expect(DVF_STATISTICS_MIN_SALES).toBe(3);
    const tooFew = DVF_STATISTICS_MIN_SALES - 1;
    expect(
      buildDvfMarketStatisticsFallback({
        row: row({ sales_count: tooFew }),
        sourceSegment: "house",
        surfaceEstimated: false,
      }),
    ).toBeNull();
    expect(
      buildDvfMarketStatisticsFallback({
        row: row({ sales_count: DVF_STATISTICS_MIN_SALES }),
        sourceSegment: "house",
        surfaceEstimated: false,
      }),
    ).toMatchObject({ salesCount: DVF_STATISTICS_MIN_SALES });
  });

  it("no longer falls back on a scope with a single sale", () => {
    expect(
      selectStatisticScope({
        commune: row({ sales_count: 1 }),
        epci: row({ geography_level: "epci", geography_code: "epci", sales_count: 2 }),
        department: null,
      }),
    ).toBeNull();
  });

  it("keeps the best-supplied scope when it reaches the minimum below its own threshold", () => {
    const selected = selectStatisticScope({
      commune: row({ sales_count: 2 }),
      epci: row({ geography_level: "epci", geography_code: "epci", sales_count: 4 }),
      department: row({ geography_level: "department", geography_code: "65", sales_count: 9 }),
    });
    expect(selected?.geography_level).toBe("department");
  });
});

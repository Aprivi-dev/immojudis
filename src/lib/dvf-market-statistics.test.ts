import { describe, expect, it, vi } from "vitest";
import type { Database } from "@/integrations/supabase/types";

/** Lignes de `dvf_market_statistics` servies par la base factice, par échelle. */
const statisticRows = vi.hoisted(() => new Map<string, unknown>());
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => {
      const filters: Record<string, unknown> = {};
      const chain = {
        select: () => chain,
        eq: (column: string, value: unknown) => {
          filters[column] = value;
          return chain;
        },
        maybeSingle: async () => ({
          data: statisticRows.get(String(filters.geography_level)) ?? null,
          error: null,
        }),
      };
      return chain;
    },
  },
}));

import { DVF_STATISTICS_MIN_SALES } from "@/lib/dvf-fallback-scope";
import {
  buildDvfMarketStatisticsFallback,
  getDvfMarketStatisticsFallback,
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
  it("retient la commune dès 6 ventes", () => {
    const selected = selectStatisticScope({
      commune: row({ sales_count: 6 }),
      epci: row({ geography_level: "epci", geography_code: "epci", sales_count: 200 }),
    });

    expect(selected?.geography_level).toBe("commune");
  });

  it("retient l'intercommunalité à 6 ventes quand la commune en a 5", () => {
    const selected = selectStatisticScope({
      commune: row({ sales_count: 5 }),
      epci: row({ geography_level: "epci", geography_code: "epci", sales_count: 6 }),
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
    ["commune", "building", true],
    ["epci", "commercial", false],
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

  it("ne tire jamais de médiane d'une ligne départementale", () => {
    expect(
      buildDvfMarketStatisticsFallback({
        row: row({ geography_level: "department", geography_code: "65", sales_count: 500 }),
        sourceSegment: "house",
        surfaceEstimated: false,
      }),
    ).toBeNull();
  });

  it("gives no median below the minimum number of sales", () => {
    expect(DVF_STATISTICS_MIN_SALES).toBe(6);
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
      }),
    ).toBeNull();
  });

  // Remplace « keeps the best-supplied scope » : la règle de l'échelle la mieux fournie, même sous
  // son propre seuil, est supprimée (validation du propriétaire du 10/12/2026), et le département
  // n'est plus jamais retenu.
  it("ne se replie ni sur le département ni sur l'échelle la mieux fournie sous 6 ventes", async () => {
    statisticRows.clear();
    statisticRows.set("commune", row({ sales_count: 5 }));
    statisticRows.set(
      "epci",
      row({ geography_level: "epci", geography_code: "246500482", sales_count: 5 }),
    );
    statisticRows.set(
      "department",
      row({ geography_level: "department", geography_code: "65", sales_count: 500 }),
    );

    await expect(
      getDvfMarketStatisticsFallback({
        location: { code: "65099", name: "Bordères-Louron" },
        segment: "house",
        surfaceEstimated: false,
      }),
    ).resolves.toBeNull();

    statisticRows.set(
      "epci",
      row({ geography_level: "epci", geography_code: "246500482", sales_count: 6 }),
    );
    await expect(
      getDvfMarketStatisticsFallback({
        location: { code: "65099", name: "Bordères-Louron" },
        segment: "house",
        surfaceEstimated: false,
      }),
    ).resolves.toMatchObject({ geographyLevel: "epci", salesCount: 6 });
  });
});

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const adminMock = vi.hoisted(() => ({
  from: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: adminMock,
}));

function queryBuilder(result: { data: unknown; error: unknown }) {
  const builder: Record<string, unknown> = {};
  for (const method of ["select", "eq", "gt", "gte", "lte", "order", "limit"]) {
    builder[method] = vi.fn(() => builder);
  }
  builder.maybeSingle = vi.fn(async () => result);
  builder.then = (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) =>
    Promise.resolve(result).then(resolve, reject);
  return builder;
}

describe("market estimate normalized DVF corpus", () => {
  beforeAll(() => {
    vi.stubEnv("SUPABASE_URL", "https://example.supabase.co");
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-test-key");
  });

  afterAll(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("prefers the recent normalized corpus and avoids a Cerema request", async () => {
    const rows = Array.from({ length: 8 }, (_, index) => {
      const surface = 70 + index;
      return {
        id: `row-${index}`,
        source_mutation_id: `mutation-${index}`,
        sale_date: `2025-${String((index % 8) + 1).padStart(2, "0")}-15`,
        mutation_nature: "Vente",
        total_price_eur: surface * (3_500 + index * 35),
        built_surface_m2: surface,
        land_surface_m2: null,
        price_per_m2: 3_500 + index * 35,
        property_type: "Appartement",
        dvf_property_type_code: "121",
        parcel_id: `parcel-${index}`,
        latitude: 44.8378 + index * 0.00008,
        longitude: -0.5792 + index * 0.00008,
      };
    });
    adminMock.from.mockImplementation((table: string) => {
      if (table === "dvf_import_batches") {
        return queryBuilder({
          data: { status: "completed", imported_rows: rows.length, period_end: "2026-06-30" },
          error: null,
        });
      }
      if (table === "dvf_transactions") return queryBuilder({ data: rows, error: null });
      if (table === "valuation_model_versions") return queryBuilder({ data: null, error: null });
      throw new Error(`Unexpected table ${table}`);
    });

    const requestedUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes("geo.api.gouv.fr")) {
          return Response.json([{ nom: "Bordeaux", population: 260_000 }]);
        }
        throw new Error(`Cerema should not be queried: ${url}`);
      }),
    );

    const { getMarketEstimate } = await import("@/lib/market.server");
    const response = await getMarketEstimate({
      lat: 44.8378,
      lng: -0.5792,
      propertyType: "apartment",
      surfaceM2: 75,
    });

    expect(response.estimate).toMatchObject({
      source: "DVF normalisé",
      engineVersion: "v3",
      segment: "apartment",
      medianPricePerM2: expect.any(Number),
    });
    expect(requestedUrls.every((url) => !url.includes("cerema.fr"))).toBe(true);
  });

  it("ne montre que les ventes passées de la parcelle prouvée, sans changer l'estimation", async () => {
    const rows = Array.from({ length: 9 }, (_, index) => ({
      id: `row-${index}`,
      source_mutation_id: `mutation-${index}`,
      sale_date: `2025-0${index + 1}-15`,
      mutation_nature: "Vente",
      total_price_eur: (70 + index) * 3_500,
      built_surface_m2: 70 + index,
      land_surface_m2: null,
      price_per_m2: 3_500,
      property_type: "Appartement",
      dvf_property_type_code: "121",
      parcel_id: `33063000AB000${index}`,
      latitude: 44.9 + index * 0.00008,
      longitude: -0.58,
    }));
    adminMock.from.mockImplementation((table: string) => {
      if (table === "dvf_import_batches") {
        return queryBuilder({
          data: { status: "completed", imported_rows: rows.length, period_end: "2026-06-30" },
          error: null,
        });
      }
      if (table === "dvf_transactions") return queryBuilder({ data: rows, error: null });
      return queryBuilder({ data: null, error: null });
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        if (!String(input).includes("/cadastre/parcelle")) {
          return Response.json([
            { code: "33063", nom: "Bordeaux", codeDepartement: "33", population: 260_000 },
          ]);
        }
        cadastreCalls.push(new URL(String(input)).searchParams.get("numero")!);
        return Response.json({ features: [{ properties: { idu: "33063000AB0003" } }] });
      }),
    );
    const cadastreCalls: string[] = [];
    const { getMarketEstimate } = await import("@/lib/market.server");
    const estimateFor = async (city: string, cadastralReferences?: object[]) =>
      (
        await getMarketEstimate({
          lat: 44.9,
          lng: -0.58,
          city,
          postalCode: "33000",
          propertyType: "apartment",
          surfaceM2: 75,
          cadastralReferences,
        })
      ).estimate!;
    const reference = { section: "AB", number: "3" };

    // La parcelle la plus proche du point (AB 0) n'est pas celle du bien.
    const unproven = await estimateFor("Bordeaux");
    // Aucune vente ne porte AB 99 : rien n'est demandé au cadastre, rien n'est affirmé.
    expect(await estimateFor("Bordeaux", [{ section: "AB", number: "99" }])).toMatchObject({
      addressHistory: [],
      addressHistoryProven: false,
    });
    expect(cadastreCalls).toEqual([]);
    expect(unproven).toMatchObject({ addressHistory: [], addressHistoryProven: false });

    const proven = await estimateFor("Bordeaux", [reference]);
    expect(proven.addressHistory.map((sale) => sale.date)).toEqual(["2025-04-15"]);
    expect(proven.addressHistoryProven).toBe(true);
    expect(cadastreCalls).toEqual(["0003"]);
    expect(proven.estimatedValueEur).toBe(unproven.estimatedValueEur);
    expect(proven.sampleSize).toBe(unproven.sampleSize);

    // Le point est dans une autre commune que celle de l'annonce : la référence ne prouve rien.
    expect(await estimateFor("Mérignac", [reference])).toMatchObject({
      addressHistory: [],
      addressHistoryProven: false,
    });
  });

  it("keeps a capped dense-zone corpus instead of discarding all local comparables", async () => {
    const rows = Array.from({ length: 2_500 }, (_, index) => {
      const surface = 45 + (index % 35);
      return {
        id: `dense-row-${index}`,
        source_mutation_id: `dense-mutation-${index}`,
        sale_date: `2025-${String((index % 12) + 1).padStart(2, "0")}-15`,
        mutation_nature: "Vente",
        total_price_eur: surface * (7_000 + (index % 200)),
        built_surface_m2: surface,
        land_surface_m2: null,
        price_per_m2: 7_000 + (index % 200),
        property_type: "Appartement",
        dvf_property_type_code: "121",
        parcel_id: `dense-parcel-${index}`,
        latitude: 48.8566 + (index % 20) * 0.000001,
        longitude: 2.3522 + (index % 20) * 0.000001,
      };
    });
    adminMock.from.mockImplementation((table: string) => {
      if (table === "dvf_import_batches") {
        return queryBuilder({
          data: { status: "completed", imported_rows: rows.length, period_end: "2026-06-30" },
          error: null,
        });
      }
      if (table === "dvf_transactions") return queryBuilder({ data: rows, error: null });
      if (table === "valuation_model_versions") return queryBuilder({ data: null, error: null });
      throw new Error(`Unexpected table ${table}`);
    });

    const requestedUrls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input);
        requestedUrls.push(url);
        if (url.includes("geo.api.gouv.fr")) return Response.json([]);
        throw new Error(`External DVF fallback should not be queried: ${url}`);
      }),
    );

    const { getMarketEstimate } = await import("@/lib/market.server");
    const response = await getMarketEstimate({
      lat: 48.8566,
      lng: 2.3522,
      propertyType: "apartment",
      surfaceM2: 60,
    });

    expect(response.estimate).toMatchObject({
      source: "DVF normalisé",
      estimatedValueEur: expect.any(Number),
    });
    expect(requestedUrls.every((url) => !url.includes("cerema.fr"))).toBe(true);
  });
});

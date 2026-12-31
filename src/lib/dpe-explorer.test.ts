import { describe, expect, it, vi } from "vitest";
import { cityContainsPattern } from "@/lib/city-pattern";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";

vi.mock("@/lib/entitlements.server", () => ({
  resolvePlanEntitlements: async () => ({ plan: "analyse" }),
}));
vi.mock("@/lib/plans", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/plans")>()),
  featureIncluded: () => true,
}));
const pieces = vi.hoisted(() => ({
  read: vi.fn(async (_: string[]) => new Map<string, string>()),
}));
vi.mock("@/lib/pieces-dpe.server", () => ({ readPiecesDpeClasses: pieces.read }));
vi.mock("@/lib/usage", () => ({ recordFeatureUsageEvent: vi.fn() }));

import {
  buildDpeExplorerSummary,
  buildDpeMapPoints,
  dpeExplorerQuerySchema,
  getDpeExplorer,
  type DpeExplorerItem,
} from "./dpe-explorer";

function makeItem(overrides: Partial<DpeExplorerItem> = {}): DpeExplorerItem {
  return {
    id: "7d335032-e935-4550-9347-ed22b0f63449",
    title: "Maison avec DPE",
    city: "Bordeaux",
    department: "33",
    postalCode: "33000",
    address: "Rue exemple",
    propertyType: "house",
    startingPriceEur: 100_000,
    saleDate: "2026-08-01T09:00:00.000Z",
    updatedAt: "2026-07-06T09:00:00.000Z",
    dpeClass: "C",
    gesClass: "B",
    dpeLabel: "DPE C",
    dpeSource: "source_blocks",
    dpeNotice: null,
    diagnosticNumber: null,
    dpeConfidence: null,
    latitude: 44.84,
    longitude: -0.57,
    sourceName: "TJ",
    sourceUrl: "https://example.test",
    ...overrides,
  };
}

describe("dpe explorer", () => {
  it("validates filters and map options", () => {
    expect(
      dpeExplorerQuerySchema.parse({
        department: "33",
        dpeClasses: "A,C,D",
        includeMap: "false",
        limit: "20",
      }),
    ).toMatchObject({
      department: "33",
      dpeClasses: ["A", "C", "D"],
      includeMap: false,
      limit: 20,
    });
  });

  it("searches the city as written: a wildcard typed by the visitor matches nothing else", async () => {
    const cityFilter = vi.fn();
    const query = {
      regexIMatch: (...args: unknown[]) => (cityFilter(...args), query),
      then: (resolve: (value: unknown) => void) => resolve({ data: [], error: null }),
    };
    const chain = { select: () => chain, order: () => chain, limit: () => query };
    const auth = { supabase: { from: () => chain } } as unknown as SupabaseAuthContext;
    const input = dpeExplorerQuerySchema.parse({ city: "50%_\\*" });
    await getDpeExplorer({ auth, input });
    expect(cityFilter).toHaveBeenCalledWith("city", "50%_\\\\\\*");
  });

  it("donne la classe des pièces quand l'annonce est muette, sans diagnostic de l'ADEME", async () => {
    const row = (id: string, dpe: string | null) => ({
      id,
      title: id,
      source_blocks: dpe ? { dpe_class: dpe } : null,
      documents_rich: null,
    });
    const query = {
      then: (resolve: (value: unknown) => void) =>
        resolve({ data: [row("silent", null), row("stated", "C")], error: null }),
    };
    const chain = { select: () => chain, order: () => chain, limit: () => query };
    const auth = { supabase: { from: () => chain } } as unknown as SupabaseAuthContext;
    pieces.read.mockResolvedValueOnce(new Map([["silent", "D"]]));

    const explorer = await getDpeExplorer({ auth, input: dpeExplorerQuerySchema.parse({}) });
    expect(pieces.read).toHaveBeenLastCalledWith(["silent"]);
    expect(explorer.items.map((item) => [item.id, item.dpeClass, item.dpeSource])).toEqual([
      ["silent", "D", "documents"],
      ["stated", "C", "source_blocks"],
    ]);
  });

  it.each([
    [{ city: "Bastia (20)" }, "Bastia", ["2A", "2B"]],
    [{ city: "Saint-Denis (93)" }, "Saint-Denis", ["93"]],
    [{ city: "St-Denis (93)" }, "Saint-Denis", ["93"]],
    // Ville et filtre contradictoires : aucune vente, comme dans la liste.
    [{ city: "Saint-Denis (93)", department: "75" }, "Saint-Denis", ["__NO_DEPARTMENT__"]],
  ])("reads the place like the list: %o", async (place, city, departments) => {
    const cityFilter = vi.fn();
    const inList = vi.fn();
    const query = {
      regexIMatch: (...args: unknown[]) => (cityFilter(...args), query),
      in: (...args: unknown[]) => (inList(...args), query),
      then: (resolve: (value: unknown) => void) => resolve({ data: [], error: null }),
    };
    const chain = { select: () => chain, order: () => chain, limit: () => query };
    const auth = { supabase: { from: () => chain } } as unknown as SupabaseAuthContext;
    await getDpeExplorer({ auth, input: dpeExplorerQuerySchema.parse(place) });
    expect(cityFilter).toHaveBeenCalledWith("city", cityContainsPattern(city));
    expect(inList).toHaveBeenCalledWith("department", expect.arrayContaining(departments));
  });

  it("lit seulement l'arrondissement écrit entre parenthèses, pas toute la ville", async () => {
    const inList = vi.fn();
    const query = {
      regexIMatch: () => query,
      in: (...args: unknown[]) => (inList(...args), query),
      then: (resolve: (value: unknown) => void) => resolve({ data: [], error: null }),
    };
    const chain = { select: () => chain, order: () => chain, limit: () => query };
    const auth = { supabase: { from: () => chain } } as unknown as SupabaseAuthContext;
    await getDpeExplorer({ auth, input: dpeExplorerQuerySchema.parse({ city: "Paris (12)" }) });
    expect(inList).toHaveBeenCalledWith("postal_code", ["75012", "75 012"]);
  });

  it("builds summaries and map points from DPE items", () => {
    const items = [
      makeItem(),
      makeItem({
        id: "0d335032-e935-4550-9347-ed22b0f63440",
        dpeClass: "F",
        dpeLabel: "DPE F",
        latitude: null,
        longitude: null,
      }),
      makeItem({
        id: "1d335032-e935-4550-9347-ed22b0f63441",
        dpeClass: null,
        gesClass: null,
        dpeLabel: "DPE à lire",
        dpeSource: "documents",
      }),
      makeItem({
        id: "2d335032-e935-4550-9347-ed22b0f63442",
        dpeClass: "E",
        gesClass: "C",
        dpeLabel: "DPE E",
        dpeSource: "ademe",
        diagnosticNumber: "2133E0178774F",
        dpeConfidence: 0.92,
      }),
    ];
    const mapPoints = buildDpeMapPoints(items);

    expect(mapPoints).toHaveLength(3);
    expect(buildDpeExplorerSummary(items, mapPoints)).toMatchObject({
      total: 4,
      knownClassCount: 3,
      documentOnlyCount: 1,
      mapPointCount: 3,
      classCounts: {
        A: 0,
        B: 0,
        C: 1,
        D: 0,
        E: 1,
        F: 1,
        G: 0,
      },
      sourceCounts: {
        ademe: 1,
        sourceBlocks: 2,
        documents: 1,
      },
    });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { occupancyClassCodes } from "@/lib/occupancy-filter";
import { occupancyClass } from "@/lib/occupancy-status";
import type { SaleFilters } from "@/lib/types";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  plan: vi.fn(),
  getSales: vi.fn(),
}));

vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: () => "token",
  requireSupabaseAuthContext: mocks.auth,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: async () => ({ data: null, error: null }),
    from: () => {
      const query = {
        select: () => query,
        eq: () => query,
        gte: () => query,
        limit: async () => ({ data: [], error: null }),
        insert: async () => ({ error: null }),
      };
      return query;
    },
  },
}));
vi.mock("@/lib/entitlements.server", () => ({ resolvePlanEntitlements: mocks.plan }));
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  enforceUserRateLimit: vi.fn(),
  enforceDailyOperationLimits: vi.fn(),
}));
vi.mock("@/lib/queries", () => ({ getSales: mocks.getSales }));
vi.mock("@/lib/sale-publication-guard", () => ({
  getPublicationVisibleSaleIds: async (ids: string[]) => new Set(ids),
}));
vi.mock("@/lib/usage", () => ({ recordFeatureUsageEvent: vi.fn() }));

import { GET } from "./route";

const CATALOGUE = [
  { id: "libre", occupancy_status: "vacant", property_type: "apartment" },
  { id: "occupee", occupancy_status: "occupied", property_type: "apartment" },
  { id: "box", occupancy_status: "unknown", property_type: "parking" },
].map((sale) => ({ ...EXAMPLE_SALE, ...sale }));

/** Identifiants exportés : première colonne de chaque ligne du CSV, sans l'en-tête. */
async function exportedIds(query: string) {
  const response = await GET(new Request(`https://immojudis.com/api/sales/export?${query}`));
  expect(response.status).toBe(200);
  return (await response.text())
    .split("\n")
    .slice(1)
    .map((row) => row.split(",")[0]);
}

// La route passe l'adresse par `catalogueSearch` : une ancienne valeur de filtre d'une alerte ou d'une
// adresse partagée (`occupancy=free`, `homeTypes=garage`) doit encore filtrer, pas tout rendre ni rien.
describe("GET /api/sales/export : anciennes valeurs des filtres", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.auth.mockResolvedValue({ userId: "user-1", claims: {}, supabase: {} });
    mocks.plan.mockResolvedValue({ plan: "analyse" });
    // Comme la requête de la base (`queries.ts`) : la colonne comparée aux codes du filtre.
    mocks.getSales.mockImplementation(async (filters: SaleFilters) => {
      const occupancy = filters.occupancy_status && occupancyClass(filters.occupancy_status);
      const occupancyCodes = occupancy ? occupancyClassCodes(occupancy) : [];
      return CATALOGUE.filter(
        (sale) =>
          (!filters.occupancy_status || occupancyCodes.includes(sale.occupancy_status ?? "")) &&
          (!filters.property_type || sale.property_type === filters.property_type),
      );
    });
  });

  it("?occupancy=free rend les ventes libres", async () => {
    expect(await exportedIds("occupancy=free")).toEqual(["libre"]);
  });

  it("?homeTypes=garage rend les parkings", async () => {
    expect(await exportedIds("homeTypes=garage")).toEqual(["box"]);
  });
});

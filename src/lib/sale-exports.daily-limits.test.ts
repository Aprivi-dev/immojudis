import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { RateLimitError } from "@/lib/api-errors";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { validateSalesSearch } from "@/lib/search/search-url-state";

const mocks = vi.hoisted(() => ({
  plan: vi.fn(),
  userLimit: vi.fn(),
  daily: vi.fn(),
  getSales: vi.fn(),
  exported: vi.fn(),
  inserted: vi.fn(),
  visibleSaleIds: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: () => {
      const query = {
        select: () => query,
        eq: () => query,
        gte: () => query,
        limit: async () => mocks.exported(),
        insert: async (row: unknown) => {
          mocks.inserted(row);
          return { error: null };
        },
      };
      return query;
    },
  },
}));
vi.mock("@/lib/entitlements.server", () => ({ resolvePlanEntitlements: mocks.plan }));
vi.mock("@/lib/rate-limit", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/rate-limit")>()),
  enforceUserRateLimit: mocks.userLimit,
  enforceDailyOperationLimits: mocks.daily,
}));
vi.mock("@/lib/queries", () => ({ getSales: mocks.getSales }));
vi.mock("@/lib/geocoding", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/geocoding")>()),
  geocodeAddress: vi.fn(),
}));
vi.mock("@/lib/sale-publication-guard", () => ({
  getPublicationVisibleSaleIds: mocks.visibleSaleIds,
}));
vi.mock("@/lib/usage", () => ({ recordFeatureUsageEvent: vi.fn() }));

import { exportSalesCsv } from "@/lib/sale-exports";
import { SALES_CSV_EXPORT_DAILY_ROWS } from "@/lib/rate-limit-policies";

const request = new Request("https://immojudis.com/api/sales/export");
const auth = { userId: "user-1", claims: {}, supabase: {} } as unknown as SupabaseAuthContext;
const search = validateSalesSearch({});
const analyse = { plan: "analyse" };

const catalogue = Array.from({ length: 700 }, (_, index) => ({
  ...EXAMPLE_SALE,
  id: `sale-${index}`,
}));

/** Lignes déjà exportées aujourd'hui, telles que `sale_data_exports` les renvoie. */
const alreadyExported = (...rowCounts: number[]) =>
  mocks.exported.mockResolvedValue({
    data: rowCounts.map((row_count) => ({ row_count })),
    error: null,
  });

describe("plafonds journaliers de l'export CSV", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.plan.mockResolvedValue(analyse);
    mocks.userLimit.mockResolvedValue(1);
    mocks.daily.mockResolvedValue(undefined);
    mocks.getSales.mockResolvedValue(catalogue);
    mocks.visibleSaleIds.mockImplementation(async (ids: string[]) => new Set(ids));
    alreadyExported();
  });

  it("n'use aucun compteur pour un compte sans droit", async () => {
    mocks.plan.mockResolvedValue({ plan: "decouverte" });
    await expect(exportSalesCsv({ auth, search, request })).rejects.toThrow("Export CSV réservé");
    expect(mocks.daily).not.toHaveBeenCalled();
    expect(mocks.getSales).not.toHaveBeenCalled();
  });

  it("applique le plafond du CSV après le droit, avec la part de l'offre de lancement", async () => {
    await exportSalesCsv({ auth, search, request });
    expect(mocks.daily).toHaveBeenLastCalledWith({
      request,
      userId: "user-1",
      operation: "salesCsvExport",
      launchOffer: false,
    });
    mocks.plan.mockResolvedValue({ ...analyse, launchOffer: true });
    await exportSalesCsv({ auth, search, request });
    expect(mocks.daily).toHaveBeenLastCalledWith(
      expect.objectContaining({ operation: "salesCsvExport", launchOffer: true }),
    );
  });

  it("refuse sans rien lire ni exporter quand le plafond journalier est atteint", async () => {
    mocks.daily.mockRejectedValue(
      new RateLimitError(undefined, 3600, "Limite quotidienne atteinte, réessayez demain."),
    );
    await expect(exportSalesCsv({ auth, search, request })).rejects.toBeInstanceOf(RateLimitError);
    expect(mocks.getSales).not.toHaveBeenCalled();
    expect(mocks.inserted).not.toHaveBeenCalled();
  });

  it("exporte 500 lignes au plus par fichier quand le budget du jour est entier", async () => {
    const result = await exportSalesCsv({ auth, search, request });
    expect(result.rowCount).toBe(500);
    expect(mocks.inserted).toHaveBeenCalledWith(
      expect.objectContaining({ export_kind: "sales_csv", row_count: 500 }),
    );
  });

  it("réduit le CSV aux lignes qui restent du plafond de 2 000 lignes par compte et par jour", async () => {
    expect(SALES_CSV_EXPORT_DAILY_ROWS).toBe(2_000);
    alreadyExported(500, 500, 500, 300);
    const result = await exportSalesCsv({ auth, search, request });
    expect(result.rowCount).toBe(200);
    expect(result.content.split("\n")).toHaveLength(201);
  });

  it("refuse le CSV quand les 2 000 lignes du jour sont exportées, avec le message quotidien", async () => {
    alreadyExported(500, 500, 500, 500);
    const failure = await exportSalesCsv({ auth, search, request }).catch((error) => error);
    expect(failure).toBeInstanceOf(RateLimitError);
    expect(failure.publicMessage).toBe("Limite quotidienne atteinte, réessayez demain.");
    expect(failure.retryAfterSeconds).toBeGreaterThanOrEqual(1);
    expect(mocks.getSales).not.toHaveBeenCalled();
    expect(mocks.inserted).not.toHaveBeenCalled();
  });

  it("échoue fermé si le décompte des lignes est illisible", async () => {
    mocks.exported.mockResolvedValue({ data: null, error: new Error("base indisponible") });
    await expect(exportSalesCsv({ auth, search, request })).rejects.toThrow("base indisponible");
    expect(mocks.getSales).not.toHaveBeenCalled();
  });

  it("n'exporte ni ne compte une vente que la garde de publication écarte", async () => {
    mocks.getSales.mockResolvedValue(catalogue.slice(0, 3));
    mocks.visibleSaleIds.mockResolvedValue(new Set(["sale-0", "sale-2"]));
    const result = await exportSalesCsv({ auth, search, request });
    expect(mocks.visibleSaleIds).toHaveBeenCalledWith(["sale-0", "sale-1", "sale-2"]);
    expect(result.rowCount).toBe(2);
    expect(result.content.split("\n").map((row) => row.split(",")[0])).toEqual([
      "id",
      "sale-0",
      "sale-2",
    ]);
    expect(mocks.inserted).toHaveBeenCalledWith(expect.objectContaining({ row_count: 2 }));
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { EXAMPLE_SALE_RECORDS } from "@/lib/example-sale";
import type { AuctionSale } from "@/lib/types";
import { createFakeSupabase, type FakeSupabase } from "@/test/fake-supabase";
import { buildPlanEntitlements } from "./property-report/entitlements";

/**
 * Réponse de l'enregistrement d'un rapport sur une ligne existante : la base est simulée en mémoire,
 * la construction du rapport (marché, cadastre, quotas) par des valeurs fixes.
 */

const SALE_ID = "51515151-5151-4515-8515-515151515151";
const ANALYSIS = buildPlanEntitlements("analyse");
const { sale: exampleSale, marketEstimate } = EXAMPLE_SALE_RECORDS.bordeaux;
const sale = { ...exampleSale, id: SALE_ID } as AuctionSale;

const mocks = vi.hoisted(() => ({ db: null as unknown as FakeSupabase }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: new Proxy({}, { get: (_, key) => Reflect.get(mocks.db.client, key) }),
}));
vi.mock("@/lib/entitlements.server", () => ({
  assertFeatureEntitlementVia: async () => ({ plan: ANALYSIS, door: "plan" }),
  getSaleForDoor: async () => ({ sale, enrichmentKey: null }),
}));
vi.mock("@/lib/property-report/repository", () => ({
  getActiveComparableSales: async () => ({ scopeLabel: "Même ville", sales: [] }),
  getCadastralParcels: async () => [],
  getDpeDiagnostics: async () => [],
  getUrbanPlanningSignals: async () => [],
  getValuationBacktestForReport: async () => null,
  getExistingReportId: async () => "report-existing",
}));
vi.mock("@/lib/rate-limit", () => ({ enforceDailyOperationLimits: async () => undefined }));
vi.mock("@/lib/sale-market-estimates", () => ({
  getPrecomputedMarketEstimate: async () => marketEstimate,
}));
vi.mock("@/lib/rent-reference.server", () => ({ loadSaleRentReference: async () => null }));
vi.mock("@/lib/usage", () => ({ recordFeatureUsageEvent: vi.fn() }));

import { savePropertyReport } from "./property-reports";

const auth = {
  userId: "user-1",
  claims: {},
  accountTier: "premium",
  userRole: "user",
  isAdmin: false,
  supabase: {},
} as unknown as SupabaseAuthContext;
const request = new Request("https://immojudis.test/api/property-reports", { method: "POST" });

beforeEach(() => {
  mocks.db = createFakeSupabase({
    saved_property_reports: [
      {
        id: "report-existing",
        user_id: "user-1",
        sale_id: SALE_ID,
        report_kind: "opportunity",
        title: "TITRE-LIBRE-7701",
        user_notes: "NOTES-PRIVEES-7702",
        share_enabled: true,
        share_token: "LIEN-CLAIR-7703",
        share_token_hash: "EMPREINTE-7704",
        updated_at: "2026-11-01T10:00:00.000Z",
      },
    ],
  });
});

describe("enregistrement d'un rapport sur une ligne existante", () => {
  it("renvoie la ligne mise à jour sans ancien titre libre, notes ni colonnes du lien stocké", async () => {
    const { report } = await savePropertyReport({
      auth,
      input: { saleId: SALE_ID, reportKind: "opportunity" } as never,
      request,
    });

    // C'est bien la ligne existante, mise à jour : ses notes y sont toujours en base.
    expect(report.id).toBe("report-existing");
    expect(mocks.db.rows("saved_property_reports")).toHaveLength(1);
    expect(mocks.db.rows("saved_property_reports")[0].user_notes).toBe("NOTES-PRIVEES-7702");
    for (const column of ["title", "user_notes", "share_token", "share_token_hash"]) {
      expect(report, column).not.toHaveProperty(column);
    }
    const response = JSON.stringify(report);
    for (const leftover of ["NOTES-PRIVEES", "LIEN-CLAIR", "EMPREINTE"]) {
      expect(response, leftover).not.toContain(leftover);
    }
  });

  it("écrit encore un titre automatique : la base peut avoir la colonne NOT NULL au déploiement", async () => {
    await savePropertyReport({
      auth,
      input: { saleId: SALE_ID, reportKind: "opportunity" } as never,
      request,
    });

    const [upsert] = mocks.db.queries.filter(
      (query) => query.table === "saved_property_reports" && query.action === "upsert",
    );
    expect((upsert.payload as { title?: unknown }).title).toMatch(/^Rapport \S/);
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthRequiredError, ForbiddenError, RateLimitError } from "@/lib/api-errors";
import { SalePublicationUnavailableError } from "@/lib/sale-publication-guard";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  entitlement: vi.fn(),
  sale: vi.fn(),
  rate: vi.fn(),
  summary: vi.fn(),
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: () => "bearer",
  requireSupabaseAuthContext: mocks.auth,
}));
vi.mock("@/lib/entitlements.server", () => ({
  assertFeatureEntitlementVia: mocks.entitlement,
  getSaleForDoor: mocks.sale,
}));
vi.mock("@/lib/rate-limit", () => ({ enforceUserRateLimit: mocks.rate }));
vi.mock("@/lib/sale-land-report.server", () => ({ readLandSummary: mocks.summary }));
import { GET } from "./route";

const id = "11111111-1111-4111-8111-111111111111";
const auth = { userId: "compte", supabase: {} };

function request(saleId = id) {
  return GET(new Request(`https://immojudis.com/api/v1/sales/${saleId}/land-summary`), {
    params: Promise.resolve({ id: saleId }),
  });
}

describe("résumé de la parcelle", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    for (const level of ["info", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => undefined);
    }
    mocks.auth.mockResolvedValue(auth);
    mocks.entitlement.mockResolvedValue({ plan: { plan: "analyse" }, door: "plan" });
    mocks.sale.mockResolvedValue({ sale: {} });
    mocks.summary.mockResolvedValue({ status: "pending" });
  });

  it("rend la réponse du service, sans cache partagé", async () => {
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({ status: "pending" });
    expect(mocks.summary).toHaveBeenCalledWith(id);
  });

  it("s'ouvre par le déblocage de cette vente", async () => {
    mocks.entitlement.mockResolvedValue({ plan: { plan: "decouverte" }, door: "unlock" });
    expect((await request()).status).toBe(200);
    for (const feature of ["property.urbanPlanning", "property.cadastralAnalysis"]) {
      expect(mocks.entitlement).toHaveBeenCalledWith(auth, feature, expect.any(String), {
        saleId: id,
      });
    }
    expect(mocks.sale).toHaveBeenCalledWith(auth, id, "unlock");
  });

  it.each([
    ["un visiteur", 401, () => mocks.auth.mockRejectedValue(new AuthRequiredError("x"))],
    ["un compte sans droit", 403, () => mocks.entitlement.mockRejectedValue(new ForbiddenError())],
    [
      "une vente retirée",
      404,
      () => mocks.sale.mockRejectedValue(new SalePublicationUnavailableError()),
    ],
    ["trop de demandes", 429, () => mocks.rate.mockRejectedValue(new RateLimitError())],
  ])("n'apprend rien du dossier : %s", async (_who, status, arrange) => {
    arrange();
    const response = await request();
    expect(response.status).toBe(status);
    expect(await response.text()).not.toMatch(/pending|absent|ready/);
    expect(mocks.summary).not.toHaveBeenCalled();
  });

  it("ne lit pas la vente d'un compte sans droit", async () => {
    mocks.entitlement.mockRejectedValue(new ForbiddenError());
    await request();
    expect(mocks.sale).not.toHaveBeenCalled();
  });
});

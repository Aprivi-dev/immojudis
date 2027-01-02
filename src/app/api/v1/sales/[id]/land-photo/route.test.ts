import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthRequiredError, ForbiddenError, RateLimitError } from "@/lib/api-errors";
import { SalePublicationUnavailableError } from "@/lib/sale-publication-guard";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  entitlement: vi.fn(),
  sale: vi.fn(),
  rate: vi.fn(),
  daily: vi.fn(),
  summary: vi.fn(),
  photo: vi.fn(),
}));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: () => "bearer",
  requireSupabaseAuthContext: mocks.auth,
}));
vi.mock("@/lib/entitlements.server", () => ({
  assertFeatureEntitlementVia: mocks.entitlement,
  getSaleForDoor: mocks.sale,
}));
vi.mock("@/lib/rate-limit", () => ({
  enforceUserRateLimit: mocks.rate,
  enforceDailyOperationLimits: mocks.daily,
}));
vi.mock("@/lib/sale-land-report.server", () => ({ readLandSummary: mocks.summary }));
vi.mock("@/lib/land-photo.server", () => ({ fetchLandPhoto: mocks.photo }));
import { GET } from "./route";

const id = "11111111-1111-4111-8111-111111111111";
const auth = { userId: "compte", supabase: {} };

const geometry = { type: "Polygon", coordinates: [] };

function request(period = "1950") {
  return GET(new Request(`https://immojudis.com/api/v1/sales/${id}/land-photo?period=${period}`), {
    params: Promise.resolve({ id }),
  });
}

describe("photo aérienne de la parcelle", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    for (const level of ["info", "warn", "error"] as const) {
      vi.spyOn(console, level).mockImplementation(() => undefined);
    }
    mocks.auth.mockResolvedValue(auth);
    mocks.entitlement.mockResolvedValue({ plan: { plan: "analyse" }, door: "plan" });
    mocks.sale.mockResolvedValue({ sale: {} });
    mocks.summary.mockResolvedValue({ status: "ready", summary: { parcels: [{ geometry }] } });
    mocks.photo.mockResolvedValue({ image: new Uint8Array([7]), year: 1953, bbox: [1.5, 2, 3, 4] });
  });

  it("rend l'image et son année, jamais gardées", async () => {
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(response.headers.get("x-photo-year")).toBe("1953");
    expect(response.headers.get("x-photo-frame")).toBe("1.5,2,3,4");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([7]));
    expect(mocks.photo).toHaveBeenCalledWith([geometry], "1950");
    expect(mocks.rate).toHaveBeenCalledWith(
      expect.objectContaining({ bucketKey: "land-photo", limit: 30, windowSeconds: 60 }),
    );
    expect(mocks.daily).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "compte", operation: "landPhoto", launchOffer: false }),
    );
  });

  it("année inconnue : pas d'en-tête", async () => {
    mocks.photo.mockResolvedValue({ image: new Uint8Array([7]), year: null, bbox: [1.5, 2, 3, 4] });
    expect((await request()).headers.has("x-photo-year")).toBe(false);
  });

  it("pas de photo à cette date : 404", async () => {
    mocks.photo.mockResolvedValue(null);
    expect((await request()).status).toBe(404);
  });

  it.each([{ status: "absent", reason: "withheld" }, { status: "pending" }])(
    "aucune parcelle transmise quand le résumé est %j",
    async (answer) => {
      mocks.summary.mockResolvedValue(answer);
      mocks.photo.mockResolvedValue(null);
      expect((await request()).status).toBe(404);
      expect(mocks.photo).toHaveBeenCalledWith([], "1950");
    },
  );

  it("refuse une autre période", async () => {
    expect((await request("1970")).status).toBe(400);
    expect(mocks.summary).not.toHaveBeenCalled();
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
    ["plafond du jour", 429, () => mocks.daily.mockRejectedValue(new RateLimitError())],
  ])("n'apprend rien du dossier : %s", async (_who, status, arrange) => {
    arrange();
    const response = await request();
    expect(response.status).toBe(status);
    expect(response.headers.get("content-type")).toContain("json");
    expect(mocks.summary).not.toHaveBeenCalled();
    expect(mocks.photo).not.toHaveBeenCalled();
  });

  it("ne lit pas la vente d'un compte sans droit", async () => {
    mocks.entitlement.mockRejectedValue(new ForbiddenError());
    await request();
    expect(mocks.sale).not.toHaveBeenCalled();
  });
});

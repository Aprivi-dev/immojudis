import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotFoundError } from "@/lib/api-errors";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  enforce: vi.fn(),
  saleFeatureDoor: vi.fn(),
  readSale: vi.fn(),
  getOutlook: vi.fn(),
}));

vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: () => "token",
  requireSupabaseAuthContext: mocks.auth,
}));
vi.mock("@/lib/rate-limit", () => ({ enforceUserRateLimit: mocks.enforce }));
vi.mock("@/lib/entitlements.server", () => ({
  saleFeatureDoor: mocks.saleFeatureDoor,
  readSaleThroughDoor: mocks.readSale,
}));
vi.mock("@/lib/audience-outlook.server", () => ({ getAudienceOutlook: mocks.getOutlook }));

import { GET } from "./route";

const saleId = "11111111-1111-4111-8111-111111111111";
const outlook = {
  access: "full" as const,
  firstSeenAt: "2026-10-01T10:00:00Z",
  signals: [
    {
      kind: "date_moved",
      title: "Date d’audience modifiée 2 fois depuis la première publication",
      detail: "Dernier changement relevé le 12 novembre 2026.",
    },
  ],
  sourcesOnline: 1,
  fees: { published: 8405, pendingNote: null, unread: false, observed: null },
};

const call = (id = saleId) =>
  GET(new Request(`https://example.test/api/sales/${id}/audience-outlook`), {
    params: Promise.resolve({ id }),
  });

describe("GET /api/sales/[id]/audience-outlook", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.auth.mockResolvedValue({ userId: "user-1" });
    mocks.enforce.mockResolvedValue(1);
    mocks.readSale.mockResolvedValue({ id: saleId });
    mocks.getOutlook.mockResolvedValue(outlook);
  });

  it("serves the signals and the fees with the sale-history right", async () => {
    mocks.saleFeatureDoor.mockResolvedValue("unlock");

    const body = await (await call()).json();

    expect(mocks.saleFeatureDoor).toHaveBeenCalledWith(
      expect.anything(),
      "property.saleHistory",
      saleId,
    );
    expect(mocks.readSale).toHaveBeenCalledWith(expect.anything(), saleId, "unlock", "id");
    expect(body).toEqual(outlook);
  });

  it("serves only the count and a yes or no to an account without the right", async () => {
    mocks.saleFeatureDoor.mockResolvedValue(null);

    const body = await (await call()).json();

    expect(body).toEqual({ access: "teaser", signalCount: 1, feesPublished: true });
    expect(JSON.stringify(body)).not.toMatch(/8405|novembre|modifiée/);
  });

  it("answers 404 for a sale the account cannot see, before reading anything", async () => {
    mocks.saleFeatureDoor.mockResolvedValue("plan");
    mocks.readSale.mockRejectedValue(new NotFoundError("Vente introuvable ou inaccessible."));

    expect((await call()).status).toBe(404);
    expect(mocks.getOutlook).not.toHaveBeenCalled();
  });

  it("refuses an identifier that is not a sale id", async () => {
    const response = await call("pas-un-identifiant");
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(mocks.getOutlook).not.toHaveBeenCalled();
  });
});

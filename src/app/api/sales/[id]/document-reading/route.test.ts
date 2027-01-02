import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotFoundError } from "@/lib/api-errors";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  enforce: vi.fn(),
  saleFeatureDoor: vi.fn(),
  getReading: vi.fn(),
  withFindings: vi.fn(),
  publicationVisible: vi.fn(),
}));

vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: () => "token",
  requireSupabaseAuthContext: mocks.auth,
}));
vi.mock("@/lib/rate-limit", () => ({ enforceUserRateLimit: mocks.enforce }));
vi.mock("@/lib/entitlements.server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/entitlements.server")>()),
  saleFeatureDoor: mocks.saleFeatureDoor,
}));
vi.mock("@/lib/sale-publication-guard", () => ({
  assertSalePublicationVisible: mocks.publicationVisible,
}));
vi.mock("@/lib/document-reading.server", () => ({ getDocumentReading: mocks.getReading }));
vi.mock("@/lib/document-findings.server", () => ({ withDocumentFindings: mocks.withFindings }));

import { GET } from "./route";

const saleId = "11111111-1111-4111-8111-111111111111";
const reading = {
  access: "full" as const,
  status: "completed" as const,
  generatedAt: "2026-10-12T08:00:00Z",
  partial: false,
  points: [
    {
      theme: "occupation" as const,
      importance: "alerte" as const,
      title: "Bien occupé",
      explanation: null,
      quote: "occupé par un occupant",
      page: 2,
      document: null,
    },
  ],
};

const finding = {
  subject: "amiante",
  state: "present",
  title: "Amiante relevé",
  note: null,
  proofs: [],
};

function accountSeeing(views: Record<string, boolean>) {
  const from = vi.fn((view: string) => {
    const query = { select: vi.fn(), eq: vi.fn(), maybeSingle: vi.fn() };
    query.select.mockReturnValue(query);
    query.eq.mockReturnValue(query);
    query.maybeSingle.mockResolvedValue({ data: views[view] ? { id: saleId } : null, error: null });
    return query;
  });
  mocks.auth.mockResolvedValue({ userId: "user-1", supabase: { from } });
  return from;
}

const call = () =>
  GET(new Request(`https://example.test/api/sales/${saleId}/document-reading`), {
    params: Promise.resolve({ id: saleId }),
  });

describe("GET /api/sales/[id]/document-reading", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mocks.enforce.mockResolvedValue(1);
    mocks.getReading.mockResolvedValue(reading);
    mocks.withFindings.mockImplementation(async (_, full) => ({ ...full, findings: [finding] }));
    mocks.publicationVisible.mockResolvedValue(undefined);
  });

  it("serves the verified points to Analyse, read through the full catalogue view", async () => {
    mocks.saleFeatureDoor.mockResolvedValue("plan");
    const from = accountSeeing({ v_auction_sales_app: true });

    const response = await call();

    expect(mocks.saleFeatureDoor).toHaveBeenCalledWith(
      expect.anything(),
      "property.documentReading",
      saleId,
    );
    expect(from).toHaveBeenCalledWith("v_auction_sales_app");
    expect(await response.json()).toMatchObject({ access: "full", points: [{ page: 2 }] });
    expect(response.headers.get("cache-control")).toBe("private, no-store");
  });

  it("serves the verified points on a sale the account unlocked, without the full view", async () => {
    mocks.saleFeatureDoor.mockResolvedValue("unlock");
    const from = accountSeeing({ v_auction_sales_unlocked: true });

    const response = await call();

    expect(from).toHaveBeenCalledWith("v_auction_sales_unlocked");
    expect(from).not.toHaveBeenCalledWith("v_auction_sales_app");
    expect(await response.json()).toMatchObject({ access: "full", points: [{ page: 2 }] });
  });

  it("serves only the counts to an account that did not unlock this sale", async () => {
    mocks.saleFeatureDoor.mockResolvedValue(null);
    const from = accountSeeing({ v_auction_sales_discovery: true });

    const response = await call();
    const body = await response.json();

    expect(from).toHaveBeenCalledWith("v_auction_sales_discovery");
    expect(body).toEqual({
      access: "teaser",
      pointCount: 1,
      alertCount: 1,
      occupationCount: 1,
      themes: ["occupation"],
    });
    expect(JSON.stringify(body)).not.toContain("occupé par");
    expect(mocks.withFindings).not.toHaveBeenCalled();
  });

  it.each([
    ["plan", "v_auction_sales_app"],
    ["unlock", "v_auction_sales_unlocked"],
  ])("adds what the pieces establish for an open sale (door %s)", async (door, view) => {
    mocks.saleFeatureDoor.mockResolvedValue(door);
    accountSeeing({ [view]: true });

    expect(await (await call()).json()).toMatchObject({ findings: [finding] });
    expect(mocks.withFindings).toHaveBeenCalledWith(saleId, reading);
  });

  it("answers 404 when the unlocked sale is no longer visible, without reading the reading", async () => {
    mocks.saleFeatureDoor.mockResolvedValue("unlock");
    accountSeeing({ v_auction_sales_unlocked: false });

    const response = await call();

    expect(response.status).toBe(404);
    expect(mocks.getReading).not.toHaveBeenCalled();
  });

  it.each(["plan", "unlock", null] as const)(
    "answers 404 for a quarantined sale (door %s), without reading the reading",
    async (door) => {
      mocks.saleFeatureDoor.mockResolvedValue(door);
      accountSeeing({
        v_auction_sales_app: true,
        v_auction_sales_unlocked: true,
        v_auction_sales_discovery: true,
      });
      mocks.publicationVisible.mockRejectedValue(
        new NotFoundError("Vente introuvable ou inaccessible."),
      );

      const response = await call();

      expect(response.status).toBe(404);
      expect(mocks.publicationVisible).toHaveBeenCalledWith(saleId);
      expect(mocks.getReading).not.toHaveBeenCalled();
    },
  );
});

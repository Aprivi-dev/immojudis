import { beforeEach, describe, expect, it, vi } from "vitest";
import { AuthRequiredError } from "@/lib/api-errors";
import { RATE_LIMIT_POLICIES } from "@/lib/rate-limit-policies";

/**
 * Routes limitées avec le vrai `@/lib/rate-limit` : seule la fonction de base
 * (`supabaseAdmin.rpc("consume_api_rate_limit")`) est simulée. Les autres tests de route simulent le
 * limiteur entier ; celui-ci vérifie ce que la route renvoie vraiment selon la réponse de la base.
 */

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  rpc: vi.fn(),
  from: vi.fn(),
  projections: vi.fn(),
  claims: vi.fn(),
  statistics: vi.fn(),
  portal: vi.fn(),
}));

vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: () => "token",
  requireSupabaseAuthContext: mocks.auth,
}));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: mocks.rpc } }));
vi.mock("@/lib/account-product-events.server", () => ({ recordAccountProductEvent: vi.fn() }));
vi.mock("@/lib/ai-review-projections.server", () => ({
  readAiReviewProjections: mocks.projections,
}));
vi.mock("@/lib/auction-fact-claims", () => ({ readSaleFactClaims: mocks.claims }));
vi.mock("@/lib/sale-publication-guard", () => ({ assertSalePublicationVisible: vi.fn() }));
vi.mock("@/lib/sales-statistics", () => ({ getSalesStatistics: mocks.statistics }));
vi.mock("@/lib/billing", () => ({ createBillingPortalSession: mocks.portal }));

import { GET as aiReview } from "./sales/ai-review/route";
import { GET as facts } from "./sales/[id]/facts/route";
import { GET as statistics } from "./sales/statistics/route";
import { POST as portal } from "./billing/portal/route";

const saleId = "11111111-1111-4111-8111-111111111111";
const saleIds = (count: number) =>
  Array.from(
    { length: count },
    (_, index) => `11111111-1111-4111-8111-${String(index).padStart(12, "0")}`,
  );
const callAiReview = (ids = [saleId]) =>
  aiReview(
    new Request(
      `https://example.test/api/sales/ai-review?${ids.map((id) => `id=${id}`).join("&")}`,
    ),
  );
const callFacts = () =>
  facts(new Request(`https://example.test/api/sales/${saleId}/facts`), {
    params: Promise.resolve({ id: saleId }),
  });
const callStatistics = () => statistics(new Request("https://example.test/api/sales/statistics"));
const callPortal = (intent?: "manage" | "cancel") =>
  portal(
    new Request("https://example.test/api/billing/portal", {
      method: "POST",
      ...(intent ? { body: JSON.stringify({ intent }) } : {}),
    }),
  );

/** Base qui compte comme `consume_api_rate_limit` : par compte et par seau, refus au-delà du plafond. */
function countingDatabase() {
  const counts = new Map<string, number>();
  mocks.rpc.mockImplementation(
    async (_name: string, args: { p_user_id: string; p_bucket_key: string; p_limit: number }) => {
      const key = `${args.p_user_id}|${args.p_bucket_key}`;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      return count > args.p_limit
        ? { data: null, error: { message: "Rate limit exceeded." } }
        : { data: count, error: null };
    },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  for (const level of ["warn", "error", "info"] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
  mocks.auth.mockResolvedValue({ userId: "user-1", supabase: { from: mocks.from } });
  mocks.from.mockReturnValue({ select: () => ({ in: async () => ({ data: [], error: null }) }) });
  mocks.projections.mockResolvedValue([]);
  mocks.statistics.mockResolvedValue({ summary: { sampleSize: 0 } });
  mocks.portal.mockResolvedValue({ url: "https://billing.stripe.test/s" });
});

describe("limiteur réel, base simulée", () => {
  it("plafond atteint : 429, Retry-After et RateLimit-*, sans lecture", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "Rate limit exceeded." } });

    const response = await callAiReview();

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toMatch(/^\d+$/);
    expect(response.headers.get("ratelimit-limit")).toBe(
      String(RATE_LIMIT_POLICIES.aiReviewBatch.limit),
    );
    expect(response.headers.get("ratelimit-remaining")).toBe("0");
    expect(await response.json()).toMatchObject({ ok: false, code: "RATE_LIMITED" });
    expect(mocks.from).not.toHaveBeenCalled();
  });

  it("sous le plafond : 200 et quota restant dans les en-têtes", async () => {
    mocks.rpc.mockResolvedValue({ data: 7, error: null });

    const response = await callAiReview();

    expect(response.status).toBe(200);
    expect(response.headers.get("ratelimit-limit")).toBe("180");
    expect(response.headers.get("ratelimit-remaining")).toBe("173");
    expect(mocks.rpc).toHaveBeenCalledWith("consume_api_rate_limit", {
      p_bucket_key: "sales.ai-review",
      p_limit: 180,
      p_user_id: "user-1",
      p_window_seconds: 60,
    });
  });

  it.each([
    ["sans message", ""],
    ["avec un message de la base", "canceling statement due to statement timeout"],
  ])("panne du limiteur %s : 503, sans lecture ni calcul", async (_label, message) => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message } });

    const responses = [await callFacts(), await callStatistics(), await callAiReview()];

    expect(responses.map((response) => response.status)).toEqual([503, 503, 503]);
    for (const response of responses) {
      const body = await response.json();
      expect(body).toMatchObject({ ok: false, code: "INTERNAL_ERROR" });
      expect(JSON.stringify(body)).not.toContain("statement timeout");
    }
    expect(mocks.from).not.toHaveBeenCalled();
    expect(mocks.statistics).not.toHaveBeenCalled();
  });

  it("sans session : 401 sans consommer le seau", async () => {
    mocks.auth.mockRejectedValue(new AuthRequiredError("Unauthorized: missing bearer token"));

    expect((await callAiReview()).status).toBe(401);
    expect((await callFacts()).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("portail de facturation : la résiliation reste possible après onze ouvertures du portail", async () => {
    countingDatabase();

    for (let call = 1; call <= 11; call += 1) {
      expect((await callPortal("manage")).status).toBe(200);
    }
    const cancel = await callPortal("cancel");

    expect(cancel.status).toBe(200);
    expect(mocks.portal).toHaveBeenLastCalledWith(expect.objectContaining({ intent: "cancel" }));
  });

  it("relecture IA : 100 identifiants au plus par appel, refus avant de consommer le seau", async () => {
    mocks.rpc.mockResolvedValue({ data: 1, error: null });

    expect((await callAiReview(saleIds(101))).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
    expect((await callAiReview(saleIds(100))).status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
});

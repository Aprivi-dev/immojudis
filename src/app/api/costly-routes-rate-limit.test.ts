import { beforeEach, describe, expect, it, vi } from "vitest";
import { RateLimitError } from "@/lib/api-errors";
import { RATE_LIMIT_POLICIES } from "@/lib/rate-limit-policies";

/**
 * Routes connectées coûteuses limitées par l'audit du 07/12/2026 (n° 23) : sous le plafond la
 * réponse est normale, au-dessus elle est refusée (429, `Retry-After`) et le calcul n'est pas lancé.
 */

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  enforceUser: vi.fn(),
  evaluateAlerts: vi.fn(),
  statistics: vi.fn(),
  dpeExplorer: vi.fn(),
  audienceTracking: vi.fn(),
  publicationRequest: vi.fn(),
  monitorSaleChanges: vi.fn(),
  billingPortal: vi.fn(),
  aiReviewProjections: vi.fn(),
  factClaims: vi.fn(),
  saleRead: vi.fn(),
}));

vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: () => "token",
  requireSupabaseAuthContext: mocks.auth,
}));
vi.mock("@/lib/rate-limit", () => ({ enforceUserRateLimit: mocks.enforceUser }));
vi.mock("@/lib/alert-matches", () => ({
  DEFAULT_ALERT_EVALUATION_SALE_LIMIT: 6_000,
  evaluateUserAlertMatches: mocks.evaluateAlerts,
  listUserAlertMatches: vi.fn(),
}));
vi.mock("@/lib/sales-statistics", () => ({ getSalesStatistics: mocks.statistics }));
vi.mock("@/lib/dpe-explorer", () => ({
  dpeExplorerQuerySchema: { parse: (value: unknown) => value },
  getDpeExplorer: mocks.dpeExplorer,
}));
vi.mock("@/lib/audience-tracking", () => ({ getAudienceTracking: mocks.audienceTracking }));
vi.mock("@/lib/publication-requests", () => ({ getPublicationRequest: mocks.publicationRequest }));
vi.mock("@/lib/sale-change-monitor", () => ({
  listSaleChangeEvents: vi.fn(),
  monitorUserSaleChanges: mocks.monitorSaleChanges,
  saleChangeEventActionSchema: { parse: (value: unknown) => value },
  updateSaleChangeEventState: vi.fn(),
}));
vi.mock("@/lib/billing", () => ({ createBillingPortalSession: mocks.billingPortal }));
vi.mock("@/lib/ai-review-projections.server", () => ({
  readAiReviewProjections: mocks.aiReviewProjections,
}));
vi.mock("@/lib/auction-fact-claims", () => ({ readSaleFactClaims: mocks.factClaims }));
vi.mock("@/lib/sale-publication-guard", () => ({ assertSalePublicationVisible: vi.fn() }));
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: {} }));

import { POST as alertMatchesPost } from "./alerts/matches/route";
import { GET as statisticsGet } from "./sales/statistics/route";
import { GET as aiReviewGet } from "./sales/ai-review/route";
import { GET as dpeExplorerGet } from "./dpe/explorer/route";
import { GET as factsGet } from "./sales/[id]/facts/route";
import { GET as publicationRequestGet } from "./publication-requests/[id]/route";
import { GET as audienceTrackingGet } from "./audience-tracking/route";
import { POST as saleChangeEventsPost } from "./sale-change-events/route";
import { POST as billingPortalPost } from "./billing/portal/route";

const saleId = "11111111-1111-4111-8111-111111111111";
const requestId = "22222222-2222-4222-8222-222222222222";
const url = (path: string) => `https://example.test/api/${path}`;

const evaluation = {
  evaluatedAt: "2026-12-10T10:00:00.000Z",
  alertCount: 1,
  saleCount: 10,
  matchCount: 0,
  notificationCount: 0,
  persisted: true,
  failedAlertCount: 0,
  alertFailures: [],
  matches: [],
};

/** Compteur par compte et par seau, à fenêtre fixe, comme `consume_api_rate_limit`. */
function countingLimiter() {
  const counts = new Map<string, number>();
  mocks.enforceUser.mockImplementation(
    async (input: { userId: string; bucketKey: string; limit: number; windowSeconds: number }) => {
      const key = `${input.userId}|${input.bucketKey}`;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      if (count > input.limit) throw new RateLimitError(undefined, input.windowSeconds);
      return count;
    },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  mocks.auth.mockResolvedValue({ userId: "user-1", supabase: { from: mocks.saleRead } });
  mocks.enforceUser.mockResolvedValue(1);
  mocks.evaluateAlerts.mockResolvedValue(evaluation);
  mocks.statistics.mockResolvedValue({ summary: { sampleSize: 3 } });
});

describe("POST /api/alerts/matches : 10 évaluations par heure et par compte", () => {
  const evaluate = () =>
    alertMatchesPost(
      new Request(url("alerts/matches"), {
        method: "POST",
        body: JSON.stringify({ persist: true }),
      }),
    );

  it("évalue normalement sous le plafond, refuse la onzième sans rien évaluer", async () => {
    countingLimiter();

    for (let call = 1; call <= 10; call += 1) {
      const response = await evaluate();
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ alertCount: 1, matchCount: 0 });
    }
    const refused = await evaluate();

    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("3600");
    expect(await refused.json()).toMatchObject({ code: "RATE_LIMITED" });
    expect(mocks.evaluateAlerts).toHaveBeenCalledTimes(10);
    expect(mocks.enforceUser).toHaveBeenLastCalledWith({
      userId: "user-1",
      bucketKey: "alerts.matches.evaluate",
      ...RATE_LIMIT_POLICIES.formSubmit,
      context: expect.objectContaining({ scope: "api.alerts.matches.evaluate" }),
    });
  });

  it("garde un seau par compte : le plafond d'un compte ne refuse pas l'autre", async () => {
    countingLimiter();
    for (let call = 1; call <= 11; call += 1) await evaluate();

    mocks.auth.mockResolvedValue({ userId: "user-2", supabase: { from: mocks.saleRead } });
    expect((await evaluate()).status).toBe(200);
  });
});

describe("GET /api/sales/statistics : 30 appels par minute et par compte", () => {
  const statistics = () => statisticsGet(new Request(url("sales/statistics?department=33")));

  it("calcule normalement sous le plafond, refuse le trente et unième sans rien calculer", async () => {
    countingLimiter();

    for (let call = 1; call <= 30; call += 1) {
      const response = await statistics();
      expect(response.status).toBe(200);
      expect(response.headers.get("x-immojudis-statistics-sample-size")).toBe("3");
    }
    const refused = await statistics();

    expect(refused.status).toBe(429);
    expect(refused.headers.get("retry-after")).toBe("60");
    expect(mocks.statistics).toHaveBeenCalledTimes(30);
    expect(mocks.enforceUser).toHaveBeenLastCalledWith({
      userId: "user-1",
      bucketKey: "sales.statistics",
      ...RATE_LIMIT_POLICIES.compute,
      context: expect.objectContaining({ scope: "sales.statistics" }),
    });
  });
});

describe("autres routes connectées coûteuses : refus 429 avant le calcul", () => {
  const routes: Array<{
    name: string;
    bucketKey: string;
    policy: { limit: number; windowSeconds: number };
    call: () => Promise<Response>;
    costly: Array<ReturnType<typeof vi.fn>>;
  }> = [
    {
      name: "GET /api/sales/ai-review",
      bucketKey: "sales.ai-review",
      policy: RATE_LIMIT_POLICIES.aiReviewBatch,
      call: () => aiReviewGet(new Request(url(`sales/ai-review?id=${saleId}`))),
      costly: [mocks.saleRead, mocks.aiReviewProjections],
    },
    {
      name: "GET /api/dpe/explorer",
      bucketKey: "dpe.explorer",
      policy: RATE_LIMIT_POLICIES.compute,
      call: () => dpeExplorerGet(new Request(url("dpe/explorer?department=33"))),
      costly: [mocks.dpeExplorer],
    },
    {
      name: "GET /api/sales/[id]/facts",
      bucketKey: "sale-facts",
      policy: RATE_LIMIT_POLICIES.compute,
      call: () =>
        factsGet(new Request(url(`sales/${saleId}/facts`)), {
          params: Promise.resolve({ id: saleId }),
        }),
      costly: [mocks.saleRead, mocks.factClaims],
    },
    {
      name: "GET /api/publication-requests/[id]",
      bucketKey: "publication-requests.read",
      policy: RATE_LIMIT_POLICIES.compute,
      call: () =>
        publicationRequestGet(new Request(url(`publication-requests/${requestId}`)), {
          params: Promise.resolve({ id: requestId }),
        }),
      costly: [mocks.publicationRequest],
    },
    {
      name: "GET /api/audience-tracking",
      bucketKey: "audience-tracking",
      policy: RATE_LIMIT_POLICIES.compute,
      call: () => audienceTrackingGet(new Request(url("audience-tracking"))),
      costly: [mocks.audienceTracking],
    },
    {
      name: "POST /api/sale-change-events",
      bucketKey: "sale-change-events.monitor",
      policy: RATE_LIMIT_POLICIES.compute,
      call: () => saleChangeEventsPost(new Request(url("sale-change-events"), { method: "POST" })),
      costly: [mocks.monitorSaleChanges],
    },
    {
      name: "POST /api/billing/portal",
      bucketKey: "billing.portal",
      policy: RATE_LIMIT_POLICIES.compute,
      call: () => billingPortalPost(new Request(url("billing/portal"), { method: "POST" })),
      costly: [mocks.billingPortal],
    },
  ];

  it.each(routes)("$name : 429 et Retry-After, sans calcul", async (route) => {
    mocks.enforceUser.mockRejectedValue(new RateLimitError(undefined, 19));

    const response = await route.call();

    expect(response.status).toBe(429);
    expect(response.headers.get("retry-after")).toBe("19");
    expect(await response.json()).toMatchObject({ code: "RATE_LIMITED" });
    for (const costly of route.costly) expect(costly).not.toHaveBeenCalled();
    expect(mocks.enforceUser).toHaveBeenCalledWith({
      userId: "user-1",
      bucketKey: route.bucketKey,
      ...route.policy,
      context: expect.objectContaining({ requestId: expect.any(String) }),
    });
  });
});

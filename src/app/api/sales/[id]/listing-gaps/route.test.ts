import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotFoundError, RateLimitError } from "@/lib/api-errors";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  enforce: vi.fn(),
  daily: vi.fn(),
  saleFeatureDoor: vi.fn(),
  readSale: vi.fn(),
  getSale: vi.fn(),
  plan: vi.fn(),
  configured: vi.fn(),
  reading: vi.fn(),
  listingText: vi.fn(),
  cached: vi.fn(),
  compute: vi.fn(),
  source: vi.fn(),
}));

vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: () => "token",
  requireSupabaseAuthContext: mocks.auth,
}));
vi.mock("@/lib/rate-limit", () => ({
  enforceUserRateLimit: mocks.enforce,
  enforceDailyOperationLimits: mocks.daily,
}));
vi.mock("@/lib/entitlements.server", () => ({
  saleFeatureDoor: mocks.saleFeatureDoor,
  readSaleThroughDoor: mocks.readSale,
  getSaleForDoor: mocks.getSale,
  resolvePlanEntitlements: mocks.plan,
}));
vi.mock("@/lib/dossier-ai.server", async (importOriginal) => {
  const original = await importOriginal<typeof import("@/lib/dossier-ai.server")>();
  return {
    DossierAiUnavailableError: original.DossierAiUnavailableError,
    noteDossierAiFailure: original.noteDossierAiFailure,
    dossierAiConfigured: mocks.configured,
  };
});
vi.mock("@/lib/document-reading.server", () => ({ getDocumentReading: mocks.reading }));
vi.mock("@/lib/dossier-question.server", () => ({ saleReadingSource: mocks.source }));
vi.mock("@/lib/listing-gaps.server", () => ({
  listingTextForGaps: mocks.listingText,
  readCachedListingGaps: mocks.cached,
  computeListingGaps: mocks.compute,
}));

import { DossierAiUnavailableError } from "@/lib/dossier-ai.server";
import { GET } from "./route";

const saleId = "11111111-1111-4111-8111-111111111111";
const points = [{ title: "Bail en cours", quote: "loué selon bail", page: 4 }];
const gaps = [{ kind: "omission", title: "Bail non annoncé", quote: "loué selon bail", page: 4 }];

/** La ligne de fin de requête écrite par `apiRoute`, au niveau donné. */
const logLine = (level: "info" | "error") =>
  JSON.parse(String(vi.mocked(console[level]).mock.lastCall?.[0])) as Record<string, unknown>;

const call = () =>
  GET(new Request(`https://example.test/api/sales/${saleId}/listing-gaps`), {
    params: Promise.resolve({ id: saleId }),
  });

describe("GET /api/sales/[id]/listing-gaps", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    mocks.auth.mockResolvedValue({ userId: "user-1" });
    mocks.enforce.mockResolvedValue(1);
    mocks.daily.mockResolvedValue(undefined);
    mocks.saleFeatureDoor.mockResolvedValue("plan");
    mocks.readSale.mockResolvedValue({ id: saleId });
    mocks.getSale.mockResolvedValue({ sale: { id: saleId }, enrichmentKey: null });
    mocks.plan.mockResolvedValue({ launchOffer: false });
    mocks.configured.mockReturnValue(true);
    mocks.reading.mockResolvedValue({ status: "completed", points });
    mocks.listingText.mockReturnValue("Texte de l'annonce");
    mocks.cached.mockResolvedValue(null);
    mocks.compute.mockResolvedValue(gaps);
    mocks.source.mockResolvedValue({ sourceUrl: "https://example.test/vente", excluded: false });
  });

  it("tells an account without the right only that the comparison exists, and computes nothing", async () => {
    mocks.saleFeatureDoor.mockResolvedValue(null);

    expect(await (await call()).json()).toEqual({ access: "teaser" });
    expect(mocks.readSale).toHaveBeenCalledWith(expect.anything(), saleId, null, "id");
    expect(mocks.reading).not.toHaveBeenCalled();
    expect(mocks.compute).not.toHaveBeenCalled();
  });

  it("answers 404 for a sale the account cannot see", async () => {
    mocks.getSale.mockRejectedValue(new NotFoundError("Vente introuvable ou inaccessible."));
    expect((await call()).status).toBe(404);
    expect(mocks.compute).not.toHaveBeenCalled();
  });

  it("reads nothing for a sale excluded from automatic reading, even from a stored comparison", async () => {
    mocks.source.mockResolvedValue({ sourceUrl: "https://example.test/vente", excluded: true });
    mocks.cached.mockResolvedValue(gaps);

    expect(await (await call()).json()).toEqual({
      access: "full",
      status: "unavailable",
      gaps: [],
    });
    expect(mocks.reading).not.toHaveBeenCalled();
    expect(mocks.compute).not.toHaveBeenCalled();
  });

  it("serves a stored comparison without calling the model or counting against the daily cap", async () => {
    mocks.cached.mockResolvedValue(gaps);

    expect(await (await call()).json()).toEqual({ access: "full", status: "ready", gaps });
    expect(mocks.daily).not.toHaveBeenCalled();
    expect(mocks.compute).not.toHaveBeenCalled();
  });

  it("computes the comparison once, after the daily cap", async () => {
    expect(await (await call()).json()).toEqual({ access: "full", status: "ready", gaps });
    expect(mocks.daily).toHaveBeenCalledWith(
      expect.objectContaining({ userId: "user-1", operation: "listingGaps" }),
    );
    expect(mocks.compute).toHaveBeenCalledWith("Texte de l'annonce", points);
  });

  it("waits for the reading of the documents, and says unavailable when there is none", async () => {
    mocks.reading.mockResolvedValue({ status: "pending", points: [] });
    expect(await (await call()).json()).toMatchObject({ status: "pending", gaps: [] });

    mocks.reading.mockResolvedValue({ status: "completed", points: [] });
    expect(await (await call()).json()).toMatchObject({ status: "unavailable" });

    mocks.reading.mockResolvedValue({ status: "unavailable", points: [] });
    expect(await (await call()).json()).toMatchObject({ status: "unavailable" });
    expect(mocks.compute).not.toHaveBeenCalled();
  });

  it("says unavailable without a key, and notes the missing configuration in the log", async () => {
    mocks.configured.mockReturnValue(false);
    expect(await (await call()).json()).toMatchObject({ status: "unavailable" });
    expect(mocks.compute).not.toHaveBeenCalled();
    expect(logLine("info")).toMatchObject({
      scope: "listing-gaps",
      status: 200,
      aiFailure: "not_configured",
    });
  });

  it("answers 503 when the model fails, with its category in the log line", async () => {
    mocks.compute.mockRejectedValue(
      new DossierAiUnavailableError("provider_error", { status: 529, type: "overloaded_error" }),
    );
    const response = await call();
    expect(response.status).toBe(503);
    const body = await response.json();
    expect(body).toMatchObject({ error: "Comparaison de l’annonce et des pièces indisponible." });
    expect(JSON.stringify(body)).not.toContain("provider_error");
    expect(logLine("error")).toMatchObject({
      scope: "listing-gaps",
      requestId: response.headers.get("x-request-id"),
      status: 503,
      durationMs: expect.any(Number),
      aiFailure: "provider_error",
      providerStatus: 529,
      aiErrorType: "overloaded_error",
    });

    for (const reason of ["timeout", "rate_limited", "unreadable", "not_configured"] as const) {
      mocks.compute.mockRejectedValue(new DossierAiUnavailableError(reason));
      expect((await call()).status).toBe(503);
      expect(logLine("error")).toMatchObject({ aiFailure: reason, status: 503 });
    }
  });

  it("keeps the block hidden when our checks withheld the answer, and logs it", async () => {
    mocks.compute.mockRejectedValue(new DossierAiUnavailableError("withheld"));
    expect(await (await call()).json()).toEqual({
      access: "full",
      status: "unavailable",
      gaps: [],
    });
    expect(logLine("info")).toMatchObject({ status: 200, aiFailure: "withheld" });
  });

  it("lets an error that is not the model's through, without an AI category", async () => {
    mocks.compute.mockRejectedValue(new Error("Connection terminated unexpectedly"));
    expect((await call()).status).toBe(500);
    expect(logLine("error")).not.toHaveProperty("aiFailure");
  });

  it("does not call the model once the daily cap is reached", async () => {
    mocks.daily.mockRejectedValue(new RateLimitError("Limite quotidienne atteinte."));
    expect((await call()).status).toBe(429);
    expect(mocks.compute).not.toHaveBeenCalled();
  });
});

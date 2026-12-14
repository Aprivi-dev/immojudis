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
  refund: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: () => "token",
  requireSupabaseAuthContext: mocks.auth,
}));
vi.mock("@/lib/rate-limit", () => ({
  enforceUserRateLimit: mocks.enforce,
  enforceDailyOperationLimits: mocks.daily,
  refundDailyOperation: mocks.refund,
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
    chargedDossierAiCall: original.chargedDossierAiCall,
    dossierAiLogFields: original.dossierAiLogFields,
    dossierAiConfigured: mocks.configured,
  };
});
// Décompte des demandes (`record_dossier_ai_request_outcome`) : aucune écriture réelle.
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: mocks.rpc } }));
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
const ready = { status: "ready", gaps };
/** Ce que `enforceDailyOperationLimits` a compté pour l'appel. */
const charge = { windowStartedAt: "2026-12-10T00:00:00.000Z", user: {}, buckets: [] };

/** Les issues comptées pour les demandes faites depuis le début du test : [issue, type d'accès]. */
const counted = () =>
  mocks.rpc.mock.calls
    .filter(([name]) => name === "record_dossier_ai_request_outcome")
    .map(([, args]) => [args.p_outcome, args.p_access_kind]);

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
    mocks.daily.mockResolvedValue(charge);
    mocks.refund.mockResolvedValue(undefined);
    mocks.saleFeatureDoor.mockResolvedValue("plan");
    mocks.readSale.mockResolvedValue({ id: saleId });
    mocks.getSale.mockResolvedValue({ sale: { id: saleId }, enrichmentKey: null });
    mocks.plan.mockResolvedValue({ launchOffer: false });
    mocks.configured.mockReturnValue(true);
    mocks.reading.mockResolvedValue({ status: "completed", points });
    mocks.listingText.mockReturnValue("Texte de l'annonce");
    mocks.cached.mockResolvedValue(null);
    mocks.compute.mockResolvedValue(ready);
    mocks.source.mockResolvedValue({ sourceUrl: "https://example.test/vente", excluded: false });
    mocks.rpc.mockResolvedValue({ data: null, error: null });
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
    mocks.cached.mockResolvedValue(ready);

    expect(await (await call()).json()).toEqual({
      access: "full",
      status: "unavailable",
      gaps: [],
    });
    expect(mocks.reading).not.toHaveBeenCalled();
    expect(mocks.compute).not.toHaveBeenCalled();
  });

  it("serves a stored comparison without calling the model or counting against the daily cap", async () => {
    mocks.cached.mockResolvedValue(ready);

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

  it("gives the daily count back when the provider produced nothing, and only then", async () => {
    mocks.compute.mockRejectedValue(
      new DossierAiUnavailableError("provider_error", { status: 529, type: "overloaded_error" }),
    );
    expect((await call()).status).toBe(503);
    expect(mocks.daily).toHaveBeenCalledTimes(1);
    expect(mocks.refund).toHaveBeenCalledWith(charge);

    mocks.refund.mockClear();
    mocks.compute.mockRejectedValue(new DossierAiUnavailableError("unreadable", {}, "max_tokens"));
    expect((await call()).status).toBe(503);
    expect(mocks.refund).not.toHaveBeenCalled();

    // Refus du contenu envoyé, ou coupure sans statut HTTP : l'appel a pu être facturé.
    for (const provider of [{ status: 400, type: "invalid_request_error" }, {}]) {
      mocks.compute.mockRejectedValue(new DossierAiUnavailableError("provider_error", provider));
      expect((await call()).status).toBe(503);
    }
    expect(mocks.refund).not.toHaveBeenCalled();

    mocks.compute.mockResolvedValue(ready);
    expect((await call()).status).toBe(200);
    expect(mocks.daily).toHaveBeenCalledTimes(5);
    expect(mocks.refund).not.toHaveBeenCalled();
  });

  it("keeps the block hidden when our checks withheld the answer, and logs it", async () => {
    mocks.compute.mockResolvedValue({ status: "withheld" });
    expect(await (await call()).json()).toEqual({
      access: "full",
      status: "unavailable",
      gaps: [],
    });
    expect(logLine("info")).toMatchObject({ status: 200, aiFailure: "withheld" });
    expect(mocks.refund).not.toHaveBeenCalled();
  });

  it("reads a withheld answer already kept before the daily cap: the visit costs nothing", async () => {
    mocks.cached.mockResolvedValue({ status: "withheld" });
    expect(await (await call()).json()).toEqual({
      access: "full",
      status: "unavailable",
      gaps: [],
    });
    expect(mocks.daily).not.toHaveBeenCalled();
    expect(mocks.compute).not.toHaveBeenCalled();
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

  describe("anonymous count of the requests (one outcome per request)", () => {
    const withheld = { status: "withheld" };

    it.each([
      ["a comparison computed through the Analyse offer", () => {}, 200, ["served", "analyse"]],
      [
        "a comparison computed on an unlocked sale",
        () => mocks.saleFeatureDoor.mockResolvedValue("unlock"),
        200,
        ["served", "unlocked_sale"],
      ],
      [
        "a stored comparison",
        () => mocks.cached.mockResolvedValue(ready),
        200,
        ["served_cached", "analyse"],
      ],
      [
        "a stored refusal of our checks",
        () => mocks.cached.mockResolvedValue(withheld),
        200,
        ["withheld", "analyse"],
      ],
      [
        "a computed refusal of our checks",
        () => mocks.compute.mockResolvedValue(withheld),
        200,
        ["withheld", "analyse"],
      ],
      [
        "a reading still pending",
        () => mocks.reading.mockResolvedValue({ status: "pending", points: [] }),
        200,
        ["pending", "analyse"],
      ],
      [
        "a sale excluded from automatic reading",
        () =>
          mocks.source.mockResolvedValue({
            sourceUrl: "https://example.test/vente",
            excluded: true,
          }),
        200,
        ["excluded", "analyse"],
      ],
      [
        "a reading without any point",
        () => mocks.reading.mockResolvedValue({ status: "completed", points: [] }),
        200,
        ["no_documents", "analyse"],
      ],
      [
        "a failed reading",
        () => mocks.reading.mockResolvedValue({ status: "failed", points: [] }),
        200,
        ["no_documents", "analyse"],
      ],
      ["no key", () => mocks.configured.mockReturnValue(false), 200, ["not_configured", "analyse"]],
      [
        "the daily cap",
        () => mocks.daily.mockRejectedValue(new RateLimitError("Limite quotidienne atteinte.")),
        429,
        ["quota_reached", "analyse"],
      ],
      [
        "a model failure",
        () => mocks.compute.mockRejectedValue(new DossierAiUnavailableError("unreadable")),
        503,
        ["failed", "analyse"],
      ],
      [
        "another error once the right is known",
        () => mocks.reading.mockRejectedValue(new Error("Connection terminated unexpectedly")),
        500,
        ["failed", "analyse"],
      ],
    ] as const)("counts %s", async (_name, arrange, status, outcome) => {
      arrange();
      expect((await call()).status).toBe(status);
      expect(counted()).toEqual([outcome]);
    });

    it.each([
      [
        "the teaser of an account without the right",
        () => mocks.saleFeatureDoor.mockResolvedValue(null),
        200,
      ],
      [
        "too many requests in the minute",
        () => mocks.enforce.mockRejectedValue(new RateLimitError()),
        429,
      ],
      [
        "a sale the account cannot see",
        () => mocks.getSale.mockRejectedValue(new NotFoundError("Vente introuvable.")),
        404,
      ],
      [
        "an administrator",
        () => mocks.auth.mockResolvedValue({ userId: "admin-1", isAdmin: true }),
        200,
      ],
    ] as const)("counts nothing for %s", async (_name, arrange, status) => {
      arrange();
      expect((await call()).status).toBe(status);
      expect(counted()).toEqual([]);
    });

    it("keeps the comparison when the count cannot be written, and logs it without the outcome", async () => {
      mocks.rpc.mockRejectedValue(new Error("fetch failed"));
      const response = await call();
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ access: "full", status: "ready", gaps });
      await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
      const lines = vi
        .mocked(console.warn)
        .mock.calls.map(([line]) => JSON.parse(String(line)))
        .filter((line) => line.event === "request_outcome_write_failed");
      expect(lines).toEqual([
        {
          scope: "dossier-ai",
          event: "request_outcome_write_failed",
          reason: "exception",
          code: null,
        },
      ]);
    });
  });
});

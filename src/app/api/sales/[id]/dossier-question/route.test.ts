import { beforeEach, describe, expect, it, vi } from "vitest";
import { NotFoundError, RateLimitError } from "@/lib/api-errors";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  enforce: vi.fn(),
  daily: vi.fn(),
  saleFeatureDoor: vi.fn(),
  readSale: vi.fn(),
  plan: vi.fn(),
  configured: vi.fn(),
  documents: vi.fn(),
  answer: vi.fn(),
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
  resolvePlanEntitlements: mocks.plan,
}));
vi.mock("@/lib/dossier-ai.server", async (importOriginal) => ({
  DossierAiUnavailableError: (await importOriginal<typeof import("@/lib/dossier-ai.server")>())
    .DossierAiUnavailableError,
  dossierAiConfigured: mocks.configured,
}));
vi.mock("@/lib/dossier-question.server", () => ({
  getDossierDocuments: mocks.documents,
  answerDossierQuestion: mocks.answer,
}));

import { DossierAiUnavailableError } from "@/lib/dossier-ai.server";
import { GET, POST } from "./route";

const saleId = "11111111-1111-4111-8111-111111111111";
const url = `https://example.test/api/sales/${saleId}/dossier-question`;
const context = { params: Promise.resolve({ id: saleId }) };
const documents = [{ index: 1, label: "PV", url: null, documentType: "pv_huissier", pages: [] }];
const result = { status: "answered", answer: "Oui.", citations: [], partial: false };

const ask = (body: unknown) =>
  POST(
    new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
    context,
  );

describe("/api/sales/[id]/dossier-question", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.auth.mockResolvedValue({ userId: "user-1" });
    mocks.enforce.mockResolvedValue(1);
    mocks.daily.mockResolvedValue(undefined);
    mocks.readSale.mockResolvedValue({ id: saleId });
    mocks.plan.mockResolvedValue({ launchOffer: false });
    mocks.configured.mockReturnValue(true);
    mocks.documents.mockResolvedValue(documents);
    mocks.answer.mockResolvedValue(result);
    mocks.saleFeatureDoor.mockResolvedValue("unlock");
  });

  describe("GET", () => {
    it("tells an account without the right only that the feature exists, without reading the documents", async () => {
      mocks.saleFeatureDoor.mockResolvedValue(null);
      expect(await (await GET(new Request(url), context)).json()).toEqual({ access: "teaser" });
      expect(mocks.documents).not.toHaveBeenCalled();
    });

    it("says the box is available when the sale has readable documents", async () => {
      expect(await (await GET(new Request(url), context)).json()).toEqual({
        access: "full",
        available: true,
        documentCount: 1,
      });
      expect(mocks.saleFeatureDoor).toHaveBeenCalledWith(
        expect.anything(),
        "property.documentReading",
        saleId,
      );
    });

    it("hides the box when no key is configured or the sale has no readable document", async () => {
      mocks.configured.mockReturnValue(false);
      expect(await (await GET(new Request(url), context)).json()).toMatchObject({
        available: false,
      });
      expect(mocks.documents).not.toHaveBeenCalled();

      mocks.configured.mockReturnValue(true);
      mocks.documents.mockResolvedValue([]);
      expect(await (await GET(new Request(url), context)).json()).toMatchObject({
        available: false,
      });
    });

    it("answers 404 for a sale the account cannot see", async () => {
      mocks.readSale.mockRejectedValue(new NotFoundError("Vente introuvable ou inaccessible."));
      expect((await GET(new Request(url), context)).status).toBe(404);
    });
  });

  describe("POST", () => {
    it("answers a question on an unlocked sale, after the daily cap", async () => {
      const response = await ask({ question: "  Le bien est-il   loué ? " });

      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ result });
      expect(mocks.answer).toHaveBeenCalledWith(documents, "Le bien est-il loué ?");
      expect(mocks.daily).toHaveBeenCalledWith(
        expect.objectContaining({ userId: "user-1", operation: "dossierQuestion" }),
      );
      expect(mocks.daily.mock.invocationCallOrder[0]).toBeLessThan(
        mocks.answer.mock.invocationCallOrder[0],
      );
    });

    it("refuses a missing, short or oversized question before any read", async () => {
      for (const body of [
        {},
        { question: "Loué ?" },
        { question: "a".repeat(401) },
        "pas du json",
      ]) {
        expect((await ask(body)).status).toBe(400);
      }
      expect(mocks.saleFeatureDoor).not.toHaveBeenCalled();
      expect(mocks.answer).not.toHaveBeenCalled();
    });

    it("refuses an account without the right, without reading the documents or calling the model", async () => {
      mocks.saleFeatureDoor.mockResolvedValue(null);
      expect((await ask({ question: "Le bien est-il loué ?" })).status).toBe(403);
      expect(mocks.documents).not.toHaveBeenCalled();
      expect(mocks.answer).not.toHaveBeenCalled();
    });

    it("answers 404 for a sale the account cannot see", async () => {
      mocks.readSale.mockRejectedValue(new NotFoundError("Vente introuvable ou inaccessible."));
      expect((await ask({ question: "Le bien est-il loué ?" })).status).toBe(404);
      expect(mocks.answer).not.toHaveBeenCalled();
    });

    it("answers 404 when the sale has no readable document (or is excluded from reading)", async () => {
      mocks.documents.mockResolvedValue([]);
      expect((await ask({ question: "Le bien est-il loué ?" })).status).toBe(404);
      expect(mocks.daily).not.toHaveBeenCalled();
      expect(mocks.answer).not.toHaveBeenCalled();
    });

    it("answers 503 without a key, and when the model gives nothing usable", async () => {
      mocks.configured.mockReturnValue(false);
      expect((await ask({ question: "Le bien est-il loué ?" })).status).toBe(503);
      expect(mocks.answer).not.toHaveBeenCalled();

      mocks.configured.mockReturnValue(true);
      mocks.answer.mockRejectedValue(new DossierAiUnavailableError("refused"));
      const response = await ask({ question: "Le bien est-il loué ?" });
      expect(response.status).toBe(503);
      expect(JSON.stringify(await response.json())).not.toContain("refused");
    });

    it("does not call the model once the daily cap is reached", async () => {
      mocks.daily.mockRejectedValue(new RateLimitError("Limite quotidienne atteinte."));
      expect((await ask({ question: "Le bien est-il loué ?" })).status).toBe(429);
      expect(mocks.answer).not.toHaveBeenCalled();
    });
  });
});

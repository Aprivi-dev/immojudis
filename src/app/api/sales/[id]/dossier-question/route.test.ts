import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { AuthRequiredError, NotFoundError, RateLimitError } from "@/lib/api-errors";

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
  refund: vi.fn(),
  insert: vi.fn(),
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
// Issue de l'appel au modèle (`dossier_ai_call_outcomes`) et décompte des demandes
// (`record_dossier_ai_request_outcome`) : aucune écriture réelle.
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: () => ({ insert: mocks.insert }), rpc: mocks.rpc },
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
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    mocks.auth.mockResolvedValue({ userId: "user-1" });
    mocks.enforce.mockResolvedValue(1);
    mocks.daily.mockResolvedValue(charge);
    mocks.refund.mockResolvedValue(undefined);
    mocks.readSale.mockResolvedValue({ id: saleId });
    mocks.plan.mockResolvedValue({ launchOffer: false });
    mocks.configured.mockReturnValue(true);
    mocks.documents.mockResolvedValue(documents);
    mocks.answer.mockResolvedValue(result);
    mocks.saleFeatureDoor.mockResolvedValue("unlock");
    mocks.rpc.mockResolvedValue({ data: null, error: null });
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

    it("counts no request: neither the teaser nor the availability of the box asks the model", async () => {
      await GET(new Request(url), context);
      mocks.configured.mockReturnValue(false);
      await GET(new Request(url), context);
      mocks.saleFeatureDoor.mockResolvedValue(null);
      expect(await (await GET(new Request(url), context)).json()).toEqual({ access: "teaser" });
      expect(counted()).toEqual([]);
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

    it("refuses a question that is not well-formed Unicode, before the daily cap and the model", async () => {
      const response = await ask({ question: "Le bien est-il loué ? \ud800" });
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({
        error: "Écrivez une question de 8 à 400 caractères.",
      });
      expect(mocks.daily).not.toHaveBeenCalled();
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
      expect(logLine("error")).toMatchObject({ status: 503, aiFailure: "not_configured" });

      mocks.configured.mockReturnValue(true);
      for (const reason of ["timeout", "rate_limited", "provider_error", "unreadable"] as const) {
        mocks.answer.mockRejectedValue(new DossierAiUnavailableError(reason));
        const response = await ask({ question: "Le bien est-il loué ?" });
        expect(response.status).toBe(503);
        const body = await response.json();
        expect(body).toMatchObject({
          error:
            "La réponse n’a pas pu être préparée. Réessayez dans un instant, ou lisez la pièce directement.",
        });
        expect(JSON.stringify(body)).not.toContain(reason);
        expect(logLine("error")).toMatchObject({
          scope: "dossier-question",
          requestId: response.headers.get("x-request-id"),
          status: 503,
          durationMs: expect.any(Number),
          aiFailure: reason,
        });
      }
    });

    describe("with the real call to the model (simulated provider, no network)", () => {
      afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
      });

      it("never writes the question, the documents or the provider's message in the log line", async () => {
        const { askDossierAi } =
          await vi.importActual<typeof import("@/lib/dossier-ai.server")>(
            "@/lib/dossier-ai.server",
          );
        vi.stubEnv("ANTHROPIC_API_KEY", "sk-route-test");
        // Le fournisseur reprend le texte envoyé dans son message d'erreur : un nom y figure.
        vi.stubGlobal(
          "fetch",
          vi.fn(
            async () =>
              new Response(
                JSON.stringify({
                  type: "error",
                  error: {
                    type: "invalid_request_error",
                    message: "messages.0.content: « Mme Claire Martin occupe-t-elle le bien ? »",
                  },
                }),
                { status: 400, headers: { "content-type": "application/json" } },
              ),
          ),
        );
        mocks.insert.mockResolvedValue({ error: null });
        const question = "Mme Claire Martin occupe-t-elle encore le bien ?";
        mocks.answer.mockImplementation(() =>
          askDossierAi({
            operation: "dossier_question",
            instructions: "Consigne",
            stable: "Bail consenti à Mme Claire Martin",
            question,
            schema: z.object({ found: z.boolean() }),
          }),
        );

        const response = await ask({ question });
        expect(response.status).toBe(503);
        const line = String(vi.mocked(console.error).mock.lastCall?.[0]);
        expect(JSON.parse(line)).toMatchObject({
          scope: "dossier-question",
          status: 503,
          aiFailure: "provider_error",
          providerStatus: 400,
          aiErrorType: "invalid_request_error",
        });
        expect(line).not.toContain("Martin");
        // L'issue gardée pour l'alerte d'exploitation : la catégorie et le statut, rien de la question.
        expect(mocks.insert).toHaveBeenCalledWith({
          operation: "dossier_question",
          outcome: "provider_error",
          provider_status: 400,
        });
        expect(JSON.stringify(mocks.insert.mock.calls)).not.toContain("Martin");
        // Un refus du contenu envoyé, qu'une question peut provoquer, reste compté.
        expect(mocks.refund).not.toHaveBeenCalled();
      });
    });

    it("never writes the answer in the log line", async () => {
      mocks.answer.mockResolvedValue({ ...result, answer: "Oui, Mme Claire Martin." });
      await ask({ question: "Le bien est-il occupé ?" });
      const line = String(vi.mocked(console.info).mock.lastCall?.[0]);
      expect(JSON.parse(line)).toMatchObject({ scope: "dossier-question", status: 200 });
      expect(line).not.toContain("Martin");
      expect(mocks.refund).not.toHaveBeenCalled();
    });

    it("keeps the daily count of an unreadable answer, gives back a provider's refusal", async () => {
      mocks.answer.mockRejectedValue(new DossierAiUnavailableError("unreadable", {}, "refusal"));
      expect((await ask({ question: "Le bien est-il loué ?" })).status).toBe(503);
      expect(mocks.refund).not.toHaveBeenCalled();

      mocks.answer.mockRejectedValue(
        new DossierAiUnavailableError("rate_limited", { status: 429 }),
      );
      expect((await ask({ question: "Le bien est-il loué ?" })).status).toBe(503);
      expect(mocks.refund).toHaveBeenCalledWith(charge);
    });

    it("does not call the model once the daily cap is reached", async () => {
      mocks.daily.mockRejectedValue(new RateLimitError("Limite quotidienne atteinte."));
      expect((await ask({ question: "Le bien est-il loué ?" })).status).toBe(429);
      expect(mocks.answer).not.toHaveBeenCalled();
    });

    describe("anonymous count of the questions (one outcome per question)", () => {
      const question = { question: "Le bien est-il loué ?" };
      const notFound = {
        status: "not_found",
        answer: "Les pièces…",
        citations: [],
        partial: false,
      };

      it.each([
        ["an answer on an unlocked sale", () => {}, question, 200, ["served", "unlocked_sale"]],
        [
          "an answer through the Analyse offer",
          () => mocks.saleFeatureDoor.mockResolvedValue("plan"),
          question,
          200,
          ["served", "analyse"],
        ],
        [
          "« the documents do not tell », withheld by our checks or not",
          () => mocks.answer.mockResolvedValue(notFound),
          question,
          200,
          ["served", "unlocked_sale"],
        ],
        [
          "an unreadable question",
          () => {},
          { question: "Loué ?" },
          400,
          ["invalid_question", null],
        ],
        [
          "an account without the right",
          () => mocks.saleFeatureDoor.mockResolvedValue(null),
          question,
          403,
          ["no_access", null],
        ],
        [
          "no key",
          () => mocks.configured.mockReturnValue(false),
          question,
          503,
          ["not_configured", "unlocked_sale"],
        ],
        [
          "no readable document",
          () => mocks.documents.mockResolvedValue([]),
          question,
          404,
          ["no_documents", "unlocked_sale"],
        ],
        [
          "the daily cap",
          () => mocks.daily.mockRejectedValue(new RateLimitError("Limite quotidienne atteinte.")),
          question,
          429,
          ["quota_reached", "unlocked_sale"],
        ],
        [
          "a model failure",
          () => mocks.answer.mockRejectedValue(new DossierAiUnavailableError("timeout")),
          question,
          503,
          ["failed", "unlocked_sale"],
        ],
        [
          "another error once the right is known",
          () => mocks.documents.mockRejectedValue(new Error("Connection terminated unexpectedly")),
          question,
          500,
          ["failed", "unlocked_sale"],
        ],
      ] as const)("counts %s", async (_name, arrange, body, status, outcome) => {
        arrange();
        expect((await ask(body)).status).toBe(status);
        expect(counted()).toEqual([outcome]);
      });

      it.each([
        [
          "an account that is not signed in",
          () => mocks.auth.mockRejectedValue(new AuthRequiredError("Unauthorized")),
          401,
        ],
        [
          "too many questions in the minute",
          () => mocks.enforce.mockRejectedValue(new RateLimitError()),
          429,
        ],
        [
          "a sale the account cannot see",
          () => mocks.readSale.mockRejectedValue(new NotFoundError("Vente introuvable.")),
          404,
        ],
        [
          "an administrator",
          () => mocks.auth.mockResolvedValue({ userId: "admin-1", isAdmin: true }),
          200,
        ],
      ] as const)("counts nothing for %s", async (_name, arrange, status) => {
        arrange();
        expect((await ask(question)).status).toBe(status);
        expect(counted()).toEqual([]);
      });

      it("keeps the answer when the count cannot be written, and logs it without the outcome", async () => {
        mocks.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "absent" } });
        const response = await ask(question);
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ result });
        await vi.waitFor(() => expect(console.warn).toHaveBeenCalled());
        const lines = vi
          .mocked(console.warn)
          .mock.calls.map(([line]) => JSON.parse(String(line)))
          .filter((line) => line.event === "request_outcome_write_failed");
        expect(lines).toEqual([
          {
            scope: "dossier-ai",
            event: "request_outcome_write_failed",
            reason: "rpc_error",
            code: "PGRST202",
          },
        ]);
      });
    });
  });
});

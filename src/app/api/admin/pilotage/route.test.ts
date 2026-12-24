import { beforeEach, describe, expect, it, vi } from "vitest";
import { unavailablePilotage, unavailableSaleReminderAccuracy } from "@/lib/admin-pilotage";
import { AdminRequiredError, AuthRequiredError } from "@/lib/api-errors";

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  accuracy: vi.fn(),
  feedback: vi.fn(),
  ceilings: vi.fn(),
  survey: vi.fn(),
  activation: vi.fn(),
  rpc: vi.fn(),
}));
// La carte « Paiements » passe par la vraie lecture (`getAdminBillingPilotage`) : seule la base est
// simulée, pour vérifier ce que la route transmet.
vi.mock("@/integrations/supabase/client.server", () => ({ supabaseAdmin: { rpc: mocks.rpc } }));
vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: (request: Request) => {
    const header = request.headers.get("authorization");
    if (!header) throw new AuthRequiredError("Unauthorized: No authorization header provided");
    return header.replace("Bearer ", "");
  },
  // Garde de la route (`adminRoute({ guard: "admin" })`) : « user-token » est un compte ordinaire.
  requireSupabaseAuthContext: async (token: string) => ({
    userId: "admin-user",
    isAdmin: token !== "user-token",
  }),
}));
vi.mock("@/lib/admin-pilotage", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin-pilotage")>()),
  getAdminPilotage: mocks.get,
  getAdminSaleReminderAccuracy: mocks.accuracy,
}));

vi.mock("@/lib/admin-bid-ceilings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin-bid-ceilings")>()),
  getAdminBidCeilings: mocks.ceilings,
}));

vi.mock("@/lib/admin-activation", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin-activation")>()),
  getAdminActivation: mocks.activation,
}));

vi.mock("@/lib/admin-offer-opening-survey", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin-offer-opening-survey")>()),
  getAdminOfferOpeningSurvey: mocks.survey,
}));

vi.mock("@/lib/admin-sale-signal-feedback", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/admin-sale-signal-feedback")>()),
  getAdminSaleSignalFeedback: mocks.feedback,
}));

import { unavailableActivation } from "@/lib/admin-activation";
import { unavailableBidCeilings } from "@/lib/admin-bid-ceilings";
import { unavailableBillingPilotage } from "@/lib/admin-billing-pilotage";
import { unavailableDossierAiPilotage } from "@/lib/admin-dossier-ai-pilotage";
import { unavailableOfferOpeningSurvey } from "@/lib/admin-offer-opening-survey";
import { unavailableSaleSignalFeedback } from "@/lib/admin-sale-signal-feedback";
import { GET } from "./route";

const url = "https://example.test/api/admin/pilotage";

/** Les lignes que la route a journalisées en erreur. */
const errorLines = () => vi.mocked(console.error).mock.calls.map(([line]) => String(line));

describe("GET /api/admin/pilotage", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.ceilings.mockResolvedValue(unavailableBidCeilings());
    mocks.survey.mockResolvedValue(unavailableOfferOpeningSurvey());
    mocks.activation.mockResolvedValue(unavailableActivation());
    mocks.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } });
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  it("rend les agrégats sans cache, avec le jeton de l'administrateur", async () => {
    const saleReminders = {
      ...unavailableSaleReminderAccuracy(new Date("2026-11-03T06:00:00Z")),
      measuredReminders: 120,
      contradictedReminders: 1,
      contradictionRate: 1 / 120,
      verdict: "met" as const,
    };
    const signalFeedback = {
      ...unavailableSaleSignalFeedback(),
      generatedAt: "2026-11-03T06:00:00Z",
    };
    mocks.get.mockResolvedValue(unavailablePilotage());
    mocks.accuracy.mockResolvedValue(saleReminders);
    mocks.feedback.mockResolvedValue(signalFeedback);
    const bidCeilings = {
      generatedAt: "2026-11-03T06:00:00Z",
      windows: [
        { days: 7, accounts: 12, sales: 9, occurrences: 40 },
        { days: 30, accounts: 31, sales: 22, occurrences: 140 },
      ],
    };
    mocks.ceilings.mockResolvedValue(bidCeilings);

    const response = await GET(
      new Request(url, { headers: { authorization: "Bearer admin-token" } }),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("private, no-store");
    expect(await response.json()).toEqual({
      ...unavailablePilotage(),
      saleReminders,
      signalFeedback,
      bidCeilings,
      offerOpeningSurvey: unavailableOfferOpeningSurvey(),
      activation: unavailableActivation(),
      billing: unavailableBillingPilotage(),
      dossierAi: unavailableDossierAiPilotage(),
      dossierAiTokens: null,
    });
    expect(mocks.ceilings).toHaveBeenCalledWith("admin-token", expect.any(Date));
    expect(mocks.get).toHaveBeenCalledWith("admin-token", expect.any(Date));
    expect(mocks.accuracy).toHaveBeenCalledWith("admin-token", expect.any(Date));
    expect(mocks.feedback).toHaveBeenCalledWith("admin-token", expect.any(Date));
  });

  it("garde le pilotage quand les retours sur les signaux sont illisibles : « non mesuré »", async () => {
    mocks.get.mockResolvedValue(unavailablePilotage());
    mocks.accuracy.mockResolvedValue(unavailableSaleReminderAccuracy(new Date()));
    mocks.feedback.mockRejectedValue(new Error("relation sale_signal_feedback does not exist"));

    const response = await GET(
      new Request(url, { headers: { authorization: "Bearer admin-token" } }),
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.signalFeedback).toEqual(unavailableSaleSignalFeedback());
    expect(JSON.stringify(body)).not.toContain("does not exist");
  });

  it("garde le pilotage quand les plafonds calculés sont illisibles : « non mesuré »", async () => {
    mocks.get.mockResolvedValue(unavailablePilotage());
    mocks.accuracy.mockResolvedValue(unavailableSaleReminderAccuracy(new Date()));
    mocks.feedback.mockResolvedValue(unavailableSaleSignalFeedback());
    mocks.ceilings.mockRejectedValue(new Error("function admin_pilotage_bid_ceilings failed"));

    const response = await GET(
      new Request(url, { headers: { authorization: "Bearer admin-token" } }),
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.bidCeilings).toEqual(unavailableBidCeilings());
    expect(JSON.stringify(body)).not.toContain("admin_pilotage_bid_ceilings failed");
  });

  it("garde le pilotage quand les réponses du questionnaire sont illisibles : « non mesuré »", async () => {
    mocks.get.mockResolvedValue(unavailablePilotage());
    mocks.accuracy.mockResolvedValue(unavailableSaleReminderAccuracy(new Date()));
    mocks.feedback.mockResolvedValue(unavailableSaleSignalFeedback());
    mocks.survey.mockRejectedValue(new Error("function admin_offer_opening_survey_summary failed"));

    const response = await GET(
      new Request(url, { headers: { authorization: "Bearer admin-token" } }),
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.offerOpeningSurvey).toEqual(unavailableOfferOpeningSurvey());
    expect(JSON.stringify(body)).not.toContain("admin_offer_opening_survey_summary failed");
  });

  it("garde le pilotage quand l'activation est illisible : « non mesuré »", async () => {
    mocks.get.mockResolvedValue(unavailablePilotage());
    mocks.accuracy.mockResolvedValue(unavailableSaleReminderAccuracy(new Date()));
    mocks.feedback.mockResolvedValue(unavailableSaleSignalFeedback());
    mocks.activation.mockRejectedValue(new Error("function admin_pilotage_activation failed"));

    const response = await GET(
      new Request(url, { headers: { authorization: "Bearer admin-token" } }),
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.activation).toEqual(unavailableActivation());
    expect(JSON.stringify(body)).not.toContain("admin_pilotage_activation failed");
  });

  it("ne transmet aucun paiement de 0 à 4 : le serveur les masque avant de répondre", async () => {
    mocks.get.mockResolvedValue(unavailablePilotage());
    mocks.accuracy.mockResolvedValue(unavailableSaleReminderAccuracy(new Date()));
    mocks.feedback.mockResolvedValue(unavailableSaleSignalFeedback());
    const last30Days = {
      purchases_started: 14,
      purchases_paid: 11,
      purchases_paid_unlocked: 8,
      purchases_paid_credit: 3,
      purchases_refunded: 1,
      purchases_disputed: 0,
      purchases_dispute_lost: 0,
      unlocks_free: 4,
      unlocks_credit: 9,
      subscriptions_started: 2,
      cancellations_requested: 0,
    };
    mocks.rpc.mockResolvedValue({
      data: {
        last_30_days: last30Days,
        subscriptions: {
          active: 12,
          cancel_scheduled: 1,
          past_due: 0,
          paused: 0,
          trialing: 0,
          manual_grants: 3,
        },
      },
      error: null,
    });

    const response = await GET(
      new Request(url, { headers: { authorization: "Bearer admin-token" } }),
    );

    expect(response.status).toBe(200);
    const { billing } = await response.json();
    expect(mocks.rpc).toHaveBeenCalledWith("admin_pilotage_billing", {
      p_now: expect.any(String),
    });
    const values = [...Object.values(billing.last30Days), ...Object.values(billing.subscriptions)];
    expect(values.some((value) => typeof value === "number" && value < 5)).toBe(false);
    // 11 payés = 8 + masqué : 8 est masqué aussi ; 14 démarrés - 11 payés = 3 : démarrés masqués ;
    // 4 gratuits face à 9 par crédit et à la ligne exacte du tableau : 9 est masqué aussi.
    expect(billing.last30Days).toMatchObject({
      purchasesPaid: 11,
      purchasesPaidUnlocked: "masked",
      purchasesPaidCredit: "masked",
      purchasesStarted: "masked",
      unlocksFree: "masked",
      unlocksCredit: "masked",
    });
    expect(billing.last30Days).not.toHaveProperty("unlocksPurchase");
    expect(billing).not.toHaveProperty("windows");
    expect(billing.subscriptions).toMatchObject({ active: 12, trialing: "masked" });
  });

  it("garde le pilotage quand les paiements sont illisibles : « non mesuré »", async () => {
    mocks.get.mockResolvedValue(unavailablePilotage());
    mocks.accuracy.mockResolvedValue(unavailableSaleReminderAccuracy(new Date()));
    mocks.feedback.mockResolvedValue(unavailableSaleSignalFeedback());
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { code: "42883", message: "function admin_pilotage_billing failed" },
    });

    const response = await GET(
      new Request(url, { headers: { authorization: "Bearer admin-token" } }),
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.billing).toEqual(unavailableBillingPilotage());
    expect(body.activation).toEqual(unavailableActivation());
    expect(JSON.stringify(body)).not.toContain("admin_pilotage_billing failed");
    // Journal structuré : la carte et le code de l'erreur, jamais son message.
    const lines = errorLines();
    const logged = lines.map((line) => JSON.parse(line)).find((line) => line.card === "billing");
    expect(logged).toMatchObject({
      scope: "admin.pilotage.read",
      requestId: expect.any(String),
      card: "billing",
      code: "42883",
    });
    expect(lines.join("\n")).not.toContain("admin_pilotage_billing failed");
  });

  it("ne transmet aucune demande à l'IA de 0 à 4 : le serveur les masque avant de répondre", async () => {
    mocks.get.mockResolvedValue(unavailablePilotage());
    mocks.accuracy.mockResolvedValue(unavailableSaleReminderAccuracy(new Date()));
    mocks.feedback.mockResolvedValue(unavailableSaleSignalFeedback());
    mocks.rpc.mockImplementation(async (name: string) =>
      name === "admin_pilotage_dossier_ai_requests"
        ? {
            data: {
              last_30_days: [
                { operation: "dossier_question", outcome: "served", count: 30 },
                { operation: "dossier_question", outcome: "no_access", count: 7 },
                { operation: "dossier_question", outcome: "failed", count: 2 },
                { operation: "listing_gaps", outcome: "served_cached", count: 12 },
                { operation: "listing_gaps", outcome: "withheld", count: 3 },
              ],
            },
            error: null,
          }
        : { data: null, error: { code: "PGRST202" } },
    );

    const response = await GET(
      new Request(url, { headers: { authorization: "Bearer admin-token" } }),
    );

    expect(response.status).toBe(200);
    const { dossierAi, billing } = await response.json();
    expect(mocks.rpc).toHaveBeenCalledWith("admin_pilotage_dossier_ai_requests", {
      p_now: expect.any(String),
    });
    const values = Object.values(dossierAi.last30Days).flatMap((counts) =>
      Object.values(counts as Record<string, unknown>),
    );
    expect(values.some((value) => typeof value === "number" && value < 5)).toBe(false);
    expect(dossierAi.last30Days.dossier_question).toMatchObject({
      served: 30,
      no_access: 7,
      failed: "masked",
    });
    expect(dossierAi.last30Days.listing_gaps).toMatchObject({
      served_cached: 12,
      withheld: "masked",
    });
    expect(dossierAi).not.toHaveProperty("windows");
    // Une carte illisible ne fait pas tomber l'autre.
    expect(billing).toEqual(unavailableBillingPilotage());
  });

  it("garde le pilotage quand les demandes à l'IA sont illisibles : « non mesuré »", async () => {
    mocks.get.mockResolvedValue(unavailablePilotage());
    mocks.accuracy.mockResolvedValue(unavailableSaleReminderAccuracy(new Date()));
    mocks.feedback.mockResolvedValue(unavailableSaleSignalFeedback());
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { code: "42883", message: "function admin_pilotage_dossier_ai_requests failed" },
    });

    const response = await GET(
      new Request(url, { headers: { authorization: "Bearer admin-token" } }),
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.dossierAi).toEqual(unavailableDossierAiPilotage());
    expect(JSON.stringify(body)).not.toContain("admin_pilotage_dossier_ai_requests failed");
    const lines = errorLines();
    expect(lines.map((line) => JSON.parse(line))).toContainEqual(
      expect.objectContaining({
        scope: "admin.pilotage.read",
        card: "dossier_ai",
        result: "unmeasured",
        code: "42883",
      }),
    );
    expect(lines.join("\n")).not.toContain("admin_pilotage_dossier_ai_requests failed");
  });

  it("journalise le nom d'une erreur sans code, jamais son message", async () => {
    mocks.get.mockResolvedValue(unavailablePilotage());
    mocks.accuracy.mockResolvedValue(unavailableSaleReminderAccuracy(new Date()));
    mocks.feedback.mockRejectedValue(new TypeError("adresse@example.test introuvable"));

    await GET(new Request(url, { headers: { authorization: "Bearer admin-token" } }));

    const lines = errorLines();
    expect(lines.map((line) => JSON.parse(line))).toContainEqual(
      expect.objectContaining({ card: "signal_feedback", code: "TypeError" }),
    );
    expect(lines.join("\n")).not.toContain("example.test");
  });

  it("garde le pilotage quand la mesure des rappels échoue : « non mesuré »", async () => {
    mocks.get.mockResolvedValue(unavailablePilotage());
    mocks.accuracy.mockRejectedValue(new Error("lecture impossible"));
    mocks.feedback.mockResolvedValue(unavailableSaleSignalFeedback());

    const response = await GET(
      new Request(url, { headers: { authorization: "Bearer admin-token" } }),
    );

    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.windows).toEqual(unavailablePilotage().windows);
    expect(body.saleReminders).toMatchObject({
      measuredReminders: null,
      contradictionRate: null,
      verdict: "unavailable",
    });
    expect(JSON.stringify(body)).not.toContain("lecture impossible");
  });

  it("refuse sans jeton, sans rien lire", async () => {
    const response = await GET(new Request(url));

    expect(response.status).toBe(401);
    expect(mocks.get).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("refuse un compte non administrateur", async () => {
    mocks.get.mockRejectedValue(new AdminRequiredError());
    mocks.accuracy.mockRejectedValue(new AdminRequiredError());
    mocks.feedback.mockRejectedValue(new AdminRequiredError());

    const response = await GET(
      new Request(url, { headers: { authorization: "Bearer user-token" } }),
    );

    expect(response.status).toBe(403);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });
});

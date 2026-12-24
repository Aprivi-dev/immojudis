import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  fetch: vi.fn(),
}));

vi.mock("@/integrations/supabase/client", () => ({
  supabase: { auth: { getSession: mocks.getSession } },
}));

// Ces tests portent sur les appels authentifiés : on simule une session stockée, sinon
// `authHeaders` répond « Connexion requise. » sans même lire la session.
vi.mock("@/integrations/supabase/lazy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/integrations/supabase/lazy")>()),
  hasSupabaseAuthHint: () => true,
}));

import {
  fetchAccessPlan,
  fetchBillingOffer,
  fetchLaunchOffer,
  openBillingPortal,
  openSubscriptionCancellation,
  startAnalyseCheckout,
  updateOfferOpeningNotification,
  updateOfferOpeningSurvey,
} from "./client-billing";
import { TIMEOUT_ERROR_MESSAGE } from "./fetch-error-messages";

describe("client billing API", () => {
  beforeEach(() => {
    mocks.getSession.mockReset();
    mocks.fetch.mockReset();
    mocks.getSession.mockResolvedValue({ data: { session: null }, error: null });
    vi.stubGlobal("fetch", mocks.fetch);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("refuse les appels de facturation sans session", async () => {
    await expect(fetchAccessPlan()).rejects.toThrow("Connexion requise.");
    expect(mocks.fetch).not.toHaveBeenCalled();
  });

  it("lit l'offre publique même sans session (le visiteur voit si la souscription est ouverte)", async () => {
    mocks.fetch.mockResolvedValueOnce(
      jsonResponse({ configured: true, trialAvailable: true, label: "59 € TTC / mois" }),
    );
    await expect(fetchBillingOffer()).resolves.toMatchObject({ configured: true });
    expect(mocks.fetch).toHaveBeenCalledWith("/api/billing/offer", {
      headers: {},
      cache: "no-store",
    });
  });

  it("lit l'état de l'offre de lancement sans session ni jeton, et jamais autre chose qu'un booléen", async () => {
    mocks.fetch.mockResolvedValueOnce(jsonResponse({ active: true }));
    await expect(fetchLaunchOffer()).resolves.toBe(true);
    expect(mocks.fetch).toHaveBeenCalledWith("/api/launch-offer");
    expect(mocks.getSession).not.toHaveBeenCalled();

    mocks.fetch.mockResolvedValueOnce(jsonResponse({ active: "oui" }));
    await expect(fetchLaunchOffer()).resolves.toBeNull();

    mocks.fetch.mockResolvedValueOnce(jsonResponse({ error: "Offre indisponible." }, 503));
    await expect(fetchLaunchOffer()).rejects.toThrow("Offre indisponible.");
  });

  it("envoie les réponses facultatives de la liste d'attente avec la version du texte", async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { access_token: "test-access-token" } },
      error: null,
    });
    mocks.fetch.mockResolvedValueOnce(
      jsonResponse({ notification: { requested: true, consentedAt: null } }),
    );
    await updateOfferOpeningSurvey({
      profile: "avocat",
      salesPerMonth: 4,
      priceTooExpensiveEur: null,
      priceCheapEur: 15,
      interviewAccepted: false,
    });
    const [url, init] = mocks.fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/api/billing/opening-notification");
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(String(init.body))).toEqual({
      profile: "avocat",
      salesPerMonth: 4,
      priceTooExpensiveEur: null,
      priceCheapEur: 15,
      interviewAccepted: false,
      surveyTextVersion: "2026-10-28.3",
    });
    expect(init.headers).toMatchObject({ Authorization: "Bearer test-access-token" });
  });

  it("envoie la page de la demande avec la version du texte, et rien au retrait", async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { access_token: "test-access-token" } },
      error: null,
    });
    mocks.fetch.mockImplementation(async () => jsonResponse({ notification: { requested: true } }));
    await updateOfferOpeningNotification("sale_page");
    await updateOfferOpeningNotification(null);
    expect(
      mocks.fetch.mock.calls.map(([, init]) => JSON.parse(String((init as RequestInit).body))),
    ).toEqual([
      { enabled: true, consentTextVersion: "2026-10-21", consentSource: "sale_page" },
      { enabled: false },
    ]);
  });

  it("transmet le token au endpoint du plan", async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { access_token: "test-access-token" } },
      error: null,
    });
    mocks.fetch.mockResolvedValueOnce(jsonResponse({ plan: { plan: "analyse" } }));

    await expect(fetchAccessPlan()).resolves.toEqual({ plan: { plan: "analyse" } });
    expect(mocks.fetch).toHaveBeenCalledWith(
      "/api/feature-entitlements?scope=plan",
      expect.objectContaining({ headers: { Authorization: "Bearer test-access-token" } }),
    );
  });

  it("lecture du plan : un refus garde son statut, et une requête qui pend s'arrête au délai de 30 s", async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { access_token: "test-access-token" } },
      error: null,
    });
    mocks.fetch.mockResolvedValueOnce(jsonResponse({ error: "Session expirée." }, 401));
    await expect(fetchAccessPlan()).rejects.toMatchObject({
      message: "Session expirée.",
      status: 401,
    });

    const deadline = new AbortController();
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(deadline.signal);
    mocks.fetch.mockImplementationOnce(
      (_path: string, init: RequestInit) =>
        new Promise((_resolve, reject) =>
          init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
        ),
    );
    try {
      const pending = fetchAccessPlan();
      await vi.waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(2));
      expect(timeout).toHaveBeenCalledWith(30_000);
      deadline.abort(new DOMException("Délai dépassé", "TimeoutError"));
      await expect(pending).rejects.toThrow(TIMEOUT_ERROR_MESSAGE);
    } finally {
      timeout.mockRestore();
    }
  });

  it("conserve le contrat de checkout et du portail", async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { access_token: "test-access-token" } },
      error: null,
    });
    mocks.fetch
      .mockResolvedValueOnce(jsonResponse({ url: "https://checkout.example.test" }))
      .mockResolvedValueOnce(jsonResponse({ url: "https://portal.example.test" }));

    const consent = {
      termsAccepted: true as const,
      termsVersion: "terms-v1",
      privacyVersion: "privacy-v1",
      paymentObligationAcknowledged: true as const,
      immediatePerformanceRequested: true as const,
      withdrawalInformationAcknowledged: true as const,
    };

    const returnTo = "/sales/11111111-1111-4111-8111-111111111111";
    await expect(
      startAnalyseCheckout({ consent, announcedDeductionCents: 1900, returnTo }),
    ).resolves.toEqual({
      url: "https://checkout.example.test",
    });
    await expect(openBillingPortal()).resolves.toEqual({
      url: "https://portal.example.test",
    });

    expect(mocks.fetch).toHaveBeenNthCalledWith(1, "/api/billing/checkout", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer test-access-token",
      },
      body: JSON.stringify({
        consent,
        announcedDeductionCents: 1900,
        returnTo,
        plan: "analyse",
      }),
    });
    expect(mocks.fetch).toHaveBeenNthCalledWith(2, "/api/billing/portal", {
      method: "POST",
      headers: { Authorization: "Bearer test-access-token" },
    });
  });

  it("ouvre la résiliation en n'envoyant que l'intention, jamais un identifiant d'abonnement", async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { access_token: "test-access-token" } },
      error: null,
    });
    mocks.fetch.mockResolvedValueOnce(jsonResponse({ url: "https://portal.example.test/cancel" }));

    await expect(openSubscriptionCancellation()).resolves.toEqual({
      url: "https://portal.example.test/cancel",
    });
    expect(mocks.fetch).toHaveBeenCalledWith("/api/billing/portal", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer test-access-token" },
      body: JSON.stringify({ intent: "cancel" }),
    });
  });

  it("reprend le message d’erreur de l’API ou le statut HTTP", async () => {
    mocks.getSession.mockResolvedValue({
      data: { session: { access_token: "test-access-token" } },
      error: null,
    });
    mocks.fetch
      .mockResolvedValueOnce(jsonResponse({ error: "Paiement indisponible" }, 503))
      .mockResolvedValueOnce(new Response("pas du json", { status: 502 }));

    await expect(fetchAccessPlan()).rejects.toThrow("Paiement indisponible");
    await expect(openBillingPortal()).rejects.toThrow("Erreur HTTP 502");
  });
});

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

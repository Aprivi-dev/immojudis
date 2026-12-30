import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const getUserById = vi.hoisted(() => vi.fn());
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { auth: { admin: { getUserById } } },
}));

import {
  buildCancellationConfirmationMessage,
  buildPaymentActionRequiredMessage,
  buildPaymentFailedMessage,
  buildTrialEndingMessage,
  sendCancellationConfirmationNotice,
  sendPaymentActionRequiredNotice,
  sendPaymentFailedNotice,
  sendTrialEndingNotice,
} from "./billing-notices";

describe("buildCancellationConfirmationMessage", () => {
  const base = {
    from: "Immojudis <alertes@immojudis.com>",
    to: "abonne@example.test",
    appUrl: "https://immojudis.com",
    accessEndsAt: Date.UTC(2026, 10, 20, 12) / 1000,
  };

  it("confirms the receipt, the end date and that the Découverte account remains", () => {
    const message = buildCancellationConfirmationMessage({ ...base, kind: "scheduled" });
    expect(message.subject).toBe("Confirmation de votre résiliation");
    expect(message.text).toContain("bien reçu votre demande de résiliation");
    expect(message.text).toContain("prend fin le 20 novembre 2026");
    expect(message.text).toContain("Votre compte Découverte et vos données restent accessibles.");
    expect(message.text).not.toContain("aucun montant");
    expect(message.html).toContain('href="https://immojudis.com/compte"');
  });

  it("states that nothing is charged when the trial is still running", () => {
    const message = buildCancellationConfirmationMessage({
      ...base,
      kind: "scheduled",
      trialing: true,
    });
    expect(message.text).toContain("aucun montant ne sera prélevé");
  });

  it("says the contract is over for an immediate cancellation", () => {
    const message = buildCancellationConfirmationMessage({ ...base, kind: "immediate" });
    expect(message.text).toContain("a pris fin le 20 novembre 2026");
    expect(message.text).not.toContain("reste ouvert");
  });

  it.each(["dispute", "collection_paused", "payment_pending"] as const)(
    "keeps the immediate wording whatever the suspension (%s)",
    (accessSuspension) => {
      const message = buildCancellationConfirmationMessage({
        ...base,
        kind: "immediate",
        accessSuspension,
      });
      expect(message.text).toContain(
        "Votre contrat a pris fin le 20 novembre 2026 : votre accès Analyse est terminé et l’abonnement n’est pas renouvelé.",
      );
      expect(message.text).not.toContain("suspendu");
    },
  );

  it("says access stays suspended until the pending payment is settled", () => {
    const message = buildCancellationConfirmationMessage({
      ...base,
      kind: "scheduled",
      accessSuspension: "payment_pending",
    });
    const effect =
      "Votre contrat prend fin le 20 novembre 2026, à la fin de la période en cours, et l’abonnement n’est pas renouvelé. Votre accès Analyse reste suspendu tant que le paiement en attente n’est pas réglé.";
    expect(message.text).toContain(effect);
    expect(message.html).toContain(effect);
    expect(message.text).not.toContain("reste ouvert");
    expect(message.text).not.toContain("contestation");
  });

  it("says nothing is charged and access is suspended when collection is paused by hand", () => {
    const message = buildCancellationConfirmationMessage({
      ...base,
      kind: "scheduled",
      accessSuspension: "collection_paused",
    });
    const effect =
      "Votre contrat prend fin le 20 novembre 2026, à la fin de la période en cours, et l’abonnement n’est pas renouvelé. Aucun prélèvement n’aura lieu d’ici là. Votre accès Analyse est actuellement suspendu.";
    expect(message.text).toContain(effect);
    expect(message.html).toContain(effect);
    expect(message.text).not.toContain("contestation");
    expect(message.text).not.toContain("paiement en attente");
    expect(message.text).not.toContain("reste ouvert");
  });
});

describe("buildPaymentFailedMessage", () => {
  const base = { from: "Immojudis <alertes@immojudis.com>", to: "abonne@example.test" };

  it("tells the subscriber how long access stays open and where to fix the card", () => {
    const message = buildPaymentFailedMessage({
      ...base,
      appUrl: "https://immojudis.com",
      nextAttemptAt: Date.UTC(2026, 9, 15, 12) / 1000,
    });
    expect(message.subject).toBe("Votre paiement Immojudis n'a pas abouti");
    // Same wording as § 4 of the conditions générales.
    expect(message.text).toContain(
      "Votre accès Analyse reste ouvert 7 jours à compter de la fin de la période payée pour vous permettre de mettre à jour votre moyen de paiement ; la mensualité reste due. Passé ce délai sans paiement, l’accès est suspendu. Votre compte Découverte et vos données restent accessibles.",
    );
    expect(message.text).toContain("le 15 octobre 2026");
    expect(message.text).toContain("Montant de l’abonnement : 18 € TTC / mois");
    expect(message.text).toContain("Résilier mon abonnement");
    expect(message.text).toContain("L’équipe Immojudis");
    expect(message.text).toContain("https://immojudis.com/compte");
    expect(message.html).toContain('href="https://immojudis.com/compte"');
  });

  it("falls back to a generic retry sentence when Stripe gives no date", () => {
    const message = buildPaymentFailedMessage({ ...base, appUrl: "https://immojudis.com" });
    expect(message.text).toContain("dans les prochains jours");
  });
});

describe("buildTrialEndingMessage", () => {
  const base = {
    from: "Immojudis <alertes@immojudis.com>",
    to: "abonne@example.test",
    appUrl: "https://immojudis.com",
  };
  const trialEnd = Date.UTC(2026, 9, 20, 12) / 1000;

  it("puts the real end date in the subject instead of a fixed number of days", () => {
    const message = buildTrialEndingMessage({ ...base, trialEnd });
    expect(message.subject).toBe("Votre essai Immojudis Analyse se termine le 20 octobre 2026");
    expect(message.subject).not.toContain("dans 3 jours");
  });

  it("gives the amount, the date of the first payment, how to cancel and a signature", () => {
    const message = buildTrialEndingMessage({ ...base, trialEnd, priceLabel: "18 € TTC / mois" });
    expect(message.text).toContain(
      "le premier paiement est prélevé le 20 octobre 2026 : 18 € TTC / mois",
    );
    expect(message.text).toContain("Résilier mon abonnement");
    expect(message.text).toContain("https://immojudis.com/compte");
    expect(message.text).toContain("L’équipe Immojudis");
    expect(message.text).toContain("droit de rétractation de 14 jours");
    expect(message.html).toContain('href="https://immojudis.com/compte"');
  });

  it("renvoie la rétractation vers la page « Renoncer au contrat ici », plus vers Mes droits", () => {
    const message = buildTrialEndingMessage({ ...base, trialEnd });
    const lines = message.text.split("\n");
    const at = lines.indexOf(
      "Vous disposez en principe d’un droit de rétractation de 14 jours à compter de votre souscription : Renoncer au contrat ici",
    );
    expect(at).toBeGreaterThan(-1);
    expect(lines[at + 1]).toBe("https://immojudis.com/renoncer-au-contrat");
    expect(message.html).toMatch(
      /à compter de votre souscription : <a href="https:\/\/immojudis\.com\/renoncer-au-contrat"[^>]*>Renoncer au contrat ici<\/a>/,
    );
    expect(message.text).not.toContain("mes-droits");
    expect(message.html).not.toContain("mes-droits");
  });

  it("échappe le libellé du lien de rétractation dans le HTML", async () => {
    vi.resetModules();
    vi.doMock("@/lib/navigation", async (importOriginal) => ({
      ...(await importOriginal<typeof import("@/lib/navigation")>()),
      WITHDRAWAL_PAGE_LINK: { href: "/renoncer-au-contrat", label: "Renoncer <ici> & là" },
    }));
    try {
      const notices = await import("./billing-notices");
      const message = notices.buildTrialEndingMessage({ ...base, trialEnd });
      expect(message.html).toContain(">Renoncer &lt;ici&gt; &amp; là</a>");
    } finally {
      vi.doUnmock("@/lib/navigation");
      vi.resetModules();
    }
  });

  it("échappe aussi l'apostrophe d'une valeur insérée dans le HTML (échappement commun)", () => {
    const message = buildTrialEndingMessage({ ...base, trialEnd, priceLabel: "18 € <b>'TTC'</b>" });
    expect(message.html).toContain("18 € &lt;b&gt;&#39;TTC&#39;&lt;/b&gt;");
    expect(message.html).not.toContain("<b>'TTC'</b>");
  });
});

describe("buildPaymentActionRequiredMessage", () => {
  const base = {
    from: "Immojudis <alertes@immojudis.com>",
    to: "abonne@example.test",
    appUrl: "https://immojudis.com",
  };

  it("links to the Stripe payment page and explains the bank confirmation", () => {
    const message = buildPaymentActionRequiredMessage({
      ...base,
      hostedInvoiceUrl: "https://invoice.stripe.com/i/acct_1/live_1",
    });
    expect(message.subject).toBe("Confirmez le paiement de votre abonnement Immojudis");
    expect(message.text).toContain("3-D Secure");
    expect(message.text).toContain("Montant de l’abonnement : 18 € TTC / mois");
    expect(message.text).toContain(
      "Confirmer mon paiement : https://invoice.stripe.com/i/acct_1/live_1",
    );
    expect(message.text).toContain("reste ouvert 7 jours");
    expect(message.html).toContain('href="https://invoice.stripe.com/i/acct_1/live_1"');
    expect(message.html).toContain("Confirmer mon paiement");
  });

  it("falls back to the account page for a missing or foreign link", () => {
    for (const hostedInvoiceUrl of [
      null,
      "https://evil.example/pay",
      "http://invoice.stripe.com/x",
    ]) {
      const message = buildPaymentActionRequiredMessage({ ...base, hostedInvoiceUrl });
      expect(message.text).toContain("Confirmer mon paiement : https://immojudis.com/compte");
      expect(message.html).not.toContain("evil.example");
    }
  });
});

describe("envoi des avis", () => {
  const log = vi.spyOn(console, "error");
  const resend = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("ALERT_EMAIL_FROM", "Immojudis <contact@example.test>");
    vi.stubEnv("TRANSACTIONAL_EMAIL_FROM", "Immojudis <contact@example.test>");
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://immojudis.example");
    getUserById.mockResolvedValue({
      data: { user: { email: "client@example.test" } },
      error: null,
    });
    resend.mockReset();
    resend.mockImplementation(async () =>
      Response.json({ message: "Invalid to: client@example.test" }, { status: 422 }),
    );
    vi.stubGlobal("fetch", resend);
    log.mockReset();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  const userId = "user-1";
  it.each<[string, string, () => Promise<string>]>([
    [
      "paiement en échec",
      "immojudis-payment-failed-in_1",
      () => sendPaymentFailedNotice({ userId, invoiceId: "in_1" }),
    ],
    [
      "paiement à confirmer",
      "immojudis-payment-action-required-in_1",
      () => sendPaymentActionRequiredNotice({ userId, invoiceId: "in_1" }),
    ],
    [
      "fin d'essai",
      "immojudis-trial-ending-sub_1",
      () => sendTrialEndingNotice({ userId, subscriptionId: "sub_1", trialEnd: 1_800_000_000 }),
    ],
    [
      "résiliation",
      "immojudis-cancellation-confirmation-sub_1-1800000000",
      () =>
        sendCancellationConfirmationNotice({
          userId,
          subscriptionId: "sub_1",
          requestedAt: 1_800_000_000,
          kind: "scheduled",
          accessEndsAt: 1_800_000_000,
          accessSuspension: "none",
        }),
    ],
  ])(
    "%s : sa clé d'idempotence, et un refus journalisé par son code",
    async (_label, key, send) => {
      await expect(send()).resolves.toBe("failed");

      expect(resend).toHaveBeenCalledOnce();
      expect(new Headers(resend.mock.calls[0][1]?.headers).get("idempotency-key")).toBe(key);
      const logged = inspect(log.mock.calls, { depth: null });
      expect(logged).toContain("resend_422");
      expect(logged).not.toMatch(/client@|Invalid to/);
    },
  );
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getUserById: vi.fn(),
  from: vi.fn(),
  deliver: vi.fn(),
  sendResendEmail: vi.fn(),
  resolveConfig: vi.fn(),
  sessionsRetrieve: vi.fn(),
}));

vi.mock("@/lib/billing-stripe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/billing-stripe")>()),
  getStripe: () => ({ checkout: { sessions: { retrieve: mocks.sessionsRetrieve } } }),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: mocks.from, auth: { admin: { getUserById: mocks.getUserById } } },
}));
vi.mock("@/lib/email-alerts", () => ({
  resolveTransactionalEmailConfig: mocks.resolveConfig,
  sendResendEmail: mocks.sendResendEmail,
}));
// Le suivi d'envoi a ses propres tests (`commercial-confirmation-delivery.test.ts`) : ici, l'email part.
vi.mock("@/lib/commercial-confirmation-delivery", () => ({
  ConfirmationNotSendableError: class extends Error {},
  listRetryableConfirmations: vi.fn(),
  deliverConfirmationOnce: mocks.deliver,
}));

type Prepare = () => Promise<{ recipient: string; send: () => Promise<unknown> }>;
const deliverNow = async (_order: unknown, prepare: Prepare) => {
  await (await prepare()).send();
  return "sent";
};

import { LEGAL_DOCUMENTS } from "@/lib/legal-documents";
import {
  recordCommercialAcceptance,
  recordSaleUnlockAcceptance,
  saleUnlockConsentSchema,
  sendCommercialConfirmation,
} from "@/lib/commercial-acceptance";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";

const ACCEPTANCE_ID = "22222222-2222-4222-8222-222222222222";
const OLD_TERMS_SHA = "a".repeat(64);
const OLD_PRIVACY_SHA = "b".repeat(64);

function table(result: { data: unknown; error?: unknown }) {
  const builder = {
    select: vi.fn((_columns?: string) => builder),
    eq: vi.fn(() => builder),
    maybeSingle: vi.fn(async () => ({ data: result.data, error: result.error ?? null })),
  };
  return builder;
}

describe("recordCommercialAcceptance", () => {
  it("enregistre un nouvel abonnement sans essai, dans la forme des preuves déjà en base", async () => {
    const insert = vi.fn(async (_row: Record<string, unknown>) => ({ error: null }));
    mocks.from.mockReturnValue({ insert });
    await recordCommercialAcceptance({
      acceptanceId: ACCEPTANCE_ID,
      auth: {
        userId: "11111111-1111-4111-8111-111111111111",
        claims: { email: "client@example.test" },
      } as unknown as SupabaseAuthContext,
      consent: {
        termsAccepted: true,
        termsVersion: LEGAL_DOCUMENTS.terms.version,
        privacyVersion: LEGAL_DOCUMENTS.privacy.version,
        paymentObligationAcknowledged: true,
        immediatePerformanceRequested: true,
        withdrawalInformationAcknowledged: true,
      },
      checkoutSessionId: "cs_new",
      checkoutCreatedAt: "2026-12-24T10:00:00.000Z",
      requestId: null,
      userAgent: null,
      offer: {
        priceId: "price_analysis",
        amountCents: 5_900,
        currency: "eur",
        recurringInterval: "month",
        recurringIntervalCount: 1,
      },
    });

    expect(mocks.from).toHaveBeenCalledWith("commercial_acceptances");
    const row = insert.mock.calls[0]![0];
    expect(row).toMatchObject({
      purpose: "analyse_checkout",
      offer_code: "analyse_subscription_recurring",
      amount_cents: 5_900,
      currency: "eur",
    });
    expect(JSON.stringify(row.evidence)).toBe(
      JSON.stringify({
        source: "checkout_confirmation_dialog",
        offer_label: "59 € TTC / mois",
        amount_cents: 5_900,
        currency: "eur",
        price_id: "price_analysis",
        billing_model: "subscription_recurring",
        trial_days: 0,
        trial_label: null,
        recurring_label: "Abonnement mensuel prélevé chaque mois jusqu’à résiliation",
        payment_method_required: true,
        recurring_interval: "month",
        recurring_interval_count: 1,
      }),
    );
  });
});

describe("sendCommercialConfirmation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUserById.mockResolvedValue({
      data: { user: { email: "client@example.test" } },
      error: null,
    });
    mocks.resolveConfig.mockReturnValue({
      configured: true,
      missing: [],
      apiKey: "re_test",
      from: "Immojudis <contact@example.test>",
      appUrl: "https://immojudis.example",
    });
    mocks.sendResendEmail.mockResolvedValue({ id: "email_1" });
    mocks.deliver.mockImplementation(deliverNow);
  });

  function wire(acceptance: Record<string, unknown>) {
    mocks.from.mockImplementation((name: string) => {
      if (name === "commercial_acceptances") return table({ data: acceptance });
      return table({ data: null });
    });
  }

  it("cite la version et l'empreinte enregistrées avec l'acceptation, pas la version courante", async () => {
    // Acceptation signée sous la version « .1 », relancée alors que la version en vigueur est « .2 ».
    expect(LEGAL_DOCUMENTS.terms.version).not.toBe("2026-10-13.1");
    wire({
      offer_code: "analyse_30_days",
      amount_cents: 1900,
      currency: "eur",
      evidence: {},
      terms_version: "2026-10-13.1",
      terms_sha256: OLD_TERMS_SHA,
      privacy_version: "2026-10-13.1",
      privacy_sha256: OLD_PRIVACY_SHA,
    });

    const outcome = await sendCommercialConfirmation({
      acceptanceId: ACCEPTANCE_ID,
      checkoutSessionId: "cs_test_1",
      userId: "11111111-1111-4111-8111-111111111111",
      paidAt: "2026-10-13T10:00:00.000Z",
    });

    expect(outcome).toBe("sent");
    const { text, html } = mocks.sendResendEmail.mock.calls[0]![0].message;
    expect(text).toContain("Conditions acceptées : version 2026-10-13.1");
    expect(text).toContain("Politique de confidentialité : version 2026-10-13.1");
    expect(text).toContain(`Empreinte SHA-256 des conditions acceptées : ${OLD_TERMS_SHA}`);
    expect(text).not.toContain(LEGAL_DOCUMENTS.terms.version);
    expect(text).not.toContain(LEGAL_DOCUMENTS.terms.sha256);
    expect(html).toContain("Conditions version 2026-10-13.1");
    expect(html).toContain(OLD_TERMS_SHA);
    expect(html).not.toContain(LEGAL_DOCUMENTS.terms.sha256);
  });

  it("lit ces quatre colonnes de commercial_acceptances", async () => {
    const acceptances = table({
      data: {
        offer_code: "analyse_30_days",
        evidence: {},
        terms_version: LEGAL_DOCUMENTS.terms.version,
        terms_sha256: LEGAL_DOCUMENTS.terms.sha256,
        privacy_version: LEGAL_DOCUMENTS.privacy.version,
        privacy_sha256: LEGAL_DOCUMENTS.privacy.sha256,
      },
    });
    mocks.from.mockImplementation((name: string) =>
      name === "commercial_acceptances" ? acceptances : table({ data: null }),
    );
    await sendCommercialConfirmation({
      acceptanceId: ACCEPTANCE_ID,
      checkoutSessionId: "cs_test_2",
      userId: "11111111-1111-4111-8111-111111111111",
      paidAt: "2026-10-13T10:00:00.000Z",
    });
    const columns = String(acceptances.select.mock.calls[0]![0]);
    for (const column of ["terms_version", "terms_sha256", "privacy_version", "privacy_sha256"]) {
      expect(columns).toContain(column);
    }
  });

  it("abonnement : renvoie la rétractation vers la page « Renoncer au contrat ici », les données vers Mes droits", async () => {
    vi.stubEnv("NEXT_PUBLIC_LEGAL_CONTACT_EMAIL", "contact@immojudis.example");
    try {
      wire({
        offer_code: "analyse_subscription_recurring",
        amount_cents: 5900,
        currency: "eur",
        evidence: {},
        terms_version: LEGAL_DOCUMENTS.terms.version,
        terms_sha256: LEGAL_DOCUMENTS.terms.sha256,
        privacy_version: LEGAL_DOCUMENTS.privacy.version,
        privacy_sha256: LEGAL_DOCUMENTS.privacy.sha256,
      });
      await sendCommercialConfirmation({
        acceptanceId: ACCEPTANCE_ID,
        checkoutSessionId: "cs_subscription",
        userId: "11111111-1111-4111-8111-111111111111",
        paidAt: "2026-12-21T10:00:00.000Z",
      });
    } finally {
      vi.unstubAllEnvs();
    }

    const { text, html } = mocks.sendResendEmail.mock.calls[0]![0].message;
    const lines = String(text).split("\n");
    expect(lines).toContain(
      "Renoncer au contrat ici (droit de rétractation) : https://immojudis.example/renoncer-au-contrat",
    );
    expect(lines).toContain(
      "Exercer un droit sur vos données : https://immojudis.example/mes-droits",
    );
    expect(lines).toContain(
      "Pour vous rétracter, utilisez la fonction « Renoncer au contrat ici » : https://immojudis.example/renoncer-au-contrat. Le lien figure aussi en bas de chaque page du site et dans Mon compte, après connexion. Vous pouvez aussi renvoyer le formulaire ci-dessous par email à contact@immojudis.example.",
    );
    expect(text).toContain(
      "Vous pouvez le résilier à tout moment depuis la page « Mon compte » : la résiliation prend effet à la fin de la période mensuelle en cours.",
    );
    expect(text).not.toContain("notifier une rétractation");
    expect(text).not.toContain("formulaire en ligne");
    expect(text).not.toContain("période payée");
    expect(html).toContain(
      '<a href="https://immojudis.example/renoncer-au-contrat" class="ej-link" style="color:',
    );
    expect(html).toMatch(/renoncer-au-contrat"[^>]*>Renoncer au contrat ici<\/a>/);
    expect(html).toMatch(/mes-droits"[^>]*>Mes droits<\/a>/);
    expect(html).not.toContain("Mes droits et rétractation");
  });

  it("preuve d'une ancienne commande avec 7 jours d'essai : la confirmation dit l'essai puis l'abonnement", async () => {
    wire({
      offer_code: "analyse_subscription_trial_7_days",
      amount_cents: 5_900,
      currency: "eur",
      evidence: {
        offer_label: "59 € TTC / mois",
        billing_model: "subscription_trial_7_days",
        trial_days: 7,
        trial_label: "Période d’essai Stripe (avec carte)",
        recurring_interval: "month",
        recurring_interval_count: 1,
      },
      terms_version: "2026-10-13.1",
      terms_sha256: OLD_TERMS_SHA,
      privacy_version: "2026-10-13.1",
      privacy_sha256: OLD_PRIVACY_SHA,
    });
    await sendCommercialConfirmation({
      acceptanceId: ACCEPTANCE_ID,
      checkoutSessionId: "cs_trial",
      userId: "11111111-1111-4111-8111-111111111111",
      paidAt: "2026-10-13T10:00:00.000Z",
    });

    const { subject, text } = mocks.sendResendEmail.mock.calls[0]![0].message;
    expect(subject).toBe("Confirmation de votre abonnement Immojudis Analyse");
    expect(String(text).split("\n")).toContain(
      "Période d’essai Stripe (avec carte), puis puis abonnement mensuel prélevé chaque mois jusqu’à résiliation.",
    );
  });

  describe("abonnement : ce qui est payé, puis le prélèvement suivant", () => {
    const row = (overrides: { metadata?: Record<string, unknown>; status?: string } = {}) => ({
      status: overrides.status ?? "active",
      current_period_end: "2027-01-24T10:00:00.000Z",
      stripe_subscription_id: "sub_1",
      metadata: {
        stripe_status: "active",
        stripe_current_period_end: "2027-01-24T10:00:00.000Z",
        stripe_price_amount_cents: 5_900,
        stripe_price_currency: "eur",
        cancel_at_period_end: false,
        cancel_at: null,
        // Écrit par l'ancienne synchronisation : jamais une date de prélèvement.
        stripe_first_invoice_at: "2026-12-24T10:00:00.000Z",
        ...overrides.metadata,
      },
    });
    const invoice = (paid: number, discount: number, overrides: Record<string, unknown> = {}) => ({
      subscription: "sub_1",
      metadata: discount
        ? {
            unit_purchase_deduction_coupon: "coupon_1",
            unit_purchase_deduction_cents: String(discount),
          }
        : {},
      invoice: {
        status: "paid",
        currency: "eur",
        total: paid,
        amount_paid: paid,
        total_discount_amounts: discount ? [{ amount: discount, discount: "di_1" }] : [],
        status_transitions: { paid_at: Date.parse("2026-12-24T10:00:00.000Z") / 1000 },
        ...overrides,
      },
    });
    const send = async (session: unknown, subscription: unknown = row()) => {
      if (session instanceof Error) mocks.sessionsRetrieve.mockRejectedValue(session);
      else mocks.sessionsRetrieve.mockResolvedValue(session);
      mocks.from.mockImplementation((name: string) => {
        if (name === "user_subscriptions") return table({ data: subscription });
        return table({
          data: {
            offer_code: "analyse_subscription_recurring",
            amount_cents: 5_900,
            currency: "eur",
            evidence: { trial_days: 0, recurring_interval: "month", recurring_interval_count: 1 },
            terms_version: LEGAL_DOCUMENTS.terms.version,
            terms_sha256: LEGAL_DOCUMENTS.terms.sha256,
            privacy_version: LEGAL_DOCUMENTS.privacy.version,
            privacy_sha256: LEGAL_DOCUMENTS.privacy.sha256,
          },
        });
      });
      await sendCommercialConfirmation({
        acceptanceId: ACCEPTANCE_ID,
        checkoutSessionId: "cs_sub",
        userId: "11111111-1111-4111-8111-111111111111",
        paidAt: "2026-12-24T10:00:05.000Z",
      });
      expect(mocks.sendResendEmail).toHaveBeenCalledTimes(1);
      const { text, html } = mocks.sendResendEmail.mock.calls[0]![0].message;
      const plain = (value: string) => value.replace(/[\u00a0\u202f]/g, " ");
      return { text: plain(text), html: plain(html) };
    };
    const NEXT =
      "Prélèvement suivant : 59,00 € TTC le 24 janvier 2027, puis chaque mois jusqu’à résiliation";

    it.each([
      [0, 5_900, "Débité le 24 décembre 2026 : 0,00 € TTC (59 € moins 59 € d’achats déjà payés)"],
      [
        4_000,
        1_900,
        "Payé le 24 décembre 2026 : 40,00 € TTC (59 € moins 19 € d’achats déjà payés)",
      ],
      [5_900, 0, "Payé le 24 décembre 2026 : 59,00 € TTC"],
    ])("facturé %i centimes, remise %i", async (paid, discount, expected) => {
      const { text, html } = await send(invoice(paid, discount));

      expect(mocks.sessionsRetrieve).toHaveBeenCalledWith("cs_sub", { expand: ["invoice"] });
      const lines = text.split("\n");
      expect(lines).toContain(expected);
      expect(lines).toContain(NEXT);
      expect(html).toContain(expected);
      expect(html).toContain(NEXT);
      expect(text).toContain("Tarif : 59,00 € chaque mois");
      expect(text).toContain("L’abonnement est conclu sans durée limitée");
      expect(text).not.toContain("Premier prélèvement prévu");
    });

    it("avoir du client chez Stripe : le montant payé, sans l'expliquer par des achats", async () => {
      const { text } = await send(invoice(4_000, 1_900, { amount_paid: 1_000 }));
      expect(text.split("\n")).toContain("Payé le 24 décembre 2026 : 10,00 € TTC");
    });

    it.each([
      ["sans bon des achats à l'unité", {}],
      [
        "plus grande que le bon des achats à l'unité",
        { unit_purchase_deduction_coupon: "coupon_1", unit_purchase_deduction_cents: "900" },
      ],
    ])("remise %s : le montant payé, sans parenthèse", async (_label, metadata) => {
      const { text, html } = await send({ ...invoice(4_000, 1_900), metadata });
      expect(text.split("\n")).toContain("Payé le 24 décembre 2026 : 40,00 € TTC");
      expect(text + html).not.toContain("achats déjà payés");
    });

    it.each([
      ["Stripe ne répond pas", new Error("stripe down")],
      ["la facture n'est pas réglée", invoice(5_900, 0, { status: "open", amount_paid: 0 })],
      ["la session n'a pas de facture", { subscription: "sub_1", invoice: null }],
    ])("%s : aucun montant payé n'est affirmé, l'email part", async (_label, session) => {
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const { text } = await send(session);
      expect(text).not.toMatch(/^(Payé|Débité) le/m);
      expect(text).toContain("Tarif : 59,00 € chaque mois");
    });

    it.each([
      ["résiliation programmée", row({ metadata: { cancel_at_period_end: true } })],
      ["accès suspendu", row({ status: "paused" })],
      ["un autre abonnement a remplacé celui-ci", { ...row(), stripe_subscription_id: "sub_2" }],
      ["abonnement illisible", null],
    ])("%s : aucun prélèvement suivant n'est annoncé", async (_label, subscription) => {
      const { text } = await send(invoice(5_900, 0), subscription);
      expect(text).not.toContain("Prélèvement suivant");
      expect(text).toContain("Payé le 24 décembre 2026");
    });

    it("essai : la date du premier prélèvement, aucun montant payé", async () => {
      const trialEnd = "2026-12-31T10:00:00.000Z";
      const { text } = await send(
        invoice(0, 0),
        row({
          status: "trialing",
          metadata: { stripe_status: "trialing", stripe_trial_end: trialEnd },
        }),
      );
      expect(text).toMatch(/Fin de l’essai prévue le : .*31 décembre 2026/);
      expect(text).toMatch(/Premier prélèvement prévu le : .*31 décembre 2026/);
      expect(text).not.toMatch(/^(Payé|Débité) le/m);
      expect(text).not.toContain("Prélèvement suivant");
    });
  });

  it.each([
    ["heure d'hiver", "2026-12-24T10:00:05.000Z", "24 décembre 2026 à 11 h 00"],
    ["heure d'été", "2026-07-01T10:00:05.000Z", "1er juillet 2026 à 12 h 00"],
    [
      "date relue en base pour une relance",
      "2026-12-24T10:00:05+00:00",
      "24 décembre 2026 à 11 h 00",
    ],
  ])("date de commande lisible, instant exact enregistré : %s", async (_label, paidAt, shown) => {
    wire({ offer_code: "analyse_subscription_recurring", evidence: {} });
    await sendCommercialConfirmation({
      acceptanceId: ACCEPTANCE_ID,
      checkoutSessionId: "cs_date",
      userId: "11111111-1111-4111-8111-111111111111",
      paidAt,
    });

    const { text, html } = mocks.sendResendEmail.mock.calls[0]![0].message;
    const lines = String(text).split("\n");
    expect(lines).toContain(`Commande confirmée le : ${shown}`);
    expect(lines).toContain(`Commandé le : ${shown}`);
    expect(html).toContain(`Commande confirmée le : ${shown}<br>`);
    for (const version of [text, html])
      expect(version).toContain(
        "Exécution : accès immédiat demandé avant la fin du délai de rétractation.",
      );
    expect(html).toContain(`Commandé le : ${shown}<br>`);
    expect(text + html).not.toContain(paidAt);
    expect(mocks.deliver.mock.calls[0]![0].paidAt).toBe(paidAt);
  });

  it("échappe le libellé du lien de rétractation dans le HTML", async () => {
    wire({ offer_code: "analyse_subscription_recurring", evidence: {} });
    vi.resetModules();
    vi.doMock("@/lib/navigation", async (importOriginal) => ({
      ...(await importOriginal<typeof import("@/lib/navigation")>()),
      WITHDRAWAL_PAGE_LINK: { href: "/renoncer-au-contrat", label: "Renoncer <ici> & là" },
    }));
    try {
      const acceptance = await import("@/lib/commercial-acceptance");
      await acceptance.sendCommercialConfirmation({
        acceptanceId: ACCEPTANCE_ID,
        checkoutSessionId: "cs_escaped",
        userId: "11111111-1111-4111-8111-111111111111",
        paidAt: "2026-12-21T10:00:00.000Z",
      });
    } finally {
      vi.doUnmock("@/lib/navigation");
      vi.resetModules();
    }

    const { html } = mocks.sendResendEmail.mock.calls[0]![0].message;
    expect(html).toContain(">Renoncer &lt;ici&gt; &amp; là</a>");
  });
});

describe("achat d'une vente à l'unité : acceptation et confirmation", () => {
  const SALE_ID = "33333333-3333-4333-8333-333333333333";
  const saleConsent = {
    termsAccepted: true,
    termsVersion: LEGAL_DOCUMENTS.terms.version,
    privacyVersion: LEGAL_DOCUMENTS.privacy.version,
    paymentObligationAcknowledged: true,
    immediatePerformanceRequested: true,
    withdrawalInformationAcknowledged: true,
    withdrawalWaiverAcknowledged: true,
  } as const;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUserById.mockResolvedValue({
      data: { user: { email: "client@example.test" } },
      error: null,
    });
    mocks.resolveConfig.mockReturnValue({
      configured: true,
      missing: [],
      apiKey: "re_test",
      from: "Immojudis <contact@example.test>",
      appUrl: "https://immojudis.example",
    });
    mocks.sendResendEmail.mockResolvedValue({ id: "email_1" });
    mocks.deliver.mockImplementation(deliverNow);
    mocks.from.mockImplementation((name: string) => {
      if (name === "commercial_acceptances") {
        return table({
          data: {
            offer_code: "sale_unlock_unit",
            amount_cents: 1900,
            currency: "eur",
            evidence: { sale_id: SALE_ID, withdrawal_waiver_acknowledged: true },
            terms_version: LEGAL_DOCUMENTS.terms.version,
            terms_sha256: LEGAL_DOCUMENTS.terms.sha256,
            privacy_version: LEGAL_DOCUMENTS.privacy.version,
            privacy_sha256: LEGAL_DOCUMENTS.privacy.sha256,
          },
        });
      }
      if (name === "sale_unlock_purchases") {
        // Aucun achat dont l'accès a été retiré.
        return { select: () => ({ in: () => ({ in: async () => ({ data: [], error: null }) }) }) };
      }
      return table({ data: null });
    });
  });

  it("refuse un consentement sans la renonciation au droit de rétractation", () => {
    expect(saleUnlockConsentSchema.safeParse(saleConsent).success).toBe(true);
    const { withdrawalWaiverAcknowledged: _omitted, ...withoutWaiver } = saleConsent;
    expect(saleUnlockConsentSchema.safeParse(withoutWaiver).success).toBe(false);
    expect(
      saleUnlockConsentSchema.safeParse({ ...saleConsent, withdrawalWaiverAcknowledged: false })
        .success,
    ).toBe(false);
  });

  it("enregistre l'objet, le code d'offre, le montant et la renonciation", async () => {
    const insert = vi.fn().mockResolvedValue({ error: null });
    mocks.from.mockReturnValue({ insert });

    await recordSaleUnlockAcceptance({
      acceptanceId: ACCEPTANCE_ID,
      auth: {
        userId: "11111111-1111-4111-8111-111111111111",
        claims: { email: "Client@Example.test" },
      } as unknown as SupabaseAuthContext,
      consent: saleConsent,
      checkoutSessionId: "cs_unit",
      checkoutCreatedAt: "2026-11-15T10:00:00.000Z",
      requestId: "req_1",
      userAgent: "Vitest",
      priceId: "price_unit",
      amountCents: 1900,
      saleId: SALE_ID,
      purchaseId: "44444444-4444-4444-8444-444444444444",
    });

    expect(mocks.from).toHaveBeenCalledWith("commercial_acceptances");
    expect(insert.mock.calls[0]![0]).toMatchObject({
      id: ACCEPTANCE_ID,
      purpose: "sale_unlock_purchase",
      offer_code: "sale_unlock_unit",
      amount_cents: 1900,
      currency: "eur",
      immediate_performance_requested: true,
      checkout_session_id: "cs_unit",
      evidence: {
        sale_id: SALE_ID,
        purchase_id: "44444444-4444-4444-8444-444444444444",
        price_id: "price_unit",
        withdrawal_waiver_acknowledged: true,
      },
    });
  });

  it("confirmation d'un crédit : montant, mention de TVA, renonciation et explication du crédit", async () => {
    const outcome = await sendCommercialConfirmation({
      acceptanceId: ACCEPTANCE_ID,
      checkoutSessionId: "cs_unit",
      userId: "11111111-1111-4111-8111-111111111111",
      paidAt: "2026-11-15T10:00:00.000Z",
      saleUnlockOutcome: "credit",
    });

    expect(outcome).toBe("sent");
    const { subject, text, html } = mocks.sendResendEmail.mock.calls[0]![0].message;
    expect(subject).toMatch(/achat/i);
    expect(text).toContain(`https://immojudis.example/sales/${SALE_ID}`);
    expect(text).toMatch(/19,00\s€/);
    expect(text).toContain("TVA non applicable, art. 293 B du CGI");
    expect(text).toMatch(/renoncé expressément à votre droit de rétractation/);
    expect(text).toMatch(/un crédit a été ajouté à votre compte/);
    expect(text).not.toMatch(/la vente est débloquée sur votre compte\./);
    // Pas de formulaire de rétractation pour un contenu fourni immédiatement avec renonciation.
    expect(text).not.toContain("Modèle de formulaire de rétractation");
    expect(text).not.toContain("abonnement");
    expect(html).toContain("TVA non applicable, art. 293 B du CGI");
  });

  it("confirmation d'un déblocage : la vente est débloquée, sans parler de crédit", async () => {
    await sendCommercialConfirmation({
      acceptanceId: ACCEPTANCE_ID,
      checkoutSessionId: "cs_unit",
      userId: "11111111-1111-4111-8111-111111111111",
      paidAt: "2026-11-15T10:00:00.000Z",
      saleUnlockOutcome: "unlocked",
    });

    const { text, html } = mocks.sendResendEmail.mock.calls[0]![0].message;
    expect(String(text).split("\n")).toContain(
      "Commande confirmée le : 15 novembre 2026 à 11 h 00",
    );
    expect(html).toContain("Commande confirmée le : 15 novembre 2026 à 11 h 00<br>");
    expect(text).toContain("Résultat : la vente est débloquée sur votre compte.");
    expect(text).not.toMatch(/crédit/);
  });

  it("confirmation d'un achat : un lien vers « Renoncer au contrat ici », un autre vers Mes droits", async () => {
    await sendCommercialConfirmation({
      acceptanceId: ACCEPTANCE_ID,
      checkoutSessionId: "cs_unit",
      userId: "11111111-1111-4111-8111-111111111111",
      paidAt: "2026-11-15T10:00:00.000Z",
      saleUnlockOutcome: "unlocked",
    });

    const { text, html } = mocks.sendResendEmail.mock.calls[0]![0].message;
    const lines = String(text).split("\n");
    expect(lines).toContain(
      "Renoncer au contrat ici (droit de rétractation) : https://immojudis.example/renoncer-au-contrat",
    );
    expect(lines).toContain(
      "Exercer un droit sur vos données : https://immojudis.example/mes-droits",
    );
    expect(lines).not.toContain("Exercer un droit : https://immojudis.example/mes-droits");
    expect(html).toMatch(/renoncer-au-contrat"[^>]*>Renoncer au contrat ici<\/a>/);
    expect(html).toMatch(/mes-droits"[^>]*>Mes droits<\/a>/);
  });

  it("relance sans l'issue connue : la confirmation explique les deux issues", async () => {
    await sendCommercialConfirmation({
      acceptanceId: ACCEPTANCE_ID,
      checkoutSessionId: "cs_unit",
      userId: "11111111-1111-4111-8111-111111111111",
      paidAt: "2026-11-15T10:00:00.000Z",
    });

    const { text } = mocks.sendResendEmail.mock.calls[0]![0].message;
    expect(text).toMatch(/débloquée/);
    expect(text).toMatch(/crédit/);
  });
});

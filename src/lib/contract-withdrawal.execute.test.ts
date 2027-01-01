import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  subscriptionsRetrieve: vi.fn(),
  subscriptionsCancel: vi.fn(),
  chargesList: vi.fn(),
  refundsCreate: vi.fn(),
  refundsList: vi.fn(),
  disputesList: vi.fn(),
  updatePrivacyRequest: vi.fn(),
  updates: [] as Array<{ table: string; value: unknown }>,
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: mocks.from },
}));
vi.mock("@/lib/billing", () => ({
  getStripe: () => ({
    subscriptions: { retrieve: mocks.subscriptionsRetrieve, cancel: mocks.subscriptionsCancel },
    charges: { list: mocks.chargesList },
    refunds: { create: mocks.refundsCreate, list: mocks.refundsList },
    disputes: { list: mocks.disputesList },
  }),
}));
vi.mock("@/lib/privacy-requests", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/privacy-requests")>()),
  updatePrivacyRequestForAdmin: mocks.updatePrivacyRequest,
}));

import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { executeContractWithdrawal, getContractWithdrawalContext } from "./contract-withdrawal";

const REQUEST_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "11111111-1111-4111-8111-111111111111";
const auth = { isAdmin: true, userId: "admin" } as unknown as SupabaseAuthContext;
const periodStart = Date.UTC(2026, 9, 1) / 1000;
const periodEnd = Date.UTC(2026, 9, 31) / 1000;

function chain(result: { data: unknown; error: unknown }, table = "") {
  const query: Record<string, unknown> = {};
  for (const method of ["select", "in", "limit"]) query[method] = () => query;
  query.eq = (column: string, value: unknown) => {
    if (Array.isArray(result.data)) {
      const rows = result.data as Array<Record<string, unknown>>;
      result = { ...result, data: rows.filter((row) => !(column in row) || row[column] === value) };
    }
    return query;
  };
  query.update = (value: unknown) => {
    mocks.updates.push({ table, value });
    return query;
  };
  query.single = () => Promise.resolve(result);
  query.maybeSingle = () => Promise.resolve(result);
  query.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return query;
}

/** Abonnement résilié dont la dernière facture a été réglée par `paymentIntent` (null : rien d'encaissé). */
function subscription(paymentIntent: string | null) {
  return {
    id: "sub_1",
    status: "canceled",
    items: { data: [{ current_period_start: periodStart, current_period_end: periodEnd }] },
    latest_invoice: {
      id: "in_latest",
      amount_paid: paymentIntent ? 5_900 : 0,
      payments: {
        data: paymentIntent
          ? [
              {
                status: "paid",
                status_transitions: { canceled_at: null, paid_at: periodStart },
                payment: { type: "payment_intent", payment_intent: paymentIntent },
              },
            ]
          : [],
      },
    },
  };
}

function charge(
  id: string,
  paymentIntent: string,
  overrides: { amount_refunded?: number; refunded?: boolean; refunds?: unknown[] } = {},
) {
  const { refunds = [], ...rest } = overrides;
  return {
    id,
    payment_intent: paymentIntent,
    paid: true,
    refunded: false,
    amount: 5_900,
    amount_refunded: 0,
    refunds: { data: refunds },
    ...rest,
  };
}

const withdrawalRefund = {
  id: "re_1",
  amount: 5_900,
  status: "succeeded",
  metadata: { reason: "contract_withdrawal", withdrawal_request_id: REQUEST_ID },
};

function run(refundMode: "prorata" | "full", now: string) {
  return executeContractWithdrawal({
    auth,
    input: { requestId: REQUEST_ID, refundMode, confirm: true },
    now: new Date(now),
  });
}

describe("executeContractWithdrawal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updates = [];
    mocks.from.mockImplementation((table: string) =>
      table === "data_subject_requests"
        ? chain({
            data: {
              id: REQUEST_ID,
              request_type: "contract_withdrawal",
              status: "in_progress",
              user_id: USER_ID,
              identity_status: "verified",
              operator_notes: "Pièce reçue le 03/10.",
              submitted_at: "2026-10-04T00:00:00.000Z",
              metadata: { source: "authenticated_rights_portal" },
            },
            error: null,
          })
        : chain(
            {
              data: { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1" },
              error: null,
            },
            table,
          ),
    );
    mocks.subscriptionsRetrieve.mockResolvedValue(subscription("pi_latest"));
    mocks.updatePrivacyRequest.mockImplementation(async ({ input }) => input);
  });

  // Audit du 14/11/2026 (D3), relecture de la PR #502 : la route valide déjà `confirm: true` ; le
  // module le revérifie, pour un appel qui ne passerait pas par elle.
  it.each([false, undefined, "oui"])(
    "refuses an unconfirmed withdrawal (confirm: %j) before reading or changing anything",
    async (confirm) => {
      await expect(
        executeContractWithdrawal({
          auth,
          input: { requestId: REQUEST_ID, refundMode: "full", confirm } as never,
        }),
      ).rejects.toMatchObject({ status: 400 });
      expect(mocks.from).not.toHaveBeenCalled();
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
      expect(mocks.refundsCreate).not.toHaveBeenCalled();
    },
  );

  it.each(["2026-10-04T00:00:00.000Z", "2026-10-20T00:00:00.000Z", "2026-11-20T00:00:00.000Z"])(
    "prorata arrêté à l'envoi de la demande (4 octobre), quelle que soit la date de traitement (%s)",
    async (processedAt) => {
      mocks.chargesList.mockResolvedValue({
        data: [charge("ch_1", "pi_latest")],
        has_more: false,
      });
      expect((await run("prorata", processedAt)).refundedCents).toBe(5_310);
    },
  );

  it("tags the refund with the request so that a retry can find it", async () => {
    mocks.chargesList.mockResolvedValue({
      data: [charge("ch_1", "pi_latest")],
      has_more: false,
    });

    const result = await run("prorata", "2026-10-04T00:00:00.000Z");

    expect(result.refundedCents).toBe(5_310);
    expect(mocks.subscriptionsRetrieve).toHaveBeenCalledWith("sub_1", {
      expand: ["latest_invoice.payments"],
    });
    expect(mocks.chargesList).toHaveBeenCalledWith({
      customer: "cus_1",
      limit: 100,
      expand: ["data.refunds"],
    });
    expect(mocks.refundsCreate).toHaveBeenCalledWith(
      {
        charge: "ch_1",
        amount: 5_310,
        metadata: { reason: "contract_withdrawal", withdrawal_request_id: REQUEST_ID },
      },
      { idempotencyKey: `immojudis-withdrawal-${REQUEST_ID}` },
    );
  });

  it("does not refund a second time when the same withdrawal is run again (C9)", async () => {
    mocks.chargesList.mockResolvedValue({
      data: [
        charge("ch_1", "pi_latest", {
          amount_refunded: 5_310,
          refunds: [{ ...withdrawalRefund, amount: 5_310 }],
        }),
      ],
      has_more: false,
    });

    // Two days later: Stripe's 24-hour idempotency key no longer protects the call.
    const result = await run("full", "2026-10-06T00:00:00.000Z");

    expect(result.refundedCents).toBe(0);
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
    expect(mocks.updatePrivacyRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({
          operatorNotes: expect.stringContaining("re_1 déjà émis"),
        }),
      }),
    );
  });

  it("full, puis relance avec une charge ancienne : aucun nouveau remboursement (C6)", async () => {
    // Première exécution en mode `full` : la charge de la dernière facture est entièrement
    // remboursée (`refunded: true`). Le client a aussi une charge plus ancienne, payée et intacte.
    mocks.chargesList.mockResolvedValue({
      data: [
        charge("ch_latest", "pi_latest", {
          refunded: true,
          amount_refunded: 5_900,
          refunds: [withdrawalRefund],
        }),
        charge("ch_old", "pi_old"),
      ],
      has_more: false,
    });

    const result = await run("full", "2026-10-06T00:00:00.000Z");

    expect(result.refundedCents).toBe(0);
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
  });

  it("relance après un remboursement intégral dont le paiement de facture n'est plus « paid » : reconnu par sa date de règlement", async () => {
    mocks.subscriptionsRetrieve.mockResolvedValue({
      ...subscription("pi_latest"),
      latest_invoice: {
        id: "in_latest",
        amount_paid: 5_900,
        payments: {
          data: [
            {
              status: "canceled",
              status_transitions: { canceled_at: null, paid_at: periodStart },
              payment: { type: "payment_intent", payment_intent: "pi_latest" },
            },
          ],
        },
      },
    });
    mocks.chargesList.mockResolvedValue({
      data: [
        charge("ch_latest", "pi_latest", {
          refunded: true,
          amount_refunded: 5_900,
          refunds: [withdrawalRefund],
        }),
      ],
      has_more: false,
    });

    const result = await run("full", "2026-10-06T00:00:00.000Z");

    expect(result.refundedCents).toBe(0);
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
  });

  it("finds the refund of this request on any charge of the customer, not only the latest", async () => {
    // Remboursement de la demande posé sur une autre charge (émis à la main, ou avant une nouvelle
    // facture) : la relance n'en émet pas un second sur la dernière facture.
    mocks.chargesList.mockResolvedValue({
      data: [
        charge("ch_latest", "pi_latest"),
        charge("ch_old", "pi_old", { refunds: [withdrawalRefund] }),
      ],
      has_more: false,
    });

    const result = await run("full", "2026-10-06T00:00:00.000Z");

    expect(result.refundedCents).toBe(0);
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
  });

  it("refunds the charge of the latest invoice, never an older one listed first", async () => {
    mocks.chargesList.mockResolvedValue({
      data: [charge("ch_old", "pi_old"), charge("ch_latest", "pi_latest")],
      has_more: false,
    });

    const result = await run("full", "2026-10-04T00:00:00.000Z");

    expect(result.refundedCents).toBe(5_900);
    expect(mocks.refundsCreate).toHaveBeenCalledTimes(1);
    expect(mocks.refundsCreate.mock.calls[0][0]).toMatchObject({ charge: "ch_latest" });
  });

  it("refunds the paid charge of the latest invoice, not a declined attempt of the same payment", async () => {
    mocks.chargesList.mockResolvedValue({
      data: [
        { ...charge("ch_declined", "pi_latest"), paid: false },
        charge("ch_paid", "pi_latest"),
      ],
      has_more: false,
    });

    await run("full", "2026-10-04T00:00:00.000Z");

    expect(mocks.refundsCreate).toHaveBeenCalledTimes(1);
    expect(mocks.refundsCreate.mock.calls[0][0]).toMatchObject({ charge: "ch_paid" });
  });

  it("refunds nothing when the latest invoice collected nothing (trial)", async () => {
    mocks.subscriptionsRetrieve.mockResolvedValue(subscription(null));
    mocks.chargesList.mockResolvedValue({ data: [charge("ch_old", "pi_old")], has_more: false });

    const result = await run("full", "2026-10-04T00:00:00.000Z");

    expect(result.refundedCents).toBe(0);
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
  });

  it("refuses to close when a paid latest invoice has no matching charge", async () => {
    // Abonnement encore actif : rien n'est résilié tant que la lecture n'est pas complète.
    mocks.subscriptionsRetrieve.mockResolvedValue({
      ...subscription("pi_latest"),
      status: "active",
    });
    mocks.chargesList.mockResolvedValue({ data: [charge("ch_old", "pi_old")], has_more: false });

    await expect(run("full", "2026-10-04T00:00:00.000Z")).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("in_latest introuvable"),
    });
    expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
    expect(mocks.updatePrivacyRequest).not.toHaveBeenCalled();
  });

  it("refuses to run when the customer has more charges than one page holds", async () => {
    mocks.subscriptionsRetrieve.mockResolvedValue({
      ...subscription("pi_latest"),
      status: "active",
    });
    mocks.chargesList.mockResolvedValue({
      data: [charge("ch_latest", "pi_latest")],
      has_more: true,
    });

    await expect(run("full", "2026-10-04T00:00:00.000Z")).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("Plus de 100 paiements"),
    });
    expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
    expect(mocks.updatePrivacyRequest).not.toHaveBeenCalled();
  });

  it.each([
    ["another request type", { request_type: "erasure" }, "pas une rétractation"],
    ["a closed request", { status: "completed" }, "déjà clôturée"],
    ["a request without an account", { user_id: null }, "aucun compte"],
  ])("refuses %s with a 409, before any Stripe call", async (_label, override, message) => {
    mocks.from.mockImplementation(() =>
      chain({
        data: {
          id: REQUEST_ID,
          request_type: "contract_withdrawal",
          status: "in_progress",
          user_id: USER_ID,
          ...override,
        },
        error: null,
      }),
    );

    await expect(
      executeContractWithdrawal({
        auth,
        input: { requestId: REQUEST_ID, refundMode: "full", confirm: true },
      }),
    ).rejects.toMatchObject({ status: 409, message: expect.stringContaining(message) });
    expect(mocks.subscriptionsRetrieve).not.toHaveBeenCalled();
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
  });
});

describe("executeContractWithdrawal : M4 et F3", () => {
  const PURCHASE_ID = "44444444-4444-4444-8444-444444444444";

  function requestRow(
    metadata: Record<string, unknown> = { source: "authenticated_rights_portal" },
  ) {
    return {
      id: REQUEST_ID,
      request_type: "contract_withdrawal",
      status: "received",
      user_id: USER_ID,
      identity_status: "verified",
      operator_notes: "Pièce reçue le 03/10.",
      submitted_at: "2026-11-10T08:00:00.000Z",
      metadata,
    };
  }

  function tables(rows: Record<string, unknown>) {
    mocks.from.mockImplementation((table: string) =>
      chain({ data: rows[table] ?? null, error: null }, table),
    );
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updates = [];
    mocks.updatePrivacyRequest.mockImplementation(async ({ input }) => input);
    mocks.refundsList.mockResolvedValue({ data: [] });
    mocks.refundsCreate.mockResolvedValue({ id: "re_unit", amount: 1_900 });
  });

  it("M4 (b) : sans abonnement Stripe ni achat, 409 ; la demande reste ouverte et l'accès n'est pas touché", async () => {
    tables({ data_subject_requests: requestRow(), user_subscriptions: null });
    await expect(run("full", "2026-10-04T00:00:00.000Z")).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("Aucun abonnement Stripe ni achat"),
    });
    expect(mocks.updates.filter((entry) => entry.table === "user_subscriptions")).toEqual([]);
    expect(mocks.updatePrivacyRequest).not.toHaveBeenCalled();
  });

  it("abonnement : la fin légale prudente vient de la souscription figée dans la demande", async () => {
    tables({
      data_subject_requests: requestRow({
        source: "contract_withdrawal_page",
        withdrawal_target: {
          kind: "subscription",
          subscribed_at: "2026-12-11T09:00:00.000Z",
          price_label: null,
        },
      }),
      user_subscriptions: { stripe_subscription_id: "sub_1" },
    });
    expect(await getContractWithdrawalContext({ auth, requestId: REQUEST_ID })).toEqual({
      target: "subscription",
      hasStripeSubscription: true,
      purchaseDeducted: false,
      // Envoyée le 10 novembre, avant même la souscription figée : dans le délai.
      withdrawalPeriod: {
        lastDay: "2026-12-28",
        submittedAt: "2026-11-10T08:00:00.000Z",
        timing: "in_time",
      },
    });
    // Demande antérieure à la page : aucune date de souscription, aucune fin calculée.
    tables({ data_subject_requests: requestRow(), user_subscriptions: null });
    expect(await getContractWithdrawalContext({ auth, requestId: REQUEST_ID })).toEqual({
      target: "subscription",
      hasStripeSubscription: false,
      purchaseDeducted: false,
      withdrawalPeriod: null,
    });
  });

  it.each([
    ["déduit de cet abonnement", "cs_current", true],
    ["déduit d'un abonnement précédent", "cs_previous", false],
    ["non déduit", null, false],
  ])("abonnement, achat à l'unité %s : purchaseDeducted", async (_label, session, expected) => {
    tables({
      data_subject_requests: requestRow(),
      user_subscriptions: { stripe_subscription_id: "sub_1", metadata: {} },
      commercial_acceptances: [{ id: "acc_1" }, { id: "acc_2" }],
      commercial_confirmation_deliveries: [
        { paid_at: "2026-08-01T10:00:00.000Z", checkout_session_id: "cs_previous" },
        { paid_at: "2026-11-02T10:00:00.000Z", checkout_session_id: "cs_current" },
      ],
      sale_unlock_purchases: [{ id: PURCHASE_ID, deducted_checkout_session_id: session }],
    });
    expect(await getContractWithdrawalContext({ auth, requestId: REQUEST_ID })).toMatchObject({
      target: "subscription",
      purchaseDeducted: expected,
    });
  });

  it.each([
    ["d'un abonnement précédent : pas de déduction attribuée", "2026-08-01T10:00:00.000Z", false],
    ["5 s avant la création : même abonnement", "2026-11-02T09:59:55.000Z", true],
  ])("dernier paiement connu %s", async (_label, paid_at, purchaseDeducted) => {
    tables({
      data_subject_requests: requestRow(),
      user_subscriptions: {
        stripe_subscription_id: "sub_2",
        metadata: { stripe_subscription_created_at: "2026-11-02T10:00:00.000Z" },
      },
      commercial_acceptances: [{ id: "acc_1" }, { id: "acc_2" }],
      commercial_confirmation_deliveries: [{ paid_at, checkout_session_id: "cs_last" }],
      sale_unlock_purchases: [{ id: PURCHASE_ID, deducted_checkout_session_id: "cs_last" }],
    });
    expect(await getContractWithdrawalContext({ auth, requestId: REQUEST_ID })).toMatchObject({
      purchaseDeducted,
    });
  });

  describe("abonnement souscrit le 2 novembre 2026, dernier jour le lundi 16", () => {
    const start = Date.UTC(2026, 10, 2, 10) / 1000;
    const end = Date.UTC(2026, 11, 2, 10) / 1000;
    const processed = "2026-11-22T09:00:00.000Z";

    function arrange(submittedAt: string, current = { start, end }) {
      tables({
        data_subject_requests: {
          ...requestRow({
            source: "contract_withdrawal_page",
            withdrawal_target: {
              kind: "subscription",
              subscribed_at: "2026-11-02T10:00:00.000Z",
              price_label: null,
            },
          }),
          submitted_at: submittedAt,
        },
        user_subscriptions: { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1" },
      });
      mocks.subscriptionsRetrieve.mockResolvedValue({
        ...subscription("pi_latest"),
        status: "active",
        items: {
          data: [{ current_period_start: current.start, current_period_end: current.end }],
        },
      });
      mocks.chargesList.mockResolvedValue({
        data: [charge("ch_1", "pi_latest")],
        has_more: false,
      });
    }

    it("envoyée le 14e jour, traitée le 20e : prorata du 14e jour, sans confirmation de plus", async () => {
      arrange("2026-11-16T09:00:00.000Z");
      // 14 jours entamés sur 30 : 16/30 de 59 €.
      expect((await run("prorata", processed)).refundedCents).toBe(Math.floor((5_900 * 16) / 30));
    });

    it("envoyée le 16 à 23 h 30 à La Réunion (20 h 30 à Paris) : dans le délai", async () => {
      arrange("2026-11-16T19:30:00.000Z");
      expect((await run("prorata", processed)).refundedCents).toBe(Math.floor((5_900 * 15) / 30));
    });

    it("envoyée le 16 à 23 h 30 en Martinique (le 17 à 4 h 30 à Paris) : dans la marge, l'opérateur confirme", async () => {
      arrange("2026-11-17T03:30:00.000Z");
      expect(await getContractWithdrawalContext({ auth, requestId: REQUEST_ID })).toMatchObject({
        withdrawalPeriod: { timing: "within_margin" },
      });
      await expect(run("prorata", processed)).rejects.toMatchObject({ status: 409 });
      expect(mocks.refundsCreate).not.toHaveBeenCalled();
      const result = await executeContractWithdrawal({
        auth,
        input: {
          requestId: REQUEST_ID,
          refundMode: "prorata",
          confirm: true,
          confirmLateWithdrawal: true,
        },
        now: new Date(processed),
      });
      expect(result.refundedCents).toBe(Math.floor((5_900 * 15) / 30));
    });

    it("mode intégral : rend le montant encaissé, jamais le prix avant déduction de l'achat", async () => {
      arrange("2026-11-16T09:00:00.000Z");
      mocks.chargesList.mockResolvedValue({
        data: [{ ...charge("ch_1", "pi_latest"), amount: 5_000 }, charge("ch_unit", "pi_unit")],
        has_more: false,
      });
      expect((await run("full", processed)).refundedCents).toBe(5_000);
      expect(mocks.refundsCreate).toHaveBeenCalledTimes(1);
      expect(mocks.refundsCreate.mock.calls[0]![0]).toMatchObject({ charge: "ch_1" });
      expect(mocks.updates.map(({ table }) => table)).not.toContain("sale_unlock_purchases");
    });

    it.each(["prorata", "full"] as const)(
      "abonnement renouvelé depuis l'envoi (%s) : 409 sans rien modifier, plusieurs factures étant dues",
      async (mode) => {
        arrange("2026-11-16T09:00:00.000Z", { start: end, end: end + 31 * 86_400 });
        await expect(run(mode, "2026-12-05T09:00:00.000Z")).rejects.toMatchObject({
          status: 409,
          message: expect.stringContaining("commencée après l'envoi"),
        });
        expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
        expect(mocks.refundsCreate).not.toHaveBeenCalled();
        expect(mocks.updatePrivacyRequest).not.toHaveBeenCalled();
      },
    );

    it("demande déjà remboursée, compte réabonné depuis : 409, le nouvel abonnement n'est pas touché", async () => {
      arrange("2026-11-16T09:00:00.000Z", { start: end, end: end + 31 * 86_400 });
      mocks.chargesList.mockResolvedValue({
        data: [
          charge("ch_new", "pi_latest"),
          charge("ch_first", "pi_first", { refunds: [withdrawalRefund] }),
        ],
        has_more: false,
      });
      await expect(run("full", "2026-12-05T09:00:00.000Z")).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining("re_1 déjà émis"),
      });
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
      expect(mocks.refundsCreate).not.toHaveBeenCalled();
      expect(mocks.updates).toEqual([]);
      expect(mocks.updatePrivacyRequest).not.toHaveBeenCalled();
    });

    const disputed = () =>
      mocks.chargesList.mockResolvedValue({
        data: [{ ...charge("ch_1", "pi_latest"), disputed: true }],
        has_more: false,
      });

    it.each([
      ["ouvert", ["needs_response"]],
      ["perdu", ["lost"]],
      ["gagné, un autre ouvert", ["won", "under_review"]],
      ["introuvable", []],
    ])("litige %s sur le paiement : 409 avant toute résiliation", async (_label, statuses) => {
      arrange("2026-11-16T09:00:00.000Z");
      disputed();
      mocks.disputesList.mockResolvedValue({ data: statuses.map((status) => ({ status })) });
      await expect(run("full", processed)).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining("contesté"),
      });
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
      expect(mocks.refundsCreate).not.toHaveBeenCalled();
      expect(mocks.updates).toEqual([]);
      expect(mocks.updatePrivacyRequest).not.toHaveBeenCalled();
    });

    it("litige illisible : rien n'est résilié", async () => {
      arrange("2026-11-16T09:00:00.000Z");
      disputed();
      mocks.disputesList.mockRejectedValue(new Error("Stripe indisponible"));
      await expect(run("full", processed)).rejects.toThrow("Stripe indisponible");
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
      expect(mocks.updatePrivacyRequest).not.toHaveBeenCalled();
    });

    it("déjà remboursée, puis contestée : la relance clôt sans rembourser", async () => {
      arrange("2026-11-16T09:00:00.000Z");
      mocks.chargesList.mockResolvedValue({
        data: [
          {
            ...charge("ch_1", "pi_latest", {
              amount_refunded: 5_900,
              refunds: [{ ...withdrawalRefund, amount: 5_900 }],
            }),
            disputed: true,
          },
        ],
        has_more: false,
      });
      expect(await run("full", processed)).toMatchObject({ refundedCents: 0 });
      expect(mocks.refundsCreate).not.toHaveBeenCalled();
      expect(mocks.updatePrivacyRequest).toHaveBeenCalled();
    });

    it("litige gagné : la rétractation s'exécute", async () => {
      arrange("2026-11-16T09:00:00.000Z");
      disputed();
      mocks.disputesList.mockResolvedValue({ data: [{ status: "won" }] });
      expect(await run("full", processed)).toMatchObject({
        subscriptionCancelled: true,
        refundedCents: 5_900,
      });
    });
  });

  it("abonnement envoyé après le dernier jour : refusé sans la confirmation de plus, avant tout appel à Stripe", async () => {
    tables({
      data_subject_requests: {
        ...requestRow({
          source: "contract_withdrawal_page",
          withdrawal_target: {
            kind: "subscription",
            subscribed_at: "2026-10-01T09:00:00.000Z",
            price_label: null,
          },
        }),
        submitted_at: "2026-10-20T09:00:00.000Z",
      },
      user_subscriptions: { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1" },
    });
    await expect(run("full", "2026-10-21T00:00:00.000Z")).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("envoyée après le dernier jour du délai"),
    });
    expect(mocks.subscriptionsRetrieve).not.toHaveBeenCalled();
    expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
    expect(mocks.updatePrivacyRequest).not.toHaveBeenCalled();

    mocks.subscriptionsRetrieve.mockResolvedValue(subscription(null));
    mocks.chargesList.mockResolvedValue({ data: [], has_more: false });
    await executeContractWithdrawal({
      auth,
      input: {
        requestId: REQUEST_ID,
        refundMode: "full",
        confirm: true,
        confirmLateWithdrawal: true,
      },
      now: new Date("2026-10-21T00:00:00.000Z"),
    });
    expect(mocks.updatePrivacyRequest).toHaveBeenCalledTimes(1);
  });

  it("premier mois à 0 € : résilie sans remboursement, et la note le dit à l'opérateur", async () => {
    tables({
      data_subject_requests: requestRow(),
      user_subscriptions: { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1" },
    });
    mocks.subscriptionsRetrieve.mockResolvedValue({ ...subscription(null), status: "active" });
    // Les achats à l'unité déduits du premier mois ne sont pas ceux de la facture d'abonnement.
    mocks.chargesList.mockResolvedValue({ data: [charge("ch_unit", "pi_unit")], has_more: false });

    const result = await run("full", "2026-11-12T00:00:00.000Z");

    expect(result).toMatchObject({ subscriptionCancelled: true, refundedCents: 0 });
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
    expect(mocks.updatePrivacyRequest.mock.calls[0]![0].input.operatorNotes).toContain(
      "premier mois entièrement déduit",
    );
  });

  it("F3 : ajoute la note au journal opérateur et ne rétrograde pas l'identité vérifiée", async () => {
    tables({
      data_subject_requests: requestRow(),
      user_subscriptions: { stripe_customer_id: "cus_1", stripe_subscription_id: "sub_1" },
    });
    mocks.subscriptionsRetrieve.mockResolvedValue(subscription(null));
    mocks.chargesList.mockResolvedValue({ data: [], has_more: false });

    await run("full", "2026-10-04T00:00:00.000Z");
    const update = mocks.updatePrivacyRequest.mock.calls[0][0].input;
    expect(update.operatorNotes).toMatch(
      /^Pièce reçue le 03\/10\.\nRétractation envoyée le .*, exécutée/,
    );
    expect(update.identityStatus).toBeUndefined();
  });

  it("M4 (c) : rembourse l'achat à l'unité par son paiement, clé stable, sans toucher l'abonnement", async () => {
    tables({
      data_subject_requests: requestRow({
        source: "authenticated_rights_portal",
        withdrawal_target: { kind: "sale_unlock_purchase", purchase_id: PURCHASE_ID },
      }),
      sale_unlock_purchases: {
        id: PURCHASE_ID,
        user_id: USER_ID,
        state: "paid",
        payment_intent_id: "pi_unit",
        amount_cents: 1_900,
      },
    });

    const result = await run("prorata", "2026-11-16T00:00:00.000Z");

    expect(result).toMatchObject({ refundedCents: 1_900, subscriptionCancelled: false });
    expect(mocks.refundsCreate).toHaveBeenCalledWith(
      {
        payment_intent: "pi_unit",
        metadata: {
          reason: "contract_withdrawal",
          withdrawal_request_id: REQUEST_ID,
          purchase_id: PURCHASE_ID,
        },
      },
      { idempotencyKey: `immojudis-sale-unlock-withdrawal-${PURCHASE_ID}` },
    );
    expect(mocks.subscriptionsRetrieve).not.toHaveBeenCalled();
    expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
    expect(mocks.updates.filter((entry) => entry.table === "user_subscriptions")).toEqual([]);
    expect(mocks.updatePrivacyRequest.mock.calls[0][0].input).toMatchObject({
      status: "completed",
      resolutionCode: "withdrawal_executed",
      response: expect.stringContaining("19,00"),
    });
  });

  it("M4 (c) : un remboursement déjà émis sur ce paiement n'est pas refait", async () => {
    tables({
      data_subject_requests: requestRow({
        withdrawal_target: { kind: "sale_unlock_purchase", purchase_id: PURCHASE_ID },
      }),
      sale_unlock_purchases: {
        id: PURCHASE_ID,
        user_id: USER_ID,
        state: "paid",
        payment_intent_id: "pi_unit",
        amount_cents: 1_900,
      },
    });
    mocks.refundsList.mockResolvedValue({
      data: [{ id: "re_prev", amount: 1_900, status: "succeeded" }],
    });
    const result = await run("full", "2026-11-16T00:00:00.000Z");
    expect(result.refundedCents).toBe(0);
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
  });

  it.each([
    ["geste partiel : seul le reste est rendu", [{ amount: 500 }], 1_400],
    ["gestes qui rendent tout : aucun nouveau", [{ amount: 500 }, { amount: 1_400 }], 0],
    ["geste échoué : ne compte pas", [{ amount: 1_900, status: "failed" }], 1_900],
  ])("achat déjà remboursé à la main, %s", async (_label, refunds, expected) => {
    tables({
      data_subject_requests: requestRow({
        withdrawal_target: { kind: "sale_unlock_purchase", purchase_id: PURCHASE_ID },
      }),
      sale_unlock_purchases: {
        id: PURCHASE_ID,
        user_id: USER_ID,
        state: "paid",
        payment_intent_id: "pi_unit",
        amount_cents: 1_900,
      },
    });
    mocks.refundsList.mockResolvedValue({
      data: refunds.map((refund, index) => ({ id: `re_${index}`, status: "succeeded", ...refund })),
    });
    mocks.refundsCreate.mockResolvedValue({ id: "re_rest", amount: expected });
    expect((await run("full", "2026-11-16T00:00:00.000Z")).refundedCents).toBe(expected);
    expect(mocks.refundsCreate).toHaveBeenCalledTimes(expected ? 1 : 0);
    // Aucun montant envoyé : Stripe borne le remboursement à ce qui reste du paiement.
    if (expected) expect(mocks.refundsCreate.mock.calls[0]![0]).not.toHaveProperty("amount");
    expect(mocks.updatePrivacyRequest).toHaveBeenCalledTimes(1);
  });

  describe("achat déduit du premier mois d'un abonnement", () => {
    function purchaseTables(purchase: Record<string, unknown>) {
      tables({
        data_subject_requests: requestRow({
          withdrawal_target: { kind: "sale_unlock_purchase", purchase_id: PURCHASE_ID },
        }),
        sale_unlock_purchases: {
          id: PURCHASE_ID,
          user_id: USER_ID,
          state: "paid",
          payment_intent_id: "pi_unit",
          amount_cents: 1_900,
          deducted_checkout_session_id: null,
          deduction_reserved_token: null,
          deduction_reserved_at: null,
          ...purchase,
        },
      });
    }

    it("refuse (409) un achat déduit : rien n'est remboursé ni clos", async () => {
      purchaseTables({
        deducted_checkout_session_id: "cs_analyse",
        deduction_reserved_token: "token-1",
        deduction_reserved_at: "2026-11-10T00:00:00.000Z",
      });
      await expect(run("full", "2026-11-16T00:00:00.000Z")).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining("déduit du premier mois"),
      });
      expect(mocks.refundsList).not.toHaveBeenCalled();
      expect(mocks.refundsCreate).not.toHaveBeenCalled();
      expect(mocks.updatePrivacyRequest).not.toHaveBeenCalled();
    });

    it("refuse (409) un achat réservé par un checkout encore ouvert", async () => {
      purchaseTables({
        deduction_reserved_token: "token-1",
        deduction_reserved_at: "2026-11-15T23:50:00.000Z",
      });
      await expect(run("full", "2026-11-16T00:00:00.000Z")).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining("réservé pour la remise"),
      });
      expect(mocks.refundsCreate).not.toHaveBeenCalled();
      expect(mocks.updatePrivacyRequest).not.toHaveBeenCalled();
    });

    it("le contexte de rétractation montre l'achat déduit à l'opérateur", async () => {
      purchaseTables({
        deducted_checkout_session_id: "cs_analyse",
        commercial_acceptance_id: null,
      });
      const context = await getContractWithdrawalContext({ auth, requestId: REQUEST_ID });
      expect(context).toMatchObject({
        target: "sale_unlock_purchase",
        purchase: { id: PURCHASE_ID, deducted: true },
      });
      purchaseTables({ commercial_acceptance_id: null });
      expect(await getContractWithdrawalContext({ auth, requestId: REQUEST_ID })).toMatchObject({
        purchase: { deducted: false },
      });
    });

    it("le contexte compare la date d'envoi de la rétractation au délai, jamais la date de consultation", async () => {
      // Payé le samedi 12 décembre 2026 à 0 h 10 (heure de Paris) : dernier jour le lundi 28, fin légale
      // le 29 à 0 h 00 (23 h 00 UTC), marge de 24 heures jusqu'au 30 à 0 h 00.
      const paidAt = "2026-12-11T23:10:00.000Z";
      const timingWhenSent = async (submittedAt: string) => {
        purchaseTables({ commercial_acceptance_id: null, paid_at: paidAt });
        const rows = mocks.from.getMockImplementation()!;
        mocks.from.mockImplementation((table: string) =>
          table === "data_subject_requests"
            ? chain({
                data: {
                  ...requestRow({
                    withdrawal_target: { kind: "sale_unlock_purchase", purchase_id: PURCHASE_ID },
                  }),
                  submitted_at: submittedAt,
                },
                error: null,
              })
            : rows(table),
        );
        const context = await getContractWithdrawalContext({ auth, requestId: REQUEST_ID });
        return context.target === "sale_unlock_purchase"
          ? context.purchase?.withdrawalPeriod
          : null;
      };
      // Envoyée à temps, examinée six mois plus tard : toujours « dans le délai ».
      vi.useFakeTimers({ now: new Date("2027-06-01T12:00:00.000Z"), toFake: ["Date"] });
      try {
        expect(await timingWhenSent("2026-12-28T22:59:00.000Z")).toEqual({
          lastDay: "2026-12-28",
          submittedAt: "2026-12-28T22:59:00.000Z",
          timing: "in_time",
        });
        expect((await timingWhenSent("2026-12-28T23:00:00.000Z"))?.timing).toBe("within_margin");
        expect((await timingWhenSent("2026-12-29T22:59:00.000Z"))?.timing).toBe("within_margin");
        expect((await timingWhenSent("2026-12-29T23:00:00.000Z"))?.timing).toBe("late");
      } finally {
        vi.useRealTimers();
      }
      purchaseTables({ commercial_acceptance_id: null, paid_at: null });
      expect(await getContractWithdrawalContext({ auth, requestId: REQUEST_ID })).toMatchObject({
        purchase: { withdrawalPeriod: null },
      });
    });

    it.each([
      ["dans la marge d'outre-mer", "2026-12-29T08:00:00.000Z"],
      ["après le dernier jour", "2027-01-05T08:00:00.000Z"],
    ])(
      "achat : rétractation envoyée %s, refusée sans la confirmation de plus, exécutée avec",
      async (_, submittedAt) => {
        purchaseTables({ paid_at: "2026-12-11T23:10:00.000Z" });
        const rows = mocks.from.getMockImplementation()!;
        mocks.from.mockImplementation((table: string) =>
          table === "data_subject_requests"
            ? chain({
                data: {
                  ...requestRow({
                    withdrawal_target: { kind: "sale_unlock_purchase", purchase_id: PURCHASE_ID },
                  }),
                  submitted_at: submittedAt,
                },
                error: null,
              })
            : rows(table),
        );
        await expect(run("full", "2027-01-06T00:00:00.000Z")).rejects.toMatchObject({
          status: 409,
          message: expect.stringContaining("envoyée après le dernier jour du délai"),
        });
        expect(mocks.refundsList).not.toHaveBeenCalled();
        expect(mocks.refundsCreate).not.toHaveBeenCalled();
        expect(mocks.updatePrivacyRequest).not.toHaveBeenCalled();

        const result = await executeContractWithdrawal({
          auth,
          input: {
            requestId: REQUEST_ID,
            refundMode: "full",
            confirm: true,
            confirmLateWithdrawal: true,
          },
          now: new Date("2027-01-06T00:00:00.000Z"),
        });
        expect(result.refundedCents).toBe(1_900);
      },
    );

    it("achat : envoyée dans le délai, ou payé à une date inconnue, aucune confirmation de plus", async () => {
      purchaseTables({ paid_at: "2026-11-09T10:00:00.000Z" });
      expect((await run("full", "2027-01-06T00:00:00.000Z")).refundedCents).toBe(1_900);
      vi.clearAllMocks();
      mocks.refundsList.mockResolvedValue({ data: [] });
      mocks.refundsCreate.mockResolvedValue({ id: "re_unit", amount: 1_900 });
      mocks.updatePrivacyRequest.mockImplementation(async ({ input }) => input);
      purchaseTables({ paid_at: null });
      expect((await run("full", "2027-01-06T00:00:00.000Z")).refundedCents).toBe(1_900);
    });

    it("rembourse un achat dont la réservation a expiré (31 minutes)", async () => {
      purchaseTables({
        deduction_reserved_token: "token-1",
        deduction_reserved_at: "2026-11-15T23:29:00.000Z",
      });
      const result = await run("full", "2026-11-16T00:00:00.000Z");
      expect(result.refundedCents).toBe(1_900);
      expect(mocks.refundsCreate).toHaveBeenCalledTimes(1);
    });
  });

  it("M4 (c) : refuse un achat d'un autre compte, sans rien rembourser ni clore", async () => {
    tables({
      data_subject_requests: requestRow({
        withdrawal_target: { kind: "sale_unlock_purchase", purchase_id: PURCHASE_ID },
      }),
      sale_unlock_purchases: {
        id: PURCHASE_ID,
        user_id: "55555555-5555-4555-8555-555555555555",
        state: "paid",
        payment_intent_id: "pi_unit",
        amount_cents: 1_900,
      },
    });
    await expect(run("full", "2026-11-16T00:00:00.000Z")).rejects.toMatchObject({ status: 409 });
    expect(mocks.refundsCreate).not.toHaveBeenCalled();
    expect(mocks.updatePrivacyRequest).not.toHaveBeenCalled();
  });
});

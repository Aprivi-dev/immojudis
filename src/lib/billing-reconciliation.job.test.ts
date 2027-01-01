import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  rows: vi.fn(),
  accountRows: vi.fn(),
  subscriptionsList: vi.fn(),
  sessionsList: vi.fn(),
  invoicesList: vi.fn(),
  disputesList: vi.fn(),
  eventsList: vi.fn(),
  paymentIntentsList: vi.fn(),
  chargesList: vi.fn(),
  witnessDisputesList: vi.fn(),
  purchasesBySession: vi.fn(),
  deductedRefunded: vi.fn(),
  paidAfterDeletion: vi.fn(),
  contestedPurchases: vi.fn(),
  lifecycle: vi.fn(),
  lifecycleColumns: vi.fn(),
  rowsColumns: vi.fn(),
  assertAdminAuth: vi.fn(),
}));

vi.mock("@/lib/admin-auth.server", () => ({ assertAdminAuth: mocks.assertAdminAuth }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: mocks.rpc,
    from: (table: string) => {
      if (table === "sale_unlock_purchases") {
        return {
          select: () => ({
            in: async () => mocks.purchasesBySession(),
            // Achats payés après la suppression du compte : les deux filtres, comme la base.
            eq: (flag: string, flagValue: unknown) => ({
              eq: async (column: string, value: unknown) => {
                const result = await mocks.paidAfterDeletion();
                return {
                  ...result,
                  data: result.data.filter(
                    (purchase: Record<string, unknown>) =>
                      purchase[flag] === flagValue && purchase[column] === value,
                  ),
                };
              },
              // Achats contestés : l'état filtré, l'ordre et la limite, comme la base.
              not: () => ({
                order: (column: string, { ascending }: { ascending: boolean }) => ({
                  limit: async (count: number) => {
                    const result = await mocks.contestedPurchases();
                    return {
                      ...result,
                      data: (result.data ?? [])
                        .filter((purchase: Record<string, unknown>) => purchase[flag] === flagValue)
                        .sort(
                          (left: Record<string, string>, right: Record<string, string>) =>
                            left[column]!.localeCompare(right[column]!) * (ascending ? 1 : -1),
                        )
                        .slice(0, count),
                    };
                  },
                }),
              }),
            }),
            not: () => ({
              in: () => ({
                // Applique la borne de date comme la base, sur les lignes rendues par le faux.
                gte: async (column: string, value: string) => {
                  const result = await mocks.deductedRefunded();
                  return {
                    ...result,
                    data: (result.data ?? []).filter(
                      (purchase: Record<string, string>) => purchase[column]! >= value,
                    ),
                  };
                },
              }),
            }),
          }),
        };
      }
      if (table === "commercial_confirmation_deliveries") {
        const none = { data: [], error: null };
        const ordered = { order: () => ({ lt: async () => none }) };
        return { select: () => ({ not: () => ({ neq: () => ordered }) }) };
      }
      if (table === "stripe_payment_lifecycle") {
        return {
          select: (columns: string) => {
            mocks.lifecycleColumns(columns);
            return { in: async (_column: string, ids: string[]) => mocks.lifecycle(ids) };
          },
        };
      }
      return {
        select: (columns: string) => {
          mocks.rowsColumns(columns);
          return {
            not: async () => mocks.rows(),
            in: async (_column: string, ids: string[]) => mocks.accountRows(ids),
          };
        },
      };
    },
  },
}));
vi.mock("stripe", () => ({
  default: class FakeStripe {
    subscriptions = { list: mocks.subscriptionsList };
    checkout = { sessions: { list: mocks.sessionsList } };
    invoices = { list: mocks.invoicesList };
    // Litiges d'un paiement donné, ou lecture témoin (sans paiement).
    disputes = {
      list: (params: { payment_intent?: string }, options: unknown) =>
        (params.payment_intent ? mocks.disputesList : mocks.witnessDisputesList)(params, options),
    };
    charges = { list: mocks.chargesList };
    events = { list: mocks.eventsList };
    paymentIntents = { list: mocks.paymentIntentsList };
  },
}));

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  billingReconciliationConfigured,
  reconcileBillingReadOnly,
  runBillingReconciliationJob,
} from "@/lib/billing-reconciliation";

const DAY_MS = 86_400_000;
const FUTURE = new Date(Date.now() + 20 * DAY_MS).toISOString();
const PERIOD_END = Math.floor(Date.now() / 1000) + 20 * 86_400;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();
const secondsAgo = (seconds: number) => Math.floor(Date.now() / 1000) - seconds;
const fingerprint = (identifier: string) =>
  createHash("sha256").update(identifier).digest("hex").slice(0, 12);

function stripeSubscription(overrides: Record<string, unknown> = {}) {
  return {
    id: "sub_1",
    status: "active",
    customer: "cus_1",
    metadata: { user_id: "user-1" },
    items: {
      data: [{ current_period_end: PERIOD_END, price: { id: "price_a", unit_amount: 1_800 } }],
    },
    ...overrides,
  };
}

function row(overrides: Record<string, unknown> = {}) {
  return {
    user_id: "user-1",
    plan_code: "analyse",
    status: "active",
    current_period_end: FUTURE,
    stripe_customer_id: "cus_1",
    stripe_subscription_id: "sub_1",
    ...overrides,
  };
}

describe("rapprochement Stripe quotidien", () => {
  beforeEach(() => {
    for (const mock of Object.values(mocks)) mock.mockReset();
    mocks.paidAfterDeletion.mockResolvedValue({ data: [], error: null });
    mocks.accountRows.mockResolvedValue({ data: [], error: null });
    mocks.contestedPurchases.mockResolvedValue({ data: [], error: null });
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    mocks.sessionsList.mockResolvedValue({ data: [], has_more: false });
    mocks.invoicesList.mockResolvedValue({ data: [], has_more: false });
    mocks.disputesList.mockResolvedValue({ data: [], has_more: false });
    mocks.eventsList.mockResolvedValue({ data: [], has_more: false });
    mocks.paymentIntentsList.mockResolvedValue({ data: [], has_more: false });
    mocks.chargesList.mockResolvedValue({ data: [], has_more: false });
    mocks.witnessDisputesList.mockResolvedValue({ data: [], has_more: false });
    mocks.purchasesBySession.mockResolvedValue({ data: [], error: null });
    mocks.deductedRefunded.mockResolvedValue({ data: [], error: null });
    mocks.lifecycle.mockResolvedValue({ data: [], error: null });
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_reconcile");
    vi.stubEnv("STRIPE_ANALYSIS_PRICE_ID", "price_a");
    vi.stubEnv("STRIPE_ANALYSIS_LEGACY_PRICE_IDS", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("ne s'exécute pas sans clé secrète Stripe", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "");
    expect(billingReconciliationConfigured()).toBe(false);

    await expect(runBillingReconciliationJob()).resolves.toEqual({
      skipped: "stripe_not_configured",
    });
    expect(mocks.subscriptionsList).not.toHaveBeenCalled();
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("s'exécute avec la clé seule : sans Price de l'offre, un abonnement vivant ouvre l'alerte", async () => {
    vi.stubEnv("STRIPE_ANALYSIS_PRICE_ID", "");
    expect(billingReconciliationConfigured()).toBe(true);
    mocks.subscriptionsList.mockResolvedValue({ data: [stripeSubscription()], has_more: false });
    mocks.rows.mockResolvedValue({ data: [row()], error: null });

    await expect(runBillingReconciliationJob()).resolves.toMatchObject({
      alert: "open",
      kinds: { unknown_price: 1 },
    });
  });

  it("s'exécute avec la clé seule : sans abonnement, l'alerte reste fermée", async () => {
    vi.stubEnv("STRIPE_ANALYSIS_PRICE_ID", "");
    mocks.subscriptionsList.mockResolvedValue({ data: [], has_more: false });
    mocks.rows.mockResolvedValue({ data: [], error: null });

    await expect(runBillingReconciliationJob()).resolves.toMatchObject({
      discrepancyCount: 0,
      alert: "clear",
    });
    expect(mocks.rpc).toHaveBeenCalledWith(
      "sync_billing_reconciliation_alert",
      expect.objectContaining({ p_active: false }),
    );
  });

  it("referme l'alerte quand Stripe et la base concordent", async () => {
    mocks.subscriptionsList.mockResolvedValue({ data: [stripeSubscription()], has_more: false });
    mocks.rows.mockResolvedValue({ data: [row()], error: null });

    const result = await runBillingReconciliationJob();

    expect(result).toMatchObject({ discrepancyCount: 0, alert: "clear" });
    // Alerte inactive : ensemble vide, comme cron.stale.
    expect(mocks.rpc).toHaveBeenCalledWith(
      "sync_billing_reconciliation_alert",
      expect.objectContaining({ p_active: false, p_members: [] }),
    );
  });

  describe("remboursement échoué", () => {
    const failed = (id: string) => ({ id: `evt_${id}`, data: { object: { id } } });
    const alert = () =>
      mocks.rpc.mock.calls.find(([name]) => name === "sync_billing_reconciliation_alert")![1];

    beforeEach(() => {
      mocks.subscriptionsList.mockResolvedValue({ data: [], has_more: false });
      mocks.rows.mockResolvedValue({ data: [], error: null });
    });

    it("ouvre l'alerte, une fois par remboursement, avec son seul identifiant", async () => {
      mocks.eventsList.mockResolvedValue({
        data: [failed("re_1"), failed("re_2")],
        has_more: false,
      });

      await expect(runBillingReconciliationJob({ failedRefundId: "re_1" })).resolves.toMatchObject({
        alert: "open",
        kinds: { stripe_refund_failed: 2 },
      });

      expect(alert().p_members).toEqual(
        ["re_1", "re_2"].map((id) => `stripe_refund_failed:${fingerprint(id)}`).sort(),
      );
      expect(alert().p_details.sample).toEqual(
        ["re_1", "re_2"].map((refund) => ({
          kind: "stripe_refund_failed",
          subscription: null,
          refund,
          user: null,
        })),
      );
      const [query] = mocks.eventsList.mock.calls[0]!;
      expect(query).toMatchObject({ type: "refund.failed" });
      expect(query.created.gte).toBeGreaterThan(secondsAgo(8 * 86_400 + 60));
    });

    it("lecture refusée par Stripe : l'alerte reste ouverte, avec ou sans remboursement du webhook", async () => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      mocks.eventsList.mockRejectedValue(
        Object.assign(new Error("client@exemple.test"), { type: "StripePermissionError" }),
      );

      await expect(runBillingReconciliationJob({ failedRefundId: "re_1" })).resolves.toMatchObject({
        alert: "open",
        kinds: { stripe_refund_failed: 1, stripe_failed_refunds_unread: 1 },
      });
      await expect(runBillingReconciliationJob()).resolves.toMatchObject({
        alert: "open",
        kinds: { stripe_failed_refunds_unread: 1 },
      });
      expect(JSON.stringify([warn.mock.calls, mocks.rpc.mock.calls])).not.toContain(
        "client@exemple.test",
      );
    });

    it("passe en tête de l'échantillon, limité à dix écarts", async () => {
      mocks.subscriptionsList.mockResolvedValue({
        data: Array.from({ length: 12 }, (_, index) =>
          stripeSubscription({ id: `sub_${index}`, customer: `cus_${index}` }),
        ),
        has_more: false,
      });
      mocks.eventsList.mockResolvedValue({ data: [failed("re_1")], has_more: false });

      await runBillingReconciliationJob();

      const { sample } = alert().p_details;
      expect(sample).toHaveLength(10);
      expect(sample[0]).toMatchObject({ kind: "stripe_refund_failed", refund: "re_1" });
    });
  });

  describe("lecture témoin des droits de la clé", () => {
    const warning = "[billing] reconciliation: Stripe payment read failed";
    const stripeError = (type: string, statusCode?: number) =>
      Object.assign(new Error("pi_1 de client@exemple.test"), { type, statusCode });
    const refusal = () => stripeError("StripePermissionError", 403);
    const witnesses = [
      ["PaymentIntents", mocks.paymentIntentsList],
      ["charges", mocks.chargesList],
      ["litiges", mocks.witnessDisputesList],
    ] as const;
    const refusedDetail = async () =>
      (await reconcileBillingReadOnly("token")).discrepancies.find(
        ({ kind }) => kind === "stripe_payment_read_refused",
      )?.detail;
    let warn: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
      mocks.subscriptionsList.mockResolvedValue({ data: [], has_more: false });
      mocks.rows.mockResolvedValue({ data: [], error: null });
      warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      warn.mockClear();
    });
    afterEach(() => warn.mockRestore());

    it("listes vides : les trois droits sont lus, aucun écart", async () => {
      await expect(runBillingReconciliationJob()).resolves.toMatchObject({
        paymentRead: "read",
        discrepancyCount: 0,
        alert: "clear",
      });
      const options = { timeout: 5_000, maxNetworkRetries: 1 };
      expect(mocks.paymentIntentsList.mock.calls).toEqual([
        [{ limit: 1, expand: ["data.latest_charge"] }, options],
      ]);
      expect(mocks.chargesList.mock.calls).toEqual([[{ limit: 1 }, options]]);
      expect(mocks.witnessDisputesList.mock.calls).toEqual([[{ limit: 1 }, options]]);
      expect(warn).not.toHaveBeenCalled();
    });

    it("listes remplies : la seule issue au journal, aucune donnée de paiement", async () => {
      const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
      const charge = { id: "ch_1", amount: 900 };
      mocks.paymentIntentsList.mockResolvedValue({
        data: [{ id: "pi_1", customer: "cus_1", latest_charge: charge }],
        has_more: true,
      });
      mocks.chargesList.mockResolvedValue({ data: [charge], has_more: true });
      mocks.witnessDisputesList.mockResolvedValue({ data: [{ id: "du_1" }], has_more: true });

      const result = await runBillingReconciliationJob();

      expect(result).toMatchObject({ paymentRead: "read", discrepancyCount: 0, alert: "clear" });
      expect(info.mock.calls).toEqual([
        ["[billing] reconciliation: Stripe payment read", { outcome: "read" }],
      ]);
      expect(JSON.stringify([result, mocks.rpc.mock.calls])).not.toMatch(/pi_1|cus_1|ch_1|du_1/);
      info.mockRestore();
    });

    it.each(witnesses)("droit refusé sur %s : l'écart nomme ce seul droit", async (right, list) => {
      list.mockRejectedValue(refusal());

      expect(await refusedDetail()).toContain(`(${right})`);
      expect(warn.mock.calls).toEqual([
        [warning, { right, type: "StripePermissionError", statusCode: 403, code: null }],
      ]);
    });

    it("plusieurs refus : un seul écart, qui nomme chaque droit manquant", async () => {
      mocks.paymentIntentsList.mockRejectedValue(refusal());
      mocks.witnessDisputesList.mockRejectedValue(refusal());

      expect(await refusedDetail()).toContain("(PaymentIntents, litiges)");
      await expect(runBillingReconciliationJob()).resolves.toMatchObject({
        paymentRead: "refused",
        kinds: { stripe_payment_read_refused: 1 },
      });
    });

    it("un refus n'arrête pas les autres contrôles", async () => {
      mocks.chargesList.mockRejectedValue(refusal());
      mocks.subscriptionsList.mockResolvedValue({ data: [stripeSubscription()], has_more: false });

      await expect(runBillingReconciliationJob()).resolves.toMatchObject({
        paymentRead: "refused",
        alert: "open",
        kinds: { stripe_payment_read_refused: 1, stripe_access_without_row: 1 },
      });
    });

    it("charge rendue par son seul identifiant : droit manquant, sans cet identifiant", async () => {
      mocks.paymentIntentsList.mockResolvedValue({
        data: [{ id: "pi_1", latest_charge: "ch_1" }],
        has_more: false,
      });

      const detail = await refusedDetail();
      expect(detail).toContain("(charges)");
      const result = await runBillingReconciliationJob();
      expect(result).toMatchObject({ paymentRead: "refused", alert: "open" });
      expect(JSON.stringify([detail, result, mocks.rpc.mock.calls])).not.toMatch(/pi_1|ch_1/);
    });

    it.each(
      witnesses.flatMap(([right, list]) =>
        [
          stripeError("StripeConnectionError"),
          stripeError("StripeRateLimitError", 429),
          stripeError("StripeAPIError", 503),
        ].map((error) => [error.type, right, list, error] as const),
      ),
    )("%s sur %s : lecture en échec, aucun écart", async (type, right, list, error) => {
      list.mockRejectedValue(error);

      await expect(runBillingReconciliationJob()).resolves.toMatchObject({
        paymentRead: "failed",
        discrepancyCount: 0,
        alert: "clear",
      });
      expect(warn).toHaveBeenCalledWith(warning, expect.objectContaining({ right, type }));
      expect(JSON.stringify(warn.mock.calls)).not.toMatch(/pi_1|client@exemple\.test/);
    });

    it("un refus l'emporte sur une panne passagère", async () => {
      mocks.paymentIntentsList.mockRejectedValue(stripeError("StripeRateLimitError", 429));
      mocks.witnessDisputesList.mockRejectedValue(refusal());

      expect(await refusedDetail()).toContain("(litiges)");
      await expect(runBillingReconciliationJob()).resolves.toMatchObject({
        paymentRead: "refused",
      });
    });
  });

  it("ouvre l'alerte dès qu'un écart apparaît, sans rien corriger", async () => {
    // Stripe facture, la base n'ouvre pas l'accès.
    mocks.subscriptionsList.mockResolvedValue({ data: [stripeSubscription()], has_more: false });
    mocks.rows.mockResolvedValue({ data: [row({ status: "paused" })], error: null });

    const result = await runBillingReconciliationJob();

    expect(result).toMatchObject({
      discrepancyCount: 1,
      alert: "open",
      kinds: { stripe_access_database_closed: 1 },
    });
    const [name, args] = mocks.rpc.mock.calls[0];
    expect(name).toBe("sync_billing_reconciliation_alert");
    expect(args).toMatchObject({
      p_active: true,
      p_details: {
        discrepancy_count: 1,
        sample: [{ kind: "stripe_access_database_closed", subscription: "sub_1", user: "user-1" }],
      },
      // Un membre par écart, empreinte de l'abonnement : un nouvel écart renotifie l'alerte ouverte.
      p_members: [`stripe_access_database_closed:${fingerprint("sub_1")}`],
    });
    // Seule l'alerte est écrite : aucun autre appel d'écriture.
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it("ne signale pas un impayé de plus de 7 jours que les deux côtés ont coupé", async () => {
    // Objet Stripe d'un impayé : la période a avancé jusqu'au renouvellement impayé, il y a 8 jours.
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        stripeSubscription({
          status: "past_due",
          items: {
            data: [
              {
                current_period_start: Math.floor(Date.now() / 1000) - 8 * 86_400,
                current_period_end: Math.floor(Date.now() / 1000) + 22 * 86_400,
                price: { id: "price_a", unit_amount: 1_800 },
              },
            ],
          },
        }),
      ],
      has_more: false,
    });
    mocks.rows.mockResolvedValue({
      data: [row({ status: "past_due", current_period_end: daysAgo(8) })],
      error: null,
    });

    await expect(runBillingReconciliationJob()).resolves.toMatchObject({
      discrepancyCount: 0,
      alert: "clear",
    });
  });

  it("lit le cycle de vie des paiements des seuls comptes dont l'écart en dépend", async () => {
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        stripeSubscription(),
        stripeSubscription({ id: "sub_2", customer: "cus_2", metadata: { user_id: "user-2" } }),
      ],
      has_more: false,
    });
    mocks.rows.mockResolvedValue({
      data: [
        row(),
        row({
          user_id: "user-2",
          status: "paused",
          stripe_customer_id: "cus_2",
          stripe_subscription_id: "sub_2",
        }),
      ],
      error: null,
    });

    await runBillingReconciliationJob();

    expect(mocks.lifecycle).toHaveBeenCalledTimes(1);
    expect(mocks.lifecycle).toHaveBeenCalledWith(["user-2"]);
    // Colonnes lues : ni montant ni charge, l'identifiant du paiement pour relire son litige.
    expect(mocks.lifecycleColumns).toHaveBeenCalledWith(
      "user_id,payment_intent_id,state,last_event_created,stripe_subscription_id",
    );

    mocks.lifecycle.mockClear();
    mocks.rows.mockResolvedValue({
      data: [row(), row({ user_id: "user-2", stripe_subscription_id: "sub_2" })],
      error: null,
    });
    await runBillingReconciliationJob();
    expect(mocks.lifecycle).not.toHaveBeenCalled();
  });

  // Litige ouvert : Stripe a suspendu les prélèvements avec notre repère, la base suspend l'accès.
  const pausedForDispute = (overrides: Record<string, unknown> = {}) =>
    stripeSubscription({
      metadata: { user_id: "user-1", immojudis_dispute_pause: "dp_1" },
      pause_collection: { behavior: "void", resumes_at: null },
      ...overrides,
    });
  const disputedPayment = (paymentIntent = "pi_1", userId = "user-1") => ({
    user_id: userId,
    payment_intent_id: paymentIntent,
    state: "disputed",
    last_event_created: secondsAgo(86_400),
  });
  const dispute = (status: string, paymentIntent: unknown = "pi_1") => ({
    id: "dp_1",
    status,
    payment_intent: paymentIntent,
  });
  function mockDisputePause(lifecycle = [disputedPayment()]) {
    mocks.subscriptionsList.mockResolvedValue({ data: [pausedForDispute()], has_more: false });
    mocks.rows.mockResolvedValue({ data: [row({ status: "paused" })], error: null });
    mocks.lifecycle.mockResolvedValue({ data: lifecycle, error: null });
  }
  /** Détail de l'écart de suspension dans le rapport d'administration. */
  async function pauseDetail(): Promise<string | undefined> {
    mocks.assertAdminAuth.mockResolvedValue(undefined);
    const report = await reconcileBillingReadOnly("token");
    expect(report.discrepancies.map((item) => [item.kind, item.expected])).toEqual([
      ["stripe_dispute_pause_unconfirmed", false],
    ]);
    return report.discrepancies[0]?.detail;
  }

  it("compte une suspension de litige confirmé ouvert sans ouvrir l'alerte ni la transmettre", async () => {
    // Un ancien paiement au litige gagné n'est pas relu : seul le litige ouvert en base compte.
    mockDisputePause([disputedPayment(), { ...disputedPayment("pi_old"), state: "cleared" }]);
    // Un litige clos rendu avant le litige ouvert du même paiement ne masque pas ce dernier.
    mocks.disputesList.mockResolvedValue({
      data: [dispute("won"), dispute("under_review")],
      has_more: false,
    });

    const result = await runBillingReconciliationJob();

    expect(mocks.disputesList).toHaveBeenCalledTimes(1);
    expect(mocks.disputesList).toHaveBeenCalledWith(
      { payment_intent: "pi_1", limit: 10 },
      // 10 s au plus par relecture : le client Stripe ne rejoue pas la requête.
      { timeout: 10_000, maxNetworkRetries: 0 },
    );
    expect(result).toMatchObject({
      discrepancyCount: 0,
      kinds: {},
      expectedKinds: { stripe_collection_paused_dispute_open: 1 },
      truncated: false,
      disputeReadFailures: 0,
      alert: "clear",
    });
    expect(mocks.rpc.mock.calls[0]![1]).toMatchObject({
      p_active: false,
      p_details: { discrepancy_count: 0, kinds: {}, sample: [] },
      p_members: [],
    });
  });

  it("deux comptes suspendus : seul celui dont le litige est clos chez Stripe alerte", async () => {
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        pausedForDispute(),
        pausedForDispute({
          id: "sub_2",
          customer: "cus_2",
          metadata: { user_id: "user-2", immojudis_dispute_pause: "dp_2" },
        }),
      ],
      has_more: false,
    });
    mocks.rows.mockResolvedValue({
      data: [
        row({ status: "paused" }),
        row({
          user_id: "user-2",
          status: "paused",
          stripe_customer_id: "cus_2",
          stripe_subscription_id: "sub_2",
        }),
      ],
      error: null,
    });
    mocks.lifecycle.mockResolvedValue({
      data: [disputedPayment("pi_1"), disputedPayment("pi_2", "user-2")],
      error: null,
    });
    mocks.disputesList.mockImplementation(
      async ({ payment_intent }: { payment_intent: string }) => ({
        data: [dispute(payment_intent === "pi_1" ? "needs_response" : "won", payment_intent)],
        has_more: false,
      }),
    );

    await expect(runBillingReconciliationJob()).resolves.toMatchObject({
      alert: "open",
      kinds: { stripe_dispute_pause_unconfirmed: 1 },
      expectedKinds: { stripe_collection_paused_dispute_open: 1 },
    });
    expect(mocks.rpc.mock.calls[0]![1]).toMatchObject({
      p_details: {
        sample: [
          { kind: "stripe_dispute_pause_unconfirmed", subscription: "sub_2", user: "user-2" },
        ],
      },
      p_members: [`stripe_dispute_pause_unconfirmed:${fingerprint("sub_2")}`],
    });
  });

  it("litige clos chez Stripe (gagné, perdu, demande close, évité) : alerte, clôture non reçue", async () => {
    for (const status of ["won", "lost", "warning_closed", "prevented"]) {
      mockDisputePause();
      mocks.disputesList.mockResolvedValue({ data: [dispute(status)], has_more: false });
      expect(await pauseDetail(), status).toContain("clôture non reçue");
    }
  });

  it("litige non confirmé : statut inconnu, liste incomplète, vide ou d'un autre paiement", async () => {
    const pages = [
      { data: [dispute("invented_status")], has_more: false },
      // Un litige ouvert peut suivre la première page : jamais « clos ».
      { data: [dispute("won")], has_more: true },
      { data: [], has_more: false },
      {
        data: [dispute("needs_response", "pi_other"), dispute("won", "pi_other")],
        has_more: false,
      },
      { data: [dispute("needs_response", { id: "pi_other" })], has_more: false },
    ];
    for (const page of pages) {
      mockDisputePause();
      mocks.disputesList.mockResolvedValue(page);
      const detail = await pauseDetail();
      expect(detail, JSON.stringify(page)).toContain("non confirmé chez Stripe");
      expect(detail).not.toContain("clôture non reçue");
    }
    // L'objet développé du paiement compte comme son identifiant.
    mockDisputePause();
    mocks.disputesList.mockResolvedValue({
      data: [dispute("needs_response", { id: "pi_1" })],
      has_more: false,
    });
    await expect(runBillingReconciliationJob()).resolves.toMatchObject({
      expectedKinds: { stripe_collection_paused_dispute_open: 1 },
    });
  });

  it("ne relit pas un identifiant qui n'est pas un paiement Stripe", async () => {
    mockDisputePause([disputedPayment("ch_1")]);

    expect(await pauseDetail()).toContain("non confirmé chez Stripe");
    expect(mocks.disputesList).not.toHaveBeenCalled();
  });

  it("une lecture de litige en échec fait alerter sans arrêter le rapprochement", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    mockDisputePause([disputedPayment("pi_1"), disputedPayment("pi_2")]);
    const stripeError = Object.assign(new Error("Clé refusée pour client@example.test"), {
      type: "StripePermissionError",
      statusCode: 403,
      code: "secret_key_required",
    });
    mocks.disputesList
      .mockRejectedValueOnce(stripeError)
      .mockRejectedValueOnce(new Error("réseau"));

    await expect(runBillingReconciliationJob()).resolves.toMatchObject({
      alert: "open",
      kinds: { stripe_dispute_pause_unconfirmed: 1 },
      expectedKinds: {},
      disputeReadFailures: 2,
    });
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
    // Journal : le paiement et la cause de l'erreur Stripe, jamais son message ni le compte.
    expect(warn).toHaveBeenCalledWith("[billing] reconciliation: Stripe dispute read failed", {
      paymentIntent: "pi_1",
      type: "StripePermissionError",
      statusCode: 403,
      code: "secret_key_required",
    });
    expect(warn).toHaveBeenCalledWith("[billing] reconciliation: Stripe dispute read failed", {
      paymentIntent: "pi_2",
      type: null,
      statusCode: null,
      code: null,
    });
    warn.mockRestore();
  });

  it("relit 50 litiges au plus par passage, et signale le dépassement (`truncated`)", async () => {
    mocks.disputesList.mockResolvedValue({ data: [dispute("won")], has_more: false });
    const payments = (count: number) =>
      Array.from({ length: count }, (_, index) => disputedPayment(`pi_${index}`));

    mockDisputePause(payments(50));
    await expect(runBillingReconciliationJob()).resolves.toMatchObject({ truncated: false });
    expect(mocks.disputesList).toHaveBeenCalledTimes(50);

    mocks.disputesList.mockClear();
    mockDisputePause(payments(51));
    await expect(runBillingReconciliationJob()).resolves.toMatchObject({
      truncated: true,
      alert: "open",
      kinds: { stripe_dispute_pause_unconfirmed: 1 },
    });
    expect(mocks.disputesList).toHaveBeenCalledTimes(50);
  });

  it("ne relit aucun litige chez Stripe sans suspension posée pour un litige", async () => {
    // Litige ouvert, Stripe prélève encore : alerte, sans relecture.
    mocks.subscriptionsList.mockResolvedValue({ data: [stripeSubscription()], has_more: false });
    mocks.rows.mockResolvedValue({ data: [row({ status: "paused" })], error: null });
    mocks.lifecycle.mockResolvedValue({ data: [disputedPayment()], error: null });

    await expect(runBillingReconciliationJob()).resolves.toMatchObject({
      alert: "open",
      kinds: { stripe_active_payment_disputed: 1 },
      expectedKinds: {},
    });
    expect(mocks.disputesList).not.toHaveBeenCalled();
  });

  describe("achat à l'unité contesté en base", () => {
    const contested = (index = 1) => ({
      id: `purchase_${index}`,
      user_id: "user-1",
      checkout_session_id: `cs_${index}`,
      payment_intent_id: `pi_${index}`,
      state: "disputed",
      // Du plus récent au plus ancien : seul l'ordre demandé à la base met les plus anciens devant.
      updated_at: daysAgo(index),
    });
    const writes = () => mocks.rpc.mock.calls.map(([name]) => name);

    beforeEach(() => {
      mocks.subscriptionsList.mockResolvedValue({ data: [], has_more: false });
      mocks.rows.mockResolvedValue({ data: [], error: null });
      mocks.contestedPurchases.mockResolvedValue({ data: [contested()], error: null });
    });

    it.each(["won", "warning_closed", "lost"])(
      "contestation close chez Stripe (%s) : alerte, sans toucher à l'achat",
      async (status) => {
        mocks.disputesList.mockResolvedValue({ data: [dispute(status)], has_more: false });

        await expect(runBillingReconciliationJob()).resolves.toMatchObject({
          alert: "open",
          kinds: { sale_unlock_dispute_closed_unrecorded: 1 },
        });

        expect(writes()).toEqual(["sync_billing_reconciliation_alert"]);
        expect(mocks.rpc.mock.calls[0]![1]).toMatchObject({
          p_members: [`sale_unlock_dispute_closed_unrecorded:${fingerprint("cs_1")}`],
          p_details: { sample: [{ session: "cs_1", user: "user-1" }] },
        });
      },
    );

    it.each([
      ["encore ouverte", [dispute("under_review")]],
      ["une close, une autre ouverte", [dispute("won"), dispute("needs_response")]],
      ["de statut inconnu", [dispute("invented_status")]],
      ["introuvable", []],
    ])("contestation %s : aucune alerte", async (_label, data) => {
      mocks.disputesList.mockResolvedValue({ data, has_more: false });

      await expect(runBillingReconciliationJob()).resolves.toMatchObject({
        alert: "clear",
        kinds: {},
      });
    });

    it("lecture en échec : comptée, sans dire la contestation close", async () => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      mocks.disputesList.mockRejectedValue(new Error("stripe down"));

      await expect(runBillingReconciliationJob()).resolves.toMatchObject({
        kinds: {},
        disputeReadFailures: 1,
      });
    });

    it("au-delà de 50 achats : 50 relectures, et le rapport se dit tronqué", async () => {
      mocks.contestedPurchases.mockResolvedValue({
        data: Array.from({ length: 80 }, (_, index) => contested(index)),
        error: null,
      });

      await expect(runBillingReconciliationJob()).resolves.toMatchObject({ truncated: true });
      expect(mocks.disputesList).toHaveBeenCalledTimes(50);
    });

    it("plafond atteint : les litiges d'abonnement d'abord, puis les achats les plus anciens", async () => {
      mockDisputePause([disputedPayment("pi_sub")]);
      mocks.contestedPurchases.mockResolvedValue({
        data: Array.from({ length: 80 }, (_, index) => contested(index)),
        error: null,
      });

      await runBillingReconciliationJob();

      const read = mocks.disputesList.mock.calls.map(([params]) => params.payment_intent);
      expect(read).toEqual([
        "pi_sub",
        ...Array.from({ length: 49 }, (_, index) => `pi_${79 - index}`),
      ]);
    });
  });

  describe("factures ouvertes pendant un litige", () => {
    const heldInvoice = (overrides: Record<string, unknown> = {}) => ({
      id: "in_1",
      status: "open",
      auto_advance: false,
      metadata: { immojudis_dispute_hold: "dp_1" },
      parent: { subscription_details: { subscription: "sub_1" } },
      ...overrides,
    });

    it("alerte sur une facture ouverte retenue d'un abonnement qui prélève sans suspension", async () => {
      mocks.subscriptionsList.mockResolvedValue({ data: [stripeSubscription()], has_more: false });
      mocks.rows.mockResolvedValue({ data: [row()], error: null });
      mocks.invoicesList.mockResolvedValue({
        data: [
          heldInvoice(),
          // Retenue à la main (sans notre repère), relances actives hors suspension, ou brouillon
          // retenu (il reste retenu à la reprise) : rien à signaler.
          heldInvoice({ id: "in_manual", metadata: {} }),
          heldInvoice({ id: "in_active", auto_advance: true }),
          heldInvoice({ id: "in_draft", status: "draft" }),
        ],
        has_more: false,
      });

      await expect(runBillingReconciliationJob()).resolves.toMatchObject({
        alert: "open",
        discrepancyCount: 1,
        kinds: { stripe_invoice_held_without_suspension: 1 },
      });
      expect(mocks.invoicesList).toHaveBeenCalledWith({ status: "open", limit: 100 });
    });

    it("ne signale pas la facture retenue d'un abonnement suspendu", async () => {
      mockDisputePause();
      mocks.disputesList.mockResolvedValue({ data: [dispute("needs_response")], has_more: false });
      mocks.invoicesList.mockResolvedValue({ data: [heldInvoice()], has_more: false });

      await expect(runBillingReconciliationJob()).resolves.toMatchObject({
        alert: "clear",
        expectedKinds: { stripe_collection_paused_dispute_open: 1 },
      });
    });

    it("alerte sur une facture que Stripe relance pendant une suspension de litige attendue", async () => {
      mockDisputePause();
      mocks.disputesList.mockResolvedValue({ data: [dispute("needs_response")], has_more: false });
      mocks.invoicesList.mockResolvedValue({
        data: [heldInvoice({ auto_advance: true, metadata: {} })],
        has_more: false,
      });

      await expect(runBillingReconciliationJob()).resolves.toMatchObject({
        alert: "open",
        kinds: { stripe_invoice_collecting_during_dispute: 1 },
        expectedKinds: { stripe_collection_paused_dispute_open: 1 },
      });
      expect(mocks.rpc.mock.calls[0]![1]).toMatchObject({
        p_details: {
          sample: [
            {
              kind: "stripe_invoice_collecting_during_dispute",
              subscription: "sub_1",
              user: "user-1",
            },
          ],
        },
      });
    });

    it("lit les factures page par page et signale une liste tronquée", async () => {
      mocks.subscriptionsList.mockResolvedValue({ data: [], has_more: false });
      mocks.rows.mockResolvedValue({ data: [], error: null });
      mocks.invoicesList.mockResolvedValue({
        data: [heldInvoice({ id: "in_page", status: "open", auto_advance: true })],
        has_more: true,
      });

      await expect(runBillingReconciliationJob()).resolves.toMatchObject({ truncated: true });
      expect(mocks.invoicesList).toHaveBeenCalledTimes(50);
      expect(mocks.invoicesList.mock.calls[1]![0]).toMatchObject({ starting_after: "in_page" });

      // Page vide annoncée incomplète : rien à demander après elle, la liste est lue.
      mocks.invoicesList.mockClear();
      mocks.invoicesList.mockResolvedValue({ data: [], has_more: true });
      await expect(runBillingReconciliationJob()).resolves.toMatchObject({ truncated: false });
      expect(mocks.invoicesList).toHaveBeenCalledTimes(1);
    });

    it("échoue sans écrire l'alerte quand la liste des factures ne peut pas être lue", async () => {
      mocks.subscriptionsList.mockResolvedValue({ data: [stripeSubscription()], has_more: false });
      mocks.rows.mockResolvedValue({ data: [row({ status: "paused" })], error: null });
      mocks.invoicesList.mockRejectedValue(new Error("Stripe indisponible"));

      await expect(runBillingReconciliationJob()).rejects.toThrow("Stripe indisponible");
      expect(mocks.rpc).not.toHaveBeenCalled();
    });
  });

  it("ouvre l'alerte après un remboursement plus récent que le dernier état d'abonnement", async () => {
    mocks.subscriptionsList.mockResolvedValue({ data: [stripeSubscription()], has_more: false });
    mocks.rows.mockResolvedValue({
      data: [row({ status: "cancelled", stripe_event_created: secondsAgo(3 * 86_400) })],
      error: null,
    });
    mocks.lifecycle.mockResolvedValue({
      data: [{ user_id: "user-1", state: "refunded", last_event_created: secondsAgo(86_400) }],
      error: null,
    });

    await expect(runBillingReconciliationJob()).resolves.toMatchObject({
      alert: "open",
      kinds: { stripe_active_after_payment_reversal: 1 },
    });
    expect(mocks.rpc.mock.calls[0]![1]).toMatchObject({
      p_active: true,
      p_details: { sample: [{ kind: "stripe_active_after_payment_reversal", user: "user-1" }] },
    });
  });

  const manualGrantRow = () =>
    row({
      synced_at: daysAgo(10),
      manual_grant: {
        source: "admin",
        granted_at: daysAgo(2),
        plan_code: "analyse",
        status: "active",
        current_period_end: FUTURE,
      },
    });
  // Résilié chez Stripe il y a 5 jours, avant l'attribution d'il y a 2 jours.
  const cancelledBeforeGrant = (id = "sub_1") =>
    stripeSubscription({
      id,
      status: "canceled",
      ended_at: secondsAgo(5 * 86_400),
    });

  // Deux comptes : user-1 attribué à la main (attendu), user-2 prélevé sans accès (non attendu).
  function mockGrantedAndChargedWithoutAccess() {
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        cancelledBeforeGrant(),
        stripeSubscription({ id: "sub_2", customer: "cus_2", metadata: { user_id: "user-2" } }),
      ],
      has_more: false,
    });
    mocks.rows.mockResolvedValue({
      data: [
        manualGrantRow(),
        row({
          user_id: "user-2",
          status: "paused",
          stripe_customer_id: "cus_2",
          stripe_subscription_id: "sub_2",
        }),
      ],
      error: null,
    });
  }

  it("compte une attribution manuelle attendue sans ouvrir l'alerte", async () => {
    mocks.subscriptionsList.mockResolvedValue({ data: [cancelledBeforeGrant()], has_more: false });
    mocks.rows.mockResolvedValue({ data: [manualGrantRow()], error: null });

    await expect(runBillingReconciliationJob()).resolves.toMatchObject({
      discrepancyCount: 0,
      expectedKinds: { manual_grant_override: 1 },
      alert: "clear",
    });
  });

  it("ne transmet à l'alerte que l'écart non attendu quand les deux sont présents", async () => {
    mockGrantedAndChargedWithoutAccess();

    const result = await runBillingReconciliationJob();

    expect(result).toMatchObject({
      discrepancyCount: 1,
      kinds: { stripe_access_database_closed: 1 },
      expectedKinds: { manual_grant_override: 1 },
      alert: "open",
    });
    expect(mocks.rpc.mock.calls[0]![1]).toMatchObject({
      p_details: {
        discrepancy_count: 1,
        sample: [{ kind: "stripe_access_database_closed", subscription: "sub_2", user: "user-2" }],
      },
    });
    expect(mocks.rpc.mock.calls[0]![1].p_details.sample).toHaveLength(1);
    // L'attribution manuelle (attendue) n'est pas un membre de l'alerte.
    expect(mocks.rpc.mock.calls[0]![1].p_members).toEqual([
      `stripe_access_database_closed:${fingerprint("sub_2")}`,
    ]);
  });

  it("marque chaque écart du rapport d'administration attendu ou non", async () => {
    mocks.assertAdminAuth.mockResolvedValue(undefined);
    mockGrantedAndChargedWithoutAccess();

    const report = await reconcileBillingReadOnly("token");

    expect(mocks.assertAdminAuth).toHaveBeenCalledWith("token");
    expect(report.discrepancies.map(({ kind, expected }) => [kind, expected])).toEqual([
      ["stripe_access_database_closed", false],
      ["manual_grant_override", true],
    ]);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("lit `synced_at` sous la clé que le webhook écrit, avec `manual_grant` seulement", async () => {
    const webhook = readFileSync(resolve("src/lib/billing.ts"), "utf8");
    expect(webhook).toMatch(
      /rpc\("apply_stripe_subscription_state"[\s\S]*?p_metadata: asJson\(\{[\s\S]*?\bsynced_at: new Date\(\)\.toISOString\(\)/,
    );
    mocks.subscriptionsList.mockResolvedValue({ data: [], has_more: false });
    mocks.rows.mockResolvedValue({ data: [], error: null });

    await runBillingReconciliationJob();

    const columns: string = mocks.rowsColumns.mock.calls[0]![0];
    expect(columns).toContain("synced_at:metadata->>synced_at");
    expect(columns).toContain("manual_grant:metadata->manual_grant");
    expect(columns).not.toMatch(/(^|,)metadata(,|$)/);
  });

  it("n'emporte pas `details` ni `hint` de PostgREST dans l'erreur d'une lecture", async () => {
    const postgrestError = {
      message: "permission denied for table user_subscriptions",
      details: "Failing row contains (user-secret, client@example.test)",
      hint: "indice",
      code: "42501",
    };
    mocks.subscriptionsList.mockResolvedValue({ data: [stripeSubscription()], has_more: false });
    mocks.rows.mockResolvedValue({ data: null, error: postgrestError });

    const error = await runBillingReconciliationJob().catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    expect(error).not.toHaveProperty("details");
    expect((error as Error).message).toBe("permission denied for table user_subscriptions");

    // Sans message : un libellé générique, jamais le détail.
    mocks.rows.mockResolvedValue({ data: null, error: { ...postgrestError, message: "" } });
    await expect(runBillingReconciliationJob()).rejects.toThrow(
      /^Billing subscriptions read failed\.$/,
    );

    // Lecture par paquets (cycle de vie des paiements).
    mocks.rows.mockResolvedValue({ data: [row({ status: "paused" })], error: null });
    mocks.lifecycle.mockResolvedValue({ data: null, error: postgrestError });
    const chunkError = await runBillingReconciliationJob().catch((caught: unknown) => caught);
    expect(chunkError).toBeInstanceOf(Error);
    expect((chunkError as Error).message).not.toContain("user-secret");
  });

  it("signale un Price inconnu (et non plus accepté faute de configuration)", async () => {
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        stripeSubscription({
          items: { data: [{ current_period_end: PERIOD_END, price: { id: "price_other" } }] },
        }),
      ],
      has_more: false,
    });
    mocks.rows.mockResolvedValue({ data: [row()], error: null });

    const result = await runBillingReconciliationJob();

    expect(result).toMatchObject({ alert: "open", kinds: { unknown_price: 1 } });
  });

  it("signale le Price courant à un autre montant que 18 €, comme l'ouverture des droits", async () => {
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        stripeSubscription({
          items: {
            data: [
              { current_period_end: PERIOD_END, price: { id: "price_a", unit_amount: 4_900 } },
            ],
          },
        }),
      ],
      has_more: false,
    });
    mocks.rows.mockResolvedValue({ data: [row()], error: null });

    const result = await runBillingReconciliationJob();

    expect(result).toMatchObject({ alert: "open", kinds: { unknown_price: 1 } });
  });

  it("échoue quand l'alerte ne peut pas être écrite, pour que l'écart ne reste pas silencieux", async () => {
    mocks.subscriptionsList.mockResolvedValue({ data: [stripeSubscription()], has_more: false });
    mocks.rows.mockResolvedValue({ data: [row({ status: "paused" })], error: null });
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "function does not exist" } });

    await expect(runBillingReconciliationJob()).rejects.toThrow("function does not exist");
  });

  it("abonnement impayé : signalé pour un compte supprimé, pas pour un compte dont la ligne n'a pas d'abonnement", async () => {
    mocks.rows.mockResolvedValue({ data: [], error: null });
    mocks.subscriptionsList.mockResolvedValue({
      data: [
        stripeSubscription({ id: "sub_deleted", status: "unpaid", metadata: { user_id: "gone" } }),
        stripeSubscription({ id: "sub_live", status: "unpaid", metadata: { user_id: "user-1" } }),
      ],
      has_more: false,
    });
    mocks.accountRows.mockResolvedValue({ data: [{ user_id: "user-1" }], error: null });

    await expect(runBillingReconciliationJob()).resolves.toMatchObject({
      discrepancyCount: 1,
      kinds: { stripe_access_without_row: 1 },
    });
    expect(mocks.accountRows).toHaveBeenCalledWith(["gone", "user-1"]);
  });

  describe("achats à l'unité", () => {
    beforeEach(() => {
      mocks.subscriptionsList.mockResolvedValue({ data: [], has_more: false });
      mocks.rows.mockResolvedValue({ data: [], error: null });
    });

    const reversed = (id: string, updatedDaysAgo: number) => ({
      id,
      user_id: "user-1",
      checkout_session_id: `cs_${id}`,
      state: "refunded",
      deducted_checkout_session_id: "cs_subscription",
      updated_at: daysAgo(updatedDaysAgo),
    });

    it("signale une session payée sans achat payé en base, même sans Price de l'achat à l'unité", async () => {
      vi.stubEnv("STRIPE_SALE_UNLOCK_PRICE_ID", "");
      mocks.sessionsList.mockResolvedValue({
        data: [
          {
            id: "cs_paid",
            payment_status: "paid",
            metadata: { purpose: "sale_unlock", user_id: "user-1" },
          },
          {
            id: "cs_recorded",
            payment_status: "paid",
            metadata: { purpose: "sale_unlock", user_id: "user-2" },
          },
          // Abonnement : hors de ce contrôle.
          { id: "cs_subscription", payment_status: "paid", metadata: { plan_code: "analyse" } },
        ],
        has_more: false,
      });
      mocks.purchasesBySession.mockResolvedValue({
        data: [
          {
            id: "p2",
            user_id: "user-2",
            checkout_session_id: "cs_recorded",
            state: "paid",
            deducted_checkout_session_id: null,
            updated_at: daysAgo(1),
          },
        ],
        error: null,
      });

      const result = await runBillingReconciliationJob();

      expect(result).toMatchObject({
        alert: "open",
        kinds: { sale_unlock_paid_without_purchase: 1 },
      });
      expect(mocks.sessionsList.mock.calls[0]![0]).toMatchObject({
        status: "complete",
        created: { gte: expect.any(Number), lte: expect.any(Number) },
      });
      expect(mocks.rpc.mock.calls[0]![1]).toMatchObject({
        p_details: {
          sample: [
            { kind: "sale_unlock_paid_without_purchase", session: "cs_paid", user: "user-1" },
          ],
        },
      });
      expect(mocks.rpc).toHaveBeenCalledTimes(1);
    });

    it("signale un achat payé après la suppression du compte, même hors des sessions lues, jusqu'à son remboursement", async () => {
      const late = (id: string, state: string) => ({
        ...reversed(id, 90),
        user_id: null,
        state,
        deducted_checkout_session_id: null,
        paid_after_detachment: true,
      });
      mocks.paidAfterDeletion.mockResolvedValue({
        data: [late("due", "paid"), late("done", "refunded")],
        error: null,
      });

      await expect(runBillingReconciliationJob()).resolves.toMatchObject({
        alert: "open",
        discrepancyCount: 1,
        kinds: { sale_unlock_paid_after_account_deletion: 1 },
      });
      expect(mocks.rpc.mock.calls[0]![1]).toMatchObject({
        p_details: {
          sample: [
            { kind: "sale_unlock_paid_after_account_deletion", session: "cs_due", user: null },
          ],
        },
      });
    });

    it("signale un achat déduit puis remboursé pendant 8 jours, puis plus", async () => {
      mocks.deductedRefunded.mockResolvedValue({
        data: [reversed("recent", 2), reversed("old", 9)],
        error: null,
      });

      await expect(runBillingReconciliationJob()).resolves.toMatchObject({
        discrepancyCount: 1,
        kinds: { sale_unlock_deducted_then_refunded: 1 },
      });
    });

    it("ne signale pas un achat inversé il y a 9 jours qui remonte par sa session récente", async () => {
      mocks.sessionsList.mockResolvedValue({
        data: [
          {
            id: "cs_old",
            payment_status: "paid",
            metadata: { purpose: "sale_unlock", user_id: "user-1" },
          },
        ],
        has_more: false,
      });
      mocks.purchasesBySession.mockResolvedValue({ data: [reversed("old", 9)], error: null });

      await expect(runBillingReconciliationJob()).resolves.toMatchObject({
        discrepancyCount: 0,
        alert: "clear",
      });
    });

    it("compte une fois un achat rendu par les deux lectures", async () => {
      mocks.sessionsList.mockResolvedValue({
        data: [
          {
            id: "cs_recent",
            payment_status: "paid",
            metadata: { purpose: "sale_unlock", user_id: "user-1" },
          },
        ],
        has_more: false,
      });
      mocks.purchasesBySession.mockResolvedValue({ data: [reversed("recent", 2)], error: null });
      mocks.deductedRefunded.mockResolvedValue({ data: [reversed("recent", 2)], error: null });

      await expect(runBillingReconciliationJob()).resolves.toMatchObject({
        discrepancyCount: 1,
        kinds: { sale_unlock_deducted_then_refunded: 1 },
      });
    });
  });
});

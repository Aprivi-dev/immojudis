import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  rows: vi.fn(),
  subscriptionsList: vi.fn(),
  sessionsList: vi.fn(),
  purchasesBySession: vi.fn(),
  deductedRefunded: vi.fn(),
  lifecycle: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: mocks.rpc,
    from: (table: string) => {
      if (table === "sale_unlock_purchases") {
        return {
          select: () => ({
            in: async () => mocks.purchasesBySession(),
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
      if (table === "stripe_payment_lifecycle") {
        return {
          select: () => ({ in: async (_column: string, ids: string[]) => mocks.lifecycle(ids) }),
        };
      }
      return { select: () => ({ not: async () => mocks.rows() }) };
    },
  },
}));
vi.mock("stripe", () => ({
  default: class FakeStripe {
    subscriptions = { list: mocks.subscriptionsList };
    checkout = { sessions: { list: mocks.sessionsList } };
  },
}));

import {
  billingReconciliationConfigured,
  runBillingReconciliationJob,
} from "@/lib/billing-reconciliation";

const DAY_MS = 86_400_000;
const FUTURE = new Date(Date.now() + 20 * DAY_MS).toISOString();
const PERIOD_END = Math.floor(Date.now() / 1000) + 20 * 86_400;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY_MS).toISOString();

function stripeSubscription(overrides: Record<string, unknown> = {}) {
  return {
    id: "sub_1",
    status: "active",
    customer: "cus_1",
    metadata: { user_id: "user-1" },
    items: {
      data: [{ current_period_end: PERIOD_END, price: { id: "price_a", unit_amount: 5_900 } }],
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
    mocks.rpc.mockResolvedValue({ data: null, error: null });
    mocks.sessionsList.mockResolvedValue({ data: [], has_more: false });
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
    expect(mocks.rpc).toHaveBeenCalledWith(
      "sync_billing_reconciliation_alert",
      expect.objectContaining({ p_active: false }),
    );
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
                price: { id: "price_a", unit_amount: 5_900 },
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

  it("lit le cycle de vie des paiements des seuls comptes prélevés sans accès", async () => {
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

    mocks.lifecycle.mockClear();
    mocks.rows.mockResolvedValue({
      data: [row(), row({ user_id: "user-2", stripe_subscription_id: "sub_2" })],
      error: null,
    });
    await runBillingReconciliationJob();
    expect(mocks.lifecycle).not.toHaveBeenCalled();
  });

  it("compte un écart attendu sans ouvrir l'alerte ni le transmettre", async () => {
    // Litige ouvert : la base suspend l'accès, Stripe facture encore.
    mocks.subscriptionsList.mockResolvedValue({ data: [stripeSubscription()], has_more: false });
    mocks.rows.mockResolvedValue({ data: [row({ status: "paused" })], error: null });
    mocks.lifecycle.mockResolvedValue({
      data: [{ user_id: "user-1", state: "disputed", last_event_created: 1 }],
      error: null,
    });

    const result = await runBillingReconciliationJob();

    expect(result).toMatchObject({
      discrepancyCount: 0,
      kinds: {},
      expectedKinds: { stripe_active_payment_disputed: 1 },
      alert: "clear",
    });
    expect(mocks.rpc.mock.calls[0]![1]).toMatchObject({
      p_active: false,
      p_details: { discrepancy_count: 0, kinds: {}, sample: [] },
    });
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

  it("signale le Price courant à un autre montant que 59 €, comme l'ouverture des droits", async () => {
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

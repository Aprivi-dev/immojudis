import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  constructEvent: vi.fn(),
  paymentIntentsRetrieve: vi.fn(),
  subscriptionsRetrieve: vi.fn(),
  subscriptionsCancel: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: mocks.rpc, from: mocks.from },
}));
vi.mock("stripe", () => ({
  default: class FakeStripe {
    webhooks = { constructEvent: mocks.constructEvent };
    paymentIntents = { retrieve: mocks.paymentIntentsRetrieve };
    subscriptions = { retrieve: mocks.subscriptionsRetrieve, cancel: mocks.subscriptionsCancel };
  },
}));

import type Stripe from "stripe";
import { handleStripeWebhook } from "@/lib/billing";
import { REVOCATION_CANCELLATION_COMMENTS } from "@/lib/billing-refund-scope";
import {
  expandedInvoice,
  invoicePayment,
  subscriptionWithLatestInvoice,
} from "@/test/stripe-subscription-fixtures";

const USER_ID = "11111111-1111-4111-8111-111111111111";

/** `from()` chaînable et attendable (journal des événements, ligne d'abonnement du compte). */
function tableAnswer(result: { data: unknown; error: unknown }) {
  const query: Record<string, unknown> = {};
  for (const method of ["select", "eq", "limit"]) query[method] = () => query;
  query.maybeSingle = () => Promise.resolve(result);
  query.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return query;
}

/** Ligne du compte, retrouvée par le client Stripe de la charge puis relue pour son abonnement. */
function stubAccountRow(row: Record<string, unknown> | null) {
  mocks.from.mockImplementation((table: string) =>
    tableAnswer({
      data:
        table === "stripe_webhook_events"
          ? { processing_status: "processed" }
          : table === "user_subscriptions"
            ? row
            : null,
      error: null,
    }),
  );
}

function stubRpc({ newEvent = true } = {}) {
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name === "begin_stripe_webhook_event") return { data: newEvent, error: null };
    if (name === "record_stripe_payment_state") {
      return { data: [{ recorded: true, entitlement_updated: true }], error: null };
    }
    return { data: null, error: null };
  });
}

const rpcCalls = (name: string) => mocks.rpc.mock.calls.filter(([called]) => called === name);
const completionStatus = () =>
  rpcCalls("complete_stripe_webhook_event").at(-1)?.[1].p_processing_status;

/** Paiement d'abonnement du mois 2 : sans métadonnée ImmoJudis, comme Stripe l'émet. */
function charge(overrides: Partial<Stripe.Charge> = {}): Stripe.Charge {
  return {
    id: "ch_month2",
    object: "charge",
    amount: 5_900,
    amount_refunded: 5_900,
    refunded: true,
    payment_intent: "pi_month2",
    customer: "cus_1",
    metadata: {},
    ...overrides,
  } as Stripe.Charge;
}

function deliverRefund(refunded: Stripe.Charge, id = "evt_refund") {
  mocks.constructEvent.mockReturnValue({
    id,
    type: "charge.refunded",
    created: 1_800_000_500,
    livemode: false,
    data: { object: refunded },
  });
  return handleStripeWebhook({ payload: "{}", signature: "sig" });
}

/** L'abonnement relu chez Stripe, dont la dernière facture a été réglée par `paymentIntent`. */
function latestInvoicePaidBy(paymentIntent: string, overrides: Partial<Stripe.Subscription> = {}) {
  return subscriptionWithLatestInvoice(
    expandedInvoice([invoicePayment({ payment_intent: paymentIntent })]),
    overrides,
  );
}

function expectNothingWritten() {
  expect(rpcCalls("record_stripe_payment_state")).toHaveLength(0);
  expect(rpcCalls("apply_stripe_subscription_state")).toHaveLength(0);
  expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
}

describe("charge.refunded d'un paiement d'abonnement : seule la dernière facture coupe l'accès", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.unstubAllEnvs();
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_refund");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_refund");
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    stubRpc();
    stubAccountRow({ user_id: USER_ID, stripe_subscription_id: "sub_1" });
    mocks.paymentIntentsRetrieve.mockResolvedValue({ id: "pi_month2", metadata: {} });
    mocks.subscriptionsCancel.mockResolvedValue({ id: "sub_1", status: "canceled" });
  });

  it("remboursement intégral de la dernière facture : accès coupé, puis résiliation marquée", async () => {
    mocks.subscriptionsRetrieve.mockResolvedValue(latestInvoicePaidBy("pi_month2"));

    const result = await deliverRefund(charge());

    expect(result.handled).toBe(true);
    expect(completionStatus()).toBe("processed");
    expect(mocks.subscriptionsRetrieve).toHaveBeenCalledWith("sub_1", {
      expand: ["latest_invoice.payments"],
    });
    expect(rpcCalls("record_stripe_payment_state")).toHaveLength(1);
    expect(rpcCalls("record_stripe_payment_state")[0]![1]).toMatchObject({
      p_user_id: USER_ID,
      p_payment_intent_id: "pi_month2",
      p_state: "refunded",
      p_entitlement_status: "cancelled",
      p_revoke_immediately: true,
    });
    expect(mocks.subscriptionsCancel).toHaveBeenCalledWith("sub_1", {
      cancellation_details: { comment: REVOCATION_CANCELLATION_COMMENTS.refund },
    });
    const recordOrder =
      mocks.rpc.mock.invocationCallOrder[
        mocks.rpc.mock.calls.findIndex(([name]) => name === "record_stripe_payment_state")
      ]!;
    expect(recordOrder).toBeLessThan(mocks.subscriptionsCancel.mock.invocationCallOrder[0]!);
  });

  it("abonnement déjà résilié chez Stripe : l'accès est coupé, la résiliation n'a plus rien à faire", async () => {
    mocks.subscriptionsRetrieve.mockResolvedValue(
      latestInvoicePaidBy("pi_month2", { status: "canceled" }),
    );
    mocks.subscriptionsCancel.mockRejectedValue(
      Object.assign(new Error("This subscription is already canceled."), {
        code: "resource_missing",
      }),
    );

    const result = await deliverRefund(charge());

    expect(result.handled).toBe(true);
    expect(rpcCalls("record_stripe_payment_state")).toHaveLength(1);
  });

  it("remboursement intégral d'un mois antérieur (geste commercial) : rien n'est écrit, événement ignoré", async () => {
    mocks.subscriptionsRetrieve.mockResolvedValue(latestInvoicePaidBy("pi_month3"));

    const result = await deliverRefund(charge());

    expect(result.handled).toBe(false);
    expect(completionStatus()).toBe("ignored");
    expectNothingWritten();
    expect(console.info).toHaveBeenCalledWith(expect.stringContaining("access kept"), {
      charge: "ch_month2",
      subscription: "sub_1",
      reason: "not_latest_invoice_payment",
    });
  });

  it("charge d'un ancien abonnement : la ligne porte le nouveau, qui n'est pas touché", async () => {
    stubAccountRow({ user_id: USER_ID, stripe_subscription_id: "sub_new" });
    mocks.subscriptionsRetrieve.mockResolvedValue(latestInvoicePaidBy("pi_new", { id: "sub_new" }));

    const result = await deliverRefund(charge());

    expect(mocks.subscriptionsRetrieve).toHaveBeenCalledWith("sub_new", {
      expand: ["latest_invoice.payments"],
    });
    expect(result.handled).toBe(false);
    expect(completionStatus()).toBe("ignored");
    expectNothingWritten();
  });

  it("ligne sans abonnement Stripe : aucune lecture chez Stripe, rien n'est écrit", async () => {
    stubAccountRow({ user_id: USER_ID, stripe_subscription_id: null });

    const result = await deliverRefund(charge());

    expect(result.handled).toBe(false);
    expect(completionStatus()).toBe("ignored");
    expect(mocks.subscriptionsRetrieve).not.toHaveBeenCalled();
    expectNothingWritten();
    expect(console.info).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ subscription: null, reason: "no_stripe_subscription" }),
    );
  });

  it("abonnement introuvable chez Stripe : avertissement, rien n'est écrit, événement ignoré", async () => {
    mocks.subscriptionsRetrieve.mockRejectedValue(
      Object.assign(new Error("No such subscription: 'sub_1'"), { code: "resource_missing" }),
    );

    const result = await deliverRefund(charge());

    expect(result.handled).toBe(false);
    expect(completionStatus()).toBe("ignored");
    expectNothingWritten();
    expect(console.warn).toHaveBeenCalledWith(expect.any(String), {
      charge: "ch_month2",
      subscription: "sub_1",
      reason: "stripe_subscription_missing",
    });
  });

  it("Stripe indisponible à la relecture : échec rejoué, rien n'est écrit", async () => {
    mocks.subscriptionsRetrieve.mockRejectedValue(new Error("stripe down"));

    await expect(deliverRefund(charge())).rejects.toThrow("stripe down");

    expect(completionStatus()).toBe("failed");
    expectNothingWritten();
  });

  it("dernière facture reçue sans ses paiements malgré l'expansion : échec rejoué, rien n'est écrit", async () => {
    mocks.subscriptionsRetrieve.mockResolvedValue(subscriptionWithLatestInvoice("in_latest"));

    await expect(deliverRefund(charge())).rejects.toThrow(/sub_1/);

    expect(completionStatus()).toBe("failed");
    expectNothingWritten();
  });

  it("remboursements partiels : rien tant que le cumul est sous le montant, coupure quand il l'atteint", async () => {
    mocks.subscriptionsRetrieve.mockResolvedValue(latestInvoicePaidBy("pi_month2"));

    const partial = await deliverRefund(charge({ amount_refunded: 3_000 }), "evt_partial");

    expect(partial.handled).toBe(false);
    expect(completionStatus()).toBe("ignored");
    expect(mocks.subscriptionsRetrieve).not.toHaveBeenCalled();
    expectNothingWritten();

    const full = await deliverRefund(charge({ amount_refunded: 5_900 }), "evt_full");

    expect(full.handled).toBe(true);
    expect(rpcCalls("record_stripe_payment_state")).toHaveLength(1);
    expect(mocks.subscriptionsCancel).toHaveBeenCalledTimes(1);
  });

  it("événement relivré déjà traité : aucune relecture ni résiliation", async () => {
    stubRpc({ newEvent: false });

    const result = await deliverRefund(charge());

    expect(result).toMatchObject({ handled: true, duplicate: true });
    expect(mocks.subscriptionsRetrieve).not.toHaveBeenCalled();
    expectNothingWritten();
  });
});

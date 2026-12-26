import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  getUserById: vi.fn(),
  constructEvent: vi.fn(),
  subscriptionsRetrieve: vi.fn(),
  subscriptionsCancel: vi.fn(),
  sendCancellationNotice: vi.fn(),
  sendTrackedEmail: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: mocks.rpc,
    from: mocks.from,
    auth: { admin: { getUserById: mocks.getUserById } },
  },
}));
vi.mock("@/lib/billing-notices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/billing-notices")>()),
  sendCancellationConfirmationNotice: mocks.sendCancellationNotice,
}));
vi.mock("@/lib/send-tracked-email", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/send-tracked-email")>()),
  sendTrackedEmail: mocks.sendTrackedEmail,
}));
vi.mock("stripe", () => ({
  default: class FakeStripe {
    webhooks = { constructEvent: mocks.constructEvent };
    subscriptions = {
      retrieve: mocks.subscriptionsRetrieve,
      cancel: mocks.subscriptionsCancel,
      update: vi.fn(),
    };
    paymentIntents = { retrieve: vi.fn(async () => ({ metadata: {} })) };
  },
}));

import type Stripe from "stripe";
import { handleStripeWebhook } from "@/lib/billing";

/** Événements Stripe reçus après la suppression du compte : plus de ligne d'abonnement, preuves détachées. */

type Row = Record<string, unknown>;
const USER_ID = "11111111-1111-4111-8111-111111111111";
const NOW = 1_800_000_500;

let payments: Row[] = [];

/** `update` de `stripe_payment_lifecycle` en mémoire : n'écrit que les lignes que chaque filtre retient. */
function paymentsUpdate(changes: Row) {
  const filters: Array<(row: Row) => boolean> = [];
  const query = {
    eq: (column: string, value: unknown) => add((row) => row[column] === value),
    is: (column: string, value: unknown) => add((row) => row[column] === value),
    neq: (column: string, value: unknown) => add((row) => row[column] !== value),
    lt: (column: string, value: number) => add((row) => (row[column] as number) < value),
    select: async () => {
      const kept = payments.filter((row) => filters.every((filter) => filter(row)));
      for (const row of kept) Object.assign(row, changes);
      return { data: kept, error: null };
    },
  };
  function add(filter: (row: Row) => boolean) {
    filters.push(filter);
    return query;
  }
  return query;
}

function emptyTable() {
  const query: Row = {};
  for (const method of ["select", "eq", "limit"]) query[method] = () => query;
  query.maybeSingle = async () => ({ data: null, error: null });
  query.then = (resolve: (value: unknown) => unknown) =>
    Promise.resolve({ data: [], error: null }).then(resolve);
  return query;
}

/** Suivi de confirmation qui vient d'être ouvert : rien n'est encore parti. */
function openedDelivery() {
  const row = { status: "failed", attempt_count: 0, created_at: new Date().toISOString() };
  return Object.assign(emptyTable(), {
    maybeSingle: async () => ({ data: row, error: null }),
    upsert: async () => ({ error: null }),
    update: emptyTable,
  });
}

const rpcCalls = (name: string) => mocks.rpc.mock.calls.filter(([called]) => called === name);
const completionStatus = () =>
  rpcCalls("complete_stripe_webhook_event").at(-1)?.[1].p_processing_status;

function deliver(type: string, object: unknown, created = NOW) {
  mocks.constructEvent.mockReturnValue({
    id: `evt_${type}_${created}`,
    type,
    created,
    livemode: false,
    data: { object },
  });
  return handleStripeWebhook({ payload: "{}", signature: "sig", reportFailedRefund: vi.fn() });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_deleted");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_deleted");
  vi.stubEnv("STRIPE_ANALYSIS_PRICE_ID", "price_a");
  for (const level of ["info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation(() => undefined);
  }
  payments = [];
  mocks.from.mockImplementation((table: string) => {
    if (table === "stripe_payment_lifecycle") return { ...emptyTable(), update: paymentsUpdate };
    if (table === "commercial_confirmation_deliveries") return openedDelivery();
    return emptyTable();
  });
  mocks.getUserById.mockResolvedValue({ data: { user: null }, error: new Error("not found") });
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name === "begin_stripe_webhook_event") return { data: true, error: null };
    if (name === "apply_stripe_subscription_state") {
      return { data: [{ applied: false, reason: "account_deleted" }], error: null };
    }
    if (name === "grant_purchased_sale_unlock") {
      return { data: [{ granted: true, outcome: "credit" }], error: null };
    }
    return { data: null, error: null };
  });
});

describe("abonnement d'un compte supprimé", () => {
  const subscription = (status: string) =>
    ({
      id: "sub_1",
      object: "subscription",
      status,
      customer: "cus_1",
      metadata: { user_id: USER_ID },
      created: 1_790_000_000,
      trial_end: 1_900_000_000,
      items: {
        data: [{ current_period_end: 1_900_000_000, price: { id: "price_a", unit_amount: 5_900 } }],
      },
    }) as unknown as Stripe.Subscription;

  it("abonnement terminé : événement traité, sans confirmation de résiliation", async () => {
    mocks.subscriptionsRetrieve.mockResolvedValue(subscription("canceled"));

    const result = await deliver("customer.subscription.deleted", subscription("canceled"));

    expect(result.handled).toBe(true);
    expect(completionStatus()).toBe("processed");
    expect(mocks.sendCancellationNotice).not.toHaveBeenCalled();
  });

  it.each(["active", "trialing", "past_due", "unpaid"])(
    "abonnement encore vivant (%s) : jamais dit traité, sans email",
    async (status) => {
      mocks.subscriptionsRetrieve.mockResolvedValue(subscription(status));

      const result = await deliver("customer.subscription.updated", {
        ...subscription(status),
        cancel_at_period_end: true,
      });

      expect(result.handled).toBe(false);
      expect(completionStatus()).toBe("ignored");
      expect(mocks.sendCancellationNotice).not.toHaveBeenCalled();
    },
  );

  it.each([
    ["customer.subscription.trial_will_end", subscription("trialing")],
    ["invoice.payment_failed", { id: "in_1", customer: "cus_1" }],
    ["invoice.payment_action_required", { id: "in_1", customer: "cus_1" }],
    [
      "checkout.session.expired",
      { id: "cs_1", metadata: { user_id: USER_ID, checkout_reservation_token: "tok_1" } },
    ],
  ])("%s : aucun échec, aucun email", async (type, object) => {
    await deliver(type, object);

    expect(completionStatus()).not.toBe("failed");
    expect(mocks.sendTrackedEmail).not.toHaveBeenCalled();
  });
});

describe("achat à l'unité payé après la suppression du compte", () => {
  it("événement traité, aucun email", async () => {
    const result = await deliver("checkout.session.completed", {
      id: "cs_unit",
      mode: "payment",
      payment_status: "paid",
      amount_total: 1_900,
      currency: "eur",
      payment_intent: "pi_unit",
      metadata: {
        purpose: "sale_unlock",
        user_id: USER_ID,
        sale_id: "22222222-2222-4222-8222-222222222222",
        purchase_id: "33333333-3333-4333-8333-333333333333",
        commercial_acceptance_id: "44444444-4444-4444-8444-444444444444",
      },
    });

    expect(rpcCalls("grant_purchased_sale_unlock")).toHaveLength(1);
    expect(result.handled).toBe(true);
    expect(completionStatus()).toBe("processed");
    expect(mocks.sendTrackedEmail).not.toHaveBeenCalled();
  });
});

describe("remboursement ou litige d'un paiement détaché", () => {
  const charge = {
    id: "ch_1",
    amount: 5_900,
    amount_refunded: 5_900,
    payment_intent: "pi_1",
    customer: "cus_1",
    metadata: {},
  };
  const dispute = (status: string) => ({ id: "dp_1", status, charge });
  const payment = (overrides: Row = {}) => ({
    payment_intent_id: "pi_1",
    user_id: null,
    state: "disputed",
    last_event_id: "evt_before",
    last_event_type: "charge.dispute.created",
    last_event_created: NOW - 100,
    ...overrides,
  });

  it.each([
    ["charge.refunded", charge, "refunded"],
    ["charge.dispute.closed", dispute("lost"), "dispute_lost"],
    ["charge.dispute.closed", dispute("won"), "cleared"],
  ])("%s : seul l'état du paiement change", async (type, object, state) => {
    payments = [payment(), payment({ payment_intent_id: "pi_other" })];

    const result = await deliver(type, object);

    expect(result.handled).toBe(true);
    expect(payments).toEqual([
      payment({
        state,
        last_event_id: `evt_${type}_${NOW}`,
        last_event_type: type,
        last_event_created: NOW,
      }),
      payment({ payment_intent_id: "pi_other" }),
    ]);
    expect(rpcCalls("record_stripe_payment_state")).toHaveLength(0);
    expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
  });

  it.each([
    ["paiement déjà remboursé", dispute("lost"), payment({ state: "refunded" })],
    ["événement plus ancien", dispute("won"), payment({ last_event_created: NOW + 1 })],
    ["paiement d'un compte existant", dispute("lost"), payment({ user_id: USER_ID })],
  ])("%s : rien ne change", async (_label, object, before) => {
    payments = [{ ...before }];

    const result = await deliver("charge.dispute.closed", object);

    expect(result.handled).toBe(false);
    expect(completionStatus()).toBe("ignored");
    expect(payments).toEqual([before]);
  });

  it("un remboursement livré après un événement plus récent s'applique quand même", async () => {
    payments = [payment({ last_event_created: NOW + 1 })];

    await deliver("charge.refunded", charge);

    expect(payments[0]).toMatchObject({ state: "refunded" });
  });
});

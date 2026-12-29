import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  constructEvent: vi.fn(),
  paymentIntentsRetrieve: vi.fn(),
  subscriptionsRetrieve: vi.fn(),
  subscriptionsCancel: vi.fn(),
  subscriptionsList: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: mocks.rpc, from: mocks.from },
}));
vi.mock("stripe", () => ({
  default: class FakeStripe {
    webhooks = { constructEvent: mocks.constructEvent };
    paymentIntents = { retrieve: mocks.paymentIntentsRetrieve };
    subscriptions = {
      retrieve: mocks.subscriptionsRetrieve,
      cancel: mocks.subscriptionsCancel,
      list: mocks.subscriptionsList,
    };
  },
}));

import type Stripe from "stripe";
import { handleStripeWebhook } from "@/lib/billing";
import { REVOCATION_CANCELLATION_COMMENTS } from "@/lib/billing-revocation";
import {
  expandedInvoice,
  invoicePayment,
  subscriptionWithLatestInvoice,
} from "@/test/stripe-subscription-fixtures";

const USER_ID = "11111111-1111-4111-8111-111111111111";

type Row = Record<string, unknown>;

/** Ligne du compte : retrouvée par le client Stripe de la charge, puis relue par compte. */
const ACCOUNT_ROW: Row = {
  user_id: USER_ID,
  stripe_customer_id: "cus_1",
  stripe_subscription_id: "sub_1",
};

/**
 * `from()` chaînable et attendable qui applique les `eq` : seule la ligne qui vérifie chaque filtre
 * est rendue, pour qu'une lecture filtrée sur la mauvaise colonne ne retrouve rien. Une lecture
 * filtrée sur `failingColumn` répond `failure`.
 */
function stubTables(
  accountRows: Row[],
  { failingColumn, failure }: { failingColumn?: string; failure?: unknown } = {},
) {
  const tables: Record<string, Row[]> = {
    user_subscriptions: accountRows,
    stripe_webhook_events: [{ event_id: "evt_refund", processing_status: "processed" }],
  };
  mocks.from.mockImplementation((table: string) => {
    const filters: Array<[string, unknown]> = [];
    const answer = () =>
      Promise.resolve(
        filters.some(([column]) => column === failingColumn)
          ? { data: null, error: failure }
          : {
              data:
                (tables[table] ?? []).find((row) =>
                  filters.every(([column, value]) => row[column] === value),
                ) ?? null,
              error: null,
            },
      );
    // Paiement détaché d'un compte supprimé : aucun ici (voir `billing.deleted-account.test.ts`).
    const noDetachedPayment: Record<string, unknown> = {
      select: async () => ({ data: [], error: null }),
    };
    for (const method of ["eq", "is", "neq"]) noDetachedPayment[method] = () => noDetachedPayment;
    const query: Record<string, unknown> = {
      update: () => noDetachedPayment,
      select: () => query,
      limit: () => query,
      eq: (column: string, value: unknown) => {
        filters.push([column, value]);
        return query;
      },
      maybeSingle: answer,
      then: (resolve: (value: unknown) => unknown) => answer().then(resolve),
    };
    return query;
  });
}

const stubAccountRow = (overrides: Row = {}) => stubTables([{ ...ACCOUNT_ROW, ...overrides }]);

function stubRpc({ newEvent = true, recordFails = false, applyFails = false } = {}) {
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name === "begin_stripe_webhook_event") return { data: newEvent, error: null };
    if (name === "record_stripe_payment_state") {
      return recordFails
        ? { data: null, error: { message: "db down" } }
        : { data: [{ recorded: true, entitlement_updated: true }], error: null };
    }
    if (name === "apply_stripe_subscription_state") {
      return applyFails
        ? { data: null, error: { message: "sync down" } }
        : { data: [{ applied: true, reason: "applied" }], error: null };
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
  return handleStripeWebhook({ payload: "{}", signature: "sig", reportFailedRefund: vi.fn() });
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

/** Rang d'appel de la première écriture en base de l'état du paiement. */
const recordCallOrder = () =>
  mocks.rpc.mock.invocationCallOrder[
    mocks.rpc.mock.calls.findIndex(([name]) => name === "record_stripe_payment_state")
  ]!;

const REFUND_CANCELLATION = {
  cancellation_details: { comment: REVOCATION_CANCELLATION_COMMENTS.refund },
};

describe("charge.refunded d'un paiement d'abonnement : seule la dernière facture coupe l'accès", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.unstubAllEnvs();
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_refund");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_refund");
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    stubRpc();
    stubAccountRow();
    mocks.paymentIntentsRetrieve.mockResolvedValue({ id: "pi_month2", metadata: {} });
    mocks.subscriptionsCancel.mockResolvedValue({ id: "sub_1", status: "canceled" });
    mocks.subscriptionsList.mockResolvedValue({ data: [], has_more: false });
  });

  it("remboursement intégral de la dernière facture : résiliation marquée, puis accès coupé", async () => {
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
    expect(mocks.subscriptionsCancel).toHaveBeenCalledWith("sub_1", REFUND_CANCELLATION);
    expect(mocks.subscriptionsCancel.mock.invocationCallOrder[0]!).toBeLessThan(recordCallOrder());
  });

  it("résiliation en échec chez Stripe : rien n'est écrit, puis la relivraison résilie et coupe", async () => {
    mocks.subscriptionsRetrieve.mockResolvedValue(latestInvoicePaidBy("pi_month2"));
    mocks.subscriptionsCancel.mockRejectedValueOnce(
      Object.assign(new Error("Internal server error"), { statusCode: 500 }),
    );

    await expect(deliverRefund(charge())).rejects.toThrow("Internal server error");

    expect(completionStatus()).toBe("failed");
    expect(rpcCalls("record_stripe_payment_state")).toHaveLength(0);

    const replay = await deliverRefund(charge());

    expect(replay.handled).toBe(true);
    expect(completionStatus()).toBe("processed");
    expect(mocks.subscriptionsCancel).toHaveBeenCalledTimes(2);
    expect(mocks.subscriptionsCancel).toHaveBeenLastCalledWith("sub_1", REFUND_CANCELLATION);
    expect(rpcCalls("record_stripe_payment_state")).toHaveLength(1);
    expect(mocks.subscriptionsCancel.mock.invocationCallOrder[1]!).toBeLessThan(recordCallOrder());
  });

  it("écriture en base en échec après la résiliation : la relivraison sur l'abonnement résilié coupe l'accès", async () => {
    mocks.subscriptionsRetrieve.mockResolvedValue(latestInvoicePaidBy("pi_month2"));
    stubRpc({ recordFails: true });

    await expect(deliverRefund(charge())).rejects.toThrow("db down");

    expect(completionStatus()).toBe("failed");
    expect(mocks.subscriptionsCancel).toHaveBeenCalledTimes(1);

    // Relu après la résiliation : même dernière facture, abonnement résilié.
    mocks.subscriptionsRetrieve.mockResolvedValue(
      latestInvoicePaidBy("pi_month2", { status: "canceled" }),
    );
    stubRpc();

    const replay = await deliverRefund(charge());

    expect(replay.handled).toBe(true);
    expect(completionStatus()).toBe("processed");
    // L'écriture en échec, puis celle de la relivraison ; la résiliation n'est pas refaite.
    expect(rpcCalls("record_stripe_payment_state")).toHaveLength(2);
    expect(mocks.subscriptionsCancel).toHaveBeenCalledTimes(1);
  });

  it.each(["canceled", "incomplete_expired"] as const)(
    "abonnement déjà terminé chez Stripe (%s) : l'accès est coupé, sans nouvelle résiliation",
    async (status) => {
      mocks.subscriptionsRetrieve.mockResolvedValue(latestInvoicePaidBy("pi_month2", { status }));

      const result = await deliverRefund(charge());

      expect(result.handled).toBe(true);
      expect(completionStatus()).toBe("processed");
      expect(rpcCalls("record_stripe_payment_state")).toHaveLength(1);
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
    },
  );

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

  it("abonnement en retard de paiement : la dernière facture n'a qu'un paiement ouvert, rien n'est écrit", async () => {
    // Le paiement ouvert désigne le PaymentIntent de la charge : seul son statut le fait écarter.
    mocks.subscriptionsRetrieve.mockResolvedValue(
      subscriptionWithLatestInvoice(
        expandedInvoice([invoicePayment({ payment_intent: "pi_month2" }, "open")]),
        { status: "past_due" },
      ),
    );

    const result = await deliverRefund(charge());

    expect(result.handled).toBe(false);
    expect(completionStatus()).toBe("ignored");
    expectNothingWritten();
  });

  describe("ligne du compte sans abonnement Stripe", () => {
    const listed = (...data: Stripe.Subscription[]) =>
      mocks.subscriptionsList.mockResolvedValue({ data, has_more: false });

    beforeEach(() => stubAccountRow({ stripe_subscription_id: null }));

    it("remboursement intégral : l'abonnement du client réglé par la charge est résilié, puis enregistré", async () => {
      listed(
        latestInvoicePaidBy("pi_other", { id: "sub_other" }),
        latestInvoicePaidBy("pi_month2", { id: "sub_first" }),
      );

      const result = await deliverRefund(charge());

      expect(result.handled).toBe(true);
      expect(completionStatus()).toBe("processed");
      expect(mocks.subscriptionsList.mock.calls).toEqual([
        [
          {
            customer: "cus_1",
            status: "all",
            limit: 100,
            expand: ["data.latest_invoice.payments"],
          },
        ],
      ]);
      expect(mocks.subscriptionsCancel.mock.calls).toEqual([["sub_first", REFUND_CANCELLATION]]);
      expect(rpcCalls("record_stripe_payment_state")).toHaveLength(1);
      expect(rpcCalls("record_stripe_payment_state")[0]![1]).toMatchObject({
        p_user_id: USER_ID,
        p_payment_intent_id: "pi_month2",
        p_state: "refunded",
        p_entitlement_status: "cancelled",
        p_revoke_immediately: true,
      });
      expect(mocks.subscriptionsCancel.mock.invocationCallOrder[0]!).toBeLessThan(
        recordCallOrder(),
      );
    });

    it("écriture en base en échec : la relivraison retrouve l'abonnement résilié, sans le résilier encore", async () => {
      listed(latestInvoicePaidBy("pi_month2", { id: "sub_first" }));
      stubRpc({ recordFails: true });
      await expect(deliverRefund(charge())).rejects.toThrow("db down");
      expect(completionStatus()).toBe("failed");

      listed(latestInvoicePaidBy("pi_month2", { id: "sub_first", status: "canceled" }));
      stubRpc();
      await expect(deliverRefund(charge())).resolves.toMatchObject({ handled: true });

      expect(mocks.subscriptionsCancel).toHaveBeenCalledTimes(1);
      expect(rpcCalls("record_stripe_payment_state")).toHaveLength(2);
    });

    it("événement déjà traité : aucune recherche ni résiliation", async () => {
      stubRpc({ newEvent: false });

      await expect(deliverRefund(charge())).resolves.toMatchObject({ duplicate: true });

      expect(mocks.subscriptionsList).not.toHaveBeenCalled();
      expectNothingWritten();
    });

    it("remboursement partiel : aucune recherche, rien n'est écrit", async () => {
      const result = await deliverRefund(charge({ amount_refunded: 3_000 }));

      expect(result.handled).toBe(false);
      expect(mocks.subscriptionsList).not.toHaveBeenCalled();
      expectNothingWritten();
    });

    it.each([
      ["aucun abonnement chez ce client", [], "no_stripe_subscription"],
      [
        "dernière facture réglée par un autre paiement",
        [latestInvoicePaidBy("pi_month3")],
        "not_latest_invoice_payment",
      ],
    ])("%s : rien n'est écrit, événement ignoré", async (_label, subscriptions, reason) => {
      listed(...subscriptions);

      const result = await deliverRefund(charge());

      expect(result.handled).toBe(false);
      expect(completionStatus()).toBe("ignored");
      expectNothingWritten();
      expect(console.info).toHaveBeenCalledWith(expect.any(String), {
        charge: "ch_month2",
        subscription: null,
        reason,
      });
    });

    it("Stripe indisponible à la recherche : échec rejoué, rien n'est écrit", async () => {
      mocks.subscriptionsList.mockRejectedValue(new Error("stripe down"));

      await expect(deliverRefund(charge())).rejects.toThrow("stripe down");

      expect(completionStatus()).toBe("failed");
      expectNothingWritten();
    });
  });

  describe("abonnement pas encore porté par la ligne du compte", () => {
    let atStripe: Map<string, Stripe.Subscription>;

    /** Abonnement du client chez Stripe, dont `paymentIntent` a réglé la dernière facture. */
    function subscribe(
      id: string,
      paymentIntent: string,
      overrides: Partial<Stripe.Subscription> = {},
    ): Stripe.Subscription {
      const created = latestInvoicePaidBy(paymentIntent, {
        id,
        metadata: { user_id: USER_ID },
        items: {
          data: [
            { current_period_end: 1_900_000_000, price: { id: "price_a", unit_amount: 5_900 } },
          ],
        } as unknown as Stripe.Subscription["items"],
        ...overrides,
      });
      atStripe.set(id, created);
      return created;
    }
    const ended = { status: "canceled", ended_at: 1_799_000_000 } as const;

    /** L'événement garde l'état d'origine, actif : seul Stripe sait que l'abonnement est terminé. */
    function deliverCreated(created: Stripe.Subscription, at: number) {
      mocks.constructEvent.mockReturnValue({
        id: `evt_${created.id}`,
        type: "customer.subscription.created",
        created: at,
        livemode: false,
        data: { object: created },
      });
      return handleStripeWebhook({ payload: "{}", signature: "sig", reportFailedRefund: vi.fn() });
    }
    const appliedStates = () =>
      rpcCalls("apply_stripe_subscription_state").map(([, args]) => [
        args.p_stripe_subscription_id,
        args.p_status,
      ]);

    beforeEach(() => {
      vi.stubEnv("STRIPE_ANALYSIS_PRICE_ID", "price_a");
      atStripe = new Map();
      mocks.subscriptionsRetrieve.mockImplementation(async (id: string) => atStripe.get(id));
      mocks.subscriptionsList.mockImplementation(async () => ({
        data: [...atStripe.values()],
        has_more: false,
      }));
      mocks.subscriptionsCancel.mockImplementation(async (id: string) => {
        atStripe.set(id, { ...atStripe.get(id)!, status: "canceled", ended_at: 1_800_000_501 });
      });
    });

    it.each([
      ["ligne sans abonnement", null, {}, 1],
      ["ligne qui porte un abonnement terminé", "sub_1", ended, 0],
      ["ligne qui porte un abonnement encore actif", "sub_1", {}, 0],
    ])(
      "%s : l'abonnement remboursé est résilié, n'ouvre rien ensuite, et le suivant ouvre l'accès",
      async (_label, storedId, storedState, recorded) => {
        stubAccountRow({ stripe_subscription_id: storedId });
        if (storedId) subscribe(storedId, "pi_month1", storedState);
        const refunded = subscribe("sub_refunded", "pi_month2");

        const result = await deliverRefund(charge());

        expect(result.handled).toBe(true);
        expect(mocks.subscriptionsCancel.mock.calls).toEqual([
          ["sub_refunded", REFUND_CANCELLATION],
        ]);
        // Rien sur la ligne quand elle porte un autre abonnement : son accès et ses renouvellements
        // n'en dépendent pas.
        expect(rpcCalls("record_stripe_payment_state")).toHaveLength(recorded);

        await deliverCreated(refunded, 1_800_000_100);
        await deliverCreated(subscribe("sub_next", "pi_next"), 1_800_900_000);
        expect(appliedStates()).toEqual([
          ["sub_refunded", "cancelled"],
          ["sub_next", "active"],
        ]);
        expect(mocks.subscriptionsCancel).toHaveBeenCalledTimes(1);
      },
    );

    describe("l'accès se ferme sans attendre customer.subscription.deleted", () => {
      const applied = () => rpcCalls("apply_stripe_subscription_state").at(-1)![1];

      it("l'état résilié est appliqué à la ligne, après l'enregistrement du remboursement", async () => {
        stubAccountRow({ stripe_event_created: 1_800_000_100 });
        subscribe("sub_1", "pi_month2");

        await expect(deliverRefund(charge())).resolves.toMatchObject({ handled: true });

        expect(applied()).toMatchObject({
          p_user_id: USER_ID,
          p_stripe_subscription_id: "sub_1",
          p_status: "cancelled",
          p_event_created: 1_800_000_500,
        });
        expect(recordCallOrder()).toBeLessThan(mocks.rpc.mock.invocationCallOrder.at(-2)!);
        expect(mocks.rpc.mock.calls.at(-2)![0]).toBe("apply_stripe_subscription_state");
      });

      it("un événement d'abonnement plus récent est déjà appliqué : daté de lui, l'état n'est pas périmé", async () => {
        stubAccountRow({ stripe_event_created: 1_800_000_900 });
        subscribe("sub_1", "pi_month2");

        await deliverRefund(charge());

        expect(applied()).toMatchObject({
          p_status: "cancelled",
          p_event_created: 1_800_000_900,
        });
      });

      it("fermeture en échec : l'événement rejoué ferme l'accès, sans seconde résiliation", async () => {
        subscribe("sub_1", "pi_month2");
        stubRpc({ applyFails: true });
        await expect(deliverRefund(charge())).rejects.toThrow("sync down");
        expect(completionStatus()).toBe("failed");

        stubRpc();
        await expect(deliverRefund(charge())).resolves.toMatchObject({ handled: true });

        expect(mocks.subscriptionsCancel).toHaveBeenCalledTimes(1);
        expect(applied()).toMatchObject({ p_status: "cancelled" });
      });

      it("ligne sans abonnement Stripe : rien n'y est appliqué", async () => {
        stubAccountRow({ stripe_subscription_id: null });
        subscribe("sub_refunded", "pi_month2");

        await expect(deliverRefund(charge())).resolves.toMatchObject({ handled: true });

        expect(appliedStates()).toEqual([]);
      });

      it("la ligne s'est mise à porter l'abonnement pendant la résiliation : son accès se ferme", async () => {
        const row = { ...ACCOUNT_ROW, stripe_subscription_id: null as string | null };
        stubTables([row]);
        subscribe("sub_refunded", "pi_month2");
        const cancel = mocks.subscriptionsCancel.getMockImplementation()!;
        mocks.subscriptionsCancel.mockImplementation(async (id: string) => {
          row.stripe_subscription_id = id;
          return cancel(id);
        });

        await deliverRefund(charge());

        expect(appliedStates()).toEqual([["sub_refunded", "cancelled"]]);
      });

      it("la ligne portait un autre abonnement et prend le remboursé pendant la résiliation : son accès se ferme", async () => {
        const row = { ...ACCOUNT_ROW };
        stubTables([row]);
        subscribe("sub_1", "pi_month1", ended);
        subscribe("sub_refunded", "pi_month2");
        const cancel = mocks.subscriptionsCancel.getMockImplementation()!;
        mocks.subscriptionsCancel.mockImplementation(async (id: string) => {
          row.stripe_subscription_id = id;
          return cancel(id);
        });

        await expect(deliverRefund(charge())).resolves.toMatchObject({ handled: true });

        expect(appliedStates()).toEqual([["sub_refunded", "cancelled"]]);
      });

      it("abonnement que Stripe ne connaît plus après la résiliation : l'état résilié s'applique", async () => {
        subscribe("sub_1", "pi_month2");
        mocks.subscriptionsCancel.mockImplementation(async (id: string) => {
          atStripe.delete(id);
        });
        mocks.subscriptionsRetrieve.mockImplementation(async (id: string) => {
          const found = atStripe.get(id);
          if (!found) throw Object.assign(new Error("missing"), { code: "resource_missing" });
          return found;
        });

        await expect(deliverRefund(charge())).resolves.toMatchObject({ handled: true });

        expect(appliedStates()).toEqual([["sub_1", "cancelled"]]);
      });

      it.each([
        ["en vigueur : l'accès attribué est gardé", "2027-01-20T00:00:00.000Z", 0],
        ["remplacée par une synchronisation : l'accès se ferme", "2027-01-01T00:00:00.000Z", 1],
      ])("attribution manuelle %s", async (_label, grantedAt, closed) => {
        const grant = {
          plan_code: "analyse",
          status: "active",
          current_period_end: "2027-06-01T00:00:00.000Z",
        };
        stubAccountRow({
          ...grant,
          manual_grant: { ...grant, granted_at: grantedAt },
          synced_at: "2027-01-10T00:00:00.000Z",
        });
        subscribe("sub_1", "pi_month2", ended);

        await expect(deliverRefund(charge())).resolves.toMatchObject({ handled: true });

        expect(appliedStates()).toHaveLength(closed);
      });
    });

    it("ligne sans abonnement, un autre déjà en cours : le remboursement est daté de la création de l'abonnement remboursé", async () => {
      stubAccountRow({ stripe_subscription_id: null });
      subscribe("sub_refunded", "pi_month2", { created: 1_799_000_000 });
      subscribe("sub_next", "pi_next", { created: 1_799_000_300 });

      await expect(deliverRefund(charge())).resolves.toMatchObject({ handled: true });

      expect(mocks.subscriptionsCancel.mock.calls).toEqual([["sub_refunded", REFUND_CANCELLATION]]);
      expect(rpcCalls("record_stripe_payment_state")[0]![1]).toMatchObject({
        p_payment_intent_id: "pi_month2",
        p_event_created: 1_799_000_000,
      });
    });

    it("résiliation en échec : événement rejoué, puis l'abonnement est résilié sans rien écrire sur la ligne", async () => {
      subscribe("sub_1", "pi_month1");
      subscribe("sub_refunded", "pi_month2");
      mocks.subscriptionsCancel.mockRejectedValueOnce(new Error("stripe down"));

      await expect(deliverRefund(charge())).rejects.toThrow("stripe down");
      expect(completionStatus()).toBe("failed");
      await expect(deliverRefund(charge())).resolves.toMatchObject({ handled: true });

      expect(atStripe.get("sub_refunded")!.status).toBe("canceled");
      expect(rpcCalls("record_stripe_payment_state")).toHaveLength(0);
    });

    it("déjà résilié alors que la ligne porte un autre abonnement : aucun effet", async () => {
      subscribe("sub_1", "pi_month1");
      subscribe("sub_refunded", "pi_month2", ended);

      await expect(deliverRefund(charge())).resolves.toMatchObject({ handled: false });

      expectNothingWritten();
    });

    it("mois antérieur de l'abonnement en cours : rien ne change", async () => {
      subscribe("sub_1", "pi_month3");

      await expect(deliverRefund(charge())).resolves.toMatchObject({ handled: false });

      expectNothingWritten();
    });

    it("dernière facture de l'abonnement de la ligne : aucune recherche d'un autre abonnement", async () => {
      subscribe("sub_1", "pi_month2");

      await expect(deliverRefund(charge())).resolves.toMatchObject({ handled: true });

      expect(mocks.subscriptionsList).not.toHaveBeenCalled();
    });

    describe("remboursement tardif d'un abonnement terminé, un autre étant actif", () => {
      it("l'actif est porté par la ligne : rien n'est écrit ni résilié", async () => {
        stubAccountRow({ stripe_subscription_id: "sub_active" });
        subscribe("sub_1", "pi_month2", ended);
        subscribe("sub_active", "pi_active");

        await expect(deliverRefund(charge())).resolves.toMatchObject({ handled: false });

        expectNothingWritten();
      });

      it("l'actif n'est pas encore enregistré : le remboursement est daté de la fin de l'abonnement terminé", async () => {
        subscribe("sub_1", "pi_month2", ended);
        const active = subscribe("sub_active", "pi_active");

        await deliverRefund(charge());

        expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
        // Antérieur à tout événement de l'abonnement actif : la base ne lui oppose pas ce remboursement.
        expect(rpcCalls("record_stripe_payment_state")[0]![1]).toMatchObject({
          p_payment_intent_id: "pi_month2",
          p_event_created: ended.ended_at,
        });
        await deliverCreated(active, 1_800_000_100);
        expect(appliedStates()).toEqual([
          ["sub_1", "cancelled"],
          ["sub_active", "active"],
        ]);
      });
    });
  });

  it("l'abonnement lu est celui du compte de la charge, pas celui d'un autre compte", async () => {
    stubTables([
      { user_id: "22222222-2222-4222-8222-222222222222", stripe_subscription_id: "sub_other" },
      ACCOUNT_ROW,
    ]);
    mocks.subscriptionsRetrieve.mockResolvedValue(latestInvoicePaidBy("pi_month2"));

    await deliverRefund(charge());

    expect(mocks.subscriptionsRetrieve).toHaveBeenCalledWith("sub_1", expect.anything());
    expect(rpcCalls("record_stripe_payment_state")[0]![1]).toMatchObject({ p_user_id: USER_ID });
  });

  it("lecture de la ligne du compte en erreur : échec rejoué, rien n'est lu chez Stripe ni écrit", async () => {
    stubTables([ACCOUNT_ROW], { failingColumn: "user_id", failure: new Error("db read failed") });

    await expect(deliverRefund(charge())).rejects.toThrow("db read failed");

    expect(completionStatus()).toBe("failed");
    expect(mocks.subscriptionsRetrieve).not.toHaveBeenCalled();
    expectNothingWritten();
  });

  it("compte introuvable pour le client Stripe de la charge : ignoré, aucun appel", async () => {
    const result = await deliverRefund(charge({ customer: "cus_unknown" }));

    expect(result.handled).toBe(false);
    expect(completionStatus()).toBe("ignored");
    expect(mocks.subscriptionsRetrieve).not.toHaveBeenCalled();
    expectNothingWritten();
    // La portée n'est pas évaluée : aucune ligne d'abonnement relue, aucun journal « access kept ».
    expect(console.info).not.toHaveBeenCalled();
  });

  it("charge sans PaymentIntent : ignorée, aucun appel", async () => {
    const result = await deliverRefund(charge({ payment_intent: null }));

    expect(result.handled).toBe(false);
    expect(completionStatus()).toBe("ignored");
    expect(mocks.subscriptionsRetrieve).not.toHaveBeenCalled();
    expectNothingWritten();
    // La portée n'est pas évaluée : aucune ligne d'abonnement relue, aucun journal « access kept ».
    expect(console.info).not.toHaveBeenCalled();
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
    expect(console.info).not.toHaveBeenCalled();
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

  it("liste tronquée des paiements sans la charge : échec rejoué, rien n'est écrit", async () => {
    const invoice = expandedInvoice([invoicePayment({ payment_intent: "pi_other" })]);
    mocks.subscriptionsRetrieve.mockResolvedValue(
      subscriptionWithLatestInvoice({
        ...invoice,
        payments: { ...invoice.payments!, has_more: true },
      }),
    );

    await expect(deliverRefund(charge())).rejects.toThrow(/truncated/);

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

describe("refund.failed : le client n'a pas reçu son remboursement", () => {
  const report = vi.fn();
  const deliverFailure = () => {
    mocks.constructEvent.mockReturnValue({
      id: "evt_refund_failed",
      type: "refund.failed",
      created: 1_800_000_500,
      livemode: false,
      data: { object: { id: "re_1", object: "refund", status: "failed" } },
    });
    return handleStripeWebhook({ payload: "{}", signature: "sig", reportFailedRefund: report });
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_refund");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_refund");
    report.mockReset().mockResolvedValue({});
    stubTables([ACCOUNT_ROW]);
    let begun = false;
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name !== "begin_stripe_webhook_event") return { data: null, error: null };
      const isNew = !begun;
      begun = true;
      return { data: isNew, error: null };
    });
  });

  it("signale le remboursement une seule fois, même si Stripe relivre l'événement", async () => {
    await expect(deliverFailure()).resolves.toMatchObject({ handled: true });
    await expect(deliverFailure()).resolves.toMatchObject({ duplicate: true });

    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith("re_1");
    expect(completionStatus()).toBe("processed");
  });

  it("échoue, pour que Stripe relivre, quand l'alerte n'a pas pu être écrite", async () => {
    report.mockRejectedValue(new Error("db down"));

    await expect(deliverFailure()).rejects.toThrow("db down");
    expect(completionStatus()).toBe("failed");
  });
});

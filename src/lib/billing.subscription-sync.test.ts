import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  constructEvent: vi.fn(),
  subscriptionsRetrieve: vi.fn(),
  subscriptionsCancel: vi.fn(),
  retrievePaymentMethod: vi.fn(),
  sendCommercialConfirmation: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: mocks.rpc, from: mocks.from },
}));
vi.mock("stripe", () => ({
  default: class FakeStripe {
    webhooks = { constructEvent: mocks.constructEvent };
    subscriptions = {
      retrieve: mocks.subscriptionsRetrieve,
      update: vi.fn(),
      cancel: mocks.subscriptionsCancel,
    };
    paymentMethods = { retrieve: mocks.retrievePaymentMethod };
    customers = { retrieve: vi.fn() };
    // Objet du paiement relu avant de toucher l'abonnement : ces paiements sont des abonnements.
    paymentIntents = { retrieve: vi.fn(async () => ({ metadata: {} })) };
    // Factures à retenir ou à relâcher pendant un litige : aucune ici.
    invoices = { list: vi.fn(async () => ({ data: [], has_more: false })), update: vi.fn() };
  },
}));
vi.mock("@/lib/commercial-acceptance", () => ({
  recordCommercialAcceptance: vi.fn(),
  sendCommercialConfirmation: mocks.sendCommercialConfirmation,
}));

import type Stripe from "stripe";
import { subscriptionRenewal } from "@/lib/subscription-renewal";
import { handleStripeWebhook } from "@/lib/billing";
import { REVOCATION_CANCELLATION_COMMENTS } from "@/lib/billing-revocation";
import { SUBSCRIPTION_DISPUTE_PAUSE_METADATA_KEY } from "@/lib/plans";

/** `from()` of the journal and of the payment lifecycle: chainable and awaitable. */
function tableAnswer(result: { data: unknown; error: unknown }) {
  const query: Record<string, unknown> = {};
  for (const method of ["select", "eq", "limit"]) query[method] = () => query;
  query.maybeSingle = () => Promise.resolve(result);
  query.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return query;
}

const USER_ID = "11111111-1111-4111-8111-111111111111";
const PERIOD_END = 1_900_000_000;

function subscription(overrides: Partial<Stripe.Subscription> = {}): Stripe.Subscription {
  return {
    id: "sub_old",
    object: "subscription",
    status: "canceled",
    customer: "cus_1",
    metadata: { user_id: USER_ID },
    created: 1_790_000_000,
    items: {
      data: [{ current_period_end: PERIOD_END, price: { id: "price_a", unit_amount: 1_800 } }],
    },
    ...overrides,
  } as unknown as Stripe.Subscription;
}

type ApplyResult = { applied: boolean; reason: string };

/** Configure the database answer and return the webhook completion statuses. */
function stubRpc(apply: ApplyResult) {
  mocks.rpc.mockImplementation(async (name: string) => {
    if (name === "begin_stripe_webhook_event") return { data: true, error: null };
    if (name === "apply_stripe_subscription_state") return { data: [apply], error: null };
    return { data: null, error: null };
  });
}

const rpcCalls = (name: string) => mocks.rpc.mock.calls.filter(([called]) => called === name);
const completionStatus = () => rpcCalls("complete_stripe_webhook_event").at(-1)?.[1];

function deliver(type: string, object: unknown, created = 1_800_000_500) {
  mocks.constructEvent.mockReturnValue({
    id: `evt_${type}_${created}`,
    type,
    created,
    livemode: false,
    data: { object },
  });
  return handleStripeWebhook({ payload: "{}", signature: "sig", reportFailedRefund: vi.fn() });
}

describe("synchronisation d'un abonnement Stripe d'un ancien identifiant", () => {
  beforeEach(() => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_sync");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_sync");
    vi.stubEnv("STRIPE_ANALYSIS_PRICE_ID", "price_a");
    mocks.rpc.mockReset();
    mocks.from.mockReset();
    // Par défaut : aucun litige ouvert, journal sans événement bloqué.
    mocks.from.mockImplementation((table: string) =>
      tableAnswer({
        data: table === "stripe_webhook_events" ? { processing_status: "processed" } : [],
        error: null,
      }),
    );
    mocks.constructEvent.mockReset();
    mocks.subscriptionsRetrieve.mockReset();
    mocks.retrievePaymentMethod.mockReset();
    mocks.sendCommercialConfirmation.mockReset();
    mocks.sendCommercialConfirmation.mockResolvedValue(undefined);
    vi.restoreAllMocks();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
  });

  it("traite le deleted tardif de l'ancien abonnement comme un succès sans changement", async () => {
    stubRpc({ applied: false, reason: "superseded_subscription" });
    mocks.subscriptionsRetrieve.mockResolvedValue(subscription());

    const result = await deliver("customer.subscription.deleted", subscription());

    expect(result.handled).toBe(true);
    expect(completionStatus()).toMatchObject({ p_processing_status: "processed" });
    expect(rpcCalls("complete_stripe_webhook_event")).toHaveLength(1);
    const [, args] = rpcCalls("apply_stripe_subscription_state")[0];
    // The id sent is the one read back from Stripe, so the database can compare it
    // with the subscription stored for the user.
    expect(args).toMatchObject({
      p_stripe_subscription_id: "sub_old",
      p_status: "cancelled",
      p_user_id: USER_ID,
    });
    expect(mocks.retrievePaymentMethod).not.toHaveBeenCalled();
  });

  it("envoie l'état relu chez Stripe quand l'événement rejoué annonce encore active", async () => {
    stubRpc({ applied: false, reason: "superseded_subscription" });
    mocks.subscriptionsRetrieve.mockResolvedValue(subscription({ status: "canceled" }));

    const result = await deliver(
      "customer.subscription.updated",
      subscription({ status: "active" }),
      1_800_000_100,
    );

    expect(mocks.subscriptionsRetrieve).toHaveBeenCalledWith("sub_old");
    expect(rpcCalls("apply_stripe_subscription_state")[0][1]).toMatchObject({
      p_status: "cancelled",
      p_stripe_subscription_id: "sub_old",
      p_event_created: 1_800_000_100,
    });
    expect(result.handled).toBe(true);
    expect(completionStatus()).toMatchObject({ p_processing_status: "processed" });
  });

  it("applique un réabonnement normal et ne signale rien d'ignoré", async () => {
    stubRpc({ applied: true, reason: "applied" });
    const renewed = subscription({ id: "sub_new", status: "active" });
    mocks.subscriptionsRetrieve.mockResolvedValue(renewed);

    const result = await deliver("customer.subscription.created", renewed);

    expect(rpcCalls("apply_stripe_subscription_state")[0][1]).toMatchObject({
      p_stripe_subscription_id: "sub_new",
      p_status: "active",
    });
    expect(result.handled).toBe(true);
    expect(completionStatus()).toMatchObject({ p_processing_status: "processed" });
    expect(console.info).not.toHaveBeenCalled();
  });

  it.each([
    [{}, { kind: "renews", amountCents: 1_800 }],
    [{ cancel_at_period_end: true }, { kind: "ends" }],
    [{ cancel_at: PERIOD_END }, { kind: "ends" }],
    [{ status: "past_due" }, null],
  ] as const)(
    "enregistre ce que Mon compte lit pour annoncer la suite de l'abonnement : %o",
    async (overrides, renewal) => {
      stubRpc({ applied: true, reason: "applied" });
      const current = subscription({
        status: "active",
        cancel_at_period_end: false,
        cancel_at: null,
        items: {
          data: [
            {
              current_period_end: PERIOD_END,
              price: { id: "price_a", unit_amount: 1_800, currency: "eur" },
            },
          ],
        } as unknown as Stripe.Subscription["items"],
        ...overrides,
      });
      mocks.subscriptionsRetrieve.mockResolvedValue(current);

      await deliver("customer.subscription.updated", current);

      const applied = rpcCalls("apply_stripe_subscription_state")[0][1];
      expect(
        subscriptionRenewal({
          status: applied.p_status,
          current_period_end: applied.p_current_period_end,
          stripe_subscription_id: applied.p_stripe_subscription_id,
          metadata: applied.p_metadata,
        }),
      ).toEqual(renewal);
    },
  );

  describe("checkout payé, traité après un événement d'abonnement plus récent", () => {
    const session = {
      id: "cs_late",
      mode: "subscription",
      payment_status: "paid",
      subscription: "sub_new",
      metadata: {
        user_id: USER_ID,
        commercial_acceptance_id: "acc_1",
        checkout_reservation_token: "tok_1",
      },
    };
    const CHECKOUT_AT = 1_800_000_500;

    /** Base en mémoire : journal des événements et dernier événement d'abonnement appliqué. */
    function stubOrderedDatabase() {
      const journal = new Map<string, string>();
      let appliedAt = 0;
      mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
        if (name === "begin_stripe_webhook_event") {
          const id = String(args.p_event_id);
          if (journal.has(id)) return { data: false, error: null };
          journal.set(id, "processing");
          return { data: true, error: null };
        }
        if (name === "complete_stripe_webhook_event") {
          journal.set(String(args.p_event_id), String(args.p_processing_status));
        }
        if (name === "apply_stripe_subscription_state") {
          const created = Number(args.p_event_created);
          const applied = created >= appliedAt;
          if (applied) appliedAt = created;
          return { data: [{ applied, reason: applied ? "applied" : "stale_event" }], error: null };
        }
        return { data: null, error: null };
      });
      mocks.from.mockImplementation((table: string) =>
        tableAnswer({
          data:
            table === "stripe_webhook_events"
              ? { processing_status: [...journal.values()].at(-1) }
              : [],
          error: null,
        }),
      );
    }

    async function deliverLateCheckout(overrides: Record<string, unknown> = {}) {
      await deliver(
        "customer.subscription.updated",
        subscription({ id: "sub_new" }),
        1_800_000_900,
      );
      return deliver("checkout.session.completed", { ...session, ...overrides }, CHECKOUT_AT);
    }

    it("confirme la commande et libère la réservation, sans écraser l'état plus récent", async () => {
      stubOrderedDatabase();
      mocks.subscriptionsRetrieve.mockResolvedValue(
        subscription({ id: "sub_new", status: "active" }),
      );

      const result = await deliverLateCheckout();

      expect(mocks.sendCommercialConfirmation).toHaveBeenCalledExactlyOnceWith({
        acceptanceId: "acc_1",
        checkoutSessionId: "cs_late",
        userId: USER_ID,
        paidAt: new Date(CHECKOUT_AT * 1000).toISOString(),
      });
      expect(rpcCalls("release_analyse_checkout")).toHaveLength(1);
      // La date de l'événement reste la sienne : c'est elle qui fait refuser l'état périmé en base.
      expect(rpcCalls("apply_stripe_subscription_state").at(-1)?.[1]).toMatchObject({
        p_event_created: CHECKOUT_AT,
      });
      expect(result.handled).toBe(true);
    });

    it("même événement livré deux fois : une seule confirmation", async () => {
      stubOrderedDatabase();
      mocks.subscriptionsRetrieve.mockResolvedValue(
        subscription({ id: "sub_new", status: "active" }),
      );
      await deliverLateCheckout();

      const replay = await deliver("checkout.session.completed", session, CHECKOUT_AT);

      expect(replay.duplicate).toBe(true);
      expect(mocks.sendCommercialConfirmation).toHaveBeenCalledTimes(1);
    });

    it("même événement livré deux fois en même temps : une seule confirmation", async () => {
      stubOrderedDatabase();
      mocks.subscriptionsRetrieve.mockResolvedValue(
        subscription({ id: "sub_new", status: "active" }),
      );
      await deliver(
        "customer.subscription.updated",
        subscription({ id: "sub_new" }),
        1_800_000_900,
      );

      const deliveries = await Promise.allSettled([
        deliver("checkout.session.completed", session, CHECKOUT_AT),
        deliver("checkout.session.completed", session, CHECKOUT_AT),
      ]);

      expect(deliveries.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
      expect(mocks.sendCommercialConfirmation).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["abonnement déjà résilié", { status: "canceled" }, {}],
      ["premier paiement jamais confirmé", { status: "incomplete_expired" }, {}],
      ["paiement non abouti", { status: "active" }, { payment_status: "unpaid" }],
    ] as const)("%s : aucune confirmation", async (_label, current, overrides) => {
      stubOrderedDatabase();
      mocks.subscriptionsRetrieve.mockResolvedValue(subscription({ id: "sub_new", ...current }));

      await deliverLateCheckout(overrides);

      expect(mocks.sendCommercialConfirmation).not.toHaveBeenCalled();
    });

    it("abonnement déjà terminé au premier événement reçu : commande traitée, aucune confirmation", async () => {
      stubOrderedDatabase();
      mocks.subscriptionsRetrieve.mockResolvedValue(
        subscription({ id: "sub_new", status: "canceled" }),
      );

      const result = await deliver("checkout.session.completed", session, CHECKOUT_AT);

      expect(result.handled).toBe(true);
      expect(rpcCalls("release_analyse_checkout")).toHaveLength(1);
      expect(mocks.sendCommercialConfirmation).not.toHaveBeenCalled();
    });

    it.each(["payment_reversed", "account_deleted"])(
      "refus de la base « %s » : aucune confirmation",
      async (reason) => {
        stubRpc({ applied: false, reason });
        mocks.subscriptionsRetrieve.mockResolvedValue(
          subscription({ id: "sub_new", status: "active" }),
        );

        const result = await deliver("checkout.session.completed", session, CHECKOUT_AT);

        expect(result.handled).toBe(false);
        expect(mocks.sendCommercialConfirmation).not.toHaveBeenCalled();
      },
    );
  });

  it("garde un checkout.session.completed d'abonnement valide après un refus de remplacement", async () => {
    stubRpc({ applied: false, reason: "superseded_subscription" });
    mocks.subscriptionsRetrieve.mockResolvedValue(subscription());
    const session = {
      id: "cs_1",
      mode: "subscription",
      metadata: { user_id: USER_ID, checkout_reservation_token: "tok_1" },
      subscription: subscription(),
    };

    const result = await deliver("checkout.session.completed", session);

    expect(result.handled).toBe(true);
    expect(rpcCalls("release_analyse_checkout")).toHaveLength(1);
    expect(completionStatus()).toMatchObject({ p_processing_status: "processed" });
  });

  it("journalise le refus avec son motif", async () => {
    stubRpc({ applied: false, reason: "superseded_subscription" });
    mocks.subscriptionsRetrieve.mockResolvedValue(subscription());

    await deliver("customer.subscription.deleted", subscription());

    expect(console.info).toHaveBeenCalledWith(
      expect.stringContaining("ignored"),
      expect.objectContaining({ subscription: "sub_old", reason: "superseded_subscription" }),
    );
  });

  it.each(["stale_event", "payment_reversed"])(
    "garde %s comme événement ignoré, sans échec ni rejeu",
    async (reason) => {
      stubRpc({ applied: false, reason });
      const active = subscription({ id: "sub_new", status: "active" });
      mocks.subscriptionsRetrieve.mockResolvedValue(active);

      const result = await deliver("customer.subscription.updated", active);

      expect(result.handled).toBe(false);
      expect(completionStatus()).toMatchObject({ p_processing_status: "ignored" });
      expect(mocks.retrievePaymentMethod).not.toHaveBeenCalled();
    },
  );

  it("abonnement introuvable à la relecture chez Stripe : l'état de l'événement est appliqué", async () => {
    stubRpc({ applied: true, reason: "applied" });
    mocks.subscriptionsRetrieve.mockRejectedValue(
      Object.assign(new Error("No such subscription: 'sub_gone'"), { code: "resource_missing" }),
    );

    const result = await deliver("customer.subscription.deleted", subscription({ id: "sub_gone" }));

    expect(result.handled).toBe(true);
    expect(rpcCalls("apply_stripe_subscription_state")[0][1]).toMatchObject({
      p_stripe_subscription_id: "sub_gone",
      p_status: "cancelled",
    });
    expect(completionStatus()).toMatchObject({ p_processing_status: "processed" });
  });

  it("relecture chez Stripe en erreur : rien n'est appliqué, l'événement échoue et sera rejoué", async () => {
    stubRpc({ applied: true, reason: "applied" });
    mocks.subscriptionsRetrieve.mockRejectedValue(new Error("stripe down"));

    await expect(deliver("customer.subscription.deleted", subscription())).rejects.toThrow(
      "stripe down",
    );
    expect(rpcCalls("apply_stripe_subscription_state")).toHaveLength(0);
    expect(completionStatus()).toMatchObject({ p_processing_status: "failed" });
  });

  it("marque l'événement en échec quand la base refuse la synchronisation", async () => {
    mocks.rpc.mockImplementation(async (name: string) => {
      if (name === "begin_stripe_webhook_event") return { data: true, error: null };
      if (name === "apply_stripe_subscription_state") {
        return { data: null, error: { message: "boom" } };
      }
      return { data: null, error: null };
    });
    mocks.subscriptionsRetrieve.mockResolvedValue(subscription());

    await expect(deliver("customer.subscription.deleted", subscription())).rejects.toThrow("boom");
    expect(completionStatus()).toMatchObject({ p_processing_status: "failed" });
  });
});

describe("robustesse du webhook et de la synchronisation", () => {
  beforeEach(() => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_sync");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_sync");
    vi.stubEnv("STRIPE_ANALYSIS_PRICE_ID", "price_a");
    vi.stubEnv("STRIPE_ANALYSIS_LEGACY_PRICE_IDS", "");
    mocks.rpc.mockReset();
    mocks.from.mockReset();
    mocks.constructEvent.mockReset();
    mocks.subscriptionsRetrieve.mockReset();
    mocks.from.mockImplementation((table: string) =>
      tableAnswer({
        data: table === "stripe_webhook_events" ? { processing_status: "processed" } : [],
        error: null,
      }),
    );
    vi.restoreAllMocks();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  it("répond une erreur réessayable quand l'événement est encore en cours de traitement", async () => {
    mocks.rpc.mockImplementation(async (name: string) =>
      name === "begin_stripe_webhook_event"
        ? { data: false, error: null }
        : { data: null, error: null },
    );
    mocks.from.mockImplementation(() =>
      tableAnswer({ data: { processing_status: "processing" }, error: null }),
    );

    await expect(deliver("customer.subscription.updated", subscription())).rejects.toMatchObject({
      name: "PublicApiError",
      status: 503,
    });
    expect(rpcCalls("apply_stripe_subscription_state")).toHaveLength(0);
  });

  it.each(["processed", "ignored"])(
    "répond 200 pour un doublon d'un événement déjà %s",
    async (processingStatus) => {
      mocks.rpc.mockImplementation(async (name: string) =>
        name === "begin_stripe_webhook_event"
          ? { data: false, error: null }
          : { data: null, error: null },
      );
      mocks.from.mockImplementation(() =>
        tableAnswer({ data: { processing_status: processingStatus }, error: null }),
      );

      await expect(deliver("customer.subscription.updated", subscription())).resolves.toMatchObject(
        { handled: true, duplicate: true },
      );
    },
  );

  it("reconnaît les anciens Price de l'offre Analyse listés en configuration", async () => {
    vi.stubEnv("STRIPE_ANALYSIS_LEGACY_PRICE_IDS", "price_old1, price_old2");
    stubRpc({ applied: true, reason: "applied" });
    const legacy = subscription({
      id: "sub_legacy",
      status: "active",
      items: {
        data: [{ current_period_end: PERIOD_END, price: { id: "price_old2" } }],
      } as Stripe.Subscription["items"],
    });
    mocks.subscriptionsRetrieve.mockResolvedValue(legacy);

    await deliver("customer.subscription.updated", legacy);

    expect(rpcCalls("apply_stripe_subscription_state")[0][1]).toMatchObject({
      p_plan_code: "analyse",
      p_status: "active",
    });
  });

  it("garde l'accès coupé pour un Price qui n'est dans aucune liste", async () => {
    stubRpc({ applied: true, reason: "applied" });
    const unknown = subscription({
      id: "sub_unknown",
      status: "active",
      items: {
        data: [{ current_period_end: PERIOD_END, price: { id: "price_other" } }],
      } as Stripe.Subscription["items"],
    });
    mocks.subscriptionsRetrieve.mockResolvedValue(unknown);

    await deliver("customer.subscription.updated", unknown);

    expect(rpcCalls("apply_stripe_subscription_state")[0][1]).toMatchObject({
      p_plan_code: "decouverte",
    });
  });

  it("l'état litige l'emporte : un abonnement actif reste en pause tant que le litige est ouvert", async () => {
    stubRpc({ applied: true, reason: "applied" });
    mocks.from.mockImplementation((table: string) =>
      tableAnswer({
        data:
          table === "stripe_payment_lifecycle"
            ? [{ payment_intent_id: "pi_1" }]
            : { processing_status: "processed" },
        error: null,
      }),
    );
    const active = subscription({ id: "sub_new", status: "active" });
    mocks.subscriptionsRetrieve.mockResolvedValue(active);

    await deliver("customer.subscription.updated", active);

    expect(rpcCalls("apply_stripe_subscription_state")[0][1]).toMatchObject({
      p_status: "paused",
      p_stripe_subscription_id: "sub_new",
    });
  });

  it("encaissement suspendu chez Stripe sans litige ouvert : l'abonnement actif reste en pause", async () => {
    stubRpc({ applied: true, reason: "applied" });
    const pausedByHand = subscription({
      id: "sub_new",
      status: "active",
      pause_collection: { behavior: "void", resumes_at: null },
    });
    mocks.subscriptionsRetrieve.mockResolvedValue(pausedByHand);

    await deliver("customer.subscription.updated", pausedByHand);

    expect(rpcCalls("apply_stripe_subscription_state")[0][1]).toMatchObject({
      p_status: "paused",
      p_stripe_subscription_id: "sub_new",
      // Sans notre repère, la suspension n'est pas rattachée à un litige.
      p_metadata: expect.objectContaining({ [SUBSCRIPTION_DISPUTE_PAUSE_METADATA_KEY]: null }),
    });
  });

  it("laisse passer un état sans accès (annulé) pendant un litige", async () => {
    stubRpc({ applied: true, reason: "applied" });
    mocks.from.mockImplementation(() =>
      tableAnswer({ data: [{ payment_intent_id: "pi_1" }], error: null }),
    );
    mocks.subscriptionsRetrieve.mockResolvedValue(subscription());

    await deliver("customer.subscription.deleted", subscription());

    expect(rpcCalls("apply_stripe_subscription_state")[0][1]).toMatchObject({
      p_status: "cancelled",
    });
  });
});

describe("chemins permissifs fermés (n° 47)", () => {
  beforeEach(() => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_sync");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_sync");
    vi.stubEnv("STRIPE_ANALYSIS_PRICE_ID", "price_a");
    vi.stubEnv("STRIPE_ANALYSIS_LEGACY_PRICE_IDS", "");
    mocks.rpc.mockReset();
    mocks.from.mockReset();
    mocks.constructEvent.mockReset();
    mocks.subscriptionsRetrieve.mockReset();
    mocks.sendCommercialConfirmation.mockReset();
    mocks.from.mockImplementation((table: string) =>
      tableAnswer({
        data: table === "stripe_webhook_events" ? { processing_status: "processed" } : [],
        error: null,
      }),
    );
    vi.restoreAllMocks();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  function withPrice(price: Record<string, unknown>) {
    return subscription({
      id: "sub_new",
      status: "active",
      items: {
        data: [{ current_period_end: PERIOD_END, price }],
      } as unknown as Stripe.Subscription["items"],
    });
  }

  it("n'écrit pas « active » quand la session d'abonnement n'a pas d'objet abonnement", async () => {
    stubRpc({ applied: true, reason: "applied" });
    const upsert = vi.fn();
    mocks.from.mockImplementation((table: string) => ({
      ...tableAnswer({
        data: table === "stripe_webhook_events" ? { processing_status: "processed" } : [],
        error: null,
      }),
      upsert,
    }));
    const session = {
      id: "cs_1",
      mode: "subscription",
      customer: "cus_1",
      subscription: null,
      metadata: { user_id: USER_ID, commercial_acceptance_id: "acc_1" },
    };

    const result = await deliver("checkout.session.completed", session);

    expect(result.handled).toBe(false);
    expect(completionStatus()).toMatchObject({ p_processing_status: "ignored" });
    expect(upsert).not.toHaveBeenCalled();
    expect(rpcCalls("apply_stripe_subscription_state")).toHaveLength(0);
    expect(mocks.sendCommercialConfirmation).not.toHaveBeenCalled();
  });

  it("refuse l'accès au Price courant quand son montant n'est pas 18 €", async () => {
    stubRpc({ applied: true, reason: "applied" });
    const wrongAmount = withPrice({ id: "price_a", unit_amount: 3_000 });
    mocks.subscriptionsRetrieve.mockResolvedValue(wrongAmount);

    await deliver("customer.subscription.updated", wrongAmount);

    expect(rpcCalls("apply_stripe_subscription_state")[0][1]).toMatchObject({
      p_plan_code: "decouverte",
    });
  });

  it("accepte le Price courant à 18 €", async () => {
    stubRpc({ applied: true, reason: "applied" });
    const good = withPrice({ id: "price_a", unit_amount: 1_800 });
    mocks.subscriptionsRetrieve.mockResolvedValue(good);

    await deliver("customer.subscription.updated", good);

    expect(rpcCalls("apply_stripe_subscription_state")[0][1]).toMatchObject({
      p_plan_code: "analyse",
    });
  });

  it("n'ouvre aucun accès tant qu'aucun Price n'est configuré", async () => {
    vi.stubEnv("STRIPE_ANALYSIS_PRICE_ID", "");
    stubRpc({ applied: true, reason: "applied" });
    const active = withPrice({ id: "price_a", unit_amount: 1_800 });
    mocks.subscriptionsRetrieve.mockResolvedValue(active);

    await deliver("customer.subscription.updated", active);

    expect(rpcCalls("apply_stripe_subscription_state")[0][1]).toMatchObject({
      p_plan_code: "decouverte",
    });
  });

  it("n'ouvre aucun accès à un abonnement sans Price lisible", async () => {
    stubRpc({ applied: true, reason: "applied" });
    const noPrice = subscription({
      id: "sub_new",
      status: "active",
      items: {
        data: [{ current_period_end: PERIOD_END }],
      } as unknown as Stripe.Subscription["items"],
    });
    mocks.subscriptionsRetrieve.mockResolvedValue(noPrice);

    await deliver("customer.subscription.updated", noPrice);

    expect(rpcCalls("apply_stripe_subscription_state")[0][1]).toMatchObject({
      p_plan_code: "decouverte",
    });
  });
});

describe("litiges Stripe : accès rendu à la clôture (n° 46)", () => {
  const ROW = {
    current_period_end: "2026-12-01T00:00:00.000Z",
    stripe_subscription_id: "sub_live",
    stripe_event_created: 1_800_000_900,
  };

  function dispute(status: string) {
    return {
      id: "dp_1",
      status,
      charge: { id: "ch_1", payment_intent: "pi_1", metadata: { user_id: USER_ID } },
    };
  }

  function stubDatabase(row: Record<string, unknown> | null) {
    mocks.from.mockImplementation((table: string) =>
      tableAnswer({
        data:
          table === "stripe_webhook_events"
            ? { processing_status: "processed" }
            : table === "user_subscriptions"
              ? row
              : [],
        error: null,
      }),
    );
    mocks.rpc.mockImplementation(async (name: string, args: { p_state?: string }) => {
      if (name === "begin_stripe_webhook_event") return { data: true, error: null };
      if (name === "record_stripe_payment_state") {
        // L'état de l'événement est retenu tel quel (aucun événement plus récent en base).
        return {
          data: [{ recorded: true, entitlement_updated: true, effective_state: args.p_state }],
          error: null,
        };
      }
      if (name === "apply_stripe_subscription_state") {
        return { data: [{ applied: true, reason: "applied" }], error: null };
      }
      return { data: null, error: null };
    });
  }

  beforeEach(() => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_sync");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_sync");
    vi.stubEnv("STRIPE_ANALYSIS_PRICE_ID", "price_a");
    vi.stubEnv("STRIPE_ANALYSIS_LEGACY_PRICE_IDS", "");
    mocks.rpc.mockReset();
    mocks.from.mockReset();
    mocks.constructEvent.mockReset();
    mocks.subscriptionsRetrieve.mockReset();
    mocks.subscriptionsCancel.mockReset();
    vi.restoreAllMocks();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  it("litige perdu : accès coupé et abonnement résilié avec le motif « litige perdu »", async () => {
    stubDatabase(ROW);

    const result = await deliver("charge.dispute.closed", dispute("lost"));

    expect(result.handled).toBe(true);
    expect(rpcCalls("record_stripe_payment_state")[0][1]).toMatchObject({
      p_state: "dispute_lost",
      p_entitlement_status: "cancelled",
      p_revoke_immediately: true,
    });
    expect(mocks.subscriptionsCancel).toHaveBeenCalledWith("sub_live", {
      cancellation_details: { comment: REVOCATION_CANCELLATION_COMMENTS.disputeLost },
    });
  });

  it("litige perdu, résiliation refusée et abonnement encore actif : accès coupé d'abord, échec, puis la relivraison résilie", async () => {
    stubDatabase(ROW);
    mocks.subscriptionsCancel.mockRejectedValueOnce(
      Object.assign(new Error("Cancellation refused"), { statusCode: 400 }),
    );
    mocks.subscriptionsRetrieve.mockResolvedValueOnce(
      subscription({ id: "sub_live", status: "active" }),
    );

    await expect(deliver("charge.dispute.closed", dispute("lost"))).rejects.toThrow(
      "Cancellation refused",
    );

    const recordOrder =
      mocks.rpc.mock.invocationCallOrder[
        mocks.rpc.mock.calls.findIndex(([name]) => name === "record_stripe_payment_state")
      ]!;
    expect(recordOrder).toBeLessThan(mocks.subscriptionsCancel.mock.invocationCallOrder[0]!);
    expect(completionStatus()).toMatchObject({ p_processing_status: "failed" });

    mocks.subscriptionsCancel.mockResolvedValueOnce({ id: "sub_live", status: "canceled" });

    const replay = await deliver("charge.dispute.closed", dispute("lost"));

    expect(replay.handled).toBe(true);
    expect(rpcCalls("record_stripe_payment_state")).toHaveLength(2);
    expect(rpcCalls("record_stripe_payment_state")[1][1]).toMatchObject({
      p_state: "dispute_lost",
      p_entitlement_status: "cancelled",
    });
    expect(mocks.subscriptionsCancel).toHaveBeenCalledTimes(2);
    expect(completionStatus()).toMatchObject({ p_processing_status: "processed" });
  });

  it("litige perdu, résiliation refusée mais abonnement relu résilié : événement traité", async () => {
    stubDatabase(ROW);
    mocks.subscriptionsCancel.mockRejectedValueOnce(
      Object.assign(new Error("Cancellation refused"), { statusCode: 400 }),
    );
    mocks.subscriptionsRetrieve.mockResolvedValueOnce(
      subscription({ id: "sub_live", status: "canceled" }),
    );

    const result = await deliver("charge.dispute.closed", dispute("lost"));

    expect(result.handled).toBe(true);
    expect(mocks.subscriptionsRetrieve).toHaveBeenCalledWith("sub_live");
    expect(completionStatus()).toMatchObject({ p_processing_status: "processed" });
  });

  it("litige perdu sur une ligne sans abonnement Stripe : accès coupé, rien à résilier", async () => {
    stubDatabase({ ...ROW, stripe_subscription_id: null });

    await deliver("charge.dispute.closed", dispute("lost"));

    expect(rpcCalls("record_stripe_payment_state")[0][1]).toMatchObject({
      p_entitlement_status: "cancelled",
    });
    expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
  });

  it.each(["won", "warning_closed", "prevented"])(
    "relit l'abonnement chez Stripe et le synchronise quand le litige est %s",
    async (status) => {
      stubDatabase(ROW);
      // Chez Stripe l'abonnement est actif : c'est cet état qui s'applique, pas une date en base.
      mocks.subscriptionsRetrieve.mockResolvedValue(
        subscription({ id: "sub_live", status: "active" }),
      );

      const result = await deliver("charge.dispute.closed", dispute(status), 1_800_000_500);

      expect(result.handled).toBe(true);
      expect(rpcCalls("record_stripe_payment_state")[0][1]).toMatchObject({
        p_state: "cleared",
        p_entitlement_status: "paused",
        p_revoke_immediately: false,
      });
      expect(mocks.subscriptionsRetrieve).toHaveBeenCalledWith("sub_live");
      expect(rpcCalls("apply_stripe_subscription_state")[0][1]).toMatchObject({
        p_stripe_subscription_id: "sub_live",
        p_status: "active",
        p_plan_code: "analyse",
        // Le dernier état appliqué (…900) est plus récent que l'événement (…500) : la relecture ne
        // doit pas être écartée comme périmée.
        p_event_created: 1_800_000_900,
      });
    },
  );

  it("garde l'accès suspendu et rejoue le webhook quand Stripe ne répond pas", async () => {
    stubDatabase(ROW);
    mocks.subscriptionsRetrieve.mockRejectedValue(new Error("stripe down"));

    await expect(deliver("charge.dispute.closed", dispute("won"))).rejects.toThrow("stripe down");
    expect(completionStatus()).toMatchObject({ p_processing_status: "failed" });
    expect(rpcCalls("apply_stripe_subscription_state")).toHaveLength(0);
  });

  it("litige clos dont l'abonnement est introuvable chez Stripe : applique la règle de la date de fin, pas « paused » à vie", async () => {
    stubDatabase({ ...ROW, current_period_end: "2099-01-01T00:00:00.000Z" });
    mocks.subscriptionsRetrieve.mockRejectedValue(
      Object.assign(new Error("No such subscription"), { code: "resource_missing" }),
    );

    const result = await deliver("charge.dispute.closed", dispute("won"));

    expect(result.handled).toBe(true);
    const records = rpcCalls("record_stripe_payment_state");
    expect(records).toHaveLength(2);
    expect(records[0][1]).toMatchObject({ p_entitlement_status: "paused" });
    expect(records[1][1]).toMatchObject({ p_state: "cleared", p_entitlement_status: "active" });
    expect(rpcCalls("apply_stripe_subscription_state")).toHaveLength(0);
  });

  it("pour une ligne sans abonnement Stripe, garde la déduction par la date de fin en base", async () => {
    stubDatabase({ current_period_end: "2099-01-01T00:00:00.000Z", stripe_subscription_id: null });

    await deliver("charge.dispute.closed", dispute("warning_closed"));

    expect(rpcCalls("record_stripe_payment_state")[0][1]).toMatchObject({
      p_state: "cleared",
      p_entitlement_status: "active",
    });
    expect(mocks.subscriptionsRetrieve).not.toHaveBeenCalled();
  });
});

describe("mode réel ou test, et interrupteur de vente (C2, C3 du 14/11)", () => {
  beforeEach(() => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_sync");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_sync");
    vi.stubEnv("STRIPE_ANALYSIS_PRICE_ID", "price_a");
    vi.stubEnv("STRIPE_ANALYSIS_LEGACY_PRICE_IDS", "");
    vi.stubEnv("STRIPE_ANALYSIS_SALES_OPEN", "");
    mocks.rpc.mockReset();
    mocks.from.mockReset();
    mocks.constructEvent.mockReset();
    mocks.subscriptionsRetrieve.mockReset();
    mocks.from.mockImplementation((table: string) =>
      tableAnswer({
        data: table === "stripe_webhook_events" ? { processing_status: "processed" } : [],
        error: null,
      }),
    );
    vi.restoreAllMocks();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  function deliverInMode(livemode: boolean, object: unknown) {
    mocks.constructEvent.mockReturnValue({
      id: `evt_mode_${livemode}`,
      type: "customer.subscription.updated",
      created: 1_800_000_500,
      livemode,
      data: { object },
    });
    return handleStripeWebhook({ payload: "{}", signature: "sig", reportFailedRefund: vi.fn() });
  }

  it("refuse en 400 un événement réel reçu avec une clé de test, sans le journaliser ni le traiter", async () => {
    stubRpc({ applied: true, reason: "applied" });
    mocks.subscriptionsRetrieve.mockResolvedValue(subscription({ status: "active" }));

    await expect(deliverInMode(true, subscription({ status: "active" }))).rejects.toMatchObject({
      name: "StripeEventModeMismatchError",
      status: 400,
    });

    expect(mocks.rpc).not.toHaveBeenCalled();
    expect(mocks.subscriptionsRetrieve).not.toHaveBeenCalled();
  });

  it("refuse en 400 un événement de test reçu avec une clé réelle", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_sync");
    stubRpc({ applied: true, reason: "applied" });

    await expect(deliverInMode(false, subscription({ status: "active" }))).rejects.toMatchObject({
      name: "StripeEventModeMismatchError",
      status: 400,
    });

    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("traite un événement du même mode que la clé (réel avec réel)", async () => {
    vi.stubEnv("STRIPE_SECRET_KEY", "rk_live_sync");
    stubRpc({ applied: true, reason: "applied" });
    mocks.subscriptionsRetrieve.mockResolvedValue(subscription({ status: "active" }));

    const result = await deliverInMode(true, subscription({ status: "active" }));

    expect(result.handled).toBe(true);
    expect(rpcCalls("begin_stripe_webhook_event")[0][1]).toMatchObject({ p_livemode: true });
  });

  it("vente fermée : le Price reste reconnu et l'abonné garde l'offre Analyse", async () => {
    vi.stubEnv("STRIPE_ANALYSIS_SALES_OPEN", "false");
    stubRpc({ applied: true, reason: "applied" });
    mocks.subscriptionsRetrieve.mockResolvedValue(subscription({ status: "active" }));

    const result = await deliverInMode(false, subscription({ status: "active" }));

    expect(result.handled).toBe(true);
    expect(rpcCalls("apply_stripe_subscription_state")[0][1]).toMatchObject({
      p_plan_code: "analyse",
      p_status: "active",
      p_user_id: USER_ID,
    });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  getUserById: vi.fn(),
  constructEvent: vi.fn(),
  subscriptionsRetrieve: vi.fn(),
  sendResendEmail: vi.fn(),
  resolveConfig: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: mocks.rpc,
    from: mocks.from,
    auth: { admin: { getUserById: mocks.getUserById } },
  },
}));
vi.mock("stripe", () => ({
  default: class FakeStripe {
    webhooks = { constructEvent: mocks.constructEvent };
    subscriptions = { retrieve: mocks.subscriptionsRetrieve, update: vi.fn() };
    paymentMethods = { retrieve: vi.fn() };
    customers = { retrieve: vi.fn() };
  },
}));
vi.mock("@/lib/email-alerts", () => ({
  resolveTransactionalEmailConfig: mocks.resolveConfig,
  sendResendEmail: mocks.sendResendEmail,
}));
vi.mock("@/lib/commercial-acceptance", () => ({
  recordCommercialAcceptance: vi.fn(),
  sendCommercialConfirmation: vi.fn(),
}));

import type Stripe from "stripe";
import { cancellationNoticeKind, handleStripeWebhook } from "@/lib/billing";
import { REVOCATION_CANCELLATION_COMMENTS } from "@/lib/billing-revocation";

const rpcCalls = (name: string) => mocks.rpc.mock.calls.filter(([called]) => called === name);

/** `from()` of the journal and of the payment lifecycle: chainable and awaitable. */
function tableAnswer(result: { data: unknown; error: unknown }) {
  const query: Record<string, unknown> = {};
  for (const method of ["select", "eq", "limit"]) query[method] = () => query;
  query.maybeSingle = () => Promise.resolve(result);
  query.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return query;
}

const USER_ID = "11111111-1111-4111-8111-111111111111";
// 2030-03-17T17:46:40Z
const PERIOD_END = 1_900_000_000;
const REQUESTED_AT = 1_800_000_400;

function subscription(overrides: Partial<Stripe.Subscription> = {}): Stripe.Subscription {
  return {
    id: "sub_1",
    object: "subscription",
    status: "active",
    customer: "cus_1",
    metadata: { user_id: USER_ID },
    created: 1_790_000_000,
    cancel_at_period_end: false,
    cancel_at: null,
    canceled_at: null,
    ended_at: null,
    trial_end: null,
    cancellation_details: null,
    items: { data: [{ current_period_end: PERIOD_END, price: { id: "price_a" } }] },
    ...overrides,
  } as unknown as Stripe.Subscription;
}

const scheduled = (overrides: Partial<Stripe.Subscription> = {}) =>
  subscription({
    cancel_at_period_end: true,
    cancel_at: PERIOD_END,
    canceled_at: REQUESTED_AT,
    ...overrides,
  });

const OPEN_ACCESS_EFFECT =
  "Votre contrat prend fin le 17 mars 2030, à la fin de la période en cours : votre accès Analyse reste ouvert jusqu’à cette date, puis l’abonnement n’est pas renouvelé.";
const SUSPENDED_ACCESS_EFFECT =
  "Votre contrat prend fin le 17 mars 2030, à la fin de la période en cours, et l’abonnement n’est pas renouvelé. Aucun prélèvement n’aura lieu d’ici là. Votre accès Analyse reste suspendu tant que la contestation du paiement auprès de votre banque est en cours.";
const COLLECTION_PAUSED_EFFECT =
  "Votre contrat prend fin le 17 mars 2030, à la fin de la période en cours, et l’abonnement n’est pas renouvelé. Aucun prélèvement n’aura lieu d’ici là. Votre accès Analyse est actuellement suspendu.";
const PAYMENT_PENDING_EFFECT =
  "Votre contrat prend fin le 17 mars 2030, à la fin de la période en cours, et l’abonnement n’est pas renouvelé. Votre accès Analyse reste suspendu tant que le paiement en attente n’est pas réglé.";

/**
 * Réponse de `stripe_payment_lifecycle` (lignes `disputed` du compte) ; le journal des événements
 * répond « traité ».
 */
function disputeRead(answer: () => { data: unknown; error: unknown }) {
  mocks.from.mockImplementation((table: string) =>
    tableAnswer(
      table === "stripe_payment_lifecycle"
        ? answer()
        : {
            data: table === "stripe_webhook_events" ? { processing_status: "processed" } : [],
            error: null,
          },
    ),
  );
}

/** Un paiement du compte est contesté auprès de la banque (`stripe_payment_lifecycle`). */
function openDispute() {
  disputeRead(() => ({ data: [{ payment_intent_id: "pi_disputed" }], error: null }));
}

let eventCounter = 0;
/**
 * Stripe event ids already seen: the journal answers `false` for a replayed one, unless its last
 * pass failed (`begin_stripe_webhook_event` takes a failed event again).
 */
let seenEvents = new Set<string>();

function stubRpc() {
  mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === "begin_stripe_webhook_event") {
      const id = String(args.p_event_id);
      const isNew = !seenEvents.has(id);
      seenEvents.add(id);
      return { data: isNew, error: null };
    }
    if (name === "complete_stripe_webhook_event" && args.p_processing_status === "failed") {
      seenEvents.delete(String(args.p_event_id));
    }
    if (name === "apply_stripe_subscription_state") {
      return { data: [{ applied: true, reason: "applied" }], error: null };
    }
    return { data: null, error: null };
  });
}

function deliver(
  type: string,
  object: Stripe.Subscription,
  options: { previous?: Partial<Stripe.Subscription>; id?: string; created?: number } = {},
) {
  eventCounter += 1;
  const id = options.id ?? `evt_${eventCounter}`;
  mocks.constructEvent.mockReturnValue({
    id,
    type,
    created: options.created ?? 1_800_000_500,
    livemode: false,
    data: { object, ...(options.previous ? { previous_attributes: options.previous } : {}) },
  });
  return handleStripeWebhook({ payload: "{}", signature: "sig" });
}

describe("confirmation de résiliation par email", () => {
  beforeEach(() => {
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_cancel");
    vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_cancel");
    vi.stubEnv("STRIPE_ANALYSIS_PRICE_ID", "price_a");
    vi.clearAllMocks();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    seenEvents = new Set();
    stubRpc();
    mocks.from.mockImplementation((table: string) =>
      tableAnswer({
        data: table === "stripe_webhook_events" ? { processing_status: "processed" } : [],
        error: null,
      }),
    );
    mocks.resolveConfig.mockReturnValue({
      configured: true,
      apiKey: "re_test",
      from: "Immojudis <alertes@immojudis.test>",
      appUrl: "https://immojudis.test",
    });
    mocks.getUserById.mockResolvedValue({
      data: { user: { email: "abonne@example.test" } },
      error: null,
    });
    mocks.sendResendEmail.mockResolvedValue({ id: "email_1" });
  });

  it("envoie un email quand l'annulation en fin de période est programmée", async () => {
    mocks.subscriptionsRetrieve.mockResolvedValue(scheduled());

    const result = await deliver("customer.subscription.updated", scheduled(), {
      previous: { cancel_at_period_end: false },
    });

    expect(result.handled).toBe(true);
    expect(mocks.sendResendEmail).toHaveBeenCalledTimes(1);
    const call = mocks.sendResendEmail.mock.calls[0]![0];
    expect(call.idempotencyKey).toBe(`immojudis-cancellation-confirmation-sub_1-${REQUESTED_AT}`);
    expect(call.message).toMatchObject({
      to: "abonne@example.test",
      subject: "Confirmation de votre résiliation",
    });
    expect(call.message.text).toContain("bien reçu votre demande de résiliation");
    expect(call.message.text).toContain("17 mars 2030");
    expect(call.message.text).toContain(OPEN_ACCESS_EFFECT);
    expect(call.message.text).not.toContain("suspendu");
    expect(call.message.text).toContain("Votre compte Découverte et vos données restent");
  });

  describe("pendant une contestation bancaire", () => {
    beforeEach(() => {
      vi.spyOn(console, "warn").mockImplementation(() => undefined);
      openDispute();
    });

    it("annonce l'accès suspendu, pas un accès ouvert jusqu'à la fin du contrat", async () => {
      mocks.subscriptionsRetrieve.mockResolvedValue(scheduled());

      const result = await deliver("customer.subscription.updated", scheduled(), {
        previous: { cancel_at_period_end: false },
      });

      expect(result.handled).toBe(true);
      // Le texte suit l'état écrit en base : accès suspendu.
      expect(rpcCalls("apply_stripe_subscription_state")[0]![1]).toMatchObject({
        p_status: "paused",
      });
      expect(mocks.sendResendEmail).toHaveBeenCalledTimes(1);
      const call = mocks.sendResendEmail.mock.calls[0]![0];
      expect(call.idempotencyKey).toBe(`immojudis-cancellation-confirmation-sub_1-${REQUESTED_AT}`);
      expect(call.message.text).toContain(SUSPENDED_ACCESS_EFFECT);
      expect(call.message.html).toContain(SUSPENDED_ACCESS_EFFECT);
      expect(call.message.text).not.toContain("reste ouvert");
      expect(call.message.html).not.toContain("reste ouvert");
      expect(call.message.text).toContain("bien reçu votre demande de résiliation");
      expect(call.message.text).toContain("Votre compte Découverte et vos données restent");
    });

    it("n'ajoute pas la phrase de l'essai, déjà couverte par « aucun prélèvement »", async () => {
      const trialing = scheduled({ status: "trialing", trial_end: PERIOD_END });
      mocks.subscriptionsRetrieve.mockResolvedValue(trialing);

      await deliver("customer.subscription.updated", trialing, {
        previous: { cancel_at_period_end: false },
      });

      const text = mocks.sendResendEmail.mock.calls[0]![0].message.text as string;
      expect(text).toContain(SUSPENDED_ACCESS_EFFECT);
      expect(text).not.toContain("essai gratuit");
    });

    it("parle de la contestation, pas du paiement en attente, pour un abonnement impayé", async () => {
      const unpaid = scheduled({ status: "unpaid" });
      mocks.subscriptionsRetrieve.mockResolvedValue(unpaid);

      await deliver("customer.subscription.updated", unpaid, {
        previous: { cancel_at_period_end: false },
      });

      const text = mocks.sendResendEmail.mock.calls[0]![0].message.text as string;
      expect(text).toContain(SUSPENDED_ACCESS_EFFECT);
      expect(text).not.toContain("paiement en attente");
    });

    it("parle de la contestation quand l'encaissement est suspendu pour elle", async () => {
      const paused = scheduled({
        pause_collection: { behavior: "void", resumes_at: null },
        metadata: { user_id: USER_ID, immojudis_dispute_pause: "dp_1" },
      });
      mocks.subscriptionsRetrieve.mockResolvedValue(paused);

      await deliver("customer.subscription.updated", paused, {
        previous: { cancel_at_period_end: false },
      });

      const text = mocks.sendResendEmail.mock.calls[0]![0].message.text as string;
      expect(text).toContain(SUSPENDED_ACCESS_EFFECT);
    });
  });

  it.each(["active", "trialing"] as const)(
    "annonce une phrase neutre quand l'encaissement d'un abonnement %s est suspendu à la main, sans litige",
    async (status) => {
      const pausedByHand = scheduled({
        status,
        pause_collection: { behavior: "void", resumes_at: null },
      });
      mocks.subscriptionsRetrieve.mockResolvedValue(pausedByHand);

      const result = await deliver("customer.subscription.updated", pausedByHand, {
        previous: { cancel_at_period_end: false },
      });

      expect(result.handled).toBe(true);
      expect(rpcCalls("apply_stripe_subscription_state")[0]![1]).toMatchObject({
        p_status: "paused",
      });
      expect(mocks.sendResendEmail).toHaveBeenCalledTimes(1);
      const { text, html } = mocks.sendResendEmail.mock.calls[0]![0].message;
      expect(text).toContain(COLLECTION_PAUSED_EFFECT);
      expect(html).toContain(COLLECTION_PAUSED_EFFECT);
      expect(text).not.toContain("contestation");
      expect(text).not.toContain("paiement en attente");
      expect(text).not.toContain("reste ouvert");
    },
  );

  it.each(["past_due", "unpaid"] as const)(
    "ne promet aucun arrêt des prélèvements pour un abonnement %s suspendu à la main : paiement en attente",
    async (status) => {
      // Les relances d'une facture déjà ouverte peuvent continuer malgré la suspension.
      const pausedByHand = scheduled({
        status,
        pause_collection: { behavior: "void", resumes_at: null },
      });
      mocks.subscriptionsRetrieve.mockResolvedValue(pausedByHand);

      await deliver("customer.subscription.updated", pausedByHand, {
        previous: { cancel_at_period_end: false },
      });

      expect(rpcCalls("apply_stripe_subscription_state")[0]![1]).toMatchObject({
        p_status: "paused",
      });
      expect(mocks.sendResendEmail).toHaveBeenCalledTimes(1);
      const { text, html } = mocks.sendResendEmail.mock.calls[0]![0].message;
      expect(text).toContain(PAYMENT_PENDING_EFFECT);
      expect(html).toContain(PAYMENT_PENDING_EFFECT);
      expect(text).not.toContain("Aucun prélèvement");
      expect(text).not.toContain("contestation");
    },
  );

  it("annonce l'accès suspendu jusqu'au paiement pour un abonnement impayé sans litige", async () => {
    const unpaid = scheduled({ status: "unpaid" });
    mocks.subscriptionsRetrieve.mockResolvedValue(unpaid);

    const result = await deliver("customer.subscription.updated", unpaid, {
      previous: { cancel_at_period_end: false },
    });

    expect(result.handled).toBe(true);
    expect(rpcCalls("apply_stripe_subscription_state")[0]![1]).toMatchObject({
      p_status: "paused",
    });
    expect(mocks.sendResendEmail).toHaveBeenCalledTimes(1);
    const { text, html } = mocks.sendResendEmail.mock.calls[0]![0].message;
    expect(text).toContain(PAYMENT_PENDING_EFFECT);
    expect(html).toContain(PAYMENT_PENDING_EFFECT);
    expect(text).not.toContain("reste ouvert");
    expect(text).not.toContain("contestation");
  });

  it("fait échouer l'événement sans email quand la lecture du litige échoue, puis confirme au rejeu", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    let reads = 0;
    disputeRead(() =>
      ++reads === 1
        ? { data: null, error: { message: "dispute read failed" } }
        : { data: [{ payment_intent_id: "pi_disputed" }], error: null },
    );
    mocks.subscriptionsRetrieve.mockResolvedValue(scheduled());
    const event = { id: "evt_cancel_read", previous: { cancel_at_period_end: false } };

    await expect(deliver("customer.subscription.updated", scheduled(), event)).rejects.toThrow(
      "dispute read failed",
    );
    expect(mocks.sendResendEmail).not.toHaveBeenCalled();
    expect(rpcCalls("complete_stripe_webhook_event").at(-1)?.[1]).toMatchObject({
      p_processing_status: "failed",
    });

    const replay = await deliver("customer.subscription.updated", scheduled(), event);

    expect(replay.handled).toBe(true);
    expect(replay.duplicate).toBeUndefined();
    expect(mocks.sendResendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendResendEmail.mock.calls[0]![0].message.text).toContain(SUSPENDED_ACCESS_EFFECT);
  });

  it("n'envoie qu'un email quand le même événement est rejoué", async () => {
    mocks.subscriptionsRetrieve.mockResolvedValue(scheduled());

    const first = await deliver("customer.subscription.updated", scheduled(), {
      id: "evt_cancel",
      previous: { cancel_at_period_end: false },
    });
    const replay = await deliver("customer.subscription.updated", scheduled(), {
      id: "evt_cancel",
      previous: { cancel_at_period_end: false },
    });

    expect(first.duplicate).toBeUndefined();
    expect(replay).toMatchObject({ handled: true, duplicate: true });
    expect(mocks.sendResendEmail).toHaveBeenCalledTimes(1);
  });

  it("n'envoie rien pour les autres événements de la même résiliation", async () => {
    mocks.subscriptionsRetrieve.mockResolvedValue(scheduled());

    // Another attribute changed while the cancellation was already scheduled.
    await deliver("customer.subscription.updated", scheduled(), {
      previous: { cancel_at: null },
    });
    // The subscription finally ends at the period end.
    await deliver("customer.subscription.deleted", scheduled({ status: "canceled" }));

    expect(mocks.sendResendEmail).not.toHaveBeenCalled();
  });

  it("n'envoie rien tant que l'abonnement n'est pas résilié", async () => {
    mocks.subscriptionsRetrieve.mockResolvedValue(subscription());

    await deliver("customer.subscription.updated", subscription(), {
      previous: { status: "trialing" },
    });
    await deliver("customer.subscription.created", subscription());

    expect(mocks.sendResendEmail).not.toHaveBeenCalled();
  });

  it("n'envoie rien si la résiliation programmée a été annulée entre-temps", async () => {
    mocks.subscriptionsRetrieve.mockResolvedValue(subscription());

    await deliver("customer.subscription.updated", scheduled(), {
      previous: { cancel_at_period_end: false },
    });

    expect(mocks.sendResendEmail).not.toHaveBeenCalled();
  });

  it("confirme une résiliation immédiate, avec la date de fin déjà passée", async () => {
    const canceled = subscription({
      status: "canceled",
      canceled_at: REQUESTED_AT,
      ended_at: REQUESTED_AT,
      cancellation_details: { reason: "cancellation_requested" } as never,
    });
    mocks.subscriptionsRetrieve.mockResolvedValue(canceled);

    await deliver("customer.subscription.deleted", canceled);

    expect(mocks.sendResendEmail).toHaveBeenCalledTimes(1);
    expect(mocks.sendResendEmail.mock.calls[0]![0].message.text).toContain("a pris fin le");
  });

  it.each([
    ["un remboursement", REVOCATION_CANCELLATION_COMMENTS.refund],
    ["un litige perdu", REVOCATION_CANCELLATION_COMMENTS.disputeLost],
  ])(
    "ne confirme pas comme une demande du client la résiliation qui suit %s",
    async (_label, comment) => {
      const canceled = subscription({
        status: "canceled",
        canceled_at: REQUESTED_AT,
        ended_at: REQUESTED_AT,
        cancellation_details: { reason: "cancellation_requested", comment, feedback: null },
      });
      mocks.subscriptionsRetrieve.mockResolvedValue(canceled);

      const result = await deliver("customer.subscription.deleted", canceled);

      expect(result.handled).toBe(true);
      expect(rpcCalls("apply_stripe_subscription_state")[0]![1]).toMatchObject({
        p_status: "cancelled",
      });
      expect(mocks.sendResendEmail).not.toHaveBeenCalled();
    },
  );

  it("confirme toujours la résiliation demandée par le client avec son propre commentaire", async () => {
    const canceled = subscription({
      status: "canceled",
      canceled_at: REQUESTED_AT,
      ended_at: REQUESTED_AT,
      cancellation_details: {
        reason: "cancellation_requested",
        comment: "Je n'en ai plus besoin",
        feedback: "unused",
      },
    });
    mocks.subscriptionsRetrieve.mockResolvedValue(canceled);

    await deliver("customer.subscription.deleted", canceled);

    expect(mocks.sendResendEmail).toHaveBeenCalledTimes(1);
  });

  it("ne présente pas comme une résiliation un abonnement coupé pour impayé", async () => {
    const canceled = subscription({
      status: "canceled",
      ended_at: REQUESTED_AT,
      cancellation_details: { reason: "payment_failed" } as never,
    });
    mocks.subscriptionsRetrieve.mockResolvedValue(canceled);

    await deliver("customer.subscription.deleted", canceled);

    expect(mocks.sendResendEmail).not.toHaveBeenCalled();
  });

  it("ne fait pas échouer le webhook quand l'envoi échoue", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.subscriptionsRetrieve.mockResolvedValue(scheduled());
    mocks.sendResendEmail.mockRejectedValue(new Error("resend down"));

    const result = await deliver("customer.subscription.updated", scheduled(), {
      previous: { cancel_at_period_end: false },
    });

    expect(result.handled).toBe(true);
    const completion = mocks.rpc.mock.calls.filter(
      ([name]) => name === "complete_stripe_webhook_event",
    );
    expect(completion.at(-1)?.[1]).toMatchObject({ p_processing_status: "processed" });
  });

  it("n'envoie rien quand Resend n'est pas configuré", async () => {
    mocks.resolveConfig.mockReturnValue({ configured: false });
    mocks.subscriptionsRetrieve.mockResolvedValue(scheduled());

    const result = await deliver("customer.subscription.updated", scheduled(), {
      previous: { cancel_at_period_end: false },
    });

    expect(result.handled).toBe(true);
    expect(mocks.sendResendEmail).not.toHaveBeenCalled();
  });

  it("précise qu'aucun montant n'est prélevé quand la résiliation intervient pendant l'essai", async () => {
    const trialing = scheduled({ status: "trialing", trial_end: PERIOD_END });
    mocks.subscriptionsRetrieve.mockResolvedValue(trialing);

    await deliver("customer.subscription.updated", trialing, {
      previous: { cancel_at_period_end: false },
    });

    expect(mocks.sendResendEmail.mock.calls[0]![0].message.text).toContain(
      "aucun montant ne sera prélevé",
    );
  });
});

describe("cancellationNoticeKind", () => {
  it("ne retient qu'un passage de cancel_at_period_end de faux à vrai", () => {
    const base = { payloadSubscription: scheduled(), current: scheduled() };
    expect(
      cancellationNoticeKind({
        ...base,
        eventType: "customer.subscription.updated",
        previousAttributes: { cancel_at_period_end: false },
      }),
    ).toBe("scheduled");
    expect(
      cancellationNoticeKind({
        ...base,
        eventType: "customer.subscription.updated",
        previousAttributes: {},
      }),
    ).toBeNull();
    expect(
      cancellationNoticeKind({ ...base, eventType: "customer.subscription.updated" }),
    ).toBeNull();
    expect(cancellationNoticeKind({ ...base, eventType: "invoice.payment_failed" })).toBeNull();
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(),
  from: vi.fn(),
  constructEvent: vi.fn(),
  subscriptionsRetrieve: vi.fn(),
  subscriptionsUpdate: vi.fn(),
  subscriptionsCancel: vi.fn(),
  subscriptionsResume: vi.fn(),
  subscriptionsList: vi.fn(),
  invoicesList: vi.fn(),
  invoicesUpdate: vi.fn(),
  invoicesVoid: vi.fn(),
  invoicesFinalize: vi.fn(),
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { rpc: mocks.rpc, from: mocks.from },
}));
vi.mock("stripe", () => ({
  default: class FakeStripe {
    webhooks = { constructEvent: mocks.constructEvent };
    subscriptions = {
      retrieve: mocks.subscriptionsRetrieve,
      update: mocks.subscriptionsUpdate,
      cancel: mocks.subscriptionsCancel,
      resume: mocks.subscriptionsResume,
      list: mocks.subscriptionsList,
    };
    invoices = {
      list: mocks.invoicesList,
      update: mocks.invoicesUpdate,
      voidInvoice: mocks.invoicesVoid,
      finalizeInvoice: mocks.invoicesFinalize,
    };
    charges = { retrieve: vi.fn() };
    // Objet du paiement relu avant de toucher l'abonnement : ces paiements sont des abonnements.
    paymentIntents = { retrieve: vi.fn(async () => ({ metadata: {} })) };
    paymentMethods = { retrieve: vi.fn() };
    customers = { retrieve: vi.fn() };
  },
}));
vi.mock("@/lib/commercial-acceptance", () => ({
  recordCommercialAcceptance: vi.fn(),
  sendCommercialConfirmation: vi.fn(),
}));

import { handleStripeWebhook } from "@/lib/billing";
import { REVOCATION_CANCELLATION_COMMENTS } from "@/lib/billing-revocation";
import { expandedInvoice, invoicePayment } from "@/test/stripe-subscription-fixtures";

/**
 * Suspension des prélèvements pendant la contestation d'un paiement de l'abonnement, et reprise à sa
 * clôture en faveur du compte. Stripe est simulé avec un état (abonnement, factures) que les appels
 * modifient : chaque décision du code se prend sur l'état relu, comme en vrai.
 */

const USER_ID = "11111111-1111-4111-8111-111111111111";
const PERIOD_END = 1_900_000_000;
const ROW = {
  current_period_end: "2026-12-01T00:00:00.000Z",
  stripe_subscription_id: "sub_live",
  stripe_event_created: 1_800_000_900,
};
const PAUSED = { behavior: "void", resumes_at: null } as const;

type Metadata = Record<string, string>;
type SubscriptionState = Record<string, unknown> & {
  status: string;
  metadata: Metadata;
  pause_collection: { behavior: string; resumes_at: null } | null;
};
type InvoiceState = {
  id: string;
  subscription: string;
  status: "draft" | "open";
  auto_advance: boolean;
  metadata: Metadata;
};

let stripeSubscription: SubscriptionState | null;
let invoices: InvoiceState[];
let row: Record<string, unknown> | null;
/** Lignes `disputed` du compte, relues à chaque contrôle d'un litige ouvert. */
let openDisputeRows: () => unknown[];
/** Ligne du paiement contesté lue par son identifiant, si la base le connaît déjà. */
let recordedPayment: { stripe_subscription_id: string | null } | null;
/** État que la base retient après `record_stripe_payment_state` (par défaut celui de l'événement). */
let effectiveState: string | null;
/** Événements déjà journalisés : la base reprend un événement dont le dernier passage a échoué. */
let seenEvents: Set<string>;

function liveSubscription(overrides: Partial<SubscriptionState> = {}): SubscriptionState {
  return {
    id: "sub_live",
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
    pause_collection: null,
    items: {
      data: [
        {
          current_period_start: 1_800_000_000,
          current_period_end: PERIOD_END,
          price: { id: "price_a", unit_amount: 5_900 },
        },
      ],
    },
    ...overrides,
  };
}

/** Abonnement suspendu par nous pour le litige `dp_1`. */
const pausedForDispute = (overrides: Partial<SubscriptionState> = {}) =>
  liveSubscription({
    pause_collection: PAUSED,
    metadata: { user_id: USER_ID, immojudis_dispute_pause: "dp_1" },
    ...overrides,
  });

const invoice = (overrides: Partial<InvoiceState> = {}): InvoiceState => ({
  id: "in_1",
  subscription: "sub_live",
  status: "open",
  auto_advance: true,
  metadata: {},
  ...overrides,
});
const heldInvoice = (overrides: Partial<InvoiceState> = {}) =>
  invoice({ auto_advance: false, metadata: { immojudis_dispute_hold: "dp_1" }, ...overrides });

/** Une clé vide retire la métadonnée, comme chez Stripe. */
function mergeMetadata(current: Metadata, update: Metadata): Metadata {
  const next = { ...current };
  for (const [key, value] of Object.entries(update)) {
    if (value === "") delete next[key];
    else next[key] = value;
  }
  return next;
}

const missing = () =>
  Object.assign(new Error("No such subscription"), { code: "resource_missing" });

function tableAnswer(result: { data: unknown; error: unknown }) {
  const query: Record<string, unknown> = {};
  for (const method of ["select", "eq", "limit"]) query[method] = () => query;
  query.maybeSingle = () => Promise.resolve(result);
  query.then = (resolve: (value: unknown) => unknown) => Promise.resolve(result).then(resolve);
  return query;
}

const rpcCalls = (name: string) => mocks.rpc.mock.calls.filter(([called]) => called === name);
const rpcOrder = (name: string) =>
  mocks.rpc.mock.invocationCallOrder[
    mocks.rpc.mock.calls.findIndex(([called]) => called === name)
  ]!;
const completionStatus = () =>
  rpcCalls("complete_stripe_webhook_event").at(-1)?.[1]?.p_processing_status;
const appliedState = () => rpcCalls("apply_stripe_subscription_state").at(-1)?.[1];

function deliver(
  type: "charge.dispute.created" | "charge.dispute.closed",
  status: string,
  { id = type === "charge.dispute.created" ? "evt_open" : "evt_close", disputeId = "dp_1" } = {},
) {
  mocks.constructEvent.mockReturnValue({
    id,
    type,
    created: 1_800_000_500,
    livemode: false,
    data: {
      object: {
        id: disputeId,
        status,
        charge: {
          id: "ch_1",
          payment_intent: "pi_1",
          customer: "cus_1",
          metadata: { user_id: USER_ID },
        },
      },
    },
  });
  return handleStripeWebhook({ payload: "{}", signature: "sig", reportFailedRefund: vi.fn() });
}

const pauseCall = (disputeId = "dp_1") => [
  "sub_live",
  { pause_collection: { behavior: "void" }, metadata: { immojudis_dispute_pause: disputeId } },
];
const liftCall = () => [
  "sub_live",
  { pause_collection: "", metadata: { immojudis_dispute_pause: "" } },
];
const holdCall = (invoiceId: string, disputeId = "dp_1") => [
  invoiceId,
  { auto_advance: false, metadata: { immojudis_dispute_hold: disputeId } },
];
const releaseCall = (invoiceId: string) => [
  invoiceId,
  { auto_advance: true, metadata: { immojudis_dispute_hold: "" } },
];

beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_dispute");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_dispute");
  vi.stubEnv("STRIPE_ANALYSIS_PRICE_ID", "price_a");
  vi.stubEnv("STRIPE_ANALYSIS_LEGACY_PRICE_IDS", "");
  vi.spyOn(console, "info").mockImplementation(() => undefined);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);

  stripeSubscription = liveSubscription();
  invoices = [];
  row = ROW;
  openDisputeRows = () => [];
  effectiveState = null;
  seenEvents = new Set();

  recordedPayment = null;

  mocks.from.mockImplementation((table: string) => {
    if (table === "stripe_payment_lifecycle") {
      const query = tableAnswer({ data: recordedPayment, error: null });
      // Lu seulement quand la requête est une liste : un test compte ces lectures.
      query.then = (resolve: (value: unknown) => unknown) =>
        Promise.resolve({ data: openDisputeRows(), error: null }).then(resolve);
      return query;
    }
    return tableAnswer({
      data:
        table === "stripe_webhook_events"
          ? { processing_status: "processed" }
          : table === "user_subscriptions"
            ? row
            : [],
      error: null,
    });
  });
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
    if (name === "record_stripe_payment_state") {
      return {
        data: [
          {
            recorded: true,
            entitlement_updated: true,
            effective_state: effectiveState ?? args.p_state,
          },
        ],
        error: null,
      };
    }
    if (name === "apply_stripe_subscription_state") {
      return { data: [{ applied: true, reason: "applied" }], error: null };
    }
    return { data: null, error: null };
  });

  mocks.subscriptionsRetrieve.mockImplementation(async () => {
    if (!stripeSubscription) throw missing();
    return structuredClone(stripeSubscription);
  });
  mocks.subscriptionsList.mockResolvedValue({ data: [], has_more: false });
  mocks.subscriptionsUpdate.mockImplementation(
    async (
      _id: string,
      params: { pause_collection?: "" | { behavior: string }; metadata?: Metadata },
    ) => {
      if (!stripeSubscription) throw missing();
      if (params.pause_collection !== undefined) {
        stripeSubscription.pause_collection =
          params.pause_collection === ""
            ? null
            : { behavior: params.pause_collection.behavior, resumes_at: null };
      }
      if (params.metadata) {
        stripeSubscription.metadata = mergeMetadata(stripeSubscription.metadata, params.metadata);
      }
      return structuredClone(stripeSubscription);
    },
  );
  mocks.subscriptionsCancel.mockImplementation(async () => {
    if (!stripeSubscription) throw missing();
    stripeSubscription.status = "canceled";
    return structuredClone(stripeSubscription);
  });
  // Sans le filtre `subscription`, Stripe renverrait les factures de tous les clients : le simulacre
  // refuse une liste sans lui ou sans statut.
  mocks.invoicesList.mockImplementation(
    async ({ subscription, status }: { subscription?: string; status?: string }) => {
      if (!subscription || !status) throw new Error("invoices.list without its filters");
      return {
        data: structuredClone(
          invoices.filter((item) => item.subscription === subscription && item.status === status),
        ),
        has_more: false,
      };
    },
  );
  mocks.invoicesUpdate.mockImplementation(
    async (id: string, params: { auto_advance?: boolean; metadata?: Metadata }) => {
      const target = invoices.find((item) => item.id === id)!;
      if (params.auto_advance !== undefined) target.auto_advance = params.auto_advance;
      if (params.metadata) target.metadata = mergeMetadata(target.metadata, params.metadata);
      return structuredClone(target);
    },
  );
});

describe("ouverture d'un litige : prélèvements suspendus chez Stripe", () => {
  beforeEach(() => {
    // La base retient le litige du paiement contesté.
    openDisputeRows = () => [{ stripe_subscription_id: null }];
  });

  it("pose la suspension après l'écriture en base, puis synchronise : la suspension seule garde la ligne en pause", async () => {
    // La synchronisation ne voit ici aucun litige en base : seule la suspension relue chez Stripe
    // peut mettre la ligne en pause (garde de `stripeSubscriptionPlanStatus`).
    openDisputeRows = () => [];

    const result = await deliver("charge.dispute.created", "needs_response");

    expect(result.handled).toBe(true);
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(...pauseCall());
    const updateOrder = mocks.subscriptionsUpdate.mock.invocationCallOrder[0]!;
    expect(rpcOrder("record_stripe_payment_state")).toBeLessThan(updateOrder);
    expect(updateOrder).toBeLessThan(rpcOrder("apply_stripe_subscription_state"));
    expect(appliedState()).toMatchObject({
      p_status: "paused",
      p_stripe_subscription_id: "sub_live",
      p_metadata: expect.objectContaining({ stripe_pause_dispute_id: "dp_1" }),
      // Datée du plus récent de l'événement et du dernier état appliqué en base.
      p_event_created: ROW.stripe_event_created,
    });
    expect(completionStatus()).toBe("processed");
    // Journal : identifiants techniques seulement.
    expect(console.info).toHaveBeenCalledWith("[billing] payment dispute opened: collection", {
      subscription: "sub_live",
      dispute: "dp_1",
      outcome: "suspended",
    });
  });

  it.each(["needs_response", "under_review", "warning_needs_response", "warning_under_review"])(
    "suspend aussi pour un litige %s (demande d'information comprise)",
    async (status) => {
      await deliver("charge.dispute.created", status);

      expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(...pauseCall());
    },
  );

  it.each(["trialing", "past_due", "unpaid"])(
    "suspend un abonnement %s, que Stripe peut encore prélever",
    async (status) => {
      stripeSubscription = liveSubscription({ status });

      await deliver("charge.dispute.created", "needs_response");

      expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(...pauseCall());
      expect(appliedState()).toMatchObject({ p_status: "paused" });
    },
  );

  it("relivraison, déjà suspendu par ce litige : rien n'est réécrit", async () => {
    stripeSubscription = pausedForDispute();

    const result = await deliver("charge.dispute.created", "needs_response");

    expect(result.handled).toBe(true);
    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    expect(completionStatus()).toBe("processed");
  });

  it("second litige, déjà suspendu par le premier : repère et factures retenues inchangés", async () => {
    stripeSubscription = pausedForDispute();
    invoices = [heldInvoice()];

    await deliver("charge.dispute.created", "needs_response", {
      id: "evt_open_2",
      disputeId: "dp_2",
    });

    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    expect(mocks.invoicesUpdate).not.toHaveBeenCalled();
    expect(stripeSubscription.metadata.immojudis_dispute_pause).toBe("dp_1");
    expect(appliedState()).toMatchObject({ p_status: "paused" });
  });

  it("suspension posée à la main : laissée telle quelle, factures retenues quand même", async () => {
    stripeSubscription = liveSubscription({ pause_collection: PAUSED });
    invoices = [invoice()];

    await deliver("charge.dispute.created", "needs_response");

    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("operator"), {
      subscription: "sub_live",
      dispute: "dp_1",
    });
    expect(mocks.invoicesUpdate).toHaveBeenCalledWith(...holdCall("in_1"));
    expect(appliedState()).toMatchObject({
      p_status: "paused",
      p_metadata: expect.objectContaining({ stripe_pause_dispute_id: null }),
    });
  });

  it("suspension refusée : l'accès est coupé d'abord, l'événement échoue, la relivraison refait la pose", async () => {
    mocks.subscriptionsUpdate.mockRejectedValueOnce(new Error("stripe refused"));

    await expect(deliver("charge.dispute.created", "needs_response")).rejects.toThrow(
      "stripe refused",
    );

    expect(rpcOrder("record_stripe_payment_state")).toBeLessThan(
      mocks.subscriptionsUpdate.mock.invocationCallOrder[0]!,
    );
    expect(rpcCalls("record_stripe_payment_state")[0]![1]).toMatchObject({
      p_state: "disputed",
      p_entitlement_status: "paused",
    });
    expect(completionStatus()).toBe("failed");
    expect(rpcCalls("apply_stripe_subscription_state")).toHaveLength(0);

    const replay = await deliver("charge.dispute.created", "needs_response");

    expect(replay.handled).toBe(true);
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledTimes(2);
    expect(mocks.subscriptionsUpdate.mock.calls[1]).toEqual(
      mocks.subscriptionsUpdate.mock.calls[0],
    );
    expect(mocks.subscriptionsUpdate.mock.calls[1]).toEqual(pauseCall());
    expect(completionStatus()).toBe("processed");
  });

  it("created relivré après la clôture du même paiement (état retenu : cleared) : rien chez Stripe", async () => {
    effectiveState = "cleared";

    const result = await deliver("charge.dispute.created", "needs_response");

    expect(result.handled).toBe(true);
    expect(mocks.subscriptionsRetrieve).not.toHaveBeenCalled();
    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    expect(mocks.invoicesList).not.toHaveBeenCalled();
  });

  it.each([
    ["ligne sans abonnement Stripe", () => (row = { ...ROW, stripe_subscription_id: null })],
    ["abonnement résilié", () => (stripeSubscription = liveSubscription({ status: "canceled" }))],
    ["abonnement introuvable (404)", () => (stripeSubscription = null)],
    [
      "premier paiement jamais confirmé",
      () => (stripeSubscription = liveSubscription({ status: "incomplete" })),
    ],
    [
      "abonnement au statut paused (fin d'essai sans moyen de paiement)",
      () => (stripeSubscription = liveSubscription({ status: "paused" })),
    ],
  ])("%s : rien n'est écrit chez Stripe, l'événement est traité", async (_label, arrange) => {
    arrange();

    const result = await deliver("charge.dispute.created", "needs_response");

    expect(result.handled).toBe(true);
    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    expect(mocks.invoicesList).not.toHaveBeenCalled();
    expect(completionStatus()).toBe("processed");
  });

  it("retient les relances d'un abonnement impayé : facture ouverte et brouillon, après la suspension", async () => {
    stripeSubscription = liveSubscription({ status: "past_due" });
    invoices = [
      invoice({ id: "in_1", status: "open" }),
      invoice({ id: "in_2", status: "draft" }),
      // Facture d'un autre client : jamais lue ni touchée.
      invoice({ id: "in_other", subscription: "sub_other" }),
    ];

    await deliver("charge.dispute.created", "needs_response");

    expect(mocks.invoicesList).toHaveBeenCalledWith({
      subscription: "sub_live",
      status: "draft",
      limit: 100,
    });
    expect(mocks.invoicesList).toHaveBeenCalledWith({
      subscription: "sub_live",
      status: "open",
      limit: 100,
    });
    expect(mocks.invoicesUpdate).toHaveBeenCalledTimes(2);
    expect(mocks.invoicesUpdate).toHaveBeenCalledWith(...holdCall("in_1"));
    expect(mocks.invoicesUpdate).toHaveBeenCalledWith(...holdCall("in_2"));
    expect(mocks.subscriptionsUpdate.mock.invocationCallOrder[0]!).toBeLessThan(
      Math.min(...mocks.invoicesUpdate.mock.invocationCallOrder),
    );
    expect(appliedState()).toMatchObject({ p_status: "paused" });
  });

  it("liste de factures tronquée : l'événement échoue et sera rejoué", async () => {
    mocks.invoicesList.mockResolvedValueOnce({ data: [], has_more: true });

    await expect(deliver("charge.dispute.created", "needs_response")).rejects.toThrow("truncated");
    expect(completionStatus()).toBe("failed");
  });

  it("retenue refusée : échec, puis la relivraison ne refait que la retenue", async () => {
    invoices = [invoice()];
    mocks.invoicesUpdate.mockRejectedValueOnce(new Error("invoice refused"));

    await expect(deliver("charge.dispute.created", "needs_response")).rejects.toThrow(
      "invoice refused",
    );
    expect(completionStatus()).toBe("failed");

    const replay = await deliver("charge.dispute.created", "needs_response");

    expect(replay.handled).toBe(true);
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.invoicesUpdate).toHaveBeenCalledTimes(2);
    expect(mocks.invoicesUpdate.mock.calls[1]).toEqual(holdCall("in_1"));
    expect(completionStatus()).toBe("processed");
  });

  it("facture déjà retenue (relances arrêtées) : rien à retenir", async () => {
    invoices = [invoice({ auto_advance: false })];

    await deliver("charge.dispute.created", "needs_response");

    expect(mocks.invoicesUpdate).not.toHaveBeenCalled();
  });
});

describe("clôture en faveur du compte : prélèvements repris", () => {
  it.each(["won", "warning_closed", "prevented"])(
    "litige %s : suspension levée avant la synchronisation, qui rouvre l'accès",
    async (status) => {
      stripeSubscription = pausedForDispute();

      const result = await deliver("charge.dispute.closed", status);

      expect(result.handled).toBe(true);
      expect(mocks.subscriptionsUpdate).toHaveBeenCalledTimes(1);
      expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(...liftCall());
      expect(mocks.subscriptionsUpdate.mock.invocationCallOrder[0]!).toBeLessThan(
        rpcOrder("apply_stripe_subscription_state"),
      );
      expect(appliedState()).toMatchObject({
        p_status: "active",
        p_metadata: expect.objectContaining({ stripe_pause_dispute_id: null }),
      });
      expect(mocks.subscriptionsResume).not.toHaveBeenCalled();
      expect(console.info).toHaveBeenCalledWith("[billing] payment dispute cleared: collection", {
        subscription: "sub_live",
        dispute: "dp_1",
        outcome: "resumed",
      });
    },
  );

  it("un autre litige du compte est ouvert : suspension et retenue déjà en place, rien n'est réécrit, l'accès reste suspendu", async () => {
    stripeSubscription = pausedForDispute();
    invoices = [heldInvoice()];
    openDisputeRows = () => [{ stripe_subscription_id: null }];

    await deliver("charge.dispute.closed", "won");

    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    expect(mocks.invoicesUpdate).not.toHaveBeenCalled();
    expect(appliedState()).toMatchObject({ p_status: "paused" });
    expect(console.info).toHaveBeenCalledWith("[billing] payment dispute cleared: collection", {
      subscription: "sub_live",
      dispute: "dp_1",
      outcome: "other_dispute_open",
    });
  });

  it("levée faite puis relâchement en échec pendant qu'un autre litige s'ouvre : la relivraison repose suspension et retenue", async () => {
    stripeSubscription = pausedForDispute({ status: "past_due" });
    invoices = [heldInvoice({ id: "in_1" }), heldInvoice({ id: "in_2" })];
    // Premier contrôle sans litige ouvert ; l'autre litige est en base pour toutes les lectures
    // suivantes.
    let reads = 0;
    openDisputeRows = () => (++reads === 1 ? [] : [{ stripe_subscription_id: null }]);
    const updateInvoice = mocks.invoicesUpdate.getMockImplementation()!;
    mocks.invoicesUpdate
      .mockImplementationOnce(updateInvoice)
      .mockRejectedValueOnce(new Error("invoice refused"));

    await expect(deliver("charge.dispute.closed", "won")).rejects.toThrow("invoice refused");
    expect(completionStatus()).toBe("failed");
    // Après ce premier passage : suspension levée, `in_1` relâchée, `in_2` encore retenue.
    expect(stripeSubscription.pause_collection).toBeNull();
    expect(invoices[0]).toMatchObject({ auto_advance: true });

    const replay = await deliver("charge.dispute.closed", "won");

    expect(replay.handled).toBe(true);
    expect(mocks.subscriptionsUpdate.mock.calls.at(-1)).toEqual(pauseCall());
    expect(stripeSubscription).toMatchObject({
      pause_collection: PAUSED,
      metadata: { immojudis_dispute_pause: "dp_1" },
    });
    for (const held of invoices) {
      expect(held).toMatchObject({
        auto_advance: false,
        metadata: { immojudis_dispute_hold: "dp_1" },
      });
    }
    expect(appliedState()).toMatchObject({ p_status: "paused" });
    expect(completionStatus()).toBe("processed");
  });

  it("clôture d'un second litige quand la suspension porte le repère du premier : levée", async () => {
    stripeSubscription = pausedForDispute();

    await deliver("charge.dispute.closed", "won", { id: "evt_close_2", disputeId: "dp_2" });

    expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(...liftCall());
    expect(stripeSubscription.pause_collection).toBeNull();
    expect(appliedState()).toMatchObject({ p_status: "active" });
  });

  it("repère resté dans les métadonnées sans suspension : rien à lever, aucun litige rattaché", async () => {
    stripeSubscription = liveSubscription({
      metadata: { user_id: USER_ID, immojudis_dispute_pause: "dp_1" },
    });

    await deliver("charge.dispute.closed", "won");

    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    expect(appliedState()).toMatchObject({
      p_status: "active",
      p_metadata: expect.objectContaining({ stripe_pause_dispute_id: null }),
    });
    expect(console.info).toHaveBeenCalledWith("[billing] payment dispute cleared: collection", {
      subscription: "sub_live",
      dispute: "dp_1",
      outcome: "nothing_to_resume",
    });
  });

  it("clôture livrée après un nouveau litige du même paiement (état retenu : disputed) : pas de second traitement d'ouverture", async () => {
    effectiveState = "disputed";
    openDisputeRows = () => [{ stripe_subscription_id: null }];
    stripeSubscription = pausedForDispute({
      metadata: { user_id: USER_ID, immojudis_dispute_pause: "dp_2" },
    });

    await deliver("charge.dispute.closed", "won");

    expect(console.info).not.toHaveBeenCalledWith(
      "[billing] payment dispute opened: collection",
      expect.anything(),
    );
    expect(rpcCalls("apply_stripe_subscription_state")).toHaveLength(1);
    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    expect(appliedState()).toMatchObject({ p_status: "paused" });
  });

  it.each([
    ["déjà ouvert", 0],
    ["ouvert pendant la reprise", 1],
  ])(
    "l'autre abonnement du compte a un litige %s : celui du litige gagné reprend",
    async (_label, readsBefore) => {
      stripeSubscription = pausedForDispute();
      invoices = [heldInvoice()];
      let reads = 0;
      openDisputeRows = () =>
        ++reads > readsBefore ? [{ stripe_subscription_id: "sub_old" }] : [];

      await deliver("charge.dispute.closed", "won");

      expect(mocks.subscriptionsUpdate.mock.calls).toEqual([liftCall()]);
      expect(stripeSubscription.pause_collection).toBeNull();
      expect(mocks.invoicesUpdate.mock.calls).toEqual([releaseCall("in_1")]);
      expect(appliedState()).toMatchObject({
        p_stripe_subscription_id: "sub_live",
        p_status: "active",
      });
    },
  );

  it("suspension posée à la main : jamais levée, aucune facture relâchée, accès suspendu", async () => {
    stripeSubscription = liveSubscription({ pause_collection: PAUSED });
    invoices = [heldInvoice()];

    await deliver("charge.dispute.closed", "won");

    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    expect(mocks.invoicesUpdate).not.toHaveBeenCalled();
    expect(mocks.invoicesVoid).not.toHaveBeenCalled();
    expect(appliedState()).toMatchObject({ p_status: "paused" });
  });

  it("levée refusée : l'événement échoue sans synchronisation, l'accès reste fermé", async () => {
    stripeSubscription = pausedForDispute();
    mocks.subscriptionsUpdate.mockRejectedValueOnce(new Error("stripe refused"));

    await expect(deliver("charge.dispute.closed", "won")).rejects.toThrow("stripe refused");

    expect(completionStatus()).toBe("failed");
    expect(rpcCalls("apply_stripe_subscription_state")).toHaveLength(0);
  });

  it("abonnement résilié pendant la suspension : rien à reprendre", async () => {
    stripeSubscription = pausedForDispute({ status: "canceled" });
    invoices = [heldInvoice()];

    await deliver("charge.dispute.closed", "won");

    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    expect(mocks.invoicesList).not.toHaveBeenCalled();
    expect(appliedState()).toMatchObject({ p_status: "cancelled" });
  });

  it.each([
    ["en fin de période", { cancel_at_period_end: true, cancel_at: null }],
    ["à une date", { cancel_at_period_end: false, cancel_at: PERIOD_END }],
  ])(
    "résiliation programmée %s : suspension levée, facture retenue jamais relâchée",
    async (_label, ending) => {
      stripeSubscription = pausedForDispute(ending);
      invoices = [heldInvoice()];

      await deliver("charge.dispute.closed", "won");

      expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith(...liftCall());
      expect(mocks.invoicesUpdate).not.toHaveBeenCalled();
      expect(invoices[0]).toMatchObject({ auto_advance: false });
      // L'accès revient jusqu'à la fin du contrat.
      expect(appliedState()).toMatchObject({ p_status: "active" });
    },
  );

  it("impayé antérieur : relances reprises après la levée, avant la synchronisation", async () => {
    stripeSubscription = pausedForDispute({ status: "past_due" });
    invoices = [
      heldInvoice(),
      // Facture d'un autre client, retenue pour son propre litige : jamais lue ni relâchée.
      heldInvoice({ id: "in_other", subscription: "sub_other" }),
    ];

    await deliver("charge.dispute.closed", "won");

    expect(mocks.invoicesList).toHaveBeenCalledWith({
      subscription: "sub_live",
      status: "open",
      limit: 100,
    });
    expect(invoices[1]).toMatchObject({ auto_advance: false });
    expect(mocks.invoicesUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.invoicesUpdate).toHaveBeenCalledWith(...releaseCall("in_1"));
    const liftOrder = mocks.subscriptionsUpdate.mock.invocationCallOrder[0]!;
    const releaseOrder = mocks.invoicesUpdate.mock.invocationCallOrder[0]!;
    expect(liftOrder).toBeLessThan(releaseOrder);
    expect(releaseOrder).toBeLessThan(rpcOrder("apply_stripe_subscription_state"));
    expect(mocks.subscriptionsResume).not.toHaveBeenCalled();
    expect(mocks.invoicesVoid).not.toHaveBeenCalled();
    expect(mocks.invoicesFinalize).not.toHaveBeenCalled();
  });

  it("relâchement refusé après la levée : l'événement échoue avant sa synchronisation, puis la relivraison ne relâche que la facture", async () => {
    stripeSubscription = pausedForDispute();
    invoices = [heldInvoice()];
    mocks.invoicesUpdate.mockRejectedValueOnce(new Error("invoice refused"));

    await expect(deliver("charge.dispute.closed", "won")).rejects.toThrow("invoice refused");
    expect(completionStatus()).toBe("failed");
    expect(rpcCalls("apply_stripe_subscription_state")).toHaveLength(0);

    const replay = await deliver("charge.dispute.closed", "won");

    expect(replay.handled).toBe(true);
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.invoicesUpdate).toHaveBeenCalledTimes(2);
    expect(mocks.invoicesUpdate.mock.calls[1]).toEqual(releaseCall("in_1"));
    expect(appliedState()).toMatchObject({ p_status: "active" });
    expect(completionStatus()).toBe("processed");
  });

  it("un litige s'ouvre pendant la reprise : suspension et retenue reposées, accès suspendu", async () => {
    stripeSubscription = pausedForDispute();
    invoices = [heldInvoice()];
    let reads = 0;
    openDisputeRows = () => (++reads === 1 ? [] : [{ stripe_subscription_id: null }]);

    await deliver("charge.dispute.closed", "won");

    expect(mocks.subscriptionsUpdate.mock.calls).toEqual([liftCall(), pauseCall()]);
    expect(mocks.invoicesUpdate.mock.calls).toEqual([releaseCall("in_1"), holdCall("in_1")]);
    expect(appliedState()).toMatchObject({ p_status: "paused" });
  });

  it("brouillon retenu à l'ouverture : jamais relâché, seule la facture ouverte l'est", async () => {
    stripeSubscription = pausedForDispute({ status: "past_due" });
    invoices = [heldInvoice({ id: "in_1" }), heldInvoice({ id: "in_2", status: "draft" })];

    await deliver("charge.dispute.closed", "won");

    expect(mocks.invoicesUpdate.mock.calls).toEqual([releaseCall("in_1")]);
    expect(invoices[1]).toMatchObject({
      auto_advance: false,
      metadata: { immojudis_dispute_hold: "dp_1" },
    });
    expect(completionStatus()).toBe("processed");
  });

  it("facture retenue sans notre repère : jamais relâchée", async () => {
    stripeSubscription = pausedForDispute();
    invoices = [invoice({ auto_advance: false })];

    await deliver("charge.dispute.closed", "won");

    expect(mocks.invoicesUpdate).not.toHaveBeenCalled();
    expect(mocks.invoicesVoid).not.toHaveBeenCalled();
  });
});

describe("litige perdu", () => {
  it("résilie avec le motif « litige perdu » sans toucher la suspension ni les factures", async () => {
    stripeSubscription = pausedForDispute();
    invoices = [heldInvoice()];

    await deliver("charge.dispute.closed", "lost");

    expect(mocks.subscriptionsCancel).toHaveBeenCalledWith("sub_live", {
      cancellation_details: { comment: REVOCATION_CANCELLATION_COMMENTS.disputeLost },
    });
    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
    expect(mocks.invoicesList).not.toHaveBeenCalled();
    expect(mocks.invoicesUpdate).not.toHaveBeenCalled();
  });

  describe("abonnement que la ligne du compte ne porte pas", () => {
    const LOST_CANCELLATION = {
      cancellation_details: { comment: REVOCATION_CANCELLATION_COMMENTS.disputeLost },
    };
    let atStripe: Map<string, SubscriptionState>;
    /** PaymentIntents des factures de chaque abonnement, la plus récente d'abord. */
    let paidBy: Record<string, string[]>;

    const addSubscription = (id: string, payments: string[], status = "active") => {
      atStripe.set(id, liveSubscription({ id, status }));
      paidBy[id] = payments;
    };
    const deliverLost = (id = "evt_lost") => deliver("charge.dispute.closed", "lost", { id });

    beforeEach(() => {
      atStripe = new Map();
      paidBy = {};
      row = { ...ROW, stripe_subscription_id: null };
      mocks.subscriptionsRetrieve.mockImplementation(async (id: string) => {
        if (!atStripe.has(id)) throw missing();
        return structuredClone(atStripe.get(id));
      });
      mocks.subscriptionsList.mockImplementation(async () => ({
        data: structuredClone([...atStripe.values()]),
        has_more: false,
      }));
      mocks.subscriptionsCancel.mockImplementation(async (id: string) => {
        if (!atStripe.has(id)) throw missing();
        atStripe.get(id)!.status = "canceled";
      });
      mocks.invoicesList.mockImplementation(async ({ subscription }: { subscription: string }) => ({
        data: paidBy[subscription]!.map((paymentIntent) =>
          expandedInvoice([invoicePayment({ payment_intent: paymentIntent })]),
        ),
        has_more: false,
      }));
    });

    it("l'abonnement payé par la charge est résilié, et lui seul", async () => {
      addSubscription("sub_other", ["pi_other"]);
      addSubscription("sub_disputed", ["pi_1"]);

      await expect(deliverLost()).resolves.toMatchObject({ handled: true });

      expect(mocks.subscriptionsCancel.mock.calls).toEqual([["sub_disputed", LOST_CANCELLATION]]);
      expect(rpcCalls("record_stripe_payment_state")[0]![1]).toMatchObject({
        p_state: "dispute_lost",
      });
      // La ligne ne porte pas l'abonnement : son accès n'en dépend pas.
      expect(rpcCalls("apply_stripe_subscription_state")).toHaveLength(0);
    });

    it("renouvelé depuis : la charge d'une facture antérieure suffit à le résilier", async () => {
      addSubscription("sub_disputed", ["pi_month2", "pi_1"]);

      await deliverLost();

      expect(mocks.subscriptionsCancel.mock.calls).toEqual([["sub_disputed", LOST_CANCELLATION]]);
    });

    /** Une facture par page, qui dit toujours qu'il en reste ; la charge a réglé celle de `paidPage`. */
    const listInvoicePages = (paidPage: number | null) =>
      mocks.invoicesList.mockImplementation(
        async ({ starting_after }: { starting_after?: string }) => {
          const page = starting_after ? Number(starting_after.replace("in_", "")) + 1 : 1;
          const payment_intent = page === paidPage ? "pi_1" : `pi_other_${page}`;
          return {
            data: [expandedInvoice([invoicePayment({ payment_intent })], { id: `in_${page}` })],
            has_more: true,
          };
        },
      );

    it("la charge a réglé une facture d'une page suivante : son abonnement est résilié", async () => {
      addSubscription("sub_disputed", []);
      listInvoicePages(3);

      await expect(deliverLost()).resolves.toMatchObject({ handled: true });

      expect(mocks.invoicesList).toHaveBeenCalledTimes(3);
      expect(mocks.subscriptionsCancel.mock.calls).toEqual([["sub_disputed", LOST_CANCELLATION]]);
    });

    it("plafond de pages atteint sans la charge : l'événement échoue sans rien écrire", async () => {
      addSubscription("sub_disputed", []);
      listInvoicePages(null);

      await expect(deliverLost()).rejects.toThrow("truncated");

      expect(mocks.invoicesList).toHaveBeenCalledTimes(10);
      expect(rpcCalls("record_stripe_payment_state")).toHaveLength(0);
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
    });

    describe("abonnement payé introuvable chez Stripe, connu de la base", () => {
      beforeEach(() => {
        row = ROW;
        addSubscription("sub_live", ["pi_current"]);
        recordedPayment = { stripe_subscription_id: "sub_old" };
      });

      it("perdu : l'abonnement de la ligne n'est pas touché", async () => {
        await expect(deliverLost()).resolves.toMatchObject({ handled: true });

        expect(rpcCalls("record_stripe_payment_state")[0]![1]).toMatchObject({
          p_stripe_subscription_id: "sub_old",
        });
        expect(atStripe.get("sub_live")!.status).toBe("active");
        expect(rpcCalls("apply_stripe_subscription_state")).toHaveLength(0);
      });

      it("lecture en échec : l'événement échoue sans rien écrire", async () => {
        const from = mocks.from.getMockImplementation()!;
        mocks.from.mockImplementation((table: string) =>
          table === "stripe_payment_lifecycle"
            ? tableAnswer({ data: null, error: new Error("database down") })
            : from(table),
        );

        await expect(deliverLost()).rejects.toThrow("database down");

        expect(rpcCalls("record_stripe_payment_state")).toHaveLength(0);
        expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
      });

      it("trouvé chez Stripe : la base n'est pas lue", async () => {
        addSubscription("sub_paid", ["pi_1"]);

        await deliverLost();

        expect(mocks.from).not.toHaveBeenCalledWith("stripe_payment_lifecycle");
        expect(mocks.subscriptionsCancel.mock.calls).toEqual([["sub_paid", LOST_CANCELLATION]]);
      });
    });

    it("création livrée après le litige perdu : l'abonnement est relu résilié et n'ouvre rien", async () => {
      addSubscription("sub_disputed", ["pi_1"]);
      const created = structuredClone(atStripe.get("sub_disputed"));
      await deliverLost();

      mocks.constructEvent.mockReturnValue({
        id: "evt_created",
        type: "customer.subscription.created",
        created: 1_800_000_100,
        livemode: false,
        data: { object: created },
      });
      await handleStripeWebhook({ payload: "{}", signature: "sig", reportFailedRefund: vi.fn() });

      expect(appliedState()).toMatchObject({
        p_stripe_subscription_id: "sub_disputed",
        p_status: "cancelled",
      });
    });

    it("la ligne se met à le porter pendant la résiliation : l'accès se ferme", async () => {
      addSubscription("sub_disputed", ["pi_1"]);
      const cancel = mocks.subscriptionsCancel.getMockImplementation()!;
      mocks.subscriptionsCancel.mockImplementation(async (id: string) => {
        row = { ...ROW, stripe_subscription_id: id };
        return cancel(id);
      });

      await deliverLost();

      expect(appliedState()).toMatchObject({
        p_stripe_subscription_id: "sub_disputed",
        p_status: "cancelled",
      });
    });

    it("la ligne porte l'abonnement payé par la charge : résilié une fois, accès fermé", async () => {
      row = ROW;
      addSubscription("sub_live", ["pi_1"]);

      await deliverLost();

      expect(mocks.subscriptionsCancel.mock.calls).toEqual([["sub_live", LOST_CANCELLATION]]);
      expect(rpcCalls("record_stripe_payment_state")[0]![1]).toMatchObject({
        p_stripe_subscription_id: "sub_live",
        p_entitlement_status: "cancelled",
        p_revoke_immediately: true,
      });
    });

    it("ancien abonnement terminé, la ligne en porte un autre : celui en cours n'est ni résilié ni réécrit", async () => {
      row = ROW;
      addSubscription("sub_live", ["pi_current"]);
      addSubscription("sub_old", ["pi_1"], "canceled");

      await expect(deliverLost()).resolves.toMatchObject({ handled: true });

      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
      expect(atStripe.get("sub_live")!.status).toBe("active");
      // L'état du paiement est rattaché à l'abonnement qu'il a payé.
      expect(rpcCalls("record_stripe_payment_state")[0]![1]).toMatchObject({
        p_state: "dispute_lost",
        p_stripe_subscription_id: "sub_old",
      });
      expect(rpcCalls("apply_stripe_subscription_state")).toHaveLength(0);
    });

    it("abonnement payé introuvable : l'état vaut pour le compte, l'abonnement de la ligne est résilié", async () => {
      row = ROW;
      addSubscription("sub_live", ["pi_current"]);

      await deliverLost();

      expect(
        rpcCalls("record_stripe_payment_state")[0]![1].p_stripe_subscription_id,
      ).toBeUndefined();
      expect(mocks.subscriptionsCancel.mock.calls).toEqual([["sub_live", LOST_CANCELLATION]]);
    });

    describe("litige ouvert ou gagné sur l'autre abonnement", () => {
      beforeEach(() => {
        row = ROW;
        addSubscription("sub_live", ["pi_current"]);
        mocks.subscriptionsUpdate.mockImplementation(async (id: string) => atStripe.get(id));
      });

      it("ouvert, abonnement terminé : aucun abonnement n'est suspendu ni synchronisé", async () => {
        addSubscription("sub_old", ["pi_1"], "canceled");

        await expect(deliver("charge.dispute.created", "needs_response")).resolves.toMatchObject({
          handled: true,
        });

        expect(rpcCalls("record_stripe_payment_state")[0]![1]).toMatchObject({
          p_state: "disputed",
          p_stripe_subscription_id: "sub_old",
        });
        expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
        expect(rpcCalls("apply_stripe_subscription_state")).toHaveLength(0);
      });

      it("ouvert, abonnement vivant : lui seul est suspendu", async () => {
        addSubscription("sub_old", ["pi_1"]);

        // Aucune facture à retenir : les suivantes sont lues par statut, sans leurs paiements.
        const byPayment = mocks.invoicesList.getMockImplementation()!;
        mocks.invoicesList.mockImplementation(async (params: { status?: string }) =>
          params.status ? { data: [], has_more: false } : byPayment(params),
        );
        await deliver("charge.dispute.created", "needs_response");

        expect(mocks.subscriptionsUpdate.mock.calls.map(([id]) => id)).toEqual(["sub_old"]);
        expect(rpcCalls("apply_stripe_subscription_state")).toHaveLength(0);
      });

      it("gagné, abonnement terminé : l'abonnement en cours n'est pas réécrit", async () => {
        addSubscription("sub_old", ["pi_1"], "canceled");

        await expect(deliver("charge.dispute.closed", "won")).resolves.toMatchObject({
          handled: true,
        });

        expect(rpcCalls("record_stripe_payment_state")[0]![1]).toMatchObject({
          p_state: "cleared",
          p_stripe_subscription_id: "sub_old",
        });
        expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled();
        expect(rpcCalls("apply_stripe_subscription_state")).toHaveLength(0);
      });

      it.each([
        ["autre abonnement", "sub_old", "active"],
        ["abonnement synchronisé", "sub_live", "paused"],
        ["abonnement inconnu", null, "paused"],
      ])(
        "litige encore ouvert sur un paiement (%s) : état appliqué à la synchronisation",
        async (_label, disputedId, status) => {
          openDisputeRows = () => [{ stripe_subscription_id: disputedId }];
          mocks.constructEvent.mockReturnValue({
            id: "evt_renewed",
            type: "customer.subscription.updated",
            created: 1_800_001_000,
            livemode: false,
            data: { object: structuredClone(atStripe.get("sub_live")) },
          });
          await handleStripeWebhook({
            payload: "{}",
            signature: "sig",
            reportFailedRefund: vi.fn(),
          });

          expect(appliedState()).toMatchObject({
            p_stripe_subscription_id: "sub_live",
            p_status: status,
          });
        },
      );
    });

    it("autre abonnement encore actif : lui seul est résilié", async () => {
      row = ROW;
      addSubscription("sub_live", ["pi_current"]);
      addSubscription("sub_old", ["pi_1"]);

      await deliverLost();

      expect(mocks.subscriptionsCancel.mock.calls).toEqual([["sub_old", LOST_CANCELLATION]]);
    });

    it("aucun abonnement payé par la charge : une trace au journal, rien n'est résilié", async () => {
      addSubscription("sub_other", ["pi_other"]);

      await expect(deliverLost()).resolves.toMatchObject({ handled: true });

      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();
      expect(console.info).toHaveBeenCalledWith(expect.stringContaining("payment dispute"), {
        charge: "ch_1",
        reason: "charge_not_matched",
      });
    });

    it.each<[string, () => unknown]>([
      [
        "liste des abonnements en échec",
        () => mocks.subscriptionsList.mockRejectedValueOnce(new Error("stripe down")),
      ],
      [
        "factures illisibles",
        () => mocks.invoicesList.mockRejectedValueOnce(new Error("stripe down")),
      ],
      [
        "liste de factures tronquée sans la charge",
        () => mocks.invoicesList.mockResolvedValueOnce({ data: [], has_more: true }),
      ],
    ])("%s : ni écriture ni résiliation, puis le rejeu fait tout", async (_label, fail) => {
      row = ROW;
      addSubscription("sub_live", ["pi_current"]);
      addSubscription("sub_disputed", ["pi_1"]);
      fail();

      await expect(deliverLost()).rejects.toThrow(/stripe down|truncated/);
      expect(completionStatus()).toBe("failed");
      expect(rpcCalls("record_stripe_payment_state")).toHaveLength(0);
      expect(mocks.subscriptionsCancel).not.toHaveBeenCalled();

      await expect(deliverLost()).resolves.toMatchObject({ handled: true });
      expect(rpcCalls("record_stripe_payment_state")).toHaveLength(1);
      expect(atStripe.get("sub_disputed")!.status).toBe("canceled");
    });

    it("rejeu après un réabonnement que la ligne ne porte pas encore : le nouvel abonnement reste actif", async () => {
      row = ROW;
      addSubscription("sub_live", ["pi_1"]);
      mocks.subscriptionsList.mockRejectedValueOnce(new Error("stripe down"));
      await expect(deliverLost()).rejects.toThrow("stripe down");
      atStripe.get("sub_live")!.status = "canceled";
      addSubscription("sub_next", ["pi_next"]);

      await expect(deliverLost()).resolves.toMatchObject({ handled: true });

      expect(atStripe.get("sub_next")!.status).toBe("active");
    });

    it("résiliation en échec : l'événement rejoué résilie", async () => {
      addSubscription("sub_disputed", ["pi_1"]);
      mocks.subscriptionsCancel.mockRejectedValueOnce(new Error("stripe down"));

      await expect(deliverLost()).rejects.toThrow("stripe down");
      expect(completionStatus()).toBe("failed");
      await expect(deliverLost()).resolves.toMatchObject({ handled: true });

      expect(atStripe.get("sub_disputed")!.status).toBe("canceled");
    });

    it("événement livré deux fois, ou relivré sous un autre identifiant : une seule résiliation", async () => {
      addSubscription("sub_disputed", ["pi_1"]);

      await deliverLost();
      await expect(deliverLost()).resolves.toMatchObject({ duplicate: true });
      await deliverLost("evt_lost_again");

      expect(mocks.subscriptionsCancel).toHaveBeenCalledTimes(1);
    });
  });
});

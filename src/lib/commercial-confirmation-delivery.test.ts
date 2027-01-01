import { GoTrueAdminApi } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * L'email de confirmation de commande (abonnement, achat à l'unité) de bout en bout : webhook Stripe,
 * relance quotidienne et rapprochement sur une base et un Resend en mémoire. Le faux Resend tient ses
 * clés d'idempotence 24 heures et refuse (409) un autre contenu sous la même clé, comme le vrai :
 * `accepted` compte les emails que le client reçoit.
 */
const { db, stripe } = vi.hoisted(() => ({
  db: { from: vi.fn(), rpc: vi.fn(), getUserById: vi.fn() },
  stripe: {
    constructEvent: vi.fn(),
    subscription: vi.fn(),
    disputes: vi.fn(),
    session: vi.fn(),
    refunded: vi.fn(),
  },
}));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: { from: db.from, rpc: db.rpc, auth: { admin: { getUserById: db.getUserById } } },
}));
vi.mock("stripe", () => {
  const none = async () => ({ data: [], has_more: false });
  return {
    default: class FakeStripe {
      webhooks = { constructEvent: stripe.constructEvent };
      subscriptions = { retrieve: stripe.subscription, list: none };
      checkout = { sessions: { list: none, retrieve: stripe.session } };
      paymentIntents = {
        list: none,
        retrieve: async () => ({
          metadata: {},
          latest_charge: {
            amount: 1_900,
            amount_refunded: stripe.refunded() ?? 0,
            disputed: stripe.disputes().length > 0,
          },
        }),
      };
      invoices = { list: none };
      disputes = { list: async () => ({ data: stripe.disputes(), has_more: false }) };
      events = { list: none };
    },
  };
});

import {
  SALE_UNLOCK_CURRENCY,
  SALE_UNLOCK_OFFER_CODE,
  SALE_UNLOCK_PRICE_CENTS,
} from "@/lib/analysis-offer";
import { handleStripeWebhook } from "@/lib/billing";
import { runBillingReconciliationJob } from "@/lib/billing-reconciliation";
import { retryFailedCommercialConfirmations } from "@/lib/commercial-acceptance";
import { listOverdueConfirmations } from "@/lib/commercial-confirmation-delivery";
import { expandedInvoice, invoicePayment } from "@/test/stripe-subscription-fixtures";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const EMAIL = "client@example.test";
const ORDERED_AT = Date.parse("2026-12-24T10:00:00.000Z");
const HOUR = 3_600_000;

type Row = Record<string, unknown>;
type Failure = { table: string; operation: "read" | "write"; when?: (values: Row) => boolean };

let tables: Record<string, Row[]>;
let journal: Map<string, string>;
let failures: Failure[];
let accepted: Array<{ to: string; at: number }>;
let resend: () => Response | Error | null;
let logged: string[];
/** Compte propriétaire de l'acceptation ; `null` une fois le compte supprimé. */
let ownerId: string | null;
/** Achat à l'unité, tel que `grant_purchased_sale_unlock` le tient ; `unlocks` compte les déblocages écrits. */
let purchase: {
  checkout_session_id: string;
  state: "pending" | "paid" | "refunded" | "disputed" | "dispute_lost";
  unlocks: number;
};

type Order = {
  label: string;
  offerCode: string;
  session: Row;
  /** Tables lues pour composer l'email. */
  contentTables: string[];
  /** Nombre de fois où l'accès acheté a été écrit. */
  accessWrites: () => number;
  /** Fin de l'événement quand le compte est supprimé : un abonnement encore vivant n'est pas dit traité. */
  statusOnceAccountDeleted: "processed" | "ignored";
};

const SUBSCRIPTION: Order = {
  label: "abonnement",
  offerCode: "analyse_subscription_recurring",
  session: {
    mode: "subscription",
    subscription: "sub_1",
    metadata: { user_id: USER_ID, commercial_acceptance_id: "acc_1" },
  },
  contentTables: ["commercial_acceptances", "user_subscriptions"],
  accessWrites: () =>
    db.rpc.mock.calls.filter(([name]) => name === "apply_stripe_subscription_state").length,
  statusOnceAccountDeleted: "ignored",
};

const UNIT_PURCHASE: Order = {
  label: "achat à l’unité",
  offerCode: SALE_UNLOCK_OFFER_CODE,
  session: {
    mode: "payment",
    amount_total: SALE_UNLOCK_PRICE_CENTS,
    currency: SALE_UNLOCK_CURRENCY,
    payment_intent: "pi_1",
    metadata: {
      purpose: "sale_unlock",
      user_id: USER_ID,
      sale_id: "sale_1",
      purchase_id: "purchase_1",
      commercial_acceptance_id: "acc_1",
    },
  },
  contentTables: ["commercial_acceptances"],
  accessWrites: () => purchase.unlocks,
  statusOnceAccountDeleted: "processed",
};

let order: Order;

/** Le client a accepté l'offre et payé ; le webhook n'est pas encore passé. */
function placeOrder(placed: Order) {
  order = placed;
  tables.commercial_acceptances = [
    {
      id: "acc_1",
      offer_code: order.offerCode,
      currency: "eur",
      evidence: {},
      terms_version: "1",
      terms_sha256: "a".repeat(64),
      privacy_version: "1",
    },
  ];
}

const now = () => new Date().toISOString();
const broken = { code: "57014", message: `statement timeout for ${EMAIL}` };

/** Le sous-ensemble de PostgREST utilisé ici ; `failures` fait échouer une lecture ou une écriture. */
function query(table: string) {
  const rows = (tables[table] ??= []);
  const filters: Array<(row: Row) => boolean> = [];
  const at = (row: Row, path: string) =>
    path.split(".").reduce<unknown>((value, key) => (value as Row)?.[key], row);
  const compare = (test: (left: string | number, right: string | number) => boolean) => {
    return (column: string, value: string | number) => {
      filters.push((row) => test(at(row, column) as string, value));
      return builder;
    };
  };
  let write: { values: Row; upsert?: { ignoreDuplicates?: boolean } } | null = null;
  let max = Infinity;
  const run = () => {
    const values = write?.values ?? {};
    const failure = failures.find(
      (candidate) =>
        candidate.table === table &&
        candidate.operation === (write ? "write" : "read") &&
        (candidate.when?.(values) ?? true),
    );
    if (failure) return { data: null, error: broken };
    if (write?.upsert) {
      const existing = rows.find((row) => row.acceptance_id === values.acceptance_id);
      if (!existing) {
        rows.push({
          ...values,
          created_at: now(),
          updated_at: now(),
          commercial_acceptances: { user_id: ownerId, offer_code: order.offerCode },
        });
      } else if (!write.upsert.ignoreDuplicates) Object.assign(existing, values);
      return { data: null, error: null };
    }
    const found = rows.filter((row) => filters.every((filter) => filter(row))).slice(0, max);
    if (write) for (const row of found) Object.assign(row, values, { updated_at: now() });
    return { data: found.map((row) => ({ ...row })), error: null };
  };
  const builder: Record<string, unknown> = {
    select: () => builder,
    order: () => builder,
    eq: compare((left, right) => left === right),
    neq: compare((left, right) => left !== right),
    lt: compare((left, right) => left < right),
    lte: compare((left, right) => left <= right),
    gte: compare((left, right) => left >= right),
    in: (column: string, values: unknown[]) => {
      filters.push((row) => values.includes(at(row, column)));
      return builder;
    },
    not: (column: string) => {
      filters.push((row) => at(row, column) != null);
      return builder;
    },
    or: (expression: string) => {
      const since = /^status\.eq\.failed,and\(status\.eq\.pending,created_at\.gt\.(.+)\)$/.exec(
        expression,
      )![1]!;
      filters.push(
        (row) =>
          row.status === "failed" || (row.status === "pending" && String(row.created_at) > since),
      );
      return builder;
    },
    limit: (count: number) => {
      max = count;
      return builder;
    },
    update: (values: Row) => {
      write = { values };
      return builder;
    },
    upsert: (values: Row, options: { ignoreDuplicates?: boolean }) => {
      write = { values, upsert: options };
      return builder;
    },
    maybeSingle: async () => {
      const { data, error } = run();
      return { data: data?.[0] ?? null, error };
    },
    then: (resolve: (value: unknown) => unknown) => Promise.resolve(run()).then(resolve),
  };
  return builder;
}

const delivery = () => tables.commercial_confirmation_deliveries?.[0];

function deliverOrder(eventId = "evt_order") {
  stripe.constructEvent.mockReturnValue({
    id: eventId,
    type: "checkout.session.completed",
    created: ORDERED_AT / 1000,
    livemode: false,
    data: {
      object: {
        id: "cs_1",
        payment_status: "paid",
        ...order.session,
      },
    },
  });
  return handleStripeWebhook({ payload: "{}", signature: "sig", reportFailedRefund: vi.fn() });
}

/** Passage de la tâche quotidienne, `hours` heures après la commande. */
function retryAfter(hours: number) {
  vi.setSystemTime(ORDERED_AT + hours * HOUR);
  return retryFailedCommercialConfirmations();
}

/** Ce que supabase-js installé rend de `getUserById` pour cette réponse de l'API Auth. */
function authAnswers(answer: () => Response) {
  const admin = new GoTrueAdminApi({ url: "https://auth.example", fetch: async () => answer() });
  return (userId: string) => admin.getUserById(userId);
}

/** Le compte est supprimé : plus d'adresse, et la preuve de commande est détachée. */
function deleteAccount() {
  ownerId = null;
  for (const row of tables.commercial_confirmation_deliveries ?? []) {
    row.commercial_acceptances = { user_id: null };
  }
  db.getUserById.mockImplementation(
    authAnswers(() =>
      Response.json(
        { code: 404, error_code: "user_not_found", msg: "User not found" },
        { status: 404 },
      ),
    ),
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: ORDERED_AT });
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_123");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_confirmation");
  vi.stubEnv("STRIPE_ANALYSIS_PRICE_ID", "price_a");
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("ALERT_EMAIL_FROM", "Immojudis <contact@example.test>");
  vi.stubEnv("TRANSACTIONAL_EMAIL_FROM", "Immojudis <contact@example.test>");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://immojudis.example");
  ownerId = USER_ID;
  purchase = { checkout_session_id: "cs_1", state: "pending", unlocks: 0 };
  tables = { sale_unlock_purchases: [purchase] };
  journal = new Map();
  failures = [];
  accepted = [];
  resend = () => null;
  logged = [];
  for (const method of ["error", "warn", "info"] as const) {
    vi.spyOn(console, method).mockImplementation((...parts: unknown[]) => {
      logged.push(parts.map((part) => (part as Error)?.message ?? JSON.stringify(part)).join(" "));
    });
  }
  db.from.mockReset().mockImplementation(query);
  db.getUserById.mockReset().mockResolvedValue({ data: { user: { email: EMAIL } }, error: null });
  db.rpc.mockReset().mockImplementation(async (name: string, args: Row) => {
    const id = String(args.p_event_id);
    if (name === "begin_stripe_webhook_event") {
      const isNew = !journal.has(id) || journal.get(id) === "failed";
      if (isNew) journal.set(id, "processing");
      return { data: isNew, error: null };
    }
    if (name === "complete_stripe_webhook_event") journal.set(id, String(args.p_processing_status));
    if (name === "apply_stripe_subscription_state") {
      const answer = ownerId
        ? { applied: true, reason: "applied" }
        : { applied: false, reason: "account_deleted" };
      return { data: [answer], error: null };
    }
    if (name === "record_reversed_sale_unlock_purchase") {
      Object.assign(purchase, {
        state: args.p_state,
        payment_intent_id: args.p_payment_intent_id,
        user_id: args.p_user_id,
        commercial_acceptance_id: "acc_1",
        paid_at: args.p_paid_at,
      });
      return { data: true, error: null };
    }
    if (name === "record_sale_unlock_payment_state") {
      purchase.state = args.p_state as typeof purchase.state;
      return { data: true, error: null };
    }
    if (name === "grant_purchased_sale_unlock") {
      if (purchase.state === "pending") {
        purchase.state = "paid";
        purchase.unlocks += 1;
      }
      const outcome = ownerId ? "unlocked" : "credit";
      return { data: [{ granted: purchase.state === "paid", outcome }], error: null };
    }
    return { data: null, error: null };
  });
  stripe.disputes.mockReset().mockReturnValue([]);
  stripe.refunded.mockReset().mockReturnValue(0);
  stripe.session.mockReset().mockResolvedValue({ invoice: null });
  stripe.subscription.mockResolvedValue({
    id: "sub_1",
    object: "subscription",
    status: "active",
    customer: "cus_1",
    metadata: { user_id: USER_ID },
    created: ORDERED_AT / 1000,
    items: {
      data: [
        {
          current_period_end: ORDERED_AT / 1000 + 30 * 86_400,
          price: { id: "price_a", unit_amount: 5_900 },
        },
      ],
    },
  });
  const keys = new Map<string, { usedAt: number; body: string }>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const answer = resend();
      if (answer instanceof Response) return answer;
      const key = new Headers(init.headers).get("idempotency-key")!;
      const body = String(init.body);
      const known = keys.get(key);
      if (!known || Date.now() - known.usedAt >= 24 * HOUR) {
        keys.set(key, { usedAt: Date.now(), body });
        accepted.push({ to: JSON.parse(body).to[0], at: Date.now() });
      } else if (known.body !== body) return new Response("", { status: 409 });
      if (answer instanceof Error) throw answer;
      return Response.json({ id: "email_1" });
    }),
  );
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("abonnement déjà terminé à la commande : ni confirmation, ni relance, ni signalement", async () => {
  placeOrder(SUBSCRIPTION);
  const current = await stripe.subscription();
  stripe.subscription.mockResolvedValue({ ...current, status: "canceled" });

  await expect(deliverOrder()).resolves.toMatchObject({ handled: true });

  expect(accepted).toHaveLength(0);
  await expect(retryAfter(21)).resolves.toMatchObject({ candidateCount: 0 });
  await expect(listOverdueConfirmations(new Date(ORDERED_AT + 48 * HOUR))).resolves.toEqual([]);
});

describe("relance d'un envoi échoué, quand le paiement de l'abonnement a changé depuis", () => {
  beforeEach(async () => {
    placeOrder(SUBSCRIPTION);
    stripe.session.mockResolvedValue({
      invoice: expandedInvoice([invoicePayment({ payment_intent: "pi_1" })]),
    });
    resend = () => new Response("", { status: 422 });
    await deliverOrder();
    expect(delivery()).toMatchObject({ status: "failed", attempt_count: 1 });
    resend = () => null;
  });

  it.each([
    ["remboursé en totalité", () => stripe.refunded.mockReturnValue(1_900)],
    ["perdu en litige", () => stripe.disputes.mockReturnValue([{ id: "dp_1", status: "lost" }])],
  ])("%s : aucun email, une seule reprise, aucune alerte", async (_label, revoke) => {
    revoke();

    await expect(retryAfter(26)).resolves.toMatchObject({
      candidateCount: 1,
      sentCount: 0,
      allSent: true,
    });
    await expect(retryAfter(50)).resolves.toMatchObject({ candidateCount: 0 });

    expect(accepted).toHaveLength(0);
    await expect(runBillingReconciliationJob()).resolves.toMatchObject({ alert: "clear" });
  });

  const sessionWith = (status: string, ...paymentIntents: string[]) =>
    stripe.session.mockResolvedValue({
      subscription: { id: "sub_1", status },
      invoice: expandedInvoice(paymentIntents.map((id) => invoicePayment({ payment_intent: id }))),
    });
  const overdue = () => listOverdueConfirmations(new Date(ORDERED_AT + 48 * HOUR));

  it("litige perdu : l'alerte se ferme, même avant la fin de l'abonnement", async () => {
    sessionWith("active", "pi_1");
    stripe.disputes.mockReturnValue([{ id: "dp_1", status: "lost" }]);
    await expect(overdue()).resolves.toEqual([]);
  });

  it("un seul des paiements remboursé : la confirmation reste attendue", async () => {
    sessionWith("canceled", "pi_1", "pi_2");
    stripe.refunded.mockReturnValueOnce(1_900).mockReturnValue(0);
    await expect(overdue()).resolves.toHaveLength(1);
    stripe.refunded.mockReturnValue(1_900);
    await expect(overdue()).resolves.toEqual([]);
  });

  it("Stripe trop lent : le passage rend la main en 10 s et l'alerte reste ouverte", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"], now: ORDERED_AT });
    const [first] = tables.commercial_confirmation_deliveries!;
    tables.commercial_confirmation_deliveries!.push({ ...first, checkout_session_id: "cs_2" });
    stripe.session.mockClear().mockReturnValue(new Promise(() => undefined));
    const done = vi.fn();
    const pass = overdue().then((rows) => (done(), rows));
    await vi.advanceTimersByTimeAsync(9_000);
    expect(done).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(done).toHaveBeenCalled();
    await expect(pass).resolves.toHaveLength(2);
    expect(stripe.session).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["essais épuisés", { status: "failed", attempt_count: 8 }],
    ["issue inconnue, trop ancienne pour une relance", { status: "pending" }],
  ])("%s : l'alerte se ferme une fois l'abonnement remboursé", async (_label, state) => {
    Object.assign(delivery()!, state);
    await expect(retryAfter(26)).resolves.toMatchObject({ candidateCount: 0, allSent: false });
    await expect(runBillingReconciliationJob()).resolves.toMatchObject({ alert: "open" });

    // Premier mois remboursé, abonnement gardé : le client attend toujours sa confirmation.
    stripe.refunded.mockReturnValue(1_900);
    await expect(runBillingReconciliationJob()).resolves.toMatchObject({ alert: "open" });

    sessionWith("canceled", "pi_1");
    await expect(retryAfter(50)).resolves.toMatchObject({ candidateCount: 0, allSent: true });
    await expect(runBillingReconciliationJob()).resolves.toMatchObject({ alert: "clear" });
    expect(accepted).toHaveLength(0);

    stripe.session.mockRejectedValue(new Error(`stripe down ${EMAIL}`));
    await expect(runBillingReconciliationJob()).resolves.toMatchObject({ alert: "open" });
    expect(logged.join()).not.toContain(EMAIL);
  });

  it.each([
    ["payé", () => undefined],
    ["remboursé en partie", () => stripe.refunded.mockReturnValue(900)],
    ["contesté", () => stripe.disputes.mockReturnValue([{ id: "dp_1", status: "needs_response" }])],
    [
      "première facture à 0 €, sans paiement",
      () => stripe.session.mockResolvedValue({ invoice: expandedInvoice([]) }),
    ],
    [
      "remboursement d'un paiement qui n'a pas réglé la facture",
      () => {
        stripe.refunded.mockReturnValue(1_900);
        stripe.session.mockResolvedValue({
          invoice: expandedInvoice([invoicePayment({ payment_intent: "pi_1" }, "canceled")]),
        });
      },
    ],
  ])("%s : la confirmation part, une seule fois", async (_label, arrange) => {
    arrange();

    await expect(retryAfter(21)).resolves.toMatchObject({ candidateCount: 1, sentCount: 1 });
    await expect(retryAfter(45)).resolves.toMatchObject({ candidateCount: 0 });

    expect(accepted).toHaveLength(1);
  });

  it("paiement illisible plus de 8 passages : rien ne part, aucun essai compté, puis l'email part", async () => {
    stripe.session.mockRejectedValue(new Error(`stripe down ${EMAIL}`));
    for (let day = 1; day <= 9; day += 1) {
      await expect(retryAfter(24 * day)).resolves.toMatchObject({
        candidateCount: 1,
        sentCount: 0,
      });
    }
    expect(accepted).toHaveLength(0);
    expect(delivery()).toMatchObject({ status: "failed", attempt_count: 1 });
    expect(delivery()!.error_message).toMatch(/^Paiement illisible chez Stripe/);
    expect(JSON.stringify([logged, delivery()])).not.toContain(EMAIL);

    stripe.session.mockResolvedValue({ invoice: expandedInvoice([]) });
    await expect(retryAfter(24 * 10)).resolves.toMatchObject({ candidateCount: 1, sentCount: 1 });
    expect(accepted).toHaveLength(1);
    expect(delivery()).toMatchObject({ status: "sent", attempt_count: 2 });
  });
});

it("issue inconnue, paiement illisible juste avant 23 heures : plus rien ne part ensuite, l'alerte le dit", async () => {
  placeOrder(SUBSCRIPTION);
  resend = () => new Response("", { status: 502 });
  await expect(deliverOrder()).rejects.toThrow("issue de l'envoi inconnue");
  const sends = vi.mocked(fetch).mock.calls.length;
  resend = () => null;
  stripe.session.mockRejectedValue(new Error("stripe down"));

  await expect(retryAfter(22.9)).resolves.toMatchObject({ candidateCount: 1, sentCount: 0 });
  expect(delivery()).toMatchObject({ status: "pending", attempt_count: 1 });

  stripe.session.mockResolvedValue({ invoice: null });
  await expect(retryAfter(46.9)).resolves.toMatchObject({ candidateCount: 0, allSent: false });
  expect(fetch).toHaveBeenCalledTimes(sends);
  await expect(listOverdueConfirmations(new Date())).resolves.toHaveLength(1);
});

it("passage repris aussitôt : trop tôt pour une relance, mais la confirmation n'est pas partie", async () => {
  placeOrder(UNIT_PURCHASE);
  resend = () => Response.json({ name: "daily_quota_exceeded" }, { status: 429 });
  await deliverOrder();
  await expect(retryAfter(21)).resolves.toMatchObject({ deferredCount: 1, allSent: false });
  await expect(retryAfter(21.01)).resolves.toMatchObject({
    candidateCount: 0,
    deferredCount: 0,
    allSent: false,
  });

  resend = () => null;
  await expect(retryAfter(45)).resolves.toMatchObject({ sentCount: 1, allSent: true });
});

describe("achat remboursé quand la relance ne reprend plus sa confirmation", () => {
  it.each([
    ["issue inconnue depuis plus de 23 heures", 502, 1],
    ["8 essais refusés", 422, 8],
  ])("%s : elle n'est plus attendue", async (_label, status, attempts) => {
    placeOrder(UNIT_PURCHASE);
    resend = () => new Response("", { status });
    await deliverOrder().catch(() => undefined);
    delivery()!.attempt_count = attempts;
    await expect(retryAfter(45)).resolves.toMatchObject({ candidateCount: 0, allSent: false });

    purchase.state = "refunded";
    failures = [{ table: "sale_unlock_purchases", operation: "read" }];
    await expect(retryAfter(69)).resolves.toMatchObject({ candidateCount: 0, allSent: false });
    failures = [];
    await expect(retryAfter(93)).resolves.toMatchObject({ candidateCount: 0, allSent: true });
  });
});

describe("relance de plusieurs confirmations, quand Resend refuse la première", () => {
  beforeEach(async () => {
    placeOrder(UNIT_PURCHASE);
    resend = () => new Response("", { status: 422 });
    await deliverOrder();
    const others = ["2", "3"];
    tables.commercial_acceptances!.push(
      ...others.map((index) => ({ ...tables.commercial_acceptances![0], id: `acc_${index}` })),
    );
    tables.commercial_confirmation_deliveries!.push(
      ...others.map((index) => ({
        ...delivery(),
        acceptance_id: `acc_${index}`,
        checkout_session_id: `cs_${index}`,
      })),
    );
    vi.mocked(fetch).mockClear();
  });

  it("quota atteint : plus rien n'est essayé, aucun essai compté, tout part au passage suivant", async () => {
    resend = () => Response.json({ name: "daily_quota_exceeded" }, { status: 429 });
    await expect(retryAfter(21)).resolves.toMatchObject({
      candidateCount: 3,
      sentCount: 0,
      failedCount: 0,
      deferredCount: 3,
      allSent: false,
    });
    expect(fetch).toHaveBeenCalledTimes(1);
    // Un essai chacune : celui du premier envoi, refusé avant la relance.
    expect(
      tables.commercial_confirmation_deliveries!.map(({ attempt_count }) => attempt_count),
    ).toEqual([1, 1, 1]);

    resend = () => null;
    await expect(retryAfter(45)).resolves.toMatchObject({
      sentCount: 3,
      deferredCount: 0,
      allSent: true,
    });
    expect(accepted).toHaveLength(3);
  });

  it("ce qui reste à envoyer ne se lit pas : le passage réussit, sans dire que tout est parti", async () => {
    const from = db.from.getMockImplementation()!;
    let reads = 0;
    db.from.mockImplementation((table: string) => {
      // La première lecture est celle des confirmations à relancer : ici, aucune.
      const failing = table === "commercial_confirmation_deliveries" && (reads += 1) > 1;
      failures = failing ? [{ table, operation: "read" }] : [];
      return from(table);
    });
    await expect(retryAfter(0)).resolves.toMatchObject({ candidateCount: 0, allSent: false });
    expect(reads).toBe(2);
    expect(logged.join()).not.toContain(EMAIL);
  });

  it("autre refus : les confirmations suivantes sont essayées", async () => {
    let calls = 0;
    resend = () => ((calls += 1) === 1 ? new Response("", { status: 422 }) : null);
    await expect(retryAfter(21)).resolves.toMatchObject({
      sentCount: 2,
      failedCount: 1,
      deferredCount: 0,
    });
    expect(accepted).toHaveLength(2);
  });
});

describe.each([SUBSCRIPTION, UNIT_PURCHASE])("confirmation de commande : $label", (tested) => {
  beforeEach(() => {
    placeOrder(tested);
  });

  it("part une fois, et le même événement livré deux fois n'en envoie pas une seconde", async () => {
    await deliverOrder();
    const replay = await deliverOrder();

    expect(replay.duplicate).toBe(true);
    expect(accepted).toEqual([{ to: EMAIL, at: ORDERED_AT }]);
    expect(delivery()).toMatchObject({
      status: "sent",
      attempt_count: 1,
      provider_message_id: "email_1",
      paid_at: "2026-12-24T10:00:00.000Z",
    });
  });

  it.each<[string, () => unknown]>([
    ["le compte", () => db.getUserById.mockResolvedValueOnce({ data: {}, error: broken })],
    ...tested.contentTables.map((table): [string, () => unknown] => [
      table,
      () => failures.push({ table, operation: "read" }),
    ]),
  ])("%s illisible, puis lisible : la relance quotidienne l'envoie", async (_label, breakRead) => {
    breakRead();
    await expect(deliverOrder()).resolves.toMatchObject({ handled: true });
    expect(accepted).toHaveLength(0);
    expect(delivery()).toMatchObject({ status: "failed", attempt_count: 1 });

    failures = [];
    await expect(retryAfter(21)).resolves.toMatchObject({ candidateCount: 1, sentCount: 1 });
    await expect(retryAfter(45)).resolves.toMatchObject({ candidateCount: 0 });
    expect(accepted).toHaveLength(1);
  });

  it("base muette, aucune trace possible : Stripe renvoie l'événement, l'accès est déjà ouvert", async () => {
    failures.push({ table: "commercial_confirmation_deliveries", operation: "write" });
    await expect(deliverOrder()).rejects.toThrow("Suivi de la confirmation");
    expect(journal.get("evt_order")).toBe("failed");
    expect(order.accessWrites()).toBe(1);
    expect(accepted).toHaveLength(0);
    expect(logged.join()).not.toMatch(/cs_1|pi_1|evt_|client@/);

    failures = [];
    await deliverOrder();
    expect(journal.get("evt_order")).toBe("processed");
    expect(accepted).toHaveLength(1);
  });

  it("suivi illisible : rien n'est envoyé à l'aveugle, Stripe renvoie l'événement", async () => {
    failures.push({ table: "commercial_confirmation_deliveries", operation: "read" });
    await expect(deliverOrder()).rejects.toThrow("issue de l'envoi inconnue");
    expect(accepted).toHaveLength(0);

    failures = [];
    await deliverOrder();
    expect(accepted).toHaveLength(1);
  });

  describe("envoi réussi dont la trace a échoué", () => {
    beforeEach(async () => {
      failures.push({
        table: "commercial_confirmation_deliveries",
        operation: "write",
        when: (values) => values.status === "sent",
      });
      await deliverOrder().catch(() => undefined);
      failures = [];
      expect(accepted).toHaveLength(1);
    });

    it("l'événement renvoyé par Stripe complète la trace sans second email", async () => {
      expect(journal.get("evt_order")).toBe("failed");
      vi.setSystemTime(ORDERED_AT + HOUR);
      await deliverOrder();
      expect(delivery()).toMatchObject({ status: "sent", provider_message_id: "email_1" });
      expect(accepted).toHaveLength(1);
    });

    it("passé le délai où Resend reconnaît l'envoi, plus rien ne le renvoie", async () => {
      await retryAfter(25);
      await deliverOrder();
      await retryAfter(49);
      expect(accepted).toHaveLength(1);
      expect(delivery()).toMatchObject({ status: "pending" });
    });
  });

  it.each([
    ["Resend a accepté l'email sans répondre", () => new DOMException("timeout", "TimeoutError")],
    ["Resend est en panne", () => new Response("", { status: 502 })],
    ["la clé d'idempotence a déjà servi", () => new Response("", { status: 409 })],
  ])("%s : issue inconnue, jamais renvoyé après la fenêtre", async (_label, answer) => {
    resend = answer;
    await expect(deliverOrder()).rejects.toThrow("issue de l'envoi inconnue");
    expect(delivery()).toMatchObject({ status: "pending" });
    // Un refus certain au second essai ne dit rien du premier.
    resend = () => new Response("", { status: 429 });
    vi.setSystemTime(ORDERED_AT + HOUR);
    await deliverOrder().catch(() => undefined);
    expect(delivery()).toMatchObject({ status: "pending", attempt_count: 1 });

    const before = accepted.length;
    resend = () => null;
    await retryAfter(25);
    expect(accepted).toHaveLength(before);
  });

  it("refus certain de Resend : tracé, repris par la relance même deux jours après", async () => {
    resend = () => Response.json({ message: `Invalid to: ${EMAIL}` }, { status: 422 });
    await expect(deliverOrder()).resolves.toMatchObject({ handled: true });
    expect(delivery()).toMatchObject({
      status: "failed",
      error_message: "Envoi refusé par Resend (422).",
    });
    resend = () => null;
    await retryAfter(48);
    expect(accepted).toHaveLength(1);
  });

  it("email parti mais clôture de l'événement en échec : renvoyé 26 heures après, rien ne repart", async () => {
    const answer = db.rpc.getMockImplementation()!;
    db.rpc.mockImplementation(async (name: string, args: Row) =>
      name === "complete_stripe_webhook_event" && args.p_processing_status === "processed"
        ? { data: null, error: broken }
        : answer(name, args),
    );
    await expect(deliverOrder()).rejects.toThrow();
    expect(delivery()).toMatchObject({ status: "sent" });
    expect(journal.get("evt_order")).toBe("failed");

    db.rpc.mockImplementation(answer);
    vi.setSystemTime(ORDERED_AT + 26 * HOUR);
    await deliverOrder();
    expect(journal.get("evt_order")).toBe("processed");
    expect(accepted).toHaveLength(1);
  });

  it.each([
    ["Auth en panne", () => Response.json({ msg: "unavailable" }, { status: 503 })],
    [
      "réseau coupé",
      () => {
        throw new TypeError("fetch failed");
      },
    ],
    ["404 d'une passerelle", () => Response.json({ message: "no Route matched" }, { status: 404 })],
  ])(
    "email peut-être parti, puis %s au renvoi : Stripe doit renvoyer encore",
    async (_label, answer) => {
      resend = () => new DOMException("timeout", "TimeoutError");
      await expect(deliverOrder()).rejects.toThrow("issue de l'envoi inconnue");
      resend = () => null;
      db.getUserById.mockImplementationOnce(authAnswers(answer));
      vi.setSystemTime(ORDERED_AT + HOUR);
      await expect(deliverOrder()).rejects.toThrow("issue de l'envoi inconnue");
      expect(journal.get("evt_order")).toBe("failed");
      expect(delivery()).toMatchObject({ status: "pending" });

      vi.setSystemTime(ORDERED_AT + 2 * HOUR);
      await deliverOrder();
      expect(delivery()).toMatchObject({ status: "sent" });
      expect(accepted).toHaveLength(1);
    },
  );

  it("la relance attend 15 minutes après le dernier essai", async () => {
    db.getUserById.mockResolvedValueOnce({ data: {}, error: broken });
    await deliverOrder();
    await expect(retryAfter(14 / 60)).resolves.toMatchObject({ candidateCount: 0 });
    await expect(retryAfter(15 / 60)).resolves.toMatchObject({ candidateCount: 1, sentCount: 1 });
  });

  it("la relance s'arrête après 8 essais", async () => {
    db.getUserById.mockResolvedValue({ data: {}, error: broken });
    await deliverOrder();
    for (let day = 1; day <= 7; day += 1) {
      await expect(retryAfter(24 * day)).resolves.toMatchObject({ candidateCount: 1 });
    }
    await expect(retryAfter(24 * 8)).resolves.toMatchObject({ candidateCount: 0 });
    expect(delivery()).toMatchObject({ status: "failed", attempt_count: 8 });
  });

  it.each([
    ["quota du jour", "daily_quota_exceeded"],
    ["envois trop rapprochés", "rate_limit_exceeded"],
  ])("%s : reporte sans consommer d'essai, puis part une seule fois", async (_label, name) => {
    // Les reprises immédiates d'un débit dépassé n'attendent pas.
    vi.stubGlobal("setTimeout", (run: () => void) => queueMicrotask(run));
    resend = () => Response.json({ name, message: `limite pour ${EMAIL}` }, { status: 429 });
    await expect(deliverOrder()).resolves.toMatchObject({ handled: true });
    for (let day = 1; day <= 9; day += 1) {
      await expect(retryAfter(24 * day)).resolves.toMatchObject({ candidateCount: 1 });
    }
    expect(delivery()).toMatchObject({ status: "failed", attempt_count: 0 });
    expect(logged.join()).not.toMatch(/client@|limite pour/);

    resend = () => null;
    await expect(retryAfter(24 * 10)).resolves.toMatchObject({ sentCount: 1 });
    await expect(retryAfter(24 * 11)).resolves.toMatchObject({ candidateCount: 0 });
    expect(accepted).toHaveLength(1);
    expect(delivery()).toMatchObject({ status: "sent", attempt_count: 1 });
  });

  it("refus définitif : chaque essai compte, la relance s'arrête après 8", async () => {
    resend = () => Response.json({ message: "refusé" }, { status: 422 });
    await deliverOrder();
    for (let day = 1; day <= 8; day += 1) await retryAfter(24 * day);
    expect(fetch).toHaveBeenCalledTimes(8);
    expect(delivery()).toMatchObject({ status: "failed", attempt_count: 8 });
  });

  it("limite pendant qu'un autre essai prépare le même email : un seul envoi", async () => {
    resend = () => Response.json({ name: "daily_quota_exceeded" }, { status: 429 });
    await deliverOrder();
    let calls = 0;
    resend = () =>
      (calls += 1) === 1 ? Response.json({ name: "daily_quota_exceeded" }, { status: 429 }) : null;
    vi.setSystemTime(ORDERED_AT + HOUR);
    await Promise.all([retryFailedCommercialConfirmations(), retryFailedCommercialConfirmations()]);
    await retryAfter(2);
    expect(accepted).toHaveLength(1);
    expect(delivery()).toMatchObject({ status: "sent" });
  });

  it("deux essais en même temps : un seul prend l'envoi", async () => {
    failures.push({ table: "commercial_acceptances", operation: "read" });
    await deliverOrder();
    failures = [];
    vi.setSystemTime(ORDERED_AT + HOUR);
    await Promise.all([retryFailedCommercialConfirmations(), retryFailedCommercialConfirmations()]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(delivery()).toMatchObject({ status: "sent", attempt_count: 2 });
  });

  it("échec durable : alerte d'exploitation après un jour, sans donnée personnelle", async () => {
    const alert = async (hours: number) => {
      vi.setSystemTime(ORDERED_AT + hours * HOUR);
      await runBillingReconciliationJob();
      return db.rpc.mock.calls
        .filter(([name]) => name === "sync_billing_reconciliation_alert")
        .at(-1)![1];
    };
    db.getUserById.mockResolvedValue({ data: {}, error: broken });
    await deliverOrder();
    const kind = "commercial_confirmation_undelivered";
    expect((await alert(2)).p_details.kinds).not.toHaveProperty(kind);

    await retryAfter(24);
    const opened = await alert(25);
    expect(opened).toMatchObject({ p_active: true, p_details: { kinds: { [kind]: 1 } } });
    expect(JSON.stringify([opened, logged, delivery()])).not.toContain(EMAIL);

    db.getUserById.mockResolvedValue({ data: { user: { email: EMAIL } }, error: null });
    await retryAfter(48);
    expect((await alert(49)).p_details.kinds).not.toHaveProperty(kind);
  });

  it("compte supprimé : ni relance ni alerte, et il ne prend pas la place d'un compte existant", async () => {
    db.getUserById.mockResolvedValueOnce({ data: {}, error: broken });
    await deliverOrder();
    const existing = delivery()!;
    const detached = (index: number) => ({
      ...existing,
      acceptance_id: `detached-${index}`,
      commercial_acceptances: { user_id: null },
    });
    tables.commercial_confirmation_deliveries = [
      ...Array.from({ length: 25 }, (_, index) => detached(index)),
      existing,
    ];
    await expect(retryAfter(25)).resolves.toMatchObject({ candidateCount: 1, sentCount: 1 });
    await expect(runBillingReconciliationJob()).resolves.toMatchObject({ kinds: {} });
  });

  it("compte supprimé avant le renvoi de Stripe : l'événement se termine, sans email ni alerte", async () => {
    failures.push({ table: "commercial_confirmation_deliveries", operation: "write" });
    await expect(deliverOrder()).rejects.toThrow("Suivi de la confirmation");
    failures = [];
    deleteAccount();
    await deliverOrder();
    expect(journal.get("evt_order")).toBe(order.statusOnceAccountDeleted);
    expect(accepted).toHaveLength(0);
    await expect(retryAfter(25)).resolves.toMatchObject({ candidateCount: 0 });
    await expect(runBillingReconciliationJob()).resolves.toMatchObject({ kinds: {} });
  });

  it("email peut-être parti, puis compte supprimé : l'événement se termine, sans relance ni alerte", async () => {
    resend = () => new DOMException("timeout", "TimeoutError");
    await expect(deliverOrder()).rejects.toThrow("issue de l'envoi inconnue");
    resend = () => null;
    deleteAccount();
    vi.setSystemTime(ORDERED_AT + HOUR);
    await deliverOrder();
    expect(journal.get("evt_order")).toBe(order.statusOnceAccountDeleted);
    expect(delivery()).toMatchObject({ status: "pending" });
    await expect(retryAfter(2)).resolves.toMatchObject({ candidateCount: 0 });
    vi.setSystemTime(ORDERED_AT + 25 * HOUR);
    await expect(runBillingReconciliationJob()).resolves.toMatchObject({ kinds: {} });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("commande passée sans ligne de suivi : ni relance, ni alerte", async () => {
    await expect(retryAfter(100)).resolves.toMatchObject({ candidateCount: 0 });
    await expect(runBillingReconciliationJob()).resolves.toMatchObject({ alert: "clear" });
    expect(accepted).toHaveLength(0);
  });
});

describe("confirmation d'un achat à l'unité : la vente et l'email", () => {
  beforeEach(() => {
    placeOrder(UNIT_PURCHASE);
  });

  it("deux événements en même temps pour le même achat : un déblocage, un email", async () => {
    await Promise.allSettled([deliverOrder("evt_a"), deliverOrder("evt_b")]);
    await deliverOrder("evt_a");
    await deliverOrder("evt_b");
    expect([journal.get("evt_a"), journal.get("evt_b")]).toEqual(["processed", "processed"]);
    expect(purchase.unlocks).toBe(1);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(accepted).toHaveLength(1);
  });

  it("payé après la suppression du compte : achat enregistré, événement terminé, sans email ni alerte", async () => {
    deleteAccount();
    await expect(deliverOrder()).resolves.toMatchObject({ handled: true });
    expect(purchase.state).toBe("paid");
    expect(journal.get("evt_order")).toBe("processed");
    expect(accepted).toHaveLength(0);
    await expect(retryAfter(25)).resolves.toMatchObject({ candidateCount: 0 });
    await expect(runBillingReconciliationJob()).resolves.toMatchObject({ kinds: {} });
  });

  it("trace perdue, puis relance quotidienne avant Stripe : le texte de relance ne fait pas un second email", async () => {
    failures.push({
      table: "commercial_confirmation_deliveries",
      operation: "write",
      when: (values) => values.status === "sent",
    });
    await expect(deliverOrder()).rejects.toThrow("issue de l'envoi inconnue");
    failures = [];
    await expect(retryAfter(1)).resolves.toMatchObject({ candidateCount: 1, sentCount: 0 });
    expect(delivery()).toMatchObject({ status: "pending" });
    vi.setSystemTime(ORDERED_AT + 2 * HOUR);
    await deliverOrder();
    expect(delivery()).toMatchObject({ status: "sent" });
    expect(purchase.unlocks).toBe(1);
    expect(accepted).toHaveLength(1);
  });

  it.each(["refunded", "disputed"] as const)(
    "achat %s avant le renvoi de Stripe : ni nouveau déblocage, ni email",
    async (state) => {
      failures.push({ table: "commercial_confirmation_deliveries", operation: "write" });
      await expect(deliverOrder()).rejects.toThrow("Suivi de la confirmation");
      failures = [];
      purchase.state = state;
      await expect(deliverOrder()).resolves.toMatchObject({ handled: false });
      expect(journal.get("evt_order")).toBe("ignored");
      expect(purchase).toMatchObject({ state, unlocks: 1 });
      expect(accepted).toHaveLength(0);
    },
  );

  describe("achat déjà contesté quand il est enregistré", () => {
    const closeDispute = (status: "won" | "lost") => {
      stripe.disputes.mockReturnValue([{ id: "dp_1", status }]);
      stripe.constructEvent.mockReturnValue({
        id: "evt_closed",
        type: "charge.dispute.closed",
        created: Date.now() / 1000,
        livemode: false,
        data: {
          object: {
            id: "dp_1",
            status,
            charge: { payment_intent: "pi_1", metadata: { purpose: "sale_unlock" } },
          },
        },
      });
      return handleStripeWebhook({
        payload: "{}",
        signature: "sig",
        reportFailedRefund: vi.fn(),
      });
    };

    beforeEach(async () => {
      stripe.disputes.mockReturnValue([{ id: "dp_1", status: "needs_response" }]);
      await expect(deliverOrder()).resolves.toMatchObject({ handled: true });
    });

    it("tant que la contestation dure : ni email, ni relance, ni alerte", async () => {
      await expect(retryAfter(25)).resolves.toMatchObject({ candidateCount: 0 });
      await expect(runBillingReconciliationJob()).resolves.toMatchObject({ kinds: {} });
      expect(purchase).toMatchObject({ state: "disputed" });
      expect(accepted).toHaveLength(0);
    });

    it("contestation gagnée : la confirmation part, une seule fois", async () => {
      vi.setSystemTime(ORDERED_AT + 48 * HOUR);
      await expect(closeDispute("won")).resolves.toMatchObject({ handled: true });
      journal.set("evt_closed", "failed");
      await closeDispute("won");
      expect(purchase.state).toBe("paid");
      expect(accepted).toHaveLength(1);
      expect(delivery()).toMatchObject({
        status: "sent",
        checkout_session_id: "cs_1",
        paid_at: new Date(ORDERED_AT).toISOString(),
      });
    });

    it("contestation gagnée : l'email cite le déblocage et le crédit, la vente a pu être retirée entre-temps", async () => {
      await closeDispute("won");
      const { text } = JSON.parse(String(vi.mocked(fetch).mock.calls[0]![1]!.body));
      expect(text).toContain("Si elle n’était plus débloquable au moment du paiement, un crédit");
    });

    it("clôture que la base n'applique pas : aucun email", async () => {
      const answer = db.rpc.getMockImplementation()!;
      db.rpc.mockImplementation(async (name: string, args: Row) =>
        name === "record_sale_unlock_payment_state"
          ? { data: false, error: null }
          : answer(name, args),
      );
      purchase.state = "paid";
      await expect(closeDispute("won")).resolves.toMatchObject({ handled: false });
      expect(accepted).toHaveLength(0);
      expect(delivery()).toBeUndefined();
    });

    it("achat remboursé juste après sa réouverture : aucun email", async () => {
      const answer = db.rpc.getMockImplementation()!;
      db.rpc.mockImplementation(async (name: string, args: Row) => {
        const result = await answer(name, args);
        if (name === "record_sale_unlock_payment_state") purchase.state = "refunded";
        return result;
      });
      await expect(closeDispute("won")).resolves.toMatchObject({ handled: true });
      expect(accepted).toHaveLength(0);
      expect(delivery()).toBeUndefined();
    });

    it("contestation perdue : aucun email", async () => {
      await expect(closeDispute("lost")).resolves.toMatchObject({ handled: true });
      expect(purchase.state).toBe("dispute_lost");
      expect(accepted).toHaveLength(0);
      expect(delivery()).toBeUndefined();
    });
  });

  describe("relance d'un envoi échoué, quand l'achat a changé depuis", () => {
    beforeEach(async () => {
      resend = () => new Response("", { status: 422 });
      await deliverOrder();
      expect(delivery()).toMatchObject({ status: "failed", attempt_count: 1 });
      resend = () => null;
    });

    it.each(["refunded", "dispute_lost"] as const)(
      "%s, accès retiré : aucun email, une seule reprise, aucune alerte",
      async (state) => {
        purchase.state = state;
        const acceptance = structuredClone(tables.commercial_acceptances);
        vi.setSystemTime(ORDERED_AT + 25 * HOUR);
        await expect(runBillingReconciliationJob()).resolves.toMatchObject({ alert: "clear" });
        logged = [];

        await expect(retryAfter(26)).resolves.toMatchObject({ candidateCount: 1, sentCount: 0 });
        await expect(retryAfter(50)).resolves.toMatchObject({ candidateCount: 0 });
        await expect(runBillingReconciliationJob()).resolves.toMatchObject({ alert: "clear" });
        expect(accepted).toHaveLength(0);
        expect(delivery()).toMatchObject({ status: "failed" });
        expect(logged.join()).not.toContain("commercial-confirmation");
        expect(tables.commercial_acceptances).toEqual(acceptance);
      },
    );

    it.each(["paid", "disputed"] as const)("%s : la confirmation part", async (state) => {
      purchase.state = state;
      await expect(retryAfter(21)).resolves.toMatchObject({ candidateCount: 1, sentCount: 1 });
      expect(accepted).toHaveLength(1);
    });

    it("état de l'achat illisible : rien ne part, l'échec est tracé, le passage suivant réessaie", async () => {
      failures.push({ table: "sale_unlock_purchases", operation: "read" });
      await expect(retryAfter(21)).resolves.toMatchObject({ candidateCount: 1, sentCount: 0 });
      expect(accepted).toHaveLength(0);
      expect(delivery()).toMatchObject({
        status: "failed",
        attempt_count: 2,
        error_message: "Préparation impossible (57014).",
      });
      expect(logged.join()).toContain("not_confirmed");

      failures = [];
      await expect(retryAfter(45)).resolves.toMatchObject({ candidateCount: 1, sentCount: 1 });
      expect(accepted).toHaveLength(1);
    });
  });

  it("état des achats illisible : les confirmations en retard restent signalées, l'échec est tracé", async () => {
    resend = () => new Response("", { status: 422 });
    await deliverOrder();
    logged = [];
    failures.push({ table: "sale_unlock_purchases", operation: "read" });
    await expect(listOverdueConfirmations(new Date(ORDERED_AT + 25 * HOUR))).resolves.toEqual([
      { checkoutSessionId: "cs_1", userId: USER_ID },
    ]);
    expect(logged.join()).toContain("57014");
    expect(logged.join()).not.toContain(EMAIL);
  });

  it("plus de 100 confirmations en retard : l'achat remboursé du second paquet est écarté", async () => {
    resend = () => new Response("", { status: 422 });
    await deliverOrder();
    purchase.state = "refunded";
    const existing = delivery()!;
    tables.commercial_confirmation_deliveries = [
      ...Array.from({ length: 100 }, (_, index) => ({
        ...existing,
        checkout_session_id: `cs_other_${index}`,
      })),
      existing,
    ];
    db.from.mockClear();
    const overdue = await listOverdueConfirmations(new Date(ORDERED_AT + 25 * HOUR));
    expect(overdue).toHaveLength(100);
    expect(overdue.map(({ checkoutSessionId }) => checkoutSessionId)).not.toContain("cs_1");
    expect(db.from.mock.calls.filter(([table]) => table === "sale_unlock_purchases")).toHaveLength(
      2,
    );
  });

  it("premier envoi : l'état de l'achat, que la base vient de donner, n'est pas relu", async () => {
    failures.push({ table: "sale_unlock_purchases", operation: "read" });
    await deliverOrder();
    expect(accepted).toHaveLength(1);
  });

  it("issue inconnue, puis achat remboursé : ni relance, ni alerte", async () => {
    resend = () => new Response("", { status: 502 });
    await expect(deliverOrder()).rejects.toThrow("issue de l'envoi inconnue");
    resend = () => null;
    purchase.state = "refunded";
    await expect(retryAfter(2)).resolves.toMatchObject({ candidateCount: 1, sentCount: 0 });
    await expect(retryAfter(4)).resolves.toMatchObject({ candidateCount: 0 });
    vi.setSystemTime(ORDERED_AT + 25 * HOUR);
    await expect(runBillingReconciliationJob()).resolves.toMatchObject({ alert: "clear" });
    expect(accepted).toHaveLength(0);
    expect(delivery()).toMatchObject({ status: "pending" });
  });
});

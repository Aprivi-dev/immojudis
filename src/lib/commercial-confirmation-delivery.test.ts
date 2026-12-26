import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * L'email « abonnement confirmé » de bout en bout : webhook Stripe, relance quotidienne et
 * rapprochement sur une base et un Resend en mémoire. Le faux Resend tient ses clés d'idempotence
 * 24 heures, comme le vrai : `accepted` compte les emails que le client reçoit.
 */
const { db, stripe } = vi.hoisted(() => ({
  db: { from: vi.fn(), rpc: vi.fn(), getUserById: vi.fn() },
  stripe: { constructEvent: vi.fn(), subscription: vi.fn() },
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
      checkout = { sessions: { list: none, retrieve: async () => ({ invoice: null }) } };
      paymentIntents = { retrieve: async () => ({ metadata: {} }) };
      invoices = { list: none };
      disputes = { list: none };
      events = { list: none };
    },
  };
});

import { handleStripeWebhook } from "@/lib/billing";
import { runBillingReconciliationJob } from "@/lib/billing-reconciliation";
import { retryFailedCommercialConfirmations } from "@/lib/commercial-acceptance";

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
          commercial_acceptances: { user_id: USER_ID },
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

function deliverOrder() {
  stripe.constructEvent.mockReturnValue({
    id: "evt_order",
    type: "checkout.session.completed",
    created: ORDERED_AT / 1000,
    livemode: false,
    data: {
      object: {
        id: "cs_1",
        mode: "subscription",
        payment_status: "paid",
        subscription: "sub_1",
        metadata: { user_id: USER_ID, commercial_acceptance_id: "acc_1" },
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

const accessWrites = () =>
  db.rpc.mock.calls.filter(([name]) => name === "apply_stripe_subscription_state").length;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: ORDERED_AT });
  vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_123");
  vi.stubEnv("STRIPE_WEBHOOK_SECRET", "whsec_confirmation");
  vi.stubEnv("STRIPE_ANALYSIS_PRICE_ID", "price_a");
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("ALERT_EMAIL_FROM", "Immojudis <contact@example.test>");
  vi.stubEnv("TRANSACTIONAL_EMAIL_FROM", "Immojudis <contact@example.test>");
  vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://immojudis.example");
  tables = {
    commercial_acceptances: [
      { id: "acc_1", offer_code: "analyse_subscription_recurring", evidence: {} },
    ],
  };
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
      return { data: [{ applied: true, reason: "applied" }], error: null };
    }
    return { data: null, error: null };
  });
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
  const keys = new Map<string, number>();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init: RequestInit) => {
      const answer = resend();
      if (answer instanceof Response) return answer;
      const key = new Headers(init.headers).get("idempotency-key")!;
      const usedAt = keys.get(key);
      if (usedAt === undefined || Date.now() - usedAt >= 24 * HOUR) {
        keys.set(key, Date.now());
        accepted.push({ to: JSON.parse(String(init.body)).to[0], at: Date.now() });
      }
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

describe("confirmation d'un abonnement", () => {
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

  it.each([
    ["le compte", () => db.getUserById.mockResolvedValueOnce({ data: {}, error: broken })],
    ["l'acceptation", () => failures.push({ table: "commercial_acceptances", operation: "read" })],
    ["l'abonnement", () => failures.push({ table: "user_subscriptions", operation: "read" })],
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
    expect(accessWrites()).toBe(1);
    expect(accepted).toHaveLength(0);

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
    expect(delivery()).toMatchObject({ status: "pending", attempt_count: 2 });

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

  it("email peut-être parti, puis compte illisible au renvoi : Stripe doit renvoyer encore", async () => {
    resend = () => new DOMException("timeout", "TimeoutError");
    await expect(deliverOrder()).rejects.toThrow("issue de l'envoi inconnue");
    resend = () => null;
    db.getUserById.mockResolvedValueOnce({ data: {}, error: broken });
    vi.setSystemTime(ORDERED_AT + HOUR);
    await expect(deliverOrder()).rejects.toThrow("issue de l'envoi inconnue");
    expect(delivery()).toMatchObject({ status: "pending" });

    vi.setSystemTime(ORDERED_AT + 2 * HOUR);
    await deliverOrder();
    expect(delivery()).toMatchObject({ status: "sent" });
    expect(accepted).toHaveLength(1);
  });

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

  it("commande passée sans ligne de suivi : ni relance, ni alerte", async () => {
    await expect(retryAfter(100)).resolves.toMatchObject({ candidateCount: 0 });
    await expect(runBillingReconciliationJob()).resolves.toMatchObject({ alert: "clear" });
    expect(accepted).toHaveLength(0);
  });
});

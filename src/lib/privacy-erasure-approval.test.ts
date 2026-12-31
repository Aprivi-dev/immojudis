import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const REQUEST_ID = "22222222-2222-4222-8222-222222222222";
const OTHER_REQUEST_ID = "33333333-3333-4333-8333-333333333333";
const EMAIL = "client@example.test";
const NOW = new Date("2027-01-10T10:00:00.000Z");
const MINUTE = 60_000;

type Row = Record<string, unknown> & { id: string; metadata: Record<string, unknown> };
type Result = { data?: unknown; count?: number | null; error: unknown };

/** Base en mémoire : `data_subject_requests` garde ses écritures ; les autres tables notent les suppressions. */
const state = vi.hoisted(() => ({
  requests: [] as Array<Record<string, unknown>>,
  version: 0,
  role: "user" as string | null,
  /** Abonnements chez Stripe, par client. */
  stripeSubscriptions: {} as Record<string, Array<{ status: string }>>,
  /** Paiements chez Stripe, avec leurs remboursements. */
  charges: [] as Array<Record<string, unknown>>,
  /** Statuts des litiges chez Stripe, par paiement. */
  disputes: {} as Record<string, string[]>,
  /** Solde du client Stripe, en centimes : négatif pour un avoir. */
  balance: 0,
  /** Le client n'existe pas chez Stripe, quand son solde se lit. */
  missingBalance: false,
  stripeReads: [] as string[],
  /** Statuts des factures chez Stripe. */
  invoices: [] as string[],
  /** Fins des accès payés d'avance (`stripe_checkout_access_grants`). */
  grantEnds: [] as string[],
  /** Lignes de `stripe_payment_lifecycle`. */
  payments: [] as Array<Record<string, unknown>>,
  subscription: null as Record<string, unknown> | null,
  purchases: [] as Array<Record<string, unknown>>,
  credits: { data: 0, error: null } as { data: number | null; error: unknown },
  blockingCounts: {} as Record<string, number>,
  deletes: [] as string[],
  /** Appelée avant chaque opération sur une demande ; rend une erreur pour simuler une panne. */
  onRequest: null as null | ((mode: string, payload: Record<string, unknown>) => unknown),
  failingTable: null as string | null,
  /** Appelée à chaque suppression dans une table. */
  onDelete: null as null | (() => void),
  deleteUser: vi.fn(),
  stripeDel: vi.fn(),
  stripeSearch: vi.fn(),
  stripeList: vi.fn(),
  sendEmail: vi.fn(),
}));

vi.mock("@/lib/billing-stripe", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/billing-stripe")>()),
  listCustomerSubscriptions: state.stripeList,
  getStripe: () => ({
    customers: {
      del: state.stripeDel,
      retrieve: async () => {
        state.stripeReads.push("customer");
        if (state.missingBalance) throw Object.assign(new Error(), { code: "resource_missing" });
        return state.stripeDel.mock.calls.length ? { deleted: true } : { balance: state.balance };
      },
    },
    invoices: {
      list: async ({ status }: { status: string }) => {
        state.stripeReads.push("invoices");
        return { data: state.invoices.filter((invoice) => invoice === status) };
      },
    },
    charges: {
      list: async function* () {
        state.stripeReads.push("charges");
        yield* state.charges;
      },
    },
    disputes: {
      list: async ({ charge }: { charge: string }) => {
        state.stripeReads.push("disputes");
        return { data: (state.disputes[charge] ?? []).map((status) => ({ status })) };
      },
    },
  }),
  findStripeCustomersOfAccount: state.stripeSearch,
}));
vi.mock("@/lib/send-tracked-email", () => ({ sendTrackedEmail: state.sendEmail }));
vi.mock("@/integrations/supabase/client.server", () => {
  const read = (row: Record<string, unknown>, path: string) =>
    path
      .split(/->>?/)
      .reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], row);

  function requestsQuery() {
    let mode = "select";
    let payload: Record<string, unknown> = {};
    let limit = Infinity;
    const filters: Array<(row: Record<string, unknown>) => boolean> = [];
    const orders: string[] = [];
    const run = (): { data: Array<Record<string, unknown>> | null; error: unknown } => {
      const error = state.onRequest?.(mode, payload);
      if (error) return { data: null, error };
      const rows = state.requests.filter((row) => filters.every((keep) => keep(row)));
      if (mode === "update") {
        for (const row of rows) {
          Object.assign(row, structuredClone(payload), { updated_at: `v${++state.version}` });
        }
      }
      rows.sort((a, b) => {
        const key = orders.find((column) => a[column] !== b[column]);
        return key ? (String(a[key]) < String(b[key]) ? -1 : 1) : 0;
      });
      return { data: structuredClone(rows.slice(0, limit)), error: null };
    };
    const query = {
      select: () => query,
      update: (value: Record<string, unknown>) => {
        mode = "update";
        payload = value;
        return query;
      },
      eq: (path: string, value: unknown) => {
        filters.push((row) => read(row, path) === value);
        return query;
      },
      neq: (path: string, value: unknown) => {
        filters.push((row) => read(row, path) !== value);
        return query;
      },
      in: (path: string, values: unknown[]) => {
        filters.push((row) => values.includes(read(row, path)));
        return query;
      },
      order: (column: string) => {
        orders.push(column);
        return query;
      },
      limit: (value: number) => {
        limit = value;
        return query;
      },
      single: async () => {
        const { data, error } = run();
        return {
          data: data?.[0] ?? null,
          error: error ?? (data?.length ? null : { code: "PGRST116" }),
        };
      },
      then: (resolve: (result: Result) => unknown) => resolve(run()),
    };
    return query;
  }

  function otherTable(table: string) {
    let result: Result = { data: [], error: null };
    let deleting = false;
    const query: Record<string, unknown> = {
      select: (_columns: string, options?: { head?: boolean }) => {
        if (options?.head) result = { count: state.blockingCounts[table] ?? 0, error: null };
        else if (table === "sale_unlock_purchases") result = { data: state.purchases, error: null };
        else if (table === "stripe_payment_lifecycle") {
          result = { data: state.payments, error: null };
        } else if (table === "stripe_checkout_access_grants") {
          result = { data: state.grantEnds.map((access_end) => ({ access_end })), error: null };
        }
        return query;
      },
      delete: () => {
        deleting = true;
        return query;
      },
      eq: (column: string, value: unknown) => {
        if (["state", "payment_intent_id"].includes(column) && Array.isArray(result.data)) {
          result = { data: result.data.filter((row) => row[column] === value), error: null };
        }
        if (deleting) {
          state.onDelete?.();
          const failed = state.failingTable === table;
          if (!failed) state.deletes.push(`${table}.${column}`);
          result = failed
            ? { count: null, error: { message: `row of ${EMAIL} is locked` } }
            : { count: 1, error: null };
        }
        return query;
      },
      maybeSingle: async () => ({
        data:
          (!state.deletes.includes(`${table}.user_id`) &&
            {
              user_profiles: state.role && { user_role: state.role },
              user_subscriptions: state.subscription,
              stripe_payment_lifecycle: (result.data as Row[] | null)?.[0],
            }[table]) ||
          null,
        error: null,
      }),
      then: (resolve: (value: Result) => unknown) => resolve(result),
    };
    query.gt = (column: string, value: string) => {
      if (column === "paid_at") {
        const rows = result.data as Row[];
        result = { data: rows.filter((row) => String(row.paid_at ?? "") > value), error: null };
      }
      if (column === "access_end") {
        result = { data: state.grantEnds.filter((end) => end > value), error: null };
      }
      return query;
    };
    for (const step of ["ilike", "order", "range", "gte", "in", "limit", "is", "not"]) {
      query[step] ??= () => query;
    }
    return query;
  }

  return {
    supabaseAdmin: {
      auth: { admin: { deleteUser: state.deleteUser } },
      storage: {
        from: () => ({
          list: async () => ({
            data: [],
            error: state.failingTable === "storage" ? new Error("storage down") : null,
          }),
          remove: async () => ({ error: null }),
        }),
      },
      rpc: async () => state.credits,
      from: (table: string) =>
        table === "data_subject_requests" ? requestsQuery() : otherTable(table),
    },
  };
});

import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import {
  ERASURE_APPROVAL_MAX_ATTEMPTS,
  ERASURE_APPROVAL_VALIDITY_HOURS,
  runApprovedErasure,
} from "./privacy-erasure-approval";
import { followUpPrivacyRequests } from "./privacy-request-notifications";
import {
  ERASURE_TABLES,
  executeApprovedErasure,
  executePrivacyErasure,
  getErasureGuardForRequest,
  privacyErasureExecuteSchema,
  updatePrivacyRequestForAdmin,
} from "./privacy-requests";

const minutesAfter = (minutes: number) => new Date(NOW.getTime() + minutes * MINUTE);

function approved(overrides: Record<string, unknown> = {}) {
  return {
    status: "approved",
    approved_at: minutesAfter(-10).toISOString().replace("Z", "+00:00"),
    attempts: 0,
    ...overrides,
  };
}

const SENT = { status: "sent", attempts: 1 };

function request(overrides: Record<string, unknown> = {}): Row {
  return {
    id: REQUEST_ID,
    request_type: "erasure",
    status: "in_review",
    identity_status: "verified",
    message: null,
    submitted_at: "2027-01-02T10:00:00.000Z",
    acknowledged_at: "2027-01-02T10:00:00.000Z",
    due_at: "2027-02-02T10:00:00.000Z",
    completed_at: null,
    resolution_code: null,
    requester_email: EMAIL,
    user_id: USER_ID,
    operator_notes: "Note de l'opérateur",
    updated_at: "v0",
    metadata: {
      source: "authenticated_rights_portal",
      notifications: { operator: SENT, acknowledgement: SENT },
      erasure_approval: approved(),
    },
    ...overrides,
  };
}

function stored(id = REQUEST_ID): Row {
  return state.requests.find((row) => row.id === id) as Row;
}
const approvalOf = (row: Row) => row.metadata.erasure_approval as Record<string, unknown>;

function expectNothingErased() {
  expect(state.deletes).toEqual([]);
  expect(state.stripeDel).not.toHaveBeenCalled();
  expect(state.deleteUser).not.toHaveBeenCalled();
  expect(state.sendEmail).not.toHaveBeenCalled();
}

let logged: string[];

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("TRANSACTIONAL_EMAIL_FROM", "Immojudis <contact@example.test>");
  vi.stubEnv("SITE_URL", "https://example.test");
  logged = [];
  vi.spyOn(console, "warn").mockImplementation((line: string) => void logged.push(line));
  Object.assign(state, {
    requests: [request()],
    version: 0,
    role: "user",
    subscription: { stripe_customer_id: "cus_1" },
    stripeSubscriptions: {},
    charges: [],
    disputes: {},
    balance: 0,
    missingBalance: false,
    stripeReads: [],
    invoices: [],
    grantEnds: [],
    payments: [],
    purchases: [],
    credits: { data: 0, error: null },
    blockingCounts: {},
    deletes: [],
    onRequest: null,
    failingTable: null,
    onDelete: null,
  });
  state.deleteUser.mockReset().mockImplementation(async () => {
    // `on delete set null` : la demande perd son compte.
    for (const row of state.requests) if (row.user_id === USER_ID) row.user_id = null;
    return { error: null };
  });
  state.stripeDel.mockReset().mockResolvedValue({ deleted: true });
  state.stripeSearch.mockReset().mockResolvedValue([]);
  state.stripeList
    .mockReset()
    .mockImplementation(async (_stripe, id: string) => state.stripeSubscriptions[id] ?? []);
  state.sendEmail.mockReset().mockResolvedValue({ id: "email-1" });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const twoDaysAgo = new Date(NOW.getTime() - 2 * 86_400_000).toISOString();
const past = { status: "cancelled", current_period_end: "2026-01-01T00:00:00.000Z" };

/** Paiement chez Stripe : 59 €, sans remboursement ni litige. */
const charge = (overrides: Record<string, unknown> = {}) => ({
  id: "ch_1",
  status: "succeeded",
  amount: 5900,
  amount_refunded: 0,
  disputed: false,
  payment_intent: { id: "pi_1", metadata: {} },
  refunds: { data: [] },
  ...overrides,
});
const refund = (status: string, amount = 5900, created = 1) => ({ status, amount, created });
const withRefunds = (...data: unknown[]) => charge({ refunds: { data } });
const purchase = (overrides: Record<string, unknown> = {}) => ({
  id: "p",
  state: "pending",
  payment_intent_id: null,
  created_at: "2026-06-01T00:00:00.000Z",
  updated_at: "2026-06-01T00:00:00.000Z",
  paid_at: null,
  ...overrides,
});
/** Paiement d'un achat à l'unité, d'après les métadonnées de sa session. */
const purchaseCharge = (overrides: Record<string, unknown> = {}) =>
  charge({
    payment_intent: { id: "pi_1", metadata: { purpose: "sale_unlock", purchase_id: "p" } },
    ...overrides,
  });

type Obstacle = [label: string, arrange: () => void, reason: string];

/** Se règle ou se termine : même refus par le bouton de Conformité et après l'accord du propriétaire. */
const REFUSALS: Obstacle[] = [
  ["compte administrateur", () => (state.role = "admin"), "compte administrateur"],
  [
    "ligne qui retient le compte",
    () => (state.blockingCounts = { information_agent_cases: 1 }),
    "Des lignes empêchent la suppression du compte",
  ],
  [
    "abonnement actif",
    () => (state.subscription = { status: "active", current_period_end: "2099-01-01T00:00:00Z" }),
    "Abonnement Analyse actif",
  ],
  [
    "abonnement encore rétractable",
    () =>
      (state.subscription = {
        ...past,
        stripe_subscription_id: "sub_1",
        metadata: { stripe_subscription_created_at: twoDaysAgo },
      }),
    "souscrit depuis moins de 14 jours",
  ],
  [
    "achat rétractable",
    () =>
      (state.purchases = [
        { id: "p", state: "paid", paid_at: twoDaysAgo, amount_cents: 1900, currency: "eur" },
      ]),
    "encore dans le délai de rétractation",
  ],
  [
    "achat déduit d'un abonnement",
    () =>
      (state.purchases = [
        {
          id: "p",
          state: "paid",
          paid_at: twoDaysAgo,
          amount_cents: 1900,
          currency: "eur",
          deducted_checkout_session_id: "cs_1",
        },
      ]),
    "déduit(s) du premier mois",
  ],
  [
    "rétractation en cours",
    () =>
      state.requests.push(
        request({ id: OTHER_REQUEST_ID, request_type: "contract_withdrawal", metadata: {} }),
      ),
    "Rétractation d’un contrat",
  ],
  ...["access", "portability", "restriction", "erasure"].map(
    (type): [string, () => void, string] => [
      `autre demande ouverte du compte (${type})`,
      () =>
        state.requests.push(
          request({ id: OTHER_REQUEST_ID, request_type: type, status: "received", metadata: {} }),
        ),
      "Une autre demande de ce compte est ouverte",
    ],
  ),
  ["profil absent", () => (state.role = null), "rôle de ce compte est inconnu"],
  ...["active", "trialing", "past_due", "unpaid", "incomplete", "paused"].map(
    (status): [string, () => void, string] => [
      `abonnement Stripe ${status}, absent de la base`,
      () => {
        state.stripeSearch.mockResolvedValue([{ id: "cus_2" }]);
        state.stripeSubscriptions = { cus_2: [{ status: "canceled" }, { status }] };
      },
      "Un abonnement n'est pas terminé chez Stripe",
    ],
  ),
  ...["trialing", "active", "past_due", "paused"].map((status): [string, () => void, string] => [
    `abonnement ${status} en base, sans période payée`,
    () =>
      (state.subscription = {
        status,
        current_period_end: null,
        stripe_customer_id: "cus_1",
        stripe_subscription_id: "sub_1",
        metadata: { stripe_subscription_created_at: "2026-06-01T00:00:00Z" },
      }),
    "L'abonnement enregistré n'est pas terminé",
  ]),
  ...["pending", "disputed"].map((status): [string, () => void, string] => [
    `achat ${status}`,
    () =>
      (state.purchases = [
        purchase({ state: status, updated_at: minutesAfter(-20).toISOString() }),
      ]),
    "Un achat à l'unité n'est pas terminé",
  ]),
  [
    "ancien achat en attente, relancé par une nouvelle page de paiement",
    () => (state.purchases = [purchase({ updated_at: minutesAfter(-47 * 60).toISOString() })]),
    "Un achat à l'unité n'est pas terminé",
  ],
  ...["pending", "expired", null].map((status): [string, () => void, string] => [
    `paiement reçu, achat ${status ?? "absent"} en base`,
    () => {
      state.purchases = status ? [purchase({ state: status })] : [];
      state.charges = [purchaseCharge({ amount_refunded: 1000 })];
    },
    "Un paiement reçu par Stripe n'est pas enregistré : le régler d'abord.",
  ]),
  [
    "paiement non enregistré, litige gagné",
    () => {
      state.charges = [purchaseCharge({ disputed: true })];
      state.disputes = { ch_1: ["won"] };
    },
    "Un paiement reçu par Stripe n'est pas enregistré",
  ],
  [
    "avoir au solde du client Stripe",
    () => (state.balance = -4000),
    "Un avoir de 40\u00a0€ reste au solde du client Stripe",
  ],
  [
    "litige ouvert chez Stripe, inconnu de la base",
    () => {
      state.charges = [charge({ disputed: true })];
      state.disputes = { ch_1: ["won", "needs_response"] };
    },
    "Un paiement est contesté",
  ],
  [
    "litige sur un abonnement déjà terminé",
    () => {
      state.subscription = {
        ...past,
        stripe_customer_id: "cus_1",
        stripe_subscription_id: "sub_1",
        metadata: { stripe_subscription_created_at: "2026-06-01T00:00:00Z" },
      };
      state.stripeSubscriptions = { cus_1: [{ status: "canceled" }] };
      state.payments = [{ state: "paid" }, { state: "disputed" }];
    },
    "Un paiement est contesté",
  ],
  [
    "facture non réglée",
    () => (state.invoices = ["paid", "open"]),
    "Une facture n'est pas réglée chez Stripe",
  ],
  [
    "accès payé d'avance encore ouvert",
    () => (state.grantEnds = [minutesAfter(60).toISOString()]),
    "Un accès payé d'avance est encore ouvert",
  ],
  ...["pending", "requires_action"].map((status): [string, () => void, string] => [
    `remboursement ${status}`,
    () => (state.charges = [withRefunds(refund(status))]),
    "Un remboursement est en cours",
  ]),
  [
    "paiement d'abonnement ouvert",
    () =>
      (state.subscription = {
        status: "active",
        current_period_end: null,
        metadata: { analyse_checkout_reserved_at: minutesAfter(-5).toISOString() },
      }),
    "Un paiement d'abonnement est ouvert",
  ],
  [
    "achat retenu par un paiement d'abonnement ouvert",
    () =>
      (state.purchases = [
        {
          id: "p",
          state: "paid",
          paid_at: "2026-10-01T00:00:00Z",
          deduction_reserved_token: "t",
          deduction_reserved_at: minutesAfter(-5).toISOString(),
        },
      ]),
    "Un achat à l'unité n'est pas terminé",
  ],
  ["crédit non utilisé", () => (state.credits = { data: 1, error: null }), "crédit(s) d'achat"],
  [
    "crédits non vérifiables",
    () => (state.credits = { data: null, error: { code: "PGRST202" } }),
    "non vérifiables",
  ],
];

/** N'évoluera plus : refus après l'accord du propriétaire, confirmation motif par motif par le bouton. */
const DEFINITIVE: Obstacle[] = [
  [
    "abonnement à date inconnue",
    () => (state.subscription = { ...past, stripe_subscription_id: "sub_1", metadata: {} }),
    "date de souscription inconnue",
  ],
  [
    "abonnement à date illisible",
    () =>
      (state.subscription = {
        ...past,
        stripe_subscription_id: "sub_1",
        metadata: { stripe_subscription_created_at: "pas une date" },
      }),
    "date de souscription inconnue",
  ],
  [
    "achat perdu en litige",
    () => (state.purchases = [{ id: "p", state: "dispute_lost" }]),
    "1 achat(s) à l'unité perdu(s) en litige",
  ],
  [
    "achat resté sans paiement après l'expiration de sa page",
    () => (state.purchases = [purchase({ updated_at: "2027-01-08T09:00:00.000Z" })]),
    "resté(s) sans paiement connu",
  ],
  [
    "remboursement échoué",
    () => (state.charges = [withRefunds(refund("failed"))]),
    "Le titulaire peut ne pas avoir reçu jusqu'à 59\u00a0€ (paiement ch_1). Confirmer seulement s'il a été remboursé autrement.",
  ],
];

const auth = { userId: "admin", isAdmin: true } as unknown as SupabaseAuthContext;
const pressButton = (confirmedReasons?: string[]) =>
  executePrivacyErasure({
    auth,
    input: { requestId: REQUEST_ID, confirmEmail: EMAIL, confirmedReasons },
  });
const readGuard = () => getErasureGuardForRequest({ auth, requestId: REQUEST_ID });
const CHANGED = {
  status: 409,
  message: "La demande vient de changer, rechargez la page.",
};

describe("effacement approuvé : exécution", () => {
  it("fait les mêmes suppressions que le bouton, clôt la demande et envoie un seul email de clôture", async () => {
    await expect(runApprovedErasure(NOW)).resolves.toEqual({ outcome: "executed" });
    const deletes = state.deletes;
    expect(state.stripeDel).toHaveBeenCalledExactlyOnceWith("cus_1");
    expect(state.deleteUser).toHaveBeenCalledExactlyOnceWith(USER_ID);
    expect(stored()).toMatchObject({ status: "completed", resolution_code: "erasure_executed" });
    expect(approvalOf(stored())).toMatchObject({ status: "executed", attempts: 1 });
    expect(stored().metadata).toMatchObject({
      source: "authenticated_rights_portal",
      erasure: { account_id: USER_ID, started_by: "owner_approval" },
      notifications: { operator: SENT, acknowledgement: SENT, closure: { status: "sent" } },
    });
    expect(stored().operator_notes).toContain('"executed_by":"owner_approval"');

    // Passages suivants : rien de plus.
    await followUpPrivacyRequests(minutesAfter(30));
    await expect(runApprovedErasure(minutesAfter(30))).resolves.toEqual({ outcome: "none" });
    expect(state.sendEmail).toHaveBeenCalledTimes(1);
    expect(state.sendEmail.mock.calls[0][0]).toMatchObject({
      templateKey: "privacy_request_closure",
    });

    state.requests = [request()];
    state.deletes = [];
    await pressButton();
    expect(deletes.length).toBeGreaterThan(30);
    expect(deletes).toEqual(state.deletes);
  });

  it("n'exécute qu'une demande par passage, la plus ancienne d'abord", async () => {
    state.requests = [
      request({ id: OTHER_REQUEST_ID, submitted_at: "2027-01-03T10:00:00.000Z", user_id: "other" }),
      request(),
    ];
    await runApprovedErasure(NOW);
    expect(stored().status).toBe("completed");
    expect(stored(OTHER_REQUEST_ID).status).toBe("in_review");
    state.deletes = [];
    await runApprovedErasure(minutesAfter(30));
    expect(stored(OTHER_REQUEST_ID).status).toBe("completed");
  });

  it("deux passages simultanés n'exécutent qu'une fois", async () => {
    const outcomes = await Promise.all([runApprovedErasure(NOW), runApprovedErasure(NOW)]);
    expect(outcomes.map(({ outcome }) => outcome).sort()).toEqual(["executed", "none"]);
    expect(state.stripeDel).toHaveBeenCalledTimes(1);
    expect(state.sendEmail).toHaveBeenCalledTimes(1);
  });
});

describe("effacement approuvé : rien n'est supprimé", () => {
  it.each<[string, () => void, string]>([
    ...REFUSALS,
    ...DEFINITIVE,
    [
      "identité non vérifiée",
      () => (state.requests = [request({ identity_status: "authenticated" })]),
      "Vérifiez l'identité",
    ],
    [
      "autre type de demande",
      () => (state.requests = [request({ request_type: "access" })]),
      "pas une demande d'effacement",
    ],
    [
      "professionnel sans compte",
      () => {
        const row = request({ user_id: null });
        row.metadata.source = "information_agent_professional_link";
        state.requests = [row];
      },
      "pas titulaire d'un compte",
    ],
    [
      "compte disparu sans effacement commencé",
      () => (state.requests = [request({ user_id: null })]),
      "Le compte n'existe plus",
    ],
    [
      "approbation expirée",
      () => {
        const row = request();
        row.metadata.erasure_approval = approved({
          approved_at: minutesAfter(-ERASURE_APPROVAL_VALIDITY_HOURS * 60 - 1).toISOString(),
        });
        state.requests = [row];
      },
      "Approbation expirée",
    ],
    [
      "approbation expirée, malgré un effacement commencé avant elle",
      () => {
        const row = request();
        row.metadata.erasure = { account_id: USER_ID, started_at: "2026-12-01T10:00:00.000Z" };
        row.metadata.erasure_approval = approved({
          approved_at: minutesAfter(-ERASURE_APPROVAL_VALIDITY_HOURS * 60 - 1).toISOString(),
        });
        state.requests = [row];
      },
      "Approbation expirée",
    ],
  ])("%s : refus motivé, sans nouvel essai", async (_label, arrange, reason) => {
    arrange();
    await expect(runApprovedErasure(NOW)).resolves.toEqual({ outcome: "refused" });
    expect(approvalOf(stored())).toMatchObject({
      status: "refused",
      reason: expect.stringContaining(reason),
    });
    expect(approvalOf(stored()).reason).toContain(
      stored().metadata.erasure ? "Un effacement avait commencé" : "Rien n'a été supprimé.",
    );
    expect(stored().operator_notes).toMatch(
      /^Note de l'opérateur\nEffacement approuvé refusé le 10 janvier 2027/,
    );
    expect(stored().operator_notes).toContain(reason);
    expect(stored().status).toBe("in_review");
    expect(stored().metadata.notifications).toEqual({ operator: SENT, acknowledgement: SENT });

    await expect(runApprovedErasure(minutesAfter(30))).resolves.toEqual({ outcome: "none" });
    expectNothingErased();
  });

  it.each<[string, Record<string, unknown>]>([
    ["sans marque", { metadata: {} }],
    ["marque illisible", { metadata: { erasure_approval: { status: "approved" } } }],
    ["marque refusée", { metadata: { erasure_approval: approved({ status: "refused" }) } }],
    ["demande close", { status: "completed" }],
  ])("%s : la demande est ignorée", async (_label, overrides) => {
    state.requests = [request(overrides)];
    await expect(runApprovedErasure(NOW)).resolves.toEqual({ outcome: "none" });
    expect(stored().updated_at).toBe("v0");
    expectNothingErased();
  });

  it("demande close pendant le passage : refus, sans trace ajoutée", async () => {
    state.onRequest = (mode) => {
      if (mode === "update") stored().status = "rejected";
      return null;
    };
    await expect(runApprovedErasure(NOW)).resolves.toEqual({ outcome: "refused" });
    expect(stored().operator_notes).toBe("Note de l'opérateur");
    expectNothingErased();
  });

  it("un journal opérateur plein garde la raison du refus, dans la limite de la base", async () => {
    state.requests = [
      request({ operator_notes: "x".repeat(8000), identity_status: "authenticated" }),
    ];
    await runApprovedErasure(NOW);
    expect(stored().operator_notes).toHaveLength(8000);
    expect(stored().operator_notes).toContain("Vérifiez l'identité");
  });
});

describe("effacement par le bouton de Conformité", () => {
  it.each([
    [
      "abonnement",
      () =>
        (state.subscription = {
          ...past,
          stripe_subscription_id: "sub_1",
          metadata: { stripe_subscription_created_at: "2026-12-25T10:00:00.000Z" },
        }),
    ],
    [
      "achat à l'unité",
      () => (state.purchases = [purchase({ state: "paid", paid_at: "2026-12-25T10:00:00.000Z" })]),
    ],
  ])(
    "%s : l'effacement attend la fin du délai (vendredi 8 janvier) et sa marge d'outre-mer",
    async (_label, arrange) => {
      arrange();
      vi.setSystemTime(new Date("2027-01-09T22:59:59.000Z"));
      expect((await readGuard()).refusals.join(" ")).toContain("marge d'outre-mer comprise");
      vi.setSystemTime(new Date("2027-01-09T23:00:00.000Z"));
      expect((await readGuard()).refusals).toEqual([]);
    },
  );

  it("achat payé un vendredi soir, déjà samedi outre-mer : l'effacement attend encore le lundi du report", async () => {
    state.purchases = [purchase({ state: "paid", paid_at: "2026-11-06T21:30:00.000Z" })];
    vi.setSystemTime(new Date("2026-11-23T20:00:00.000Z"));
    expect((await readGuard()).refusals.join(" ")).toContain("encore dans le délai");
  });

  it.each(REFUSALS)("%s : refus, même confirmé", async (_label, arrange, reason) => {
    arrange();
    const { refusals, confirmations } = await readGuard();
    expect(refusals.join(" ")).toContain(reason);
    // Une page ouverte avant l'envoi : ses champs en trop n'ouvrent rien.
    const input = privacyErasureExecuteSchema.parse({
      requestId: REQUEST_ID,
      confirmEmail: EMAIL,
      confirmFinancialImpact: true,
      confirmedReasons: [...refusals, ...confirmations],
    });
    const refusal = await executePrivacyErasure({ auth, input }).catch((error: unknown) => error);
    expect(refusal).toMatchObject({ status: 409, message: expect.stringContaining(reason) });
    expect((refusal as Error).message).not.toContain(EMAIL);
    expect(stored().metadata).not.toHaveProperty("erasure");
    expectNothingErased();
  });

  it.each(DEFINITIVE)(
    "%s : à confirmer, puis gardé au journal",
    async (_label, arrange, reason) => {
      arrange();
      const { refusals, confirmations } = await readGuard();
      expect(refusals).toEqual([]);
      expect(confirmations).toEqual([expect.stringContaining(reason)]);
      await expect(pressButton()).rejects.toMatchObject({
        status: 409,
        message: expect.stringContaining(reason),
      });
      expectNothingErased();

      await pressButton(confirmations);
      expect(stored().status).toBe("completed");
      const [note, start, report] = (stored().operator_notes as string).split("\n");
      expect(note).toBe("Note de l'opérateur");
      expect(start).toMatch(/^Effacement lancé le .* motifs confirmés : /);
      expect(start).toContain(confirmations[0]);
      expect(JSON.parse(report!.split("Effacement exécuté: ")[1]!)).toMatchObject({
        confirmed_reasons: confirmations,
      });
      expect(stored().operator_notes).not.toContain(EMAIL);
    },
  );

  it("chaque motif définitif se confirme, et la liste doit être celle du moment", async () => {
    state.purchases = [{ id: "p", state: "dispute_lost" }];
    const seen = (await readGuard()).confirmations;
    state.charges = [withRefunds(refund("failed"))];
    await expect(pressButton(seen)).rejects.toMatchObject({ status: 409 });

    // Un motif disparu depuis la lecture : la page n'est plus à jour non plus.
    const both = (await readGuard()).confirmations;
    expect(both).toHaveLength(2);
    state.charges = [];
    await expect(pressButton(both)).rejects.toMatchObject({ status: 409 });
    state.purchases = [];
    await expect(pressButton(seen)).rejects.toMatchObject({
      message: "Les motifs confirmés ne sont plus d'actualité, rechargez la page.",
    });
    expectNothingErased();
  });

  it("compte déjà supprimé : un texte envoyé sans avoir été vérifié n'entre pas au journal", async () => {
    const row = request();
    row.user_id = null;
    row.metadata.erasure = { account_id: USER_ID, started_at: "2027-01-09T10:00:00.000Z" };
    state.requests = [row];
    await pressButton([`Texte libre ${EMAIL}`]);
    expect(stored().status).toBe("completed");
    expect(stored().operator_notes).not.toContain("Texte libre");
  });

  it.each<[string, unknown[], string | null]>([
    ["59 € échoués, puis 5 € rendus", [refund("failed"), refund("succeeded", 500, 2)], "54"],
    ["5 € rendus, puis 54 € échoués", [refund("succeeded", 500), refund("failed", 5400, 2)], "54"],
    ["10 € échoués, puis refaits", [refund("failed", 1000), refund("succeeded", 1000, 2)], "10"],
    [
      "deux moitiés, la première échoue après coup",
      [refund("failed", 2950), refund("succeeded", 2950, 2)],
      "29,50",
    ],
    [
      "30 € échoués, puis 29 € rendus",
      [refund("failed", 3000), refund("succeeded", 2900, 2)],
      "30",
    ],
    ["tout échoué, puis tout rendu", [refund("failed"), refund("succeeded", 5900, 2)], null],
    [
      "10 € rendus, puis 10 € échoués",
      [refund("succeeded", 1000), refund("failed", 1000, 2)],
      "10",
    ],
    [
      "deux essais échoués du même remboursement",
      [refund("failed"), refund("failed", 5900, 2)],
      "59",
    ],
  ])("%s : la somme qui peut manquer", async (_label, refunds, euros) => {
    state.charges = [withRefunds(...refunds)];
    expect((await readGuard()).confirmations).toEqual(
      euros ? [expect.stringContaining(`pas avoir reçu jusqu'à ${euros}\u00a0€`)] : [],
    );
  });

  it("deux paiements au remboursement échoué : un motif chacun", async () => {
    const failed = { data: [refund("failed", 1900)] };
    state.charges = ["ch_1", "ch_2"].map((id) => charge({ id, amount: 1900, refunds: failed }));
    expect((await readGuard()).confirmations).toEqual([
      expect.stringContaining("(paiement ch_1)"),
      expect.stringContaining("(paiement ch_2)"),
    ]);
  });

  it("litige connu de la base et de Stripe : un seul motif", async () => {
    state.payments = [{ payment_intent_id: "pi_1", state: "disputed" }];
    state.charges = [charge({ disputed: true })];
    state.disputes = { ch_1: ["under_review"] };
    expect((await readGuard()).refusals).toEqual(["Un paiement est contesté auprès de la banque."]);
  });

  it("un client Stripe trouvé par la recherche : trois lectures, plus la recherche", async () => {
    state.stripeSearch.mockResolvedValue([{ id: "cus_1", balance: 0 }]);
    state.charges = [charge()];
    await readGuard();
    expect(state.stripeSearch).toHaveBeenCalledTimes(1);
    expect(state.stripeList).toHaveBeenCalledTimes(1);
    expect(state.stripeReads.sort()).toEqual(["charges", "invoices"]);
  });

  it("un motif qui peut se régler l'emporte sur les motifs confirmés", async () => {
    state.purchases = [{ id: "p", state: "dispute_lost" }];
    state.credits = { data: 1, error: null };
    await expect(pressButton((await readGuard()).confirmations)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("crédit(s) d'achat"),
    });
    expectNothingErased();
  });

  it("profil absent : refus, même effacement commencé (le compte peut être administrateur)", async () => {
    state.role = null;
    const row = request();
    row.metadata.erasure = {
      account_id: USER_ID,
      started_at: "2027-01-09T10:00:00.000Z",
      deletion_checked_at: "2027-01-09T10:00:00.000Z",
    };
    state.requests = [row];
    await expect(pressButton()).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("Le rôle de ce compte est inconnu"),
    });
    expectNothingErased();
  });

  it("Stripe ne répond pas : rien de supprimé", async () => {
    state.stripeList.mockRejectedValue(new Error("api_down"));
    await expect(pressButton()).rejects.toThrow("api_down");
    await expect(readGuard()).rejects.toThrow("api_down");
    expectNothingErased();
  });

  it("client introuvable à une lecture de Stripe : ce que les autres lisent compte", async () => {
    state.stripeList.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      return [{ status: "active" }];
    });
    state.missingBalance = true;
    expect((await readGuard()).refusals).toEqual(["Un abonnement n'est pas terminé chez Stripe."]);
  });

  it("litiges ou solde illisibles chez Stripe : vérification impossible, jamais un motif", async () => {
    state.charges = [charge({ disputed: true })];
    state.disputes = null as never;
    await expect(readGuard()).rejects.toThrow();
    await expect(pressButton()).rejects.toThrow();
    expectNothingErased();
  });

  it("une table en échec : l'erreur nomme la table, jamais la personne", async () => {
    state.failingTable = "user_favorites";
    const failure = (await pressButton().catch((error: unknown) => error)) as Error;
    expect(failure.message).toBe("Erasure failed in user_favorites: unknown");
  });

  it("identité retirée pendant les contrôles : refus", async () => {
    state.stripeList.mockImplementationOnce(async () => {
      stored().identity_status = "additional_verification_required";
      return [];
    });
    await expect(pressButton()).rejects.toMatchObject({ status: 409 });
    expectNothingErased();
  });

  it("demande changée juste avant le départ : à recharger, rien de supprimé", async () => {
    state.onRequest = (mode, payload) => {
      if (mode === "update" && (payload.metadata as Row["metadata"])?.erasure) {
        stored().updated_at = "changed";
      }
      return null;
    };
    await expect(pressButton()).rejects.toMatchObject(CHANGED);
    expectNothingErased();
  });

  it("un journal plein garde le compte-rendu entier de l'effacement", async () => {
    state.requests = [request({ operator_notes: "x".repeat(8000) })];
    await pressButton();
    const notes = stored().operator_notes as string;
    expect(notes).toHaveLength(8000);
    const report = JSON.parse(notes.split("Effacement exécuté: ")[1]!) as Record<string, unknown>;
    expect(report).toMatchObject({ executed_by: "admin", deleted_rows: expect.any(Object) });
  });
});

describe("reprise d'un effacement interrompu", () => {
  /** Interrompu pendant les suppressions : le compte est à moitié effacé. */
  async function interrupt(confirmedReasons?: string[]) {
    state.failingTable = "user_favorites";
    await expect(pressButton(confirmedReasons)).rejects.toThrow("user_favorites");
    expect(state.deletes.length).toBeGreaterThan(0);
    state.failingTable = null;
    vi.setSystemTime(minutesAfter(60));
  }

  const runApprovedResume = () => {
    stored().metadata.erasure_approval = approved({ approved_at: NOW.toISOString() });
    return runApprovedErasure(minutesAfter(60));
  };

  it("le bouton termine, malgré les motifs confirmés au départ", async () => {
    state.purchases = [purchase({ state: "dispute_lost" })];
    await interrupt((await readGuard()).confirmations);
    await pressButton();
    expect(stored()).toMatchObject({ status: "completed", user_id: null });
    expect(stored().operator_notes).toContain("motifs confirmés : 1 achat(s)");
  });

  it.each<[string, () => void, string]>([
    ["crédit apparu", () => (state.credits = { data: 1, error: null }), "crédit(s) d'achat"],
    [
      "litige connu de la base ouvert",
      () => (state.payments = [{ payment_intent_id: "pi_1", state: "disputed" }]),
      "Un paiement est contesté",
    ],
    [
      "ancien achat contesté",
      () => (state.purchases = [purchase({ state: "disputed" })]),
      "Un achat à l'unité n'est pas terminé",
    ],
    [
      "ancien achat perdu en litige",
      () => (state.purchases = [purchase({ state: "dispute_lost" })]),
      "perdu(s) en litige",
    ],
  ])("%s depuis : l'exécution approuvée refuse, le bouton termine", async (_l, arrange, reason) => {
    await interrupt();
    arrange();
    await expect(executeApprovedErasure(REQUEST_ID)).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining(reason),
    });
    await expect(runApprovedResume()).resolves.toEqual({ outcome: "refused" });
    expect(approvalOf(stored()).reason).toContain(reason);
    expect(state.deleteUser).not.toHaveBeenCalled();

    await pressButton();
    expect(stored()).toMatchObject({ status: "completed", user_id: null });
  });

  it.each([
    "clients Stripe",
    "suivi avant la première table",
    ...ERASURE_TABLES.map(([table]) => table).filter((t, i, all) => all.indexOf(t) === i),
    "storage",
    "compte Auth",
    "clôture",
  ])("coupure (%s), rien de nouveau : la reprise approuvée aboutit", async (step) => {
    state.subscription = {
      ...past,
      stripe_customer_id: "cus_1",
      stripe_subscription_id: "sub_1",
      metadata: { stripe_subscription_created_at: "2026-06-01T00:00:00Z" },
    };
    state.stripeSubscriptions = { cus_1: [{ status: "canceled" }] };
    state.purchases = ["paid", "refunded", "expired"].map((status) =>
      purchase({ id: status, state: status, paid_at: "2026-10-01T00:00:00Z" }),
    );
    state.failingTable = step;
    if (step === "clients Stripe") state.stripeDel.mockRejectedValueOnce(new Error("down"));
    if (step === "compte Auth") {
      state.deleteUser.mockResolvedValueOnce({ error: { status: 500, message: "down" } });
    }
    let failed = false;
    state.onRequest = (mode, payload) => {
      const erasure = (payload.metadata as Row["metadata"] | undefined)?.erasure;
      const cut =
        (step === "clôture" && payload.status === "completed") ||
        (step === "suivi avant la première table" &&
          Boolean(erasure && "deletion_checked_at" in (erasure as object)));
      if (mode !== "update" || !cut || failed) return null;
      failed = true;
      return new Error("down");
    };
    await expect(runApprovedErasure(NOW)).resolves.toMatchObject({ outcome: "retry" });
    expect(stored().status).toBe("in_review");

    state.failingTable = null;
    await expect(runApprovedErasure(minutesAfter(30))).resolves.toEqual({ outcome: "executed" });
    expect(stored()).toMatchObject({ status: "completed", user_id: null });
  });

  /** Né après les contrôles du départ : la reprise s'arrête, jusqu'à ce que `settle` le règle. */
  const later = minutesAfter(30).toISOString();
  const cancelledSince = {
    ...past,
    stripe_customer_id: "cus_1",
    stripe_subscription_id: "sub_2",
    metadata: { stripe_subscription_created_at: later },
  };
  const BORN_SINCE: Array<[label: string, arrange: () => void, reason: string]> = [
    [
      "achat payé",
      () => (state.purchases = [purchase({ state: "paid", created_at: later, paid_at: later })]),
      "Un achat a été fait depuis",
    ],
    [
      "ancien achat en attente, payé depuis",
      () => (state.purchases = [purchase({ state: "paid", paid_at: later })]),
      "Un achat a été fait depuis",
    ],
    [
      "ancien achat rattaché à une nouvelle page de paiement",
      () => (state.purchases = [purchase({ updated_at: later })]),
      "Un achat à l'unité n'est pas terminé",
    ],
    [
      "abonnement actif chez Stripe",
      () => {
        state.stripeSearch.mockResolvedValue([{ id: "cus_new", balance: 0 }]);
        state.stripeSubscriptions = { cus_new: [{ status: "active" }] };
      },
      "Un abonnement n'est pas terminé",
    ],
    [
      "abonnement déjà terminé, encore rétractable",
      () => (state.subscription = cancelledSince),
      "souscrit depuis moins de 14 jours",
    ],
    [
      "page de paiement d'abonnement ouverte",
      () =>
        (state.subscription = {
          ...past,
          metadata: { analyse_checkout_reserved_at: minutesAfter(50).toISOString() },
        }),
      "Un paiement d'abonnement est ouvert",
    ],
    [
      "accès payé d'avance",
      () => (state.grantEnds = [minutesAfter(30 * 24 * 60).toISOString()]),
      "Un accès payé d'avance est encore ouvert",
    ],
  ];

  it.each(BORN_SINCE)("%s depuis : le bouton refuse", async (_label, arrange, reason) => {
    await interrupt();
    arrange();
    await expect(pressButton()).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining(reason),
    });
    expect(state.deleteUser).not.toHaveBeenCalled();
  });

  it.each(BORN_SINCE)("%s depuis : le passage approuvé refuse", async (_label, arrange, reason) => {
    await interrupt();
    arrange();
    await expect(runApprovedResume()).resolves.toEqual({ outcome: "refused" });
    // Tous les contrôles du départ sont refaits : un achat récent y est un achat rétractable.
    expect(approvalOf(stored()).reason).toContain(
      reason.startsWith("Un achat a été fait") ? "encore dans le délai de rétractation" : reason,
    );
    expect(state.deleteUser).not.toHaveBeenCalled();
  });

  it("un achat fait depuis puis remboursé n'arrête plus la reprise", async () => {
    await interrupt();
    state.purchases = [purchase({ state: "refunded", created_at: later, paid_at: later })];
    await pressButton();
    expect(stored().status).toBe("completed");
  });

  it("ce qui était confirmé au départ n'est pas redemandé", async () => {
    state.subscription = { ...past, stripe_subscription_id: "sub_1", metadata: {} };
    state.purchases = [purchase(), purchase({ id: "q", state: "dispute_lost" })];
    const { confirmations } = await readGuard();
    expect(confirmations).toHaveLength(3);
    await interrupt(confirmations);
    await expect(readGuard()).resolves.toEqual({ refusals: [], confirmations: [] });
  });

  it("né entre les contrôles et la première suppression : arrête la reprise", async () => {
    const between = minutesAfter(1).toISOString();
    state.stripeDel.mockImplementationOnce(async () => {
      state.purchases = [purchase({ state: "paid", created_at: between, paid_at: between })];
      vi.setSystemTime(minutesAfter(2));
      return { deleted: true };
    });
    await interrupt();
    // Passé, le délai de rétractation n'explique plus le refus.
    vi.setSystemTime(minutesAfter(40 * 24 * 60));
    await expect(pressButton()).rejects.toMatchObject({
      message:
        "Un achat a été fait depuis le début de l'effacement : le rembourser avant de reprendre.",
    });
  });

  it("la trace d'un autre compte ne dispense d'aucun contrôle, et ne passe pas à celui-ci", async () => {
    stored().metadata.erasure = {
      account_id: "other",
      deletion_checked_at: "2026-01-01T00:00:00.000Z",
    };
    state.stripeDel.mockRejectedValueOnce(new Error("stripe down"));
    await expect(pressButton()).rejects.toThrow("stripe down");
    expect(stored().metadata.erasure).toMatchObject({ account_id: USER_ID });
    expect(stored().metadata.erasure).not.toHaveProperty("deletion_checked_at");
  });

  it("demande rejetée pendant la suppression des clients Stripe : rien n'est supprimé dans la base", async () => {
    state.stripeDel.mockImplementationOnce(async () => {
      Object.assign(stored(), { status: "rejected", updated_at: "changed" });
      return { deleted: true };
    });
    await expect(pressButton()).rejects.toMatchObject({
      status: 409,
      message: "Cette demande est déjà clôturée.",
    });
    expect(state.deletes).toEqual([]);
    expect(state.deleteUser).not.toHaveBeenCalled();
  });

  it("arrêté avant toute suppression dans la base : tous les contrôles sont refaits", async () => {
    state.stripeDel.mockRejectedValueOnce(new Error("stripe down"));
    await expect(pressButton()).rejects.toThrow("stripe down");
    state.credits = { data: 1, error: null };
    await expect(pressButton()).rejects.toMatchObject({ status: 409 });
    expect(state.deletes).toEqual([]);
  });
});

describe("enregistrement dans Conformité depuis une page ouverte avant un changement", () => {
  it("un refus écrit entre-temps garde sa trace dans le journal", async () => {
    state.credits = { data: 1, error: null };
    const opened = stored().updated_at as string;
    await runApprovedErasure(NOW);
    const input = {
      requestId: REQUEST_ID,
      status: "in_review",
      operatorNotes: "Note de l'opérateur",
    } as const;
    await expect(
      updatePrivacyRequestForAdmin({ auth, input: { ...input, updatedAt: opened } }),
    ).rejects.toMatchObject(CHANGED);
    expect(stored().operator_notes).toContain("Effacement approuvé refusé");

    // Page rechargée : l'enregistrement passe.
    const updatedAt = stored().updated_at as string;
    await expect(
      updatePrivacyRequestForAdmin({ auth, input: { ...input, updatedAt } }),
    ).resolves.toMatchObject({ operatorNotes: "Note de l'opérateur" });
  });

  it("un changement entre la lecture et l'écriture est refusé aussi", async () => {
    const updatedAt = stored().updated_at as string;
    state.requests = [request({ metadata: {} })];
    state.onRequest = (mode) => {
      if (mode === "update") stored().updated_at = "changed";
      return null;
    };
    await expect(
      updatePrivacyRequestForAdmin({
        auth,
        input: { requestId: REQUEST_ID, status: "in_review", updatedAt },
      }),
    ).rejects.toMatchObject(CHANGED);
    expect(stored().operator_notes).toBe("Note de l'opérateur");
  });
});

describe("effacement approuvé : paiements terminés", () => {
  it("un compte sans client Stripe passe", async () => {
    state.subscription = null;
    await expect(runApprovedErasure(NOW)).resolves.toEqual({ outcome: "executed" });
    expect(state.stripeList).not.toHaveBeenCalled();
  });

  it.each(["cancelled", "expired"])(
    "un abonnement %s et des achats terminés passent",
    async (status) => {
      state.subscription = {
        status,
        current_period_end: "2026-07-01T00:00:00Z",
        stripe_customer_id: "cus_1",
        stripe_subscription_id: "sub_1",
        metadata: { stripe_subscription_created_at: "2026-06-01T00:00:00Z" },
      };
      state.stripeSubscriptions = {
        cus_1: [{ status: "canceled" }, { status: "incomplete_expired" }],
      };
      state.purchases = ["paid", "refunded", "expired"].map((purchase) => ({
        id: purchase,
        state: purchase,
        paid_at: "2026-10-01T00:00:00Z",
      }));
      await expect(runApprovedErasure(NOW)).resolves.toEqual({ outcome: "executed" });
    },
  );

  it("paiements réglés, remboursement échoué puis refait, paiement d'abonnement abandonné : passent", async () => {
    state.payments = ["paid", "cleared", "refunded"].map((payment) => ({ state: payment }));
    state.invoices = ["paid", "void", "uncollectible"];
    state.grantEnds = [minutesAfter(-60).toISOString()];
    // Dont un paiement d'abonnement et un achat enregistré : aucun n'est « non enregistré ».
    state.purchases = [
      purchase({ state: "paid", payment_intent_id: "pi_1", paid_at: "2026-10-01T00:00:00Z" }),
    ];
    state.charges = [
      charge(),
      purchaseCharge(),
      purchaseCharge({
        payment_intent: { id: "pi_2", metadata: { purchase_id: "p" } },
        status: "failed",
      }),
      purchaseCharge({
        payment_intent: { id: "pi_3", metadata: { purchase_id: "p" } },
        amount_refunded: 5900,
      }),
      withRefunds(refund("succeeded", 5900, 2), refund("failed")),
      withRefunds(refund("canceled")),
      charge({ id: "ch_won", disputed: true }),
      // Non enregistré, mais la banque a déjà rendu la somme au titulaire.
      purchaseCharge({
        id: "ch_lost",
        payment_intent: { id: "pi_4", metadata: { purchase_id: "p" } },
        disputed: true,
      }),
    ];
    state.disputes = { ch_won: ["won"], ch_lost: ["lost"] };
    state.balance = 500;

    state.subscription = {
      status: "active",
      current_period_end: null,
      stripe_customer_id: "cus_1",
      metadata: { analyse_checkout_reserved_at: minutesAfter(-32).toISOString() },
    };
    await expect(runApprovedErasure(NOW)).resolves.toEqual({ outcome: "executed" });
  });

  it("client déjà supprimé chez Stripe : passe", async () => {
    state.stripeList.mockRejectedValue(Object.assign(new Error("x"), { code: "resource_missing" }));
    await expect(runApprovedErasure(NOW)).resolves.toEqual({ outcome: "executed" });
  });

  it.each(["stripeSearch", "stripeList"] as const)(
    "Stripe ne répond pas (%s) : nouvel essai, rien de supprimé",
    async (call) => {
      state[call].mockRejectedValue(Object.assign(new Error(EMAIL), { code: "api_down" }));
      await expect(runApprovedErasure(NOW)).resolves.toEqual({
        outcome: "retry",
        code: "api_down",
      });
      expectNothingErased();
    },
  );
});

describe("effacement approuvé : une approbation ne survit pas", () => {
  const save = (input: Partial<Parameters<typeof updatePrivacyRequestForAdmin>[0]["input"]>) =>
    updatePrivacyRequestForAdmin({
      auth,
      input: { requestId: REQUEST_ID, status: "in_review", identityStatus: "verified", ...input },
    });

  it("à un rejet suivi d'une réouverture", async () => {
    await save({ status: "rejected", resolutionCode: "erasure_refused", response: "Motif." });
    await save({});
    expect(stored().metadata).toMatchObject({
      notifications: { closure: { outcome: "rejected" } },
    });
    state.sendEmail.mockClear();
    await expect(runApprovedErasure(NOW)).resolves.toEqual({ outcome: "none" });
    expectNothingErased();
  });

  it("à une identité retirée puis vérifiée de nouveau", async () => {
    await save({ identityStatus: "additional_verification_required" });
    await save({ identityStatus: "verified" });
    expect(stored().metadata).toEqual({
      source: "authenticated_rights_portal",
      notifications: { operator: SENT, acknowledgement: SENT },
    });
    await expect(runApprovedErasure(NOW)).resolves.toEqual({ outcome: "none" });
    expectNothingErased();
  });

  it("à un enregistrement fait pendant le passage, avant la première suppression", async () => {
    state.onRequest = (mode) => {
      if (mode === "select" && approvalOf(stored())?.attempts === 1) {
        delete stored().metadata.erasure_approval;
      }
      return null;
    };
    await expect(runApprovedErasure(NOW)).resolves.toEqual({ outcome: "refused" });
    expectNothingErased();
  });

  it.each<[string, Parameters<typeof save>[0]]>([
    ["l'identité retirée", { identityStatus: "additional_verification_required" }],
    ["l'identité gardée", {}],
    ["un rejet", { status: "rejected", resolutionCode: "erasure_refused", response: "Motif." }],
  ])("à un enregistrement pendant les contrôles (%s)", async (_label, input) => {
    state.stripeList.mockImplementationOnce(async () => {
      await save(input);
      state.sendEmail.mockClear();
      return [];
    });
    await expect(runApprovedErasure(NOW)).resolves.toEqual({ outcome: "refused" });
    expect(stored().metadata).not.toHaveProperty("erasure");
    expect(stored().operator_notes).toBeNull();
    expectNothingErased();
  });

  it("à un changement entre la dernière relecture et le départ : nouvel essai, rien de supprimé", async () => {
    state.onRequest = (mode, payload) => {
      if (mode === "update" && (payload.metadata as Row["metadata"])?.erasure) {
        stored().updated_at = "changed";
      }
      return null;
    };
    await expect(runApprovedErasure(NOW)).resolves.toEqual({
      outcome: "retry",
      code: "request_changed",
    });
    expectNothingErased();
  });

  it("garde l'issue d'une approbation passée", async () => {
    const refused = approved({ status: "refused", reason: "Motif." });
    state.requests = [request({ metadata: { erasure_approval: refused } })];
    await save({});
    expect(approvalOf(stored())).toEqual(refused);
  });

  it.each<[string, () => Promise<unknown>]>([
    ["par le bouton", () => pressButton()],
    ["par le passage", () => runApprovedErasure(NOW)],
  ])("à une clôture %s, dans la même écriture", async (_label, execute) => {
    const closures: unknown[] = [];
    state.onRequest = (mode, payload) => {
      if (mode === "update" && payload.status === "completed") closures.push(payload.metadata);
      return null;
    };
    await execute();
    expect(closures).toEqual([
      expect.objectContaining({
        erasure_approval: expect.objectContaining({ status: "executed" }),
      }),
    ]);
    await save({});
    await expect(runApprovedErasure(minutesAfter(72 * 60))).resolves.toEqual({ outcome: "none" });
    expect(state.sendEmail).toHaveBeenCalledTimes(1);
  });
});

describe("effacement approuvé : enregistrement dans Conformité après le départ", () => {
  const save = (input: Partial<Parameters<typeof updatePrivacyRequestForAdmin>[0]["input"]> = {}) =>
    updatePrivacyRequestForAdmin({
      auth,
      input: { requestId: REQUEST_ID, status: "in_review", identityStatus: "verified", ...input },
    });
  const rejection = {
    status: "rejected",
    resolutionCode: "erasure_refused",
    response: "Motif.",
  } as const;

  it("l'effacement commencé se termine au passage suivant", async () => {
    state.failingTable = "user_favorites";
    await runApprovedErasure(NOW);
    await save();
    state.failingTable = null;
    await expect(runApprovedErasure(minutesAfter(30))).resolves.toEqual({ outcome: "executed" });
  });

  it("identité retirée : refus, avec une note", async () => {
    state.failingTable = "user_favorites";
    await runApprovedErasure(NOW);
    await save({ identityStatus: "additional_verification_required" });
    await expect(runApprovedErasure(minutesAfter(30))).resolves.toEqual({ outcome: "refused" });
    expect(stored().operator_notes).toContain("Un effacement avait commencé");
  });

  it("un rejet retire l'approbation : une réouverture ne relance rien", async () => {
    state.failingTable = "user_favorites";
    await runApprovedErasure(NOW);
    state.failingTable = null;
    await save(rejection);
    await save();
    expect(stored().metadata).toMatchObject({ erasure: { account_id: USER_ID } });
    expect(stored().metadata).not.toHaveProperty("erasure_approval");
    await expect(runApprovedErasure(minutesAfter(30))).resolves.toEqual({ outcome: "none" });
  });

  it("rejet pendant les suppressions, puis panne : la note dit que l'effacement avait commencé", async () => {
    state.failingTable = "user_favorites";
    state.onDelete = () => {
      delete stored().metadata.erasure_approval;
      stored().status = "rejected";
    };
    await expect(runApprovedErasure(NOW)).resolves.toEqual({
      outcome: "failed",
      code: "user_favorites",
    });
    expect(stored().status).toBe("rejected");
    expect(stored().operator_notes).toContain("Un effacement avait commencé");
    expect(stored().metadata).not.toHaveProperty("erasure_approval");
  });

  it("enregistrement lu avant le départ, écrit après : refusé, le compte visé est gardé", async () => {
    let started = false;
    state.onRequest = (mode) => {
      if (mode === "update" && !started) {
        started = true;
        stored().metadata.erasure = { account_id: USER_ID, started_at: NOW.toISOString() };
        stored().updated_at = "started";
      }
      return null;
    };
    await expect(save()).rejects.toMatchObject(CHANGED);
    expect(stored().metadata).toMatchObject({
      erasure: { account_id: USER_ID },
      erasure_approval: { status: "approved" },
    });
  });

  it("sans approbation en attente, l'enregistrement ne touche pas à metadata", async () => {
    state.requests = [request({ metadata: { source: "authenticated_rights_portal" } })];
    const payloads: unknown[] = [];
    state.onRequest = (mode, payload) => {
      if (mode === "update") {
        payloads.push(payload);
        stored().updated_at = "changed";
      }
      return null;
    };
    await expect(save()).resolves.toMatchObject({ status: "in_review" });
    expect(payloads).toEqual([expect.not.objectContaining({ metadata: expect.anything() })]);
  });

  it("nouvelle approbation refusée après un effacement commencé avant elle : ne dit pas « rien »", async () => {
    const row = request({ identity_status: "authenticated" });
    row.metadata.erasure = { account_id: USER_ID, started_at: "2026-12-01T10:00:00.000Z" };
    state.requests = [row];
    await runApprovedErasure(NOW);
    expect(stored().operator_notes).toContain("Un effacement avait commencé");
    expect(stored().operator_notes).not.toMatch(/rien n'a été supprimé/i);
  });
});

describe("effacement approuvé : pannes et reprises", () => {
  it.each<[string, () => void, () => void, string]>([
    [
      "Stripe",
      () => state.stripeDel.mockRejectedValueOnce(new Error(`No such customer for ${EMAIL}`)),
      () => undefined,
      "Error",
    ],
    [
      "une table",
      () => (state.failingTable = "user_favorites"),
      () => (state.failingTable = null),
      "user_favorites",
    ],
    [
      "Auth",
      () => state.deleteUser.mockResolvedValueOnce({ error: { status: 500, code: "auth_down" } }),
      () => undefined,
      "auth_down",
    ],
    [
      "la clôture, compte déjà supprimé",
      () =>
        (state.onRequest = (_mode, payload) =>
          payload.status === "completed" ? { code: "57014" } : null),
      () => (state.onRequest = null),
      "57014",
    ],
  ])("panne sur %s : le passage suivant termine", async (_label, fail, repair, code) => {
    fail();
    await expect(runApprovedErasure(NOW)).resolves.toEqual({ outcome: "retry", code });
    expect(stored().status).toBe("in_review");
    expect(approvalOf(stored())).toMatchObject({ status: "approved", attempts: 1 });
    repair();

    // Le même passage repris par la tâche ne refait pas d'essai ; ni l'attente ni le délai n'arrêtent la reprise.
    await expect(runApprovedErasure(minutesAfter(1))).resolves.toEqual({ outcome: "none" });
    await expect(runApprovedErasure(minutesAfter(26 * 60))).resolves.toEqual({
      outcome: "executed",
    });
    expect(stored()).toMatchObject({ status: "completed", user_id: null });
    expect(state.sendEmail).toHaveBeenCalledTimes(1);
    expect(logged.join("\n")).not.toMatch(/example\.test|11111111|cus_/);
  });

  it("fonction coupée en plein effacement : le passage suivant termine", async () => {
    let interrupted!: () => void;
    const reached = new Promise<void>((resolve) => (interrupted = resolve));
    state.stripeDel.mockImplementationOnce(() => {
      interrupted();
      return new Promise(() => undefined);
    });
    void runApprovedErasure(NOW);
    await reached;
    await expect(runApprovedErasure(minutesAfter(30))).resolves.toEqual({ outcome: "executed" });
    expect(stored().status).toBe("completed");
  });

  it("coupure entre la clôture et son email : le suivi l'envoie, une fois", async () => {
    state.sendEmail.mockRejectedValueOnce(new Error("resend down"));
    await runApprovedErasure(NOW);
    expect(stored().status).toBe("completed");
    await followUpPrivacyRequests(minutesAfter(30));
    await followUpPrivacyRequests(minutesAfter(60));
    expect(state.sendEmail).toHaveBeenCalledTimes(2);
    expect(stored().metadata.notifications).toMatchObject({ closure: { status: "sent" } });
  });

  it("abandonne après un nombre d'essais borné, avec une trace sans message d'erreur brut", async () => {
    state.stripeDel.mockRejectedValue(new Error(`cus_1 of ${EMAIL}`));
    const outcomes: string[] = [];
    for (let pass = 0; pass <= ERASURE_APPROVAL_MAX_ATTEMPTS; pass += 1) {
      outcomes.push((await runApprovedErasure(minutesAfter(30 * pass))).outcome);
    }
    expect(outcomes).toEqual(["retry", "retry", "retry", "retry", "failed", "none"]);
    expect(state.stripeDel).toHaveBeenCalledTimes(ERASURE_APPROVAL_MAX_ATTEMPTS);
    expect(approvalOf(stored())).toMatchObject({ status: "failed" });
    expect(stored().status).toBe("in_review");
    expect(stored().operator_notes).toContain("Effacement approuvé abandonné");
    expect(stored().operator_notes).toContain("des données ont pu être supprimées");
    expect(stored().operator_notes).not.toMatch(/cus_1|example\.test/);
  });

  it("dernier essai coupé : abandonné au passage suivant, sans un essai de plus", async () => {
    const row = request();
    row.metadata.erasure_approval = approved({ attempts: ERASURE_APPROVAL_MAX_ATTEMPTS });
    state.requests = [row];
    await expect(runApprovedErasure(NOW)).resolves.toEqual({ outcome: "failed" });
    expectNothingErased();
  });

  it("garde ce qu'un autre écrit dans metadata pendant les contrôles", async () => {
    let reads = 0;
    state.onRequest = (mode) => {
      // Après la lecture de l'effacement, avant qu'il n'inscrive son départ.
      if (mode === "select" && ++reads === 3) stored().metadata.concurrent = true;
      return null;
    };
    await expect(runApprovedErasure(NOW)).resolves.toEqual({ outcome: "executed" });
    expect(stored().metadata).toMatchObject({
      concurrent: true,
      erasure: { account_id: USER_ID },
      erasure_approval: { status: "executed" },
    });
  });

  it("base injoignable : ne lève pas", async () => {
    state.onRequest = () => ({ code: "57P01", message: `connection of ${EMAIL}` });
    await expect(runApprovedErasure(NOW)).resolves.toEqual({
      outcome: "unavailable",
      code: "57P01",
    });
    expectNothingErased();
  });
});

it("le fichier d'approbation applique la même durée", () => {
  const sql = readFileSync("supabase/repairs/20270105100000_approve_account_erasure.sql", "utf8");
  expect(sql).toContain(`interval '${ERASURE_APPROVAL_VALIDITY_HOURS} hours'`);
});

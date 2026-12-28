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
  charges: [] as Array<{ refunds: { data: Array<{ status: string; created: number }> } }>,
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
    customers: { del: state.stripeDel },
    invoices: {
      list: async ({ status }: { status: string }) => ({
        data: state.invoices.filter((invoice) => invoice === status),
      }),
    },
    charges: {
      list: async function* () {
        yield* state.charges;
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
        if (column === "state" && Array.isArray(result.data)) {
          result = { data: result.data.filter((row) => row.state === value), error: null };
        }
        if (deleting) {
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
            }[table]) ||
          null,
        error: null,
      }),
      then: (resolve: (value: Result) => unknown) => resolve(result),
    };
    query.gt = (column: string, value: string) => {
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
          list: async () => ({ data: [], error: null }),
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
import { executePrivacyErasure, updatePrivacyRequestForAdmin } from "./privacy-requests";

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
    invoices: [],
    grantEnds: [],
    payments: [],
    purchases: [],
    credits: { data: 0, error: null },
    blockingCounts: {},
    deletes: [],
    onRequest: null,
    failingTable: null,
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
    await executePrivacyErasure({
      auth: { userId: "admin", isAdmin: true } as unknown as SupabaseAuthContext,
      input: { requestId: REQUEST_ID, confirmEmail: EMAIL },
    });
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
  const twoDaysAgo = new Date(NOW.getTime() - 2 * 86_400_000).toISOString();
  const past = { status: "cancelled", current_period_end: "2026-01-01T00:00:00.000Z" };

  it.each<[string, () => void, string]>([
    ["compte administrateur", () => (state.role = "admin"), "compte administrateur"],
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
      "abonnement à date inconnue",
      () => (state.subscription = { ...past, stripe_subscription_id: "sub_1", metadata: {} }),
      "date de souscription inconnue",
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
    ...["pending", "disputed", "dispute_lost"].map((purchase): [string, () => void, string] => [
      `achat ${purchase}`,
      () => (state.purchases = [{ id: "p", state: purchase }]),
      "Un achat à l'unité n'est pas terminé",
    ]),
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
    ...["pending", "requires_action", "failed"].map((status): [string, () => void, string] => [
      `remboursement ${status}`,
      () => (state.charges = [{ refunds: { data: [{ status, created: 1 }] } }]),
      "Un remboursement n'a pas abouti",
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
    state.charges = [
      { refunds: { data: [] } },
      {
        refunds: {
          data: [
            { status: "succeeded", created: 2 },
            { status: "failed", created: 1 },
          ],
        },
      },
      { refunds: { data: [{ status: "canceled", created: 1 }] } },
    ];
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
  const auth = { userId: "admin", isAdmin: true } as unknown as SupabaseAuthContext;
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
    [
      "par le bouton",
      () => executePrivacyErasure({ auth, input: { requestId: REQUEST_ID, confirmEmail: EMAIL } }),
    ],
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
  const auth = { userId: "admin", isAdmin: true } as unknown as SupabaseAuthContext;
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
    state.stripeDel.mockImplementationOnce(async () => {
      await save(rejection);
      return {};
    });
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
    await expect(save()).rejects.toMatchObject({
      status: 409,
      message: "La demande vient de changer, rechargez la page.",
    });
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

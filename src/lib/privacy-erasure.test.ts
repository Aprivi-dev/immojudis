import { AdminRequiredError } from "@/lib/api-errors";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { privacyDeadlineLabel, privacyDeadlineStatus } from "./privacy-deadline";

const USER_ID = "11111111-1111-4111-8111-111111111111";
const ADMIN_ID = "99999999-9999-4999-8999-999999999999";
const REQUEST_ID = "22222222-2222-4222-8222-222222222222";

const state = vi.hoisted(() => ({
  requestRow: {} as Record<string, unknown>,
  role: "user",
  customerId: "cus_123" as string | null,
  subscription: null as Record<string, unknown> | null,
  searchedCustomers: [] as Array<{ id: string }>,
  credits: { data: 0, error: null } as { data: number | null; error: { code?: string } | null },
  blockingCounts: {} as Record<string, number>,
  recentPurchases: [] as Array<Record<string, unknown>>,
  /** Rétractations ouvertes du compte (garde avant effacement). */
  openWithdrawals: [] as Array<{ id: string }>,
  invitations: [] as Array<{ id: string; invited_email: string }>,
  invitationPatterns: [] as string[],
  deletes: [] as Array<{ table: string; column: string; value: string }>,
  selectedTables: [] as string[],
  deleteErrors: {} as Record<string, { code?: string; message?: string }>,
  updates: [] as Array<Record<string, unknown>>,
  metadataUpdates: [] as Array<Record<string, unknown>>,
  order: [] as string[],
  deleteUser: vi.fn(),
  stripeDel: vi.fn(),
  stripeSearch: vi.fn(),
  storageList: vi.fn(),
  storageRemove: vi.fn(),
  notifyClosed: vi.fn(),
}));

vi.mock("@/lib/billing-stripe", async (importOriginal) => ({
  isStripeResourceMissing: (await importOriginal<typeof import("@/lib/billing-stripe")>())
    .isStripeResourceMissing,
  getStripe: () => ({ customers: { del: state.stripeDel } }),
  findStripeCustomersOfAccount: state.stripeSearch,
}));
vi.mock("@/lib/privacy-request-notifications", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/privacy-request-notifications")>()),
  notifyPrivacyRequestClosed: state.notifyClosed,
  notifyPrivacyRequestReceived: vi.fn(),
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    auth: { admin: { deleteUser: state.deleteUser } },
    storage: { from: () => ({ list: state.storageList, remove: state.storageRemove }) },
    rpc: async () => state.credits,
    from(table: string) {
      let mode: "select" | "count" | "delete" | "update" = "select";
      let payload: Record<string, unknown> = {};
      const recordDelete = (column: string, value: string) => {
        state.deletes.push({ table, column, value });
        state.order.push(`delete:${table}`);
        const failure = state.deleteErrors[table];
        if (failure) return Promise.resolve({ count: null, error: failure });
        return Promise.resolve({ count: 1, error: null });
      };
      const builder: Record<string, unknown> = {
        select: (_columns: string, options?: { head?: boolean }) => {
          state.selectedTables.push(table);
          if (options?.head) mode = "count";
          return builder;
        },
        update: (value: Record<string, unknown>) => {
          mode = "update";
          payload = value;
          return builder;
        },
        delete: () => {
          mode = "delete";
          return builder;
        },
        eq: (column: string, value: string) => {
          if (mode === "delete") return recordDelete(column, value);
          if (mode === "count") {
            return Promise.resolve({ count: state.blockingCounts[table] ?? 0, error: null });
          }
          if (mode === "update" && !("status" in payload)) {
            state.metadataUpdates.push(payload);
            state.order.push("record-start");
            return Promise.resolve({ error: null });
          }
          return builder;
        },
        ilike: (_column: string, pattern: string) => {
          state.invitationPatterns.push(pattern);
          return builder;
        },
        range: () =>
          Promise.resolve({
            data: table === "sale_workspace_collaborators" ? state.invitations : [],
            error: null,
          }),
        // Lecture des rétractations ouvertes (garde avant effacement) ; sinon, une suppression.
        in: (column: string, values: string[]) =>
          mode === "select" && table === "data_subject_requests"
            ? Promise.resolve({ data: state.openWithdrawals, error: null })
            : recordDelete(column, values.join(",")),
        gt: () => builder,
        // Achats payés récents (garde avant effacement) : la lecture se termine par le tri.
        order: () =>
          table === "sale_unlock_purchases"
            ? Promise.resolve({ data: state.recentPurchases, error: null })
            : builder,
        single: async () => {
          if (mode === "update") {
            state.updates.push(payload);
            state.order.push("close-request");
            return { data: { ...state.requestRow, ...payload }, error: null };
          }
          return { data: state.requestRow, error: null };
        },
        maybeSingle: async () => {
          if (table === "user_profiles") return { data: { user_role: state.role }, error: null };
          if (table === "user_subscriptions") {
            return {
              data:
                state.subscription ??
                (state.customerId ? { stripe_customer_id: state.customerId } : null),
              error: null,
            };
          }
          return { data: null, error: null };
        },
      };
      return builder;
    },
  },
}));

import { executePrivacyErasure } from "./privacy-requests";

const admin = { userId: ADMIN_ID, isAdmin: true } as unknown as SupabaseAuthContext;
const input = { requestId: REQUEST_ID, confirmEmail: "Client@Example.test" };

function request(overrides: Record<string, unknown> = {}) {
  return {
    id: REQUEST_ID,
    request_type: "erasure",
    status: "in_review",
    identity_status: "verified",
    message: null,
    submitted_at: "2026-10-01T10:00:00.000Z",
    acknowledged_at: "2026-10-01T10:00:00.000Z",
    due_at: "2026-11-01T10:00:00.000Z",
    completed_at: null,
    resolution_code: null,
    requester_email: "client@example.test",
    user_id: USER_ID,
    operator_notes: null,
    metadata: { source: "authenticated_rights_portal" },
    ...overrides,
  };
}

describe("erasure execution (P4-10)", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    state.requestRow = request();
    state.role = "user";
    state.customerId = "cus_123";
    state.subscription = null;
    state.searchedCustomers = [];
    state.credits = { data: 0, error: null };
    state.blockingCounts = {};
    state.recentPurchases = [];
    state.openWithdrawals = [];
    state.invitations = [{ id: "inv-1", invited_email: "Client@Example.test" }];
    state.invitationPatterns = [];
    state.deletes = [];
    state.selectedTables = [];
    state.deleteErrors = {};
    state.updates = [];
    state.metadataUpdates = [];
    state.order = [];
    state.stripeSearch.mockImplementation(async () => state.searchedCustomers);
    state.stripeDel.mockImplementation(async () => {
      state.order.push("stripe");
      return { deleted: true };
    });
    state.deleteUser.mockImplementation(async () => {
      state.order.push("auth-user");
      return { error: null };
    });
    state.storageList.mockResolvedValue({ data: [], error: null });
    state.storageRemove.mockResolvedValue({ error: null });
  });

  it("efface les rapports enregistrés par le seul compte, sans lire ni nommer leurs colonnes", async () => {
    await executePrivacyErasure({ auth: admin, input });

    // Les rapports ont perdu `title` (20261225100000) : l'effacement n'en dépend pas.
    expect(state.deletes.filter((entry) => entry.table === "saved_property_reports")).toEqual([
      { table: "saved_property_reports", column: "user_id", value: USER_ID },
    ]);
    expect(state.selectedTables).not.toContain("saved_property_reports");
  });

  it("deletes the Stripe customer, then application data, then the auth user, then closes the request", async () => {
    const report = await executePrivacyErasure({ auth: admin, input });

    expect(state.stripeDel).toHaveBeenCalledWith("cus_123");
    // Le compte visé est gardé dans la demande AVANT toute suppression (reprise F1), puis Stripe d'abord.
    expect(state.order.slice(0, 2)).toEqual(["record-start", "stripe"]);
    expect(state.metadataUpdates[0]).toMatchObject({
      metadata: { erasure: { account_id: USER_ID, started_by: ADMIN_ID } },
    });
    expect(state.order.at(-2)).toBe("auth-user");
    expect(state.order.at(-1)).toBe("close-request");
    expect(state.deleteUser).toHaveBeenCalledWith(USER_ID);
    const tables = state.deletes.map((entry) => entry.table);
    for (const table of [
      "user_alerts",
      "user_favorites",
      "user_followed_sale_snapshots",
      "account_product_events",
      "sale_reminder_dispatches",
      "saved_property_reports",
      "sale_workspaces",
      "user_subscriptions",
      "offer_opening_notifications",
      "launch_offer_end_notices",
      "launch_offer_end_notice_optouts",
      "email_send_log",
    ]) {
      expect(tables).toContain(table);
    }
    // Preuves d'achat : gardées, détachées par leur clé à la suppression du compte.
    for (const table of [
      "sale_unlock_purchases",
      "stripe_payment_lifecycle",
      "stripe_checkout_access_grants",
      "commercial_acceptances",
    ]) {
      expect(tables).not.toContain(table);
    }
    // Chaque suppression vise le compte, sauf celles par adresse (minuscules) : journal des emails et
    // invitations reçues sans compte (M5).
    // Les invitations à l'adresse sont lues, puis supprimées par identifiant.
    const byAddress = state.deletes.filter(
      (entry) => entry.column === "to_address" || entry.column === "id",
    );
    expect(byAddress).toEqual([
      { table: "email_send_log", column: "to_address", value: "client@example.test" },
      { table: "sale_workspace_collaborators", column: "id", value: "inv-1" },
    ]);
    expect(state.invitationPatterns).toEqual(["client@example.test"]);
    expect(
      state.deletes
        .filter((entry) => entry.column !== "to_address" && entry.column !== "id")
        .every((entry) => entry.value === USER_ID),
    ).toBe(true);
    expect(state.deletes.filter((entry) => entry.table === "email_send_log")).toContainEqual({
      table: "email_send_log",
      column: "user_id",
      value: USER_ID,
    });
    // L'adresse est effacée AVANT la suppression du compte, dont elle dépend.
    expect(state.order.lastIndexOf("delete:email_send_log")).toBeLessThan(
      state.order.indexOf("auth-user"),
    );
    expect(report.deletedRows["email_send_log.to_address"]).toBe(1);
    expect(state.updates[0]).toMatchObject({
      status: "completed",
      resolution_code: "erasure_executed",
    });
    expect(report).toMatchObject({ stripeCustomerDeleted: true, authUserDeleted: true });
    expect(report.request.status).toBe("completed");
  });

  describe("a table that cannot be erased fails the erasure, before the auth user is deleted", () => {
    const missing = { code: "PGRST205", message: "Could not find the table in the schema cache" };

    it.each([
      "email_send_log",
      "sale_signal_feedback",
      "weekly_digest_dispatches",
      "sale_result_dispatches",
      "launch_offer_end_notices",
      "launch_offer_end_notice_optouts",
    ])("fails the erasure when %s is missing, and keeps the account", async (table) => {
      state.deleteErrors[table] = missing;
      await expect(executePrivacyErasure({ auth: admin, input })).rejects.toThrow(
        `Erasure failed in ${table}`,
      );
      expect(state.deleteUser).not.toHaveBeenCalled();
    });

    it("fails on the PostgreSQL undefined_table code too", async () => {
      state.deleteErrors.sale_result_dispatches = { code: "42P01", message: "does not exist" };
      await expect(executePrivacyErasure({ auth: admin, input })).rejects.toThrow(
        "Erasure failed in sale_result_dispatches",
      );
      expect(state.deleteUser).not.toHaveBeenCalled();
    });

    it("fails for any other missing table, or any other error", async () => {
      state.deleteErrors.user_alerts = missing;
      await expect(executePrivacyErasure({ auth: admin, input })).rejects.toThrow(
        "Erasure failed in user_alerts",
      );
      expect(state.deleteUser).not.toHaveBeenCalled();

      state.deleteErrors = { sale_signal_feedback: { code: "XX000", message: "boom" } };
      await expect(executePrivacyErasure({ auth: admin, input })).rejects.toThrow(
        "Erasure failed in sale_signal_feedback",
      );
      expect(state.deleteUser).not.toHaveBeenCalled();
    });
  });

  it("keeps the account intact when Stripe fails, so the operation can be retried", async () => {
    state.stripeDel.mockRejectedValue(new Error("stripe down"));

    await expect(executePrivacyErasure({ auth: admin, input })).rejects.toThrow("stripe down");

    expect(state.deletes).toEqual([]);
    expect(state.deleteUser).not.toHaveBeenCalled();
  });

  it("les déblocages partent avec le compte, jamais avant ; une reprise termine l'effacement", async () => {
    state.deleteUser.mockRejectedValueOnce(new Error("auth down"));

    await expect(executePrivacyErasure({ auth: admin, input })).rejects.toThrow("auth down");
    expect(state.deletes.map((entry) => entry.table)).not.toContain("user_sale_unlocks");

    const report = await executePrivacyErasure({ auth: admin, input });
    expect(state.deletes.map((entry) => entry.table)).not.toContain("user_sale_unlocks");
    expect(report.request.status).toBe("completed");
  });

  it("tolerates a Stripe customer that no longer exists", async () => {
    state.stripeDel.mockRejectedValue(
      Object.assign(new Error("gone"), { code: "resource_missing" }),
    );
    const report = await executePrivacyErasure({ auth: admin, input });
    expect(report.stripeCustomerDeleted).toBe(true);
    expect(state.deleteUser).toHaveBeenCalled();
  });

  it("removes uploaded files of the user", async () => {
    state.storageList.mockImplementation(async (prefix: string) =>
      prefix === USER_ID
        ? { data: [{ name: "request-1", id: null }], error: null }
        : { data: [{ name: "acte.pdf", id: "obj-1" }], error: null },
    );
    const report = await executePrivacyErasure({ auth: admin, input });
    expect(state.storageRemove).toHaveBeenCalledWith([`${USER_ID}/request-1/acte.pdf`]);
    expect(report.storageObjectsRemoved).toBe(1);
  });

  it.each([
    [
      "a non-admin caller",
      () => ({ ...admin, isAdmin: false }) as unknown as SupabaseAuthContext,
      {},
      AdminRequiredError,
      403,
    ],
    [
      "another request type",
      () => admin,
      { request_type: "access" },
      "pas une demande d'effacement",
      409,
    ],
    [
      "an unverified identity",
      () => admin,
      { identity_status: "authenticated" },
      "Vérifiez l'identité",
      409,
    ],
    ["a closed request", () => admin, { status: "completed" }, "déjà clôturée", 409],
    [
      "a wrong confirmation email",
      () => admin,
      { requester_email: "other@example.test" },
      "ne correspond pas",
      400,
    ],
  ])("refuses %s", async (_label, makeAuth, override, message, status) => {
    state.requestRow = request(override);
    await expect(executePrivacyErasure({ auth: makeAuth(), input })).rejects.toThrow(message);
    await expect(executePrivacyErasure({ auth: makeAuth(), input })).rejects.toMatchObject({
      status,
    });
    expect(state.deleteUser).not.toHaveBeenCalled();
    expect(state.stripeDel).not.toHaveBeenCalled();
  });

  it("never erases an administrator account", async () => {
    state.role = "admin";
    await expect(executePrivacyErasure({ auth: admin, input })).rejects.toThrow("administrateur");
    await expect(executePrivacyErasure({ auth: admin, input })).rejects.toMatchObject({
      status: 409,
    });
    expect(state.deleteUser).not.toHaveBeenCalled();
  });
});

describe("erasure: Stripe customers, guard, blocking references, retry and closure email", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    state.requestRow = request();
    state.role = "user";
    state.customerId = "cus_sub";
    state.subscription = null;
    state.searchedCustomers = [];
    state.credits = { data: 0, error: null };
    state.blockingCounts = {};
    state.recentPurchases = [];
    state.openWithdrawals = [];
    state.invitations = [{ id: "inv-1", invited_email: "Client@Example.test" }];
    state.invitationPatterns = [];
    state.deletes = [];
    state.deleteErrors = {};
    state.updates = [];
    state.metadataUpdates = [];
    state.order = [];
    state.stripeSearch.mockImplementation(async () => state.searchedCustomers);
    state.stripeDel.mockImplementation(async () => {
      state.order.push("stripe");
      return { deleted: true };
    });
    state.deleteUser.mockImplementation(async () => {
      state.order.push("auth-user");
      return { error: null };
    });
    state.storageList.mockResolvedValue({ data: [], error: null });
    state.storageRemove.mockResolvedValue({ error: null });
  });

  it("M1 : supprime chaque client Stripe du compte, celui de l'abonnement et ceux de la recherche, une fois chacun", async () => {
    state.searchedCustomers = [{ id: "cus_sub" }, { id: "cus_unit_purchase" }];
    const report = await executePrivacyErasure({ auth: admin, input });
    expect(state.stripeSearch).toHaveBeenCalledWith(expect.anything(), USER_ID);
    expect(state.stripeDel.mock.calls.map(([id]) => id).sort()).toEqual([
      "cus_sub",
      "cus_unit_purchase",
    ]);
    expect(report.stripeCustomerDeleted).toBe(true);
  });

  it("M2 : refuse sans confirmation quand un abonnement est actif, et l'exécute avec", async () => {
    state.subscription = {
      stripe_customer_id: "cus_sub",
      status: "active",
      current_period_end: "2099-01-01T00:00:00.000Z",
    };
    await expect(executePrivacyErasure({ auth: admin, input })).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("Abonnement Analyse actif"),
    });
    expect(state.stripeDel).not.toHaveBeenCalled();
    expect(state.deletes).toEqual([]);

    await executePrivacyErasure({ auth: admin, input: { ...input, confirmFinancialImpact: true } });
    expect(state.deleteUser).toHaveBeenCalledWith(USER_ID);
  });

  it("M2 : un achat rétractable ou un crédit non utilisé exigent aussi la confirmation", async () => {
    // Payé il y a deux jours : encore dans le délai de rétractation.
    const paidAt = new Date(Date.now() - 2 * 86_400_000).toISOString();
    state.recentPurchases = [{ id: "p1", paid_at: paidAt, amount_cents: 1900, currency: "eur" }];
    await expect(executePrivacyErasure({ auth: admin, input })).rejects.toThrow(
      "achat(s) à l'unité",
    );
    // Achat déduit du premier mois d'un abonnement : pas remboursable seul, mais la confirmation
    // reste exigée (rétractation de l'abonnement encore possible, plus depuis le compte), avec son
    // propre motif.
    state.recentPurchases = [
      {
        id: "p2",
        paid_at: paidAt,
        amount_cents: 1900,
        currency: "eur",
        deducted_checkout_session_id: "cs_analyse",
      },
    ];
    const deducted = executePrivacyErasure({ auth: admin, input });
    await expect(deducted).rejects.toThrow(
      "1 achat(s) à l'unité récent(s) déduit(s) du premier mois d'un abonnement : non remboursable(s) seul(s), mais la rétractation de cet abonnement reste possible : après l'effacement, le titulaire ne pourra plus se rétracter depuis son compte, seulement par email.",
    );
    await expect(deducted).rejects.not.toThrow("sera perdue");
    state.recentPurchases = [];
    state.credits = { data: 2, error: null };
    await expect(executePrivacyErasure({ auth: admin, input })).rejects.toThrow(
      "2 crédit(s) d'achat à l'unité",
    );
    expect(state.deleteUser).not.toHaveBeenCalled();
  });

  it("un achat rétractable rappelle que la rétractation reste possible par email, sans la dire perdue", async () => {
    const paidAt = new Date(Date.now() - 2 * 86_400_000).toISOString();
    state.recentPurchases = [{ id: "p1", paid_at: paidAt, amount_cents: 1900, currency: "eur" }];
    const refused = executePrivacyErasure({ auth: admin, input });
    await expect(refused).rejects.toThrow(
      "1 achat(s) à l'unité encore dans le délai de rétractation (calcul prudent) : après l'effacement, le titulaire ne pourra plus se rétracter depuis son compte, seulement par email. Vérifiez avec lui avant d'effacer.",
    );
    await expect(refused).rejects.not.toThrow("sera perdue");
  });

  it("un achat payé il y a 25 jours, hors délai, ne donne aucun motif", async () => {
    const paidAt = new Date(Date.now() - 25 * 86_400_000).toISOString();
    state.recentPurchases = [{ id: "p1", paid_at: paidAt, amount_cents: 1900, currency: "eur" }];
    await executePrivacyErasure({ auth: admin, input });
    expect(state.deleteUser).toHaveBeenCalledWith(USER_ID);
  });

  it("un abonnement Analyse souscrit depuis moins de 14 jours exige la confirmation, pas au-delà", async () => {
    const subscribedAt = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
    state.subscription = {
      stripe_customer_id: "cus_sub",
      stripe_subscription_id: "sub_1",
      status: "canceled",
      current_period_end: "2020-01-01T00:00:00.000Z",
      metadata: { stripe_subscription_created_at: subscribedAt(3) },
    };
    await expect(executePrivacyErasure({ auth: admin, input })).rejects.toThrow(
      "Abonnement Analyse souscrit depuis moins de 14 jours (calcul prudent) : sa rétractation reste possible. Après l'effacement, le titulaire ne pourra plus se rétracter depuis son compte, seulement par email.",
    );
    state.subscription.metadata = { stripe_subscription_created_at: subscribedAt(25) };
    await executePrivacyErasure({ auth: admin, input });
    expect(state.deleteUser).toHaveBeenCalledWith(USER_ID);
  });

  it.each([
    ["absente", {}],
    ["illisible", { stripe_subscription_created_at: "pas une date" }],
  ])(
    "un abonnement Analyse à date de souscription %s : la confirmation est exigée, sans affirmer de délai",
    async (_, metadata) => {
      state.subscription = {
        stripe_customer_id: "cus_sub",
        stripe_subscription_id: "sub_1",
        status: "canceled",
        current_period_end: "2020-01-01T00:00:00.000Z",
        metadata,
      };
      const refused = executePrivacyErasure({ auth: admin, input });
      await expect(refused).rejects.toThrow(
        "Abonnement Analyse à date de souscription inconnue : sa rétractation peut rester possible. Après l'effacement, le titulaire ne pourra plus se rétracter depuis son compte, seulement par email.",
      );
      await expect(refused).rejects.not.toThrow("souscrit depuis moins de 14 jours");
      expect(state.deleteUser).not.toHaveBeenCalled();
    },
  );

  it("une rétractation en cours exige la confirmation, au singulier comme au pluriel", async () => {
    state.openWithdrawals = [{ id: "w1" }];
    await expect(executePrivacyErasure({ auth: admin, input })).rejects.toThrow(
      "1 rétractation(s) en cours : traitez-la avant d'effacer.",
    );
    state.openWithdrawals = [{ id: "w1" }, { id: "w2" }];
    await expect(executePrivacyErasure({ auth: admin, input })).rejects.toThrow(
      "2 rétractation(s) en cours : traitez-les avant d'effacer.",
    );
    expect(state.deleteUser).not.toHaveBeenCalled();
  });

  it("M2 : sans la fonction des crédits (migration en attente), la confirmation est exigée", async () => {
    state.credits = { data: null, error: { code: "PGRST202" } };
    await expect(executePrivacyErasure({ auth: admin, input })).rejects.toThrow("non vérifiables");
    await executePrivacyErasure({ auth: admin, input: { ...input, confirmFinancialImpact: true } });
    expect(state.deleteUser).toHaveBeenCalled();
  });

  it("F2 : un dossier de l'agent créé par le compte bloque l'effacement avant toute suppression", async () => {
    state.blockingCounts = { information_agent_cases: 2 };
    await expect(executePrivacyErasure({ auth: admin, input })).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining("2 dossier(s) de l'agent d'information"),
    });
    expect(state.stripeDel).not.toHaveBeenCalled();
    expect(state.deletes).toEqual([]);
    expect(state.metadataUpdates).toEqual([]);
    expect(state.deleteUser).not.toHaveBeenCalled();
  });

  it("M5 : efface les invitations reçues par le compte et celles envoyées à son adresse", async () => {
    await executePrivacyErasure({ auth: admin, input });
    expect(state.deletes).toContainEqual({
      table: "sale_workspace_collaborators",
      column: "collaborator_user_id",
      value: USER_ID,
    });
    expect(state.deletes).toContainEqual({
      table: "sale_workspace_collaborators",
      column: "id",
      value: "inv-1",
    });
  });

  it("une adresse « *@x.fr » n'efface que ses propres invitations, pas celles d'une autre adresse", async () => {
    state.requestRow = request({ requester_email: "*@x.fr" });
    // `*` vaut `%` pour PostgREST : la lecture large peut rendre l'invitation d'une autre adresse.
    state.invitations = [
      { id: "inv-other", invited_email: "autre@x.fr" },
      { id: "inv-own", invited_email: "*@X.fr" },
    ];
    const report = await executePrivacyErasure({
      auth: admin,
      input: { requestId: REQUEST_ID, confirmEmail: "*@x.fr" },
    });
    expect(state.invitationPatterns).toEqual(["_@x.fr"]);
    const invitationDeletes = state.deletes.filter((entry) => entry.column === "id");
    expect(invitationDeletes).toEqual([
      { table: "sale_workspace_collaborators", column: "id", value: "inv-own" },
    ]);
    expect(report.deletedRows["sale_workspace_collaborators.invited_email"]).toBe(1);
  });

  it("sans invitation à l'adresse, aucune suppression par identifiant", async () => {
    state.invitations = [{ id: "inv-other", invited_email: "autre@example.test" }];
    const report = await executePrivacyErasure({ auth: admin, input });
    expect(state.deletes.filter((entry) => entry.column === "id")).toEqual([]);
    expect(report.deletedRows["sale_workspace_collaborators.invited_email"]).toBe(0);
  });

  it("F1 : compte déjà supprimé (relance), la demande est close au lieu d'échouer", async () => {
    const ACCOUNT = "33333333-3333-4333-8333-333333333333";
    state.requestRow = request({
      user_id: null,
      metadata: { source: "authenticated_rights_portal", erasure: { account_id: ACCOUNT } },
    });
    state.searchedCustomers = [{ id: "cus_left" }];
    const report = await executePrivacyErasure({ auth: admin, input });

    expect(state.deleteUser).not.toHaveBeenCalled();
    expect(state.stripeSearch).toHaveBeenCalledWith(expect.anything(), ACCOUNT);
    expect(state.stripeDel).toHaveBeenCalledWith("cus_left");
    // Les tables liées au compte sont parties en cascade : seules les suppressions par adresse restent.
    expect(state.deletes.map((entry) => entry.column).sort()).toEqual(["id", "to_address"]);
    expect(state.updates.at(-1)).toMatchObject({
      status: "completed",
      resolution_code: "erasure_executed",
    });
    expect(report.authUserDeleted).toBe(true);
  });

  it("F1 : sans trace du compte (demande antérieure), close aussi, sans appel à Stripe", async () => {
    state.requestRow = request({ user_id: null });
    await executePrivacyErasure({ auth: admin, input });
    expect(state.stripeSearch).not.toHaveBeenCalled();
    expect(state.updates.at(-1)).toMatchObject({ resolution_code: "erasure_executed" });
  });

  it("tolère un compte Auth déjà supprimé entre deux tentatives", async () => {
    state.deleteUser.mockResolvedValue({ error: { status: 404, message: "User not found" } });
    await expect(executePrivacyErasure({ auth: admin, input })).resolves.toMatchObject({
      authUserDeleted: true,
    });
  });

  it("E2 : pose l'email de clôture en attente puis l'envoie, vers l'adresse de la demande", async () => {
    await executePrivacyErasure({ auth: admin, input });
    expect(state.updates.at(-1)?.metadata).toMatchObject({
      notifications: {
        closure: { status: "pending", outcome: "completed", erasure_executed: true },
      },
    });
    expect(state.notifyClosed).toHaveBeenCalledTimes(1);
    expect(state.notifyClosed.mock.calls[0][0]).toMatchObject({
      id: REQUEST_ID,
      requester_email: "client@example.test",
    });
  });
});

describe("erasure deadline display and J-7 alert (P4-10)", () => {
  const now = new Date("2026-10-10T10:00:00.000Z");

  it("shows the remaining days before the one-month deadline", () => {
    const status = privacyDeadlineStatus("2026-10-30T10:00:00.000Z", "in_review", now);
    expect(status).toEqual({ daysRemaining: 20, overdue: false, dueSoon: false });
    expect(privacyDeadlineLabel(status)).toBe("20 jours restants");
  });

  it("raises the alert from J-7", () => {
    expect(privacyDeadlineStatus("2026-10-17T10:00:00.000Z", "received", now).dueSoon).toBe(true);
    expect(privacyDeadlineStatus("2026-10-18T10:00:00.000Z", "received", now).dueSoon).toBe(false);
  });

  it("flags overdue requests and ignores closed ones", () => {
    const late = privacyDeadlineStatus("2026-10-07T10:00:00.000Z", "in_review", now);
    expect(late).toMatchObject({ overdue: true, dueSoon: false, daysRemaining: -3 });
    expect(privacyDeadlineLabel(late)).toBe("En retard de 3 jours");
    expect(privacyDeadlineStatus("2026-10-07T10:00:00.000Z", "completed", now)).toEqual({
      daysRemaining: null,
      overdue: false,
      dueSoon: false,
    });
  });
});

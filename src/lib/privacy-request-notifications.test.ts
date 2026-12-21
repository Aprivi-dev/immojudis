import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Json } from "@/integrations/supabase/types";

const REQUEST_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "11111111-1111-4111-8111-111111111111";

const state = vi.hoisted(() => ({
  metadata: {} as Record<string, unknown>,
  updates: [] as Array<Record<string, unknown>>,
  openRows: [] as Array<Record<string, unknown>>,
  closingRows: [] as Array<Record<string, unknown>>,
  /** Table `sale_unlock_purchases` : filtrée par les `eq` de la lecture, comme la base. */
  purchases: [] as Array<Record<string, unknown>>,
  purchaseError: null as { message: string } | null,
  rpc: vi.fn(),
  send: vi.fn(),
}));

vi.mock("@/lib/send-tracked-email", () => ({ sendTrackedEmail: state.send }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: state.rpc,
    from(table: string) {
      let mode: "select" | "update" = "select";
      let payload: Record<string, unknown> = {};
      let closing = false;
      const filters: Array<[string, unknown]> = [];
      const builder: Record<string, unknown> = {
        select: () => builder,
        update: (value: Record<string, unknown>) => {
          mode = "update";
          payload = value;
          return builder;
        },
        maybeSingle: async () => {
          if (table !== "sale_unlock_purchases") throw new Error(`maybeSingle sur ${table}`);
          if (state.purchaseError) return { data: null, error: state.purchaseError };
          const found = state.purchases.find((purchase) =>
            filters.every(([column, value]) => purchase[column] === value),
          );
          return { data: found ?? null, error: null };
        },
        eq: (column: string, value: unknown) => {
          filters.push([column, value]);
          if (column === "metadata->notifications->closure->>status") closing = true;
          if (mode === "update") {
            state.updates.push(payload);
            state.metadata = payload.metadata as Record<string, unknown>;
            return Promise.resolve({ error: null });
          }
          return builder;
        },
        in: () => builder,
        order: () => builder,
        limit: () =>
          Promise.resolve({
            data: closing ? state.closingRows : state.openRows,
            error: null,
          }),
        single: async () => ({ data: { metadata: state.metadata }, error: null }),
      };
      return builder;
    },
  },
}));

import {
  followUpPrivacyRequests,
  notifyPrivacyRequestClosed,
  notifyPrivacyRequestReceived,
  withPendingClosure,
  type NotifiableRequest,
} from "./privacy-request-notifications";
import { withdrawalTargetMetadata } from "./privacy-request-types";

const ENV = {
  RESEND_API_KEY: "re_test",
  ALERT_EMAIL_FROM: "Immojudis <alertes@immojudis.test>",
  TRANSACTIONAL_EMAIL_FROM: "Immojudis <compte@immojudis.test>",
  SITE_URL: "https://immojudis.test",
  OPERATIONS_ALERT_EMAIL_TO: "proprietaire@immojudis.test",
};

function row(metadata: Json = { source: "authenticated_rights_portal" }) {
  return {
    id: REQUEST_ID,
    request_type: "erasure",
    requester_email: "client@example.test",
    user_id: USER_ID,
    submitted_at: "2026-11-15T09:00:00Z",
    due_at: "2026-12-15T09:00:00Z",
    status: "received",
    metadata,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.metadata = { source: "authenticated_rights_portal" };
  state.updates = [];
  state.openRows = [];
  state.closingRows = [];
  state.purchases = [];
  state.purchaseError = null;
  state.send.mockResolvedValue({ id: "re_email" });
  state.rpc.mockResolvedValue({ data: { due_soon: 0, overdue: 1 }, error: null });
});

describe("notifyPrivacyRequestReceived (E1, E2)", () => {
  it("prévient l'exploitation sans données du demandeur et envoie l'accusé, dont l'envoi date acknowledged_at", async () => {
    const outcome = await notifyPrivacyRequestReceived(row(), { env: ENV });

    expect(outcome).toEqual({ operator: "sent", acknowledgement: "sent" });
    // L'alerte « à prendre en charge » s'ouvre au dépôt, sans attendre le passage suivant.
    expect(state.rpc).toHaveBeenCalledWith("evaluate_privacy_request_health", {
      p_now: expect.any(String),
    });
    const operator = state.send.mock.calls.find(
      ([input]) => input.templateKey === "privacy_request_operator",
    )?.[0];
    expect(operator).toMatchObject({
      category: "operations",
      message: { to: "proprietaire@immojudis.test", from: "Immojudis <alertes@immojudis.test>" },
    });
    expect(JSON.stringify(operator.message)).not.toContain("client@example.test");
    const ack = state.send.mock.calls.find(
      ([input]) => input.templateKey === "privacy_request_acknowledgement",
    )?.[0];
    expect(ack).toMatchObject({
      category: "privacy",
      userId: USER_ID,
      idempotencyKey: `privacy-request-ack-${REQUEST_ID}`,
      message: {
        to: "client@example.test",
        from: "Immojudis <compte@immojudis.test>",
        // Hors rétractation : l'accusé commun, sans contrat visé.
        subject: "Nous avons bien reçu votre demande : Effacement / compte",
      },
    });
    const ackUpdate = state.updates.find((update) => "acknowledged_at" in update);
    expect(ackUpdate?.acknowledged_at).toEqual(expect.any(String));
    expect(state.metadata).toMatchObject({
      source: "authenticated_rights_portal",
      notifications: {
        operator: { status: "sent", attempts: 1 },
        acknowledgement: { status: "sent", email_id: "re_email" },
      },
    });
  });

  it("ne lève jamais : un échec d'envoi est compté et reste à reprendre", async () => {
    state.send.mockRejectedValue(new Error("Resend down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(notifyPrivacyRequestReceived(row(), { env: ENV })).resolves.toEqual({
      operator: "failed",
      acknowledgement: "failed",
    });
    expect(state.updates.some((update) => "acknowledged_at" in update)).toBe(false);
    expect(state.metadata).toMatchObject({
      notifications: { acknowledgement: { status: "pending", attempts: 1 } },
    });
    // Le journal ne porte ni l'adresse ni le message du demandeur.
    expect(JSON.stringify(warn.mock.calls)).not.toContain("client@example.test");
    warn.mockRestore();
  });

  it("sans email à l'exploitation configuré, l'alerte d'exploitation s'ouvre quand même", async () => {
    await notifyPrivacyRequestReceived(row(), { env: {} });
    expect(state.rpc).toHaveBeenCalledWith("evaluate_privacy_request_health", {
      p_now: expect.any(String),
    });
  });

  it("un échec de l'évaluation des alertes ne fait pas échouer le dépôt", async () => {
    state.rpc.mockRejectedValue(new Error("database down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    await expect(notifyPrivacyRequestReceived(row(), { env: ENV })).resolves.toEqual({
      operator: "sent",
      acknowledgement: "sent",
    });
    warn.mockRestore();
  });

  it("sans canal configuré, rien ne part et rien n'est compté (repris plus tard)", async () => {
    await expect(notifyPrivacyRequestReceived(row(), { env: {} })).resolves.toEqual({
      operator: "unconfigured",
      acknowledgement: "unconfigured",
    });
    expect(state.send).not.toHaveBeenCalled();
    expect(state.updates).toEqual([]);
  });
});

describe("accusé de réception d'une rétractation", () => {
  const PURCHASE_ID = "33333333-3333-4333-8333-333333333333";
  const OTHER_USER_ID = "44444444-4444-4444-8444-444444444444";
  const purchase = {
    id: PURCHASE_ID,
    user_id: USER_ID,
    paid_at: "2026-12-12T10:00:00Z",
    amount_cents: 1900,
  };

  function withdrawalRow(purchaseId?: string) {
    return {
      ...row({
        source: "authenticated_rights_portal",
        ...(purchaseId ? withdrawalTargetMetadata(purchaseId) : {}),
      }),
      request_type: "contract_withdrawal",
      submitted_at: "2026-12-19T13:30:00Z",
      due_at: "2027-01-02T13:30:00Z",
    };
  }

  async function acknowledgementSent(request: NotifiableRequest) {
    const outcome = await notifyPrivacyRequestReceived(request, { env: ENV });
    expect(outcome.acknowledgement).toBe("sent");
    const ack = state.send.mock.calls.find(
      ([input]) => input.templateKey === "privacy_request_acknowledgement",
    )?.[0];
    // Une seule fois par demande : la clé d'idempotence ne dépend pas du contrat visé.
    expect(ack.idempotencyKey).toBe(`privacy-request-ack-${REQUEST_ID}`);
    return ack.message as { subject: string; text: string };
  }

  it("abonnement Analyse : le contrat visé et l'heure du dépôt, à l'heure de Paris", async () => {
    const message = await acknowledgementSent(withdrawalRow());
    expect(message.subject).toBe("Votre rétractation est enregistrée : abonnement Analyse");
    expect(message.text).toContain("Contrat visé : Abonnement Analyse\n");
    expect(message.text).toContain("Enregistrée le : 19 décembre 2026 à 14 h 30 (heure de Paris)");
  });

  it("achat du demandeur : date de paiement et prix payé relus dans l'achat", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    state.purchases = [purchase];
    const message = await acknowledgementSent(withdrawalRow(PURCHASE_ID));
    expect(message.text).toContain(
      "Contrat visé : Achat d’une vente à l’unité payé le 12 décembre 2026 (19,00\u00a0€)",
    );
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it.each([
    [
      "l'achat d'un autre compte",
      () => (state.purchases = [{ ...purchase, user_id: OTHER_USER_ID }]),
    ],
    ["un achat disparu", () => (state.purchases = [])],
    ["une lecture en échec", () => (state.purchaseError = { message: "database down" })],
  ])(
    "%s : l'accusé part sans date ni prix, l'échec est journalisé sans donnée personnelle",
    async (_, setUp) => {
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      setUp();
      const message = await acknowledgementSent(withdrawalRow(PURCHASE_ID));
      expect(message.subject).toBe(
        "Votre rétractation est enregistrée : achat d’une vente à l’unité",
      );
      expect(message.text).toContain("\nContrat visé : Achat d’une vente à l’unité\n");
      expect(message.text).not.toContain("payé le");
      const logged = warn.mock.calls.map(([line]) => JSON.parse(String(line)));
      expect(logged).toEqual([
        expect.objectContaining({
          scope: "privacy-request-notifications",
          event: "withdrawal_purchase_unreadable",
          requestId: REQUEST_ID,
        }),
      ]);
      const journal = JSON.stringify(warn.mock.calls);
      for (const personal of ["client@example.test", USER_ID, OTHER_USER_ID]) {
        expect(journal).not.toContain(personal);
      }
      warn.mockRestore();
    },
  );

  it("compte effacé depuis le dépôt : l'achat n'est relu pour personne", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    state.purchases = [{ ...purchase, user_id: null }];
    const message = await acknowledgementSent({ ...withdrawalRow(PURCHASE_ID), user_id: null });
    expect(message.text).toContain("\nContrat visé : Achat d’une vente à l’unité\n");
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});

describe("notifyPrivacyRequestClosed", () => {
  it("envoie l'email de clôture posé par la clôture, vers l'adresse de la demande, compte effacé compris", async () => {
    const metadata = withPendingClosure(
      { source: "authenticated_rights_portal" },
      {
        status: "completed",
        closedAt: "2026-11-20T09:00:00Z",
        erasureExecuted: true,
        response: null,
      },
    );
    state.metadata = metadata as Record<string, unknown>;
    const outcome = await notifyPrivacyRequestClosed(
      { ...row(metadata), user_id: null, status: "completed" },
      { env: ENV },
    );
    expect(outcome).toBe("sent");
    expect(state.send.mock.calls[0][0]).toMatchObject({
      templateKey: "privacy_request_closure",
      userId: null,
      message: { to: "client@example.test" },
    });
    expect(state.send.mock.calls[0][0].message.text).toContain("ont été effacés");
    expect(state.metadata).toMatchObject({
      notifications: {
        closure: {
          status: "sent",
          email_id: "re_email",
          template_key: "privacy_request_closure",
          erasure_executed: true,
        },
      },
    });
  });

  it("n'envoie rien pour une demande close avant ce suivi", async () => {
    await expect(
      notifyPrivacyRequestClosed({ ...row(), status: "completed" }, { env: ENV }),
    ).resolves.toBe("skipped");
    expect(state.send).not.toHaveBeenCalled();
  });
});

describe("followUpPrivacyRequests", () => {
  it("reprend les envois dus et évalue les alertes compliance.privacy_requests.*", async () => {
    state.openRows = [
      // Demande antérieure au suivi : jamais prévenue, jamais accusée.
      row(),
      // Tout est parti : rien à refaire.
      row({
        notifications: { operator: { status: "sent" }, acknowledgement: { status: "sent" } },
      }),
      // Échecs épuisés : on n'insiste plus (l'alerte prend le relais).
      row({
        notifications: {
          operator: { status: "failed", attempts: 5 },
          acknowledgement: { status: "failed", attempts: 5 },
        },
      }),
    ];
    const now = new Date("2026-12-09T09:00:00Z");
    const summary = await followUpPrivacyRequests(now, { env: ENV });

    expect(summary.operator).toMatchObject({ sent: 1, skipped: 2 });
    expect(summary.acknowledgement).toMatchObject({ sent: 1, skipped: 2 });
    expect(state.rpc).toHaveBeenCalledWith("evaluate_privacy_request_health", {
      p_now: now.toISOString(),
    });
    expect(summary.evaluation).toEqual({ due_soon: 0, overdue: 1 });
  });

  it("avant la migration, l'évaluation attend sans faire échouer le passage", async () => {
    state.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "missing" } });
    await expect(followUpPrivacyRequests(new Date(), { env: ENV })).resolves.toMatchObject({
      evaluation: "migration_pending",
    });
  });

  it("toute autre erreur de la base fait échouer le passage (supervision)", async () => {
    state.rpc.mockResolvedValue({ data: null, error: { code: "XX000", message: "boom" } });
    await expect(followUpPrivacyRequests(new Date(), { env: ENV })).rejects.toMatchObject({
      message: "boom",
    });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Json } from "@/integrations/supabase/types";

const REQUEST_ID = "22222222-2222-4222-8222-222222222222";
const USER_ID = "11111111-1111-4111-8111-111111111111";

const state = vi.hoisted(() => ({
  metadata: {} as Record<string, unknown>,
  updates: [] as Array<Record<string, unknown>>,
  openRows: [] as Array<Record<string, unknown>>,
  closingRows: [] as Array<Record<string, unknown>>,
  /** Tables lues ou écrites, dans l'ordre. */
  tables: [] as string[],
  rpc: vi.fn(),
  send: vi.fn(),
  syncAlert: vi.fn(),
}));

vi.mock("@/lib/deferred-email-alert", () => ({ syncDeferredEmailAlert: state.syncAlert }));
vi.mock("@/lib/send-tracked-email", () => ({ sendTrackedEmail: state.send }));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: state.rpc,
    from(table: string) {
      state.tables.push(table);
      let mode: "select" | "update" = "select";
      let payload: Record<string, unknown> = {};
      let closing = false;
      const builder: Record<string, unknown> = {
        select: () => builder,
        update: (value: Record<string, unknown>) => {
          mode = "update";
          payload = value;
          return builder;
        },
        eq: (column: string) => {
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
import {
  PROFESSIONAL_PRIVACY_SOURCE,
  UNREVIEWED_REPLY_ORIGIN,
  withdrawalMetadata,
} from "./privacy-request-types";
import { ResendRejectedError } from "./resend-limits";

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
    message: null as string | null,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  state.metadata = { source: "authenticated_rights_portal" };
  state.updates = [];
  state.openRows = [];
  state.closingRows = [];
  state.tables = [];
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
        subject: "Nous avons bien reçu votre demande : Supprimer mon compte et mes données",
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
    state.send.mockRejectedValue(
      Object.assign(new Error("Resend refused client@example.test"), { code: "resend_422" }),
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(notifyPrivacyRequestReceived(row(), { env: ENV })).resolves.toEqual({
      operator: "failed",
      acknowledgement: "failed",
    });
    expect(state.updates.some((update) => "acknowledged_at" in update)).toBe(false);
    expect(state.metadata).toMatchObject({
      notifications: { acknowledgement: { status: "pending", attempts: 1 } },
    });
    // Ni la demande, ni son auteur, ni le message d'erreur, qui peut les citer.
    expect(warn.mock.calls.map(([line]) => JSON.parse(line as string))).toEqual(
      ["operator", "acknowledgement"].map((kind) => ({
        scope: "privacy-request-notifications",
        event: "send_failed",
        kind,
        code: "resend_422",
      })),
    );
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
  const declarant = { firstName: "Camille", lastName: "Martin" };
  const paidPurchase = {
    target: {
      kind: "sale_unlock_purchase" as const,
      purchase: { paidAt: "2026-12-12T10:00:00Z", amountCents: 1234 },
      saleLine: "Appartement, Marseille 8e · audience du 15 janvier 2027",
    },
    purchaseId: PURCHASE_ID,
  };
  const subscription = {
    target: {
      kind: "subscription" as const,
      subscribedAt: "2026-12-09T09:15:00Z",
      priceLabel: "59 € TTC / mois",
    },
    purchaseId: null,
  };

  function withdrawalRow(metadata: Json, message: string | null = null): NotifiableRequest {
    return {
      ...row(metadata),
      request_type: "contract_withdrawal",
      submitted_at: "2026-12-19T13:30:00Z",
      due_at: "2027-01-02T13:30:00Z",
      message,
    };
  }

  async function acknowledgementSent(request: NotifiableRequest) {
    const outcome = await notifyPrivacyRequestReceived(request, { env: ENV });
    expect(outcome.acknowledgement).toBe("sent");
    const ack = state.send.mock.calls.find(
      ([input]) => input.templateKey === "privacy_request_acknowledgement",
    )?.[0];
    // Une seule fois par demande : la clé d'idempotence ne dépend pas du contrat concerné.
    expect(ack.idempotencyKey).toBe(`privacy-request-ack-${REQUEST_ID}`);
    return ack.message as { subject: string; text: string; html: string };
  }

  it("abonnement Analyse : contrat, prénom et nom, heure d'envoi à Paris et message de la personne", async () => {
    const message = await acknowledgementSent(
      withdrawalRow(
        { source: "contract_withdrawal_page", ...withdrawalMetadata(subscription, declarant) },
        "Souscrit par erreur.",
      ),
    );
    expect(message.subject).toBe("Votre rétractation est enregistrée : abonnement Analyse");
    expect(message.text).toContain(
      "Contrat concerné : Abonnement Analyse — Souscrit le 9 décembre 2026 · 59 € TTC / mois\n",
    );
    expect(message.text).toContain("Prénom et nom : Camille Martin\n");
    expect(message.text).toContain("Envoyée le : 19 décembre 2026 à 14 h 30 (heure de Paris)");
    expect(message.text).toContain("\nVos précisions :\nSouscrit par erreur.\n");
    // L'exploitation ne reçoit ni le message, ni le prénom, ni le nom.
    const operator = state.send.mock.calls.find(
      ([input]) => input.templateKey === "privacy_request_operator",
    )?.[0];
    expect(JSON.stringify(operator.message)).not.toMatch(/Souscrit par erreur|Camille|Martin/);
  });

  it("achat : date, prix et vente figés au dépôt, sans autre lecture en base", async () => {
    const message = await acknowledgementSent(
      withdrawalRow({
        source: "contract_withdrawal_page",
        ...withdrawalMetadata(paidPurchase, declarant),
      }),
    );
    expect(message.text).toContain(
      "Contrat concerné : Achat d’une vente à l’unité payé le 12 décembre 2026 (12,34\u00a0€) — Appartement, Marseille 8e · audience du 15 janvier 2027\n",
    );
    expect(message.text).not.toContain("Vos précisions");
    // Le contenu ne dépend que de la ligne de la demande : identique à chaque tentative.
    expect(new Set(state.tables)).toEqual(new Set(["data_subject_requests"]));
  });

  it("reprise par le suivi : l'accusé renvoyé garde les précisions, le nom et le contrat", async () => {
    state.openRows = [
      withdrawalRow(
        { source: "contract_withdrawal_page", ...withdrawalMetadata(paidPurchase, declarant) },
        "Première ligne\nDeuxième ligne",
      ),
    ];
    const summary = await followUpPrivacyRequests(new Date("2026-12-19T14:00:00Z"), { env: ENV });
    expect(summary.acknowledgement).toMatchObject({ sent: 1 });
    const ack = state.send.mock.calls.find(
      ([input]) => input.templateKey === "privacy_request_acknowledgement",
    )?.[0];
    expect(ack.message.text).toContain("\nVos précisions :\nPremière ligne\nDeuxième ligne\n");
    expect(ack.message.html).toContain("Première ligne<br />Deuxième ligne");
    expect(ack.message.text).toContain("Prénom et nom : Camille Martin\n");
    expect(ack.message.text).toContain("Appartement, Marseille 8e · audience du 15 janvier 2027");
  });

  it("hors rétractation, le message de la personne n'est repris dans aucun email", async () => {
    await notifyPrivacyRequestReceived(
      { ...row(), message: "Mon message personnel" },
      { env: ENV },
    );
    expect(state.send).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(state.send.mock.calls)).not.toContain("Mon message personnel");
  });

  it("demande antérieure à la page : ni prénom ni nom, abonnement désigné sans date ni prix", async () => {
    const message = await acknowledgementSent(
      withdrawalRow({ source: "authenticated_rights_portal" }),
    );
    expect(message.text).toContain("\nContrat concerné : Abonnement Analyse\n");
    expect(message.text).not.toContain("Prénom et nom");
    expect(message.text).not.toContain("Souscrit le");
  });

  const frozenPurchase = {
    kind: "sale_unlock_purchase",
    purchase_id: PURCHASE_ID,
    paid_at: "2026-12-12T10:00:00Z",
    amount_cents: 1234,
  };

  it.each([
    ["demande antérieure (seulement l'identifiant de l'achat)", { purchase_id: PURCHASE_ID }],
    ["date illisible", { paid_at: "le 12 décembre" }],
    ["date lisible par Date.parse mais pas ISO", { paid_at: "12/12/2026" }],
    ["30 février", { paid_at: "2027-02-30T10:00:00Z" }],
    ["mois 13", { paid_at: "2026-13-12T10:00:00Z" }],
    ["heure 25", { paid_at: "2026-12-12T25:00:00Z" }],
    ["montant non entier", { amount_cents: 12.34 }],
    ["montant nul", { amount_cents: 0 }],
    ["montant en texte", { amount_cents: "1234" }],
    ["montant au-delà d'un entier de la base", { amount_cents: 2_147_483_648 }],
  ])("%s : l'achat est désigné sans date ni prix", async (_, change) => {
    const target = { ...frozenPurchase, ...change };
    if (!("paid_at" in change) && !("amount_cents" in change)) {
      delete (target as Partial<typeof frozenPurchase>).paid_at;
      delete (target as Partial<typeof frozenPurchase>).amount_cents;
    }
    const message = await acknowledgementSent(
      withdrawalRow({
        source: "contract_withdrawal_page",
        withdrawal_target: { ...target, kind: "sale_unlock_purchase" },
      }),
    );
    expect(message.subject).toBe(
      "Votre rétractation est enregistrée : achat d’une vente à l’unité",
    );
    expect(message.text).toContain("\nContrat concerné : Achat d’une vente à l’unité\n");
    expect(message.text).not.toContain("payé le");
  });

  it("montant maximal d'un entier de la base : encore lisible", async () => {
    const message = await acknowledgementSent(
      withdrawalRow({
        source: "contract_withdrawal_page",
        withdrawal_target: { ...frozenPurchase, amount_cents: 2_147_483_647 },
      }),
    );
    expect(message.text).toContain("payé le 12 décembre 2026 (21\u202f474\u202f836,47\u00a0€)");
  });

  it.each([
    ["date de souscription au 30 février", { subscribed_at: "2027-02-30T10:00:00Z" }, false],
    ["libellé de prix sur deux lignes", { price_label: "59 €\nTTC" }, true],
    ["libellé de prix vide", { price_label: "  " }, true],
  ])("abonnement, %s : la donnée illisible est omise", async (_, change, dateShown) => {
    const message = await acknowledgementSent(
      withdrawalRow({
        source: "contract_withdrawal_page",
        withdrawal_target: {
          kind: "subscription",
          subscribed_at: "2026-12-09T09:15:00Z",
          price_label: "59 € TTC / mois",
          ...change,
        },
      }),
    );
    const line = message.text.match(/Contrat concerné : (.+)/)?.[1];
    expect(line).toBe(
      dateShown
        ? "Abonnement Analyse — Souscrit le 9 décembre 2026"
        : "Abonnement Analyse — 59 € TTC / mois",
    );
  });

  it.each([
    ["ligne de vente sur deux lignes", { sale_line: "Appartement\nMarseille" }],
    ["ligne de vente avec un caractère de contrôle", { sale_line: "Appartement\u202e, Marseille" }],
    ["ligne de vente trop longue", { sale_line: "a".repeat(201) }],
  ])("%s : omise, l'achat reste désigné par sa date et son prix", async (_, change) => {
    const message = await acknowledgementSent(
      withdrawalRow({
        source: "contract_withdrawal_page",
        withdrawal_target: { ...frozenPurchase, ...change },
      }),
    );
    expect(message.text).toContain(
      "\nContrat concerné : Achat d’une vente à l’unité payé le 12 décembre 2026 (12,34\u00a0€)\n",
    );
  });

  it.each([
    ["nom manquant", { first_name: "Camille" }],
    ["prénom vide", { first_name: " ", last_name: "Martin" }],
    ["nom sur deux lignes", { first_name: "Camille", last_name: "Mar\ntin" }],
    ["nom en nombre", { first_name: "Camille", last_name: 42 }],
  ])("%s : la ligne « Prénom et nom » est omise", async (_, declared) => {
    const message = await acknowledgementSent(
      withdrawalRow({
        source: "contract_withdrawal_page",
        withdrawal_target: frozenPurchase,
        withdrawal_declarant: declared,
      }),
    );
    expect(message.text).not.toContain("Prénom et nom");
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

  it("réponse jamais relue : l'exploitation est prévenue, la personne ne reçoit ni accusé ni clôture", async () => {
    const origin = { source: PROFESSIONAL_PRIVACY_SOURCE, origin: UNREVIEWED_REPLY_ORIGIN };
    const request = { ...row(origin), request_type: "objection", user_id: null };
    state.openRows = [request];
    state.closingRows = [
      {
        ...request,
        status: "completed",
        metadata: { ...origin, notifications: { closure: { status: "pending", attempts: 0 } } },
      },
    ];
    const summary = await followUpPrivacyRequests(new Date(), { env: ENV });

    expect(summary.operator).toMatchObject({ sent: 1 });
    expect(summary.acknowledgement).toMatchObject({ sent: 0, skipped: 1 });
    expect(summary.closure).toMatchObject({ sent: 0, skipped: 1 });
    expect(state.send.mock.calls.map(([input]) => input.message.to)).toEqual([
      "proprietaire@immojudis.test",
    ]);
    // L'alerte de retard compte toutes les demandes ouvertes.
    expect(state.rpc).toHaveBeenCalledWith("evaluate_privacy_request_health", expect.anything());
  });

  it("limite du prestataire : aucun essai consommé, l'envoi s'arrête et reprend au passage suivant", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    // Quatre essais déjà consommés : un cinquième abandonnerait l'accusé de réception pour toujours.
    const almostExhausted = { status: "pending", attempts: 4 };
    state.openRows = [
      row({ notifications: { operator: { status: "sent" }, acknowledgement: almostExhausted } }),
      row(),
    ];
    state.closingRows = [row({ notifications: { closure: { ...almostExhausted } } })];
    state.send.mockRejectedValue(new ResendRejectedError(429, "x", "daily_quota_exceeded"));
    const summary = await followUpPrivacyRequests(new Date(), { env: ENV });

    expect(state.send).toHaveBeenCalledOnce();
    expect(state.updates).toEqual([]);
    expect(summary.acknowledgement).toMatchObject({ deferred: 2, failed: 0 });
    expect(summary.operator).toMatchObject({ deferred: 1, skipped: 1 });
    expect(summary.closure).toMatchObject({ deferred: 1 });
    expect(state.syncAlert).toHaveBeenCalledWith("privacy-requests", 4);
  });

  it("envois trop rapprochés : échec visible, sans consommer d'essai", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    state.openRows = [row()];
    state.send.mockRejectedValue(new ResendRejectedError(429));
    const summary = await followUpPrivacyRequests(new Date(), { env: ENV });
    expect(summary.acknowledgement).toMatchObject({ failed: 1 });
    expect(state.updates).toEqual([]);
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

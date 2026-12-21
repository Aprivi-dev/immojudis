import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AuthRequiredError, RateLimitError } from "@/lib/api-errors";
import { createFakeSupabase, type FakeRow, type FakeSupabase } from "@/test/fake-supabase";

const mocks = vi.hoisted(() => ({
  requireAuth: vi.fn(),
  enforceUser: vi.fn(),
  send: vi.fn(),
  db: null as unknown as FakeSupabase,
}));

vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: (request: Request) => {
    if (!request.headers.get("authorization")) {
      throw new AuthRequiredError("Unauthorized: No authorization header provided");
    }
    return "token";
  },
  requireSupabaseAuthContext: mocks.requireAuth,
}));
vi.mock("@/lib/rate-limit", () => ({ enforceUserRateLimit: mocks.enforceUser }));
// Rôle de service (sans RLS) : seul le filtre du code sépare les comptes. La base en mémoire applique
// vraiment les filtres.
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: new Proxy({}, { get: (_, key) => Reflect.get(mocks.db.client, key) }),
}));
vi.mock("@/lib/send-tracked-email", () => ({ sendTrackedEmail: mocks.send }));

import { GET, POST } from "./route";

const url = "https://immojudis.test/api/privacy/withdrawal";
const USER = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const PURCHASE = "33333333-3333-4333-8333-333333333333";
const OPENED = "44444444-4444-4444-8444-444444444444";
const OLD = "55555555-5555-4555-8555-555555555555";
const DEDUCTED = "66666666-6666-4666-8666-666666666666";
const FOREIGN = "77777777-7777-4777-8777-777777777777";
const SALE = "88888888-8888-4888-8888-888888888888";
const DAY = 86_400_000;

function request(method: "GET" | "POST", body?: unknown, withToken = true) {
  return new Request(url, {
    method,
    headers: withToken ? { authorization: "Bearer token" } : undefined,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function daysAgo(days: number): string {
  return new Date(Date.now() - days * DAY).toISOString();
}

function purchase(id: string, overrides: FakeRow = {}): FakeRow {
  return {
    id,
    user_id: USER,
    state: "paid",
    paid_at: daysAgo(2),
    amount_cents: 1900,
    currency: "eur",
    sale_id: null,
    deducted_checkout_session_id: null,
    ...overrides,
  };
}

/** Valeurs posées par la base à l'insertion (défauts et déclencheur de l'échéance). */
const DEFAULTS = {
  data_subject_requests: {
    status: "received",
    identity_status: "authenticated",
    submitted_at: "2026-12-21T13:32:00.000Z",
    due_at: "2027-01-04T13:32:00.000Z",
  },
};

const IDENTITY = { firstName: "Camille", lastName: "Martin" };

function seed(tables: Record<string, FakeRow[]> = {}) {
  mocks.db = createFakeSupabase(
    {
      data_subject_requests: [],
      user_subscriptions: [],
      commercial_acceptances: [],
      commercial_confirmation_deliveries: [],
      sale_unlock_purchases: [
        purchase(PURCHASE, { sale_id: SALE, paid_at: daysAgo(1) }),
        purchase(OPENED, { paid_at: daysAgo(3) }),
        purchase(OLD, { paid_at: daysAgo(20) }),
        purchase(DEDUCTED, { deducted_checkout_session_id: "cs_analyse" }),
        purchase(FOREIGN, { user_id: OTHER }),
        purchase("99999999-9999-4999-8999-999999999999", { state: "refunded" }),
      ],
      user_sale_unlocks: [{ id: "u1", user_id: USER, sale_id: SALE, purchase_id: OPENED }],
      // Vue des ventes débloquées, lue avec le client du compte : la base n'y montre que les siennes.
      v_auction_sales_unlocked: [
        { id: SALE, property_type: "appartement", city: "Marseille 8e", sale_date: "2027-01-15" },
      ],
      ...tables,
    },
    { defaults: DEFAULTS },
  );
  mocks.requireAuth.mockResolvedValue({
    userId: USER,
    supabase: mocks.db.client,
    claims: {
      sub: USER,
      email: "camille@exemple.test",
      user_metadata: { first_name: "Camille", last_name: "Martin" },
    },
    isAdmin: false,
  });
}

function withdrawalRows() {
  return mocks.db.rows("data_subject_requests", { request_type: "contract_withdrawal" });
}

function acknowledgements() {
  return mocks.send.mock.calls.filter(
    ([input]) => input.templateKey === "privacy_request_acknowledgement",
  );
}

describe("/api/privacy/withdrawal", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "info").mockImplementation(() => undefined);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("TRANSACTIONAL_EMAIL_FROM", "Immojudis <compte@immojudis.test>");
    vi.stubEnv("SITE_URL", "https://immojudis.test");
    mocks.enforceUser.mockResolvedValue(1);
    mocks.send.mockResolvedValue({ id: "re_email" });
    seed();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("401 sans jeton, avant toute lecture ou écriture", async () => {
    for (const response of [
      await GET(request("GET", undefined, false)),
      await POST(request("POST", { contractId: PURCHASE, ...IDENTITY }, false)),
    ]) {
      expect(response.status).toBe(401);
    }
    expect(mocks.requireAuth).not.toHaveBeenCalled();
    expect(mocks.db.queries).toEqual([]);
  });

  describe("liste des contrats", () => {
    it("sans abonnement : les achats récents du compte, ni déduit, ni ancien, ni d'autrui", async () => {
      const response = await GET(request("GET"));
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toMatch(/\bno-store\b/);
      const body = await response.json();
      expect(body.account).toEqual({
        email: "camille@exemple.test",
        firstName: "Camille",
        lastName: "Martin",
      });
      expect(body.contracts.map((contract: { id: string }) => contract.id)).toEqual([
        PURCHASE,
        OPENED,
      ]);
      expect(body.contracts[0]).toEqual({
        id: PURCHASE,
        target: {
          kind: "sale_unlock_purchase",
          purchase: { paidAt: expect.any(String), amountCents: 1900 },
          saleLine: "Appartement, Marseille 8e · audience du 15 janvier 2027",
        },
        accessProvided: false,
        openWithdrawal: null,
      });
      // Achat dont l'analyse a été ouverte : listé, avec l'information pour le rappel.
      expect(body.contracts[1]).toMatchObject({ id: OPENED, accessProvided: true });
      expect(body.contracts[1].target.saleLine).toBeNull();
    });

    it("aucune limite de nombre : tous les achats encore affichables sont listés", async () => {
      seed({
        sale_unlock_purchases: Array.from({ length: 25 }, (_, index) =>
          purchase(`aaaaaaaa-aaaa-4aaa-8aaa-${String(index).padStart(12, "0")}`, {
            paid_at: daysAgo(1 + index / 100),
          }),
        ),
      });
      const body = await (await GET(request("GET"))).json();
      expect(body.contracts).toHaveLength(25);
    });

    it("garde un achat jusqu'à la fin d'affichage (fin légale prudente + 24 heures)", async () => {
      // Payé il y a 15 jours : hors des 14 jours, mais le délai reporté et la marge le gardent
      // au moins jusqu'au lendemain du quatorzième jour.
      seed({ sale_unlock_purchases: [purchase(PURCHASE, { paid_at: daysAgo(15) })] });
      const body = await (await GET(request("GET"))).json();
      expect(body.contracts.map((contract: { id: string }) => contract.id)).toEqual([PURCHASE]);
    });

    it("abonnement Analyse : souscription la plus tardive connue, prix public s'il est celui facturé", async () => {
      const created = daysAgo(5);
      const paid = daysAgo(4);
      seed({
        user_subscriptions: [
          {
            user_id: USER,
            stripe_subscription_id: "sub_1",
            metadata: {
              stripe_subscription_created_at: created,
              stripe_price_amount_cents: 5900,
              stripe_price_interval: "month",
              stripe_price_interval_count: 1,
            },
          },
        ],
        commercial_acceptances: [
          { id: "acc-1", user_id: USER, purpose: "analyse_checkout" },
          { id: "acc-2", user_id: OTHER, purpose: "analyse_checkout" },
        ],
        commercial_confirmation_deliveries: [
          { acceptance_id: "acc-1", paid_at: paid },
          { acceptance_id: "acc-2", paid_at: daysAgo(1) },
        ],
        sale_unlock_purchases: [],
      });
      const body = await (await GET(request("GET"))).json();
      expect(body.contracts).toEqual([
        {
          id: "subscription",
          target: { kind: "subscription", subscribedAt: paid, priceLabel: "59 € TTC / mois" },
          accessProvided: false,
          openWithdrawal: null,
        },
      ]);
    });

    it("abonnement : sans prix vérifiable, aucun prix ; sans abonnement Stripe, pas de ligne", async () => {
      seed({
        user_subscriptions: [
          {
            user_id: USER,
            stripe_subscription_id: "sub_1",
            metadata: {
              stripe_subscription_created_at: daysAgo(2),
              stripe_price_amount_cents: 4900,
              stripe_price_interval: "month",
              stripe_price_interval_count: 1,
            },
          },
        ],
        sale_unlock_purchases: [],
      });
      const priced = await (await GET(request("GET"))).json();
      expect(priced.contracts[0].target.priceLabel).toBeNull();

      seed({
        user_subscriptions: [{ user_id: USER, stripe_subscription_id: null, metadata: {} }],
        sale_unlock_purchases: [],
      });
      expect((await (await GET(request("GET"))).json()).contracts).toEqual([]);
    });

    it("rétractation ouverte : le contrat reste listé avec la date et l'heure d'envoi", async () => {
      seed({
        data_subject_requests: [
          {
            id: "req-open",
            user_id: USER,
            requester_email: "camille@exemple.test",
            request_type: "contract_withdrawal",
            status: "in_review",
            submitted_at: "2026-12-06T17:04:00.000Z",
            due_at: "2026-12-20T17:04:00.000Z",
            message: null,
            metadata: {
              withdrawal_target: { kind: "sale_unlock_purchase", purchase_id: PURCHASE },
            },
          },
        ],
      });
      const body = await (await GET(request("GET"))).json();
      expect(body.contracts[0]).toMatchObject({
        id: PURCHASE,
        openWithdrawal: { requestId: "req-open", submittedAt: "2026-12-06T17:04:00.000Z" },
      });
      expect(body.contracts[1].openWithdrawal).toBeNull();
    });

    it("ventes illisibles : les achats restent listés sans leur ligne, l'échec est journalisé", async () => {
      mocks.requireAuth.mockResolvedValue({
        userId: USER,
        supabase: {
          from: () => ({
            select: () => ({
              in: async () => ({ data: null, error: { code: "42501", message: "denied" } }),
            }),
          }),
        },
        claims: { sub: USER, email: "camille@exemple.test", user_metadata: {} },
        isAdmin: false,
      });
      const body = await (await GET(request("GET"))).json();
      expect(body.contracts.map((contract: { id: string }) => contract.id)).toEqual([
        PURCHASE,
        OPENED,
      ]);
      expect(body.contracts[0].target.saleLine).toBeNull();
      expect(body.account).toMatchObject({ firstName: "", lastName: "" });
      expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).toContain("sale_lines_unreadable");
    });
  });

  describe("dépôt", () => {
    it("enregistre la rétractation du compte, figée, accusé à l'adresse du compte seulement", async () => {
      const response = await POST(
        request("POST", {
          contractId: PURCHASE,
          firstName: "  Camille\u202e ",
          lastName: "Martin",
          message: "Première ligne\r\nDeuxième\u0007 ligne\u200f",
          // Champs que le serveur ignore : l'adresse de l'accusé est toujours celle du compte.
          email: "autre@exemple.test",
          requesterEmail: "autre@exemple.test",
        }),
      );
      expect(response.status).toBe(201);
      const body = await response.json();
      expect(body).toMatchObject({
        outcome: "created",
        receipt: {
          contractId: PURCHASE,
          declarant: "Camille Martin",
          acknowledgementEmail: "camille@exemple.test",
          submittedAt: "2026-12-21T13:32:00.000Z",
          dueAt: "2027-01-04T13:32:00.000Z",
          message: "Première ligne\nDeuxième ligne",
          target: {
            kind: "sale_unlock_purchase",
            saleLine: "Appartement, Marseille 8e · audience du 15 janvier 2027",
          },
        },
      });
      const [row] = withdrawalRows();
      expect(row).toMatchObject({
        user_id: USER,
        requester_email: "camille@exemple.test",
        message: "Première ligne\nDeuxième ligne",
        metadata: {
          source: "contract_withdrawal_page",
          withdrawal_target: {
            kind: "sale_unlock_purchase",
            purchase_id: PURCHASE,
            amount_cents: 1900,
            sale_line: "Appartement, Marseille 8e · audience du 15 janvier 2027",
          },
          withdrawal_declarant: { first_name: "Camille", last_name: "Martin" },
        },
      });
      // Le profil n'est pas modifié : seule la demande est écrite.
      const writes = mocks.db.queries.filter((query) => query.action !== "select");
      expect(new Set(writes.map((query) => query.table))).toEqual(
        new Set(["data_subject_requests"]),
      );
      const [ack] = acknowledgements();
      expect(ack[0].message.to).toBe("camille@exemple.test");
      expect(ack[0].message.text).toContain("Prénom et nom : Camille Martin");
    });

    it("prénom et nom saisis sur la page priment sur ceux du compte, sans les changer", async () => {
      await POST(
        request("POST", { contractId: OPENED, firstName: "Camille-Anne", lastName: "Durand" }),
      );
      expect(withdrawalRows()[0].metadata).toMatchObject({
        withdrawal_declarant: { first_name: "Camille-Anne", last_name: "Durand" },
      });
      expect(mocks.db.rows("user_profiles")).toEqual([]);
    });

    it("refuse (409) un contrat d'autrui, inconnu, hors affichage ou déduit, sans écrire", async () => {
      for (const contractId of [FOREIGN, OLD, DEDUCTED, "subscription", crypto.randomUUID()]) {
        const response = await POST(request("POST", { contractId, ...IDENTITY }));
        expect(response.status, contractId).toBe(409);
        expect(await response.json()).toMatchObject({
          error: "Ce contrat ne peut plus être choisi sur cette page.",
          code: "CONFLICT",
        });
      }
      expect(withdrawalRows()).toEqual([]);
      expect(mocks.send).not.toHaveBeenCalled();
    });

    it("400 sans prénom, sans nom ou sans contrat valable, sans écrire", async () => {
      for (const body of [
        { contractId: PURCHASE, firstName: " ", lastName: "Martin" },
        { contractId: PURCHASE, firstName: "Camille", lastName: "\u200f" },
        { contractId: PURCHASE, firstName: "Camille" },
        { contractId: "", ...IDENTITY },
        { contractId: "achat", ...IDENTITY },
        { contractId: PURCHASE, ...IDENTITY, message: "x".repeat(4001) },
      ]) {
        expect((await POST(request("POST", body))).status).toBe(400);
      }
      expect(withdrawalRows()).toEqual([]);
    });

    it("doublon : la rétractation ouverte est renvoyée, sans nouvelle ligne ni nouvel accusé", async () => {
      const first = await (
        await POST(request("POST", { contractId: PURCHASE, ...IDENTITY }))
      ).json();
      const again = await POST(
        request("POST", { contractId: PURCHASE, ...IDENTITY, message: "Autre texte" }),
      );
      expect(again.status).toBe(200);
      const body = await again.json();
      expect(body.outcome).toBe("already_filed");
      expect(body.receipt.requestId).toBe(first.receipt.requestId);
      expect(body.receipt.message).toBeNull();
      expect(withdrawalRows()).toHaveLength(1);
      expect(acknowledgements()).toHaveLength(1);
    });

    it("doublon d'une rétractation déposée avant la page (autre identifiant) : elle est renvoyée", async () => {
      seed({
        data_subject_requests: [
          {
            id: "req-legacy",
            user_id: USER,
            requester_email: "camille@exemple.test",
            request_type: "contract_withdrawal",
            status: "received",
            submitted_at: "2026-12-06T17:04:00.000Z",
            due_at: "2026-12-20T17:04:00.000Z",
            message: null,
            metadata: {
              source: "authenticated_rights_portal",
              withdrawal_target: { kind: "sale_unlock_purchase", purchase_id: PURCHASE },
            },
          },
        ],
      });
      const response = await POST(request("POST", { contractId: PURCHASE, ...IDENTITY }));
      expect(response.status).toBe(200);
      expect((await response.json()).receipt.requestId).toBe("req-legacy");
      expect(withdrawalRows()).toHaveLength(1);
      expect(mocks.send).not.toHaveBeenCalled();
    });

    it("après une rétractation close, une nouvelle rétractation du même contrat est possible", async () => {
      const first = await (
        await POST(request("POST", { contractId: PURCHASE, ...IDENTITY }))
      ).json();
      withdrawalRows()[0].status = "rejected";
      const second = await POST(request("POST", { contractId: PURCHASE, ...IDENTITY }));
      expect(second.status).toBe(201);
      const body = await second.json();
      expect(body.receipt.requestId).not.toBe(first.receipt.requestId);
      expect(withdrawalRows()).toHaveLength(2);
    });

    it("deux envois simultanés : une seule rétractation, la seconde réponse la renvoie", async () => {
      const responses = await Promise.all([
        POST(request("POST", { contractId: PURCHASE, ...IDENTITY })),
        POST(request("POST", { contractId: PURCHASE, ...IDENTITY })),
      ]);
      expect(responses.map((response) => response.status).sort()).toEqual([200, 201]);
      const bodies = await Promise.all(responses.map((response) => response.json()));
      expect(new Set(bodies.map((body) => body.receipt.requestId)).size).toBe(1);
      expect(withdrawalRows()).toHaveLength(1);
      expect(acknowledgements()).toHaveLength(1);
    });

    it("le plafond de cinq demandes ouvertes de Mes droits ne s'applique pas", async () => {
      seed({
        data_subject_requests: Array.from({ length: 5 }, (_, index) => ({
          id: `req-${index}`,
          user_id: USER,
          requester_email: "camille@exemple.test",
          request_type: "access",
          status: "received",
          submitted_at: "2026-12-01T10:00:00.000Z",
          due_at: "2027-01-01T10:00:00.000Z",
          message: null,
          metadata: {},
        })),
      });
      const response = await POST(request("POST", { contractId: PURCHASE, ...IDENTITY }));
      expect(response.status).toBe(201);
    });

    it("limite de débit : 429 avant toute lecture ou écriture", async () => {
      mocks.enforceUser.mockRejectedValue(new RateLimitError());
      const response = await POST(request("POST", { contractId: PURCHASE, ...IDENTITY }));
      expect(response.status).toBe(429);
      expect(mocks.enforceUser).toHaveBeenCalledWith(
        expect.objectContaining({ userId: USER, bucketKey: "contract-withdrawal.create" }),
      );
      expect(mocks.db.queries).toEqual([]);
    });

    it("un échec d'envoi de l'accusé ne fait pas échouer le dépôt", async () => {
      mocks.send.mockRejectedValue(new Error("Resend down"));
      const response = await POST(request("POST", { contractId: PURCHASE, ...IDENTITY }));
      expect(response.status).toBe(201);
      expect(withdrawalRows()[0].metadata).toMatchObject({
        withdrawal_declarant: { first_name: "Camille", last_name: "Martin" },
        notifications: { acknowledgement: { status: "pending", attempts: 1 } },
      });
    });

    it("ni le prénom, ni le nom, ni les précisions ne vont dans les journaux", async () => {
      mocks.send.mockRejectedValue(new Error("Resend down"));
      vi.stubEnv("OPERATIONS_ALERT_EMAIL_TO", "proprietaire@immojudis.test");
      vi.stubEnv("ALERT_EMAIL_FROM", "Immojudis <alertes@immojudis.test>");
      await POST(
        request("POST", {
          contractId: PURCHASE,
          firstName: "Prenomsecret",
          lastName: "Nomsecret",
          message: "Precisionsecrete",
        }),
      );
      // Second envoi (doublon) et envoi refusé : leurs journaux non plus.
      await POST(
        request("POST", { contractId: PURCHASE, firstName: "Prenomsecret", lastName: "Nomsecret" }),
      );
      await POST(
        request("POST", { contractId: OLD, firstName: "Prenomsecret", lastName: "Nomsecret" }),
      );
      const logged = JSON.stringify(
        ["info", "warn", "error", "log"].flatMap((level) =>
          vi.isMockFunction(console[level as "info"])
            ? vi.mocked(console[level as "info"]).mock.calls
            : [],
        ),
      );
      expect(logged).not.toMatch(/Prenomsecret|Nomsecret|Precisionsecrete/);
      // L'email à l'exploitation ne les reprend pas non plus.
      const operator = mocks.send.mock.calls.find(
        ([input]) => input.templateKey === "privacy_request_operator",
      )?.[0];
      expect(operator).toBeTruthy();
      expect(JSON.stringify(operator.message)).not.toMatch(
        /Prenomsecret|Nomsecret|Precisionsecrete/,
      );
    });
  });
});

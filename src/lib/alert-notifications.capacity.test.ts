import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeResend } from "@/test/fake-resend";
import { createFakeSupabase, type FakeRow, type FakeSupabase } from "@/test/fake-supabase";

// Un passage d'alertes face à beaucoup de comptes, à la limite du prestataire et au temps imparti : aucune alerte
// ne doit se perdre. Base en mémoire, faux prestataire.

const holder = vi.hoisted(() => ({ client: null as unknown }));

vi.mock("server-only", () => ({}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: new Proxy(
    {},
    { get: (_target, key) => (holder.client as Record<PropertyKey, unknown>)[key] },
  ),
}));
vi.mock("@/lib/entitlements.server", () => ({
  assertFeatureEntitlement: vi.fn(),
  resolvePlanEntitlements: async () => ({ hasAnalysisAccess: true }),
}));
vi.mock("@/lib/system-auth", () => ({
  systemAuthForUser: async (userId: string) => ({ userId, supabase: {}, claims: {} }),
}));

import {
  assertAlertNotificationDispatchComplete,
  dispatchDueAlertNotifications,
} from "@/lib/alert-notifications";

const DAY_MS = 24 * 60 * 60 * 1000;
/** Un lundi, 07:30 UTC. */
const MONDAY = Date.parse("2027-01-11T07:30:00.000Z");
const env = {
  RESEND_API_KEY: "re_test",
  ALERT_EMAIL_FROM: "Immojudis <alertes@immojudis.test>",
  NEXT_PUBLIC_APP_URL: "https://immojudis.example",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-test-key",
};
const uuid = (kind: number, index: number) =>
  `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(index).padStart(12, "0")}`;
const userId = (index: number) => uuid(1, index);
const addressOf = (index: number) => `client${index}@example.test`;

function sale(id: string, extra: FakeRow = {}): FakeRow {
  return {
    id,
    status: "upcoming",
    sale_date: "2027-06-10T13:00:00+00:00",
    starting_price_eur: 95_000,
    adjudication_price_eur: null,
    sale_venue_type: "tribunal",
    ...extra,
  };
}

let nextNotification = 0;
function queued(
  user: number,
  {
    saleId = "vente",
    at = MONDAY - 1_800_000,
    audience = "analyse",
  }: { saleId?: string; at?: number; audience?: "analyse" | "discovery" } = {},
): FakeRow {
  nextNotification += 1;
  const scheduled = new Date(at).toISOString();
  return {
    id: uuid(3, nextNotification),
    user_id: userId(user),
    alert_id: uuid(2, user),
    sale_id: saleId,
    match_id: `match-${user}-${saleId}`,
    notification_kind: "weekly_digest",
    delivery_channel: "email",
    delivery_status: "queued",
    scheduled_for: scheduled,
    created_at: scheduled,
    // La base en mémoire rend la ligne entière à une lecture avec alias : la colonne lue est posée ici.
    audience,
    notification_snapshot: {
      audience,
      alert: { id: uuid(2, user), name: "Gironde" },
      sale: { id: saleId, title: "Appartement", city: "Bordeaux" },
      match: { reasons: ["département"] },
    },
  };
}

function install(
  userCount: number,
  notifications: FakeRow[],
  { sales = [sale("vente")], alert = {} }: { sales?: FakeRow[]; alert?: FakeRow } = {},
): FakeSupabase {
  const users = Array.from({ length: userCount }, (_, index) => index);
  const fake = createFakeSupabase(
    {
      user_alerts: users.map((index) => ({
        id: uuid(2, index),
        user_id: userId(index),
        is_active: true,
        max_price_eur: null,
        advanced_criteria: {},
        created_at: "2026-11-01T00:00:00.000Z",
        ...alert,
      })),
      user_notification_preferences: users.map((index) => ({
        user_id: userId(index),
        alert_email_enabled: true,
        alert_email_consented_at: "2026-11-01T00:00:00.000Z",
      })),
      auction_sales: sales,
      user_alert_notifications: notifications,
    },
    {
      rpc: () => ({ data: [], error: null, count: null }),
      users: Object.fromEntries(
        users.map((index) => [
          userId(index),
          { email: addressOf(index), email_confirmed_at: "2026-11-01T00:00:00Z" },
        ]),
      ),
    },
  );
  holder.client = fake.client;
  return fake;
}

function provider(options?: Parameters<typeof createFakeResend>[0]) {
  const resend = createFakeResend(options);
  vi.stubGlobal("fetch", resend.fetchImpl);
  return resend;
}

const dispatch = (day = 0, options: { deadline?: number } = {}) =>
  dispatchDueAlertNotifications({
    now: new Date(MONDAY + day * DAY_MS),
    emailMode: "on",
    ...options,
  });
const range = (count: number) => Array.from({ length: count }, (_, index) => index);
const inStatus = (fake: FakeSupabase, status: string) =>
  fake.rows("user_alert_notifications", { delivery_status: status }).length;

beforeEach(() => {
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("capacité d'un passage", () => {
  it("sert 250 comptes hebdomadaires le lundi, sans en annuler aucun ensuite", async () => {
    const fake = install(
      250,
      range(250).map((user) => queued(user)),
    );
    const { accepted } = provider();
    const monday = await dispatch(0);
    expect(accepted).toHaveLength(250);
    expect(monday).toMatchObject({ emailDispatchedCount: 250, emailDeferredAccountCount: 0 });
    for (const day of [1, 2, 3]) await dispatch(day);
    expect(accepted).toHaveLength(250);
    expect(inStatus(fake, "sent")).toBe(250);
    expect(inStatus(fake, "cancelled")).toBe(0);
  });

  it("s'arrête au temps imparti et demande le rattrapage du jour, qui sert la suite", async () => {
    const fake = install(
      60,
      range(60).map((user) => queued(user)),
    );
    const { accepted, fetchImpl } = provider();
    let clock = 1_000;
    vi.spyOn(Date, "now").mockImplementation(() => clock);
    const answer = fetchImpl.getMockImplementation()!;
    fetchImpl.mockImplementation((...args) => {
      clock += 1_000;
      return answer(...args);
    });
    const first = await dispatch(0, { deadline: 26_500 });
    expect(accepted).toHaveLength(26);
    expect(first).toMatchObject({ emailDeferredAccountCount: 34, catchUpNeeded: true });
    expect(() => assertAlertNotificationDispatchComplete(first)).not.toThrow();

    const second = await dispatch(0, { deadline: clock + 60_000 });
    expect(second).toMatchObject({ emailDeferredAccountCount: 0, catchUpNeeded: false });
    expect(new Set(accepted).size).toBe(60);
    expect(inStatus(fake, "queued")).toBe(0);
  });
});

describe("limite du prestataire", () => {
  it("90 comptes, 80 emails par jour : aucun échec, les 10 derniers partent le lendemain", async () => {
    const fake = install(
      90,
      range(90).map((user) => queued(user)),
    );
    const resend = provider({ dailyLimit: 80 });
    const first = await dispatch(0);
    expect(inStatus(fake, "failed")).toBe(0);
    expect(inStatus(fake, "queued")).toBe(10);
    expect(first).toMatchObject({
      emailDispatchedCount: 80,
      emailFailedCount: 0,
      emailLeftInQueueCount: 0,
      emailDeferredAccountCount: 10,
      catchUpNeeded: false,
    });
    // Le premier refus arrête l'envoi, et le passage est réussi.
    expect(resend.fetchImpl).toHaveBeenCalledTimes(81);
    expect(() => assertAlertNotificationDispatchComplete(first)).not.toThrow();

    // Le lendemain, les comptes reportés ont aussi une vente nouvelle : un seul email chacun.
    fake.tables.auction_sales.push(sale("nouvelle"));
    fake.tables.user_alert_notifications.push(
      ...range(90).map((user) =>
        queued(user, { saleId: "nouvelle", at: MONDAY + DAY_MS - 60_000 }),
      ),
    );
    resend.nextDay();
    resend.accepted.length = 0;
    await dispatch(1);
    expect(new Set(resend.accepted).size).toBe(resend.accepted.length);
    // Les plus anciennes d'abord : les dix comptes reportés la veille passent devant les autres.
    expect(new Set(resend.accepted.slice(0, 10))).toEqual(
      new Set(range(90).slice(80).map(addressOf)),
    );
    expect(
      fake.rows("user_alert_notifications", { sale_id: "vente", delivery_status: "sent" }),
    ).toHaveLength(90);
  });

  it("garde quinze envois du jour pour les emails indispensables quand le compte du jour est connu", async () => {
    const fake = install(
      30,
      range(30).map((user) => queued(user)),
    );
    const { accepted } = provider({ header: true, alreadySent: 65 });
    const summary = await dispatch(0);
    expect(accepted).toHaveLength(20);
    expect(inStatus(fake, "queued")).toBe(10);
    expect(summary).toMatchObject({ emailDeferredAccountCount: 10, catchUpNeeded: false });
  });

  it("un envoi trop rapide après deux reprises reste en file, et le passage échoue sans relance entière", async () => {
    const fake = install(2, [queued(0), queued(1)]);
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) =>
      String(init?.body).includes(addressOf(0))
        ? Response.json({ name: "rate_limit_exceeded", message: "trop vite" }, { status: 429 })
        : Response.json({ id: "email_1" }),
    );
    vi.stubGlobal("fetch", fetchImpl);
    const summary = await dispatch(0);
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(inStatus(fake, "failed")).toBe(0);
    expect(inStatus(fake, "queued")).toBe(1);
    expect(summary).toMatchObject({ emailDispatchedCount: 1, emailLeftInQueueCount: 1 });
    const failure = (() => {
      try {
        assertAlertNotificationDispatchComplete(summary);
      } catch (error) {
        return String(error);
      }
    })();
    expect(failure).toContain("laissé(s) en file");
    expect(failure).not.toContain("429");
  });

  it("une adresse refusée ne met en échec que son premier passage, pas les jours suivants", async () => {
    const fake = install(
      3,
      range(3).map((user) => queued(user)),
    );
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) =>
      String(init?.body).includes(addressOf(0))
        ? Response.json({ name: "validation_error" }, { status: 422 })
        : Response.json({ id: "email_1" }),
    );
    vi.stubGlobal("fetch", fetchImpl);
    const failedPasses: string[] = [];
    for (const day of range(4)) {
      for (const pass of ["07:30", "09:30"]) {
        try {
          assertAlertNotificationDispatchComplete(await dispatch(day));
        } catch {
          failedPasses.push(`${day} ${pass}`);
        }
      }
    }
    expect(failedPasses).toEqual(["0 07:30"]);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(inStatus(fake, "failed")).toBe(1);
    expect(inStatus(fake, "sent")).toBe(2);
  });

  it.each([401, 403])(
    "un refus dû à notre configuration (%i) fait échouer le passage, sans perdre l'alerte",
    async (status) => {
      const fake = install(1, [queued(0)]);
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ name: "invalid_api_key" }, { status })),
      );
      const summary = await dispatch(0);
      expect(inStatus(fake, "failed")).toBe(0);
      expect(inStatus(fake, "queued")).toBe(1);
      expect(() => assertAlertNotificationDispatchComplete(summary)).toThrow("1 envoi(s) en échec");
    },
  );

  it("n'écrit ni compte ni adresse dans le journal", async () => {
    install(2, [queued(0), queued(1)]);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ message: `Refus pour ${addressOf(0)}` }, { status: 403 })),
    );
    await dispatch(0);
    const logged = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(logged).toContain("alert-notifications");
    expect(logged).not.toContain(addressOf(0));
    expect(logged).not.toContain(userId(0));
  });
});

describe("ordre des comptes", () => {
  it("les comptes Analyse d'abord, puis les alertes les plus anciennes, quel que soit l'identifiant", async () => {
    install(4, [
      queued(0, { audience: "discovery", at: MONDAY - 3 * DAY_MS }),
      queued(1, { at: MONDAY - 3_600_000 }),
      queued(2, { audience: "discovery", at: MONDAY - 2 * DAY_MS }),
      queued(3, { at: MONDAY - DAY_MS }),
    ]);
    const { accepted } = provider();
    await dispatch(0);
    expect(accepted).toEqual([3, 1, 0, 2].map(addressOf));
  });

  it("une très longue file ne fait pas passer un compte devant les autres", async () => {
    install(2, [
      ...range(5_200).map(() => queued(0, { at: MONDAY - 3_600_000 })),
      queued(1, { at: MONDAY - DAY_MS }),
    ]);
    const { accepted } = provider({ dailyLimit: 1 });
    await dispatch(0);
    expect(accepted).toEqual([addressOf(1)]);
  });
});

describe("alertes reportées", () => {
  it("partent encore cinq jours après, plus au-delà de six", async () => {
    const fake = install(2, [
      queued(0, { at: MONDAY - 5 * DAY_MS }),
      queued(1, { at: MONDAY - 6 * DAY_MS - 3_600_000 }),
    ]);
    const { accepted } = provider();
    await dispatch(0);
    expect(accepted).toEqual([addressOf(0)]);
    expect(inStatus(fake, "cancelled")).toBe(1);
  });

  it.each([
    ["close", { status: "adjudicated", adjudication_price_eur: 120_000 }],
    ["passée", { sale_date: "2027-01-10T13:00:00+00:00" }],
    ["retirée", { status: "withdrawn" }],
    ["reportée", { status: "postponed" }],
    ["dont le prix dépasse désormais l'alerte", { starting_price_eur: 210_000 }],
  ])("n'annoncent pas une vente %s entre-temps", async (_label, change) => {
    const fake = install(1, [queued(0)], { alert: { max_price_eur: 100_000 } });
    const resend = provider({ dailyLimit: 0 });
    await dispatch(0);
    expect(inStatus(fake, "queued")).toBe(1);
    Object.assign(fake.tables.auction_sales[0], change);
    vi.stubGlobal("fetch", resend.fetchImpl.mockClear());
    await dispatch(3);
    expect(resend.fetchImpl).not.toHaveBeenCalled();
    expect(fake.tables.user_alert_notifications).toEqual([]);
  });
});

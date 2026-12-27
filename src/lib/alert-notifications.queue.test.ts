import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeRow, type FakeSupabase } from "@/test/fake-supabase";

// Passages successifs de l'envoi sur une base en mémoire : un passage sert un nombre limité de comptes, les plus
// anciens d'abord. Une vente qui n'est pas annonçable ne doit pas y reprendre une place chaque jour.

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

import { dispatchDueAlertNotifications } from "@/lib/alert-notifications";

const DAY_MS = 24 * 60 * 60 * 1000;
const START = Date.parse("2026-12-20T07:30:00.000Z");
const env = {
  RESEND_API_KEY: "re_test",
  ALERT_EMAIL_FROM: "Immojudis <alertes@immojudis.fr>",
  NEXT_PUBLIC_APP_URL: "https://immojudis.example",
  SUPABASE_SERVICE_ROLE_KEY: "service-role-test-key",
};
const uuid = (kind: number, index: number) =>
  `${String(kind).padStart(8, "0")}-0000-4000-8000-${String(index).padStart(12, "0")}`;
const userId = (index: number) => uuid(1, index);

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
function queued(user: number, saleId: string, channel: "email" | "in_app", at = START): FakeRow {
  nextNotification += 1;
  const scheduled = new Date(at - 60_000).toISOString();
  return {
    id: uuid(3, nextNotification),
    user_id: userId(user),
    alert_id: uuid(2, user),
    sale_id: saleId,
    match_id: `match-${user}-${saleId}`,
    notification_kind: "daily_digest",
    delivery_channel: channel,
    delivery_status: "queued",
    scheduled_for: scheduled,
    created_at: scheduled,
    notification_snapshot: {
      alert: { id: uuid(2, user), name: "Gironde" },
      sale: { id: saleId, title: "Appartement", city: "Bordeaux" },
      match: { reasons: ["département"] },
    },
  };
}

function install(userCount: number, sales: FakeRow[], notifications: FakeRow[]): FakeSupabase {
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
          { email: `client${index}@example.test`, email_confirmed_at: "2026-11-01T00:00:00Z" },
        ]),
      ),
    },
  );
  holder.client = fake.client;
  return fake;
}

const fetchMock = vi.fn(async () => Response.json({ id: "email_1" }));
const dispatch = (day: number) =>
  dispatchDueAlertNotifications({ now: new Date(START + day * DAY_MS), emailMode: "on" });

beforeEach(() => {
  fetchMock.mockClear();
  vi.stubGlobal("fetch", fetchMock);
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("ventes non annonçables dans la file des emails", () => {
  it("n'empêchent pas une vente nouvelle de partir, même en nombre", async () => {
    const users = Array.from({ length: 150 }, (_, index) => index);
    const fake = install(
      users.length,
      [sale("reportee", { status: "postponed" }), sale("nouvelle")],
      users.flatMap((user) => [
        queued(user, "reportee", "email"),
        queued(user, "reportee", "in_app"),
      ]),
    );
    await dispatch(0);
    // Le lendemain, chaque compte a une vente nouvelle.
    fake.tables.user_alert_notifications.push(
      ...users.map((user) => queued(user, "nouvelle", "email", START + DAY_MS)),
    );
    await dispatch(1);
    await dispatch(2);

    expect(
      fake.rows("user_alert_notifications", { sale_id: "nouvelle", delivery_status: "sent" }),
    ).toHaveLength(150);
    expect(
      fake.rows("user_alert_notifications", { sale_id: "reportee", delivery_channel: "email" }),
    ).toEqual([]);
    expect(
      fake.rows("user_alert_notifications", { sale_id: "reportee", delivery_channel: "in_app" }),
    ).toHaveLength(150);
  });

  it.each([
    [
      "reportée puis fixée à une nouvelle date, au statut inchangé",
      { status: "postponed" },
      { sale_date_role: "new_hearing" },
    ],
    [
      "dont la date est passée avant l'envoi, puis redatée",
      { sale_date: "2026-12-18T13:00:00+00:00" },
      { sale_date: "2027-06-10T13:00:00+00:00" },
    ],
  ])("envoie un seul email pour une vente %s", async (_name, before, after) => {
    const fake = install(
      1,
      [sale("vente", before)],
      [queued(0, "vente", "email"), queued(0, "vente", "in_app")],
    );
    await dispatch(0);
    expect(fetchMock).not.toHaveBeenCalled();

    // La ligne a disparu : l'évaluation des alertes en recrée une quand la vente est réécrite.
    expect(fake.rows("user_alert_notifications", { delivery_channel: "email" })).toEqual([]);
    Object.assign(fake.tables.auction_sales[0], after);
    fake.tables.user_alert_notifications.push(queued(0, "vente", "email", START + DAY_MS));
    await dispatch(1);
    await dispatch(2);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("n'envoie rien pour une vente reportée puis annulée", async () => {
    const fake = install(
      1,
      [sale("vente", { status: "postponed" })],
      [queued(0, "vente", "email")],
    );
    await dispatch(0);
    Object.assign(fake.tables.auction_sales[0], { status: "cancelled" });
    await dispatch(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(fake.tables.user_alert_notifications).toEqual([]);
  });
});

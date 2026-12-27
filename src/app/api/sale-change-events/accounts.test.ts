import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeRow, type FakeSupabase } from "@/test/fake-supabase";

const mocks = vi.hoisted(() => ({ requireAuth: vi.fn(), db: null as unknown as FakeSupabase }));

vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: () => "token",
  requireSupabaseAuthContext: mocks.requireAuth,
}));
// Le rôle de service n'applique aucune RLS : seul le filtre `user_id` du code sépare les comptes.
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: new Proxy({}, { get: (_, key) => Reflect.get(mocks.db.client, key) }),
}));
vi.mock("@/lib/rate-limit", () => ({ enforceUserRateLimit: vi.fn() }));

import { GET, PATCH, POST } from "./route";

const OWN = "user-1";
const OTHER = "user-2";
const SALE = "0b6f2d5e-1c3a-4e8b-9f7d-2a4c6e8b0d11";
const OWN_EVENT = "9a1b3c5d-7e9f-4a2b-8c4d-6e8f0a2b4c33";
const OTHER_EVENT = "5c9e1a3b-7d2f-4b6a-8e0c-3f5a7b9d1e22";
const ACCOUNT_TABLES = ["user_sale_change_events", "user_sale_watch_snapshots"];

function changeEvent(userId: string, id: string): FakeRow {
  return {
    id,
    user_id: userId,
    sale_id: SALE,
    watch_kind: "favorite",
    watch_id: `favorite-${userId}`,
    event_kind: "documents_changed",
    severity: "info",
    fingerprint: `documents-${userId}`,
    summary_label: "Documents modifiés",
    change_summary: {},
    detected_at: "2026-11-01T06:45:00.000Z",
    read_at: null,
    dismissed_at: null,
  };
}

function snapshot(userId: string, startingPriceEur: number): FakeRow {
  return {
    user_id: userId,
    sale_id: SALE,
    watch_kind: "favorite",
    watch_id: `favorite-${userId}`,
    snapshot: { startingPriceEur, status: "upcoming" },
  };
}

const request = (method: string, body?: unknown, query = "") =>
  new Request(`https://immojudis.test/api/sale-change-events${query}`, {
    method,
    body: body ? JSON.stringify(body) : undefined,
  });

/** Lectures et modifications des deux tables, avec le compte que chacune filtre. */
function filteredAccounts() {
  return mocks.db.queries
    .filter(({ table, action }) => ACCOUNT_TABLES.includes(table) && action !== "upsert")
    .map(({ table, action, filters }) => [
      table,
      action,
      filters.find(({ op, column }) => op === "eq" && column === "user_id")?.value,
    ]);
}

beforeEach(() => {
  vi.resetAllMocks();
  for (const method of ["info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
  const sale = { id: SALE, status: "upcoming", starting_price_eur: 80_000, raw_payload: {} };
  mocks.db = createFakeSupabase({
    user_favorites: [OWN, OTHER].map((userId) => ({
      id: `favorite-${userId}`,
      user_id: userId,
      sale_id: SALE,
    })),
    auction_sales: [sale],
    v_auction_sales_app: [sale],
    user_sale_change_events: [changeEvent(OWN, OWN_EVENT), changeEvent(OTHER, OTHER_EVENT)],
    user_sale_watch_snapshots: [snapshot(OWN, 100_000), snapshot(OTHER, 120_000)],
  });
  mocks.requireAuth.mockResolvedValue({
    userId: OWN,
    supabase: mocks.db.client,
    claims: { sub: OWN },
    accountTier: "premium",
    userRole: "user",
    isAdmin: false,
  });
});

describe("/api/sale-change-events : chaque compte n'atteint que ses lignes", () => {
  it("GET ne rend que les changements du compte, y compris pour une vente suivie par un autre", async () => {
    for (const query of ["", `?saleId=${SALE}&includeDismissed=true`]) {
      const { events } = await (await GET(request("GET", undefined, query))).json();
      expect(events.map(({ id }: { id: string }) => id)).toEqual([OWN_EVENT]);
    }
  });

  it("PATCH modifie le changement du compte, en filtrant la lecture et l'écriture", async () => {
    const response = await PATCH(request("PATCH", { eventId: OWN_EVENT, action: "read" }));

    expect(response.status).toBe(200);
    expect((await response.json()).event.id).toBe(OWN_EVENT);
    expect(filteredAccounts()).toEqual([
      ["user_sale_change_events", "select", OWN],
      ["user_sale_change_events", "update", OWN],
    ]);
  });

  it("PATCH refuse le changement d'un autre compte et le laisse intact", async () => {
    for (const action of ["read", "dismiss"]) {
      const response = await PATCH(request("PATCH", { eventId: OTHER_EVENT, action }));
      expect(response.ok).toBe(false);
      expect(JSON.stringify(await response.json())).not.toContain("Documents");
    }
    expect(mocks.db.rows("user_sale_change_events", { id: OTHER_EVENT })).toEqual([
      changeEvent(OTHER, OTHER_EVENT),
    ]);
  });

  it("POST compare et écrit les seules lignes du compte", async () => {
    const response = await POST(request("POST"));

    expect(response.status).toBe(200);
    expect((await response.json()).events).toMatchObject([
      {
        eventKind: "price_changed",
        watchId: `favorite-${OWN}`,
        changeSummary: { previousValue: 100_000, currentValue: 80_000 },
      },
    ]);
    expect(filteredAccounts()).toEqual([["user_sale_watch_snapshots", "select", OWN]]);
    expect(mocks.db.rows("user_sale_watch_snapshots", { user_id: OTHER })).toEqual([
      snapshot(OTHER, 120_000),
    ]);
    expect(mocks.db.rows("user_sale_change_events", { user_id: OTHER })).toEqual([
      changeEvent(OTHER, OTHER_EVENT),
    ]);
  });
});

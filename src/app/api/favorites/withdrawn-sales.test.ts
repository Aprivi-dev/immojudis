import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeRow, type FakeSupabase } from "@/test/fake-supabase";

const mocks = vi.hoisted(() => ({ requireAuth: vi.fn(), db: null as unknown as FakeSupabase }));

vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: () => "token",
  requireSupabaseAuthContext: mocks.requireAuth,
}));
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: new Proxy({}, { get: (_, key) => Reflect.get(mocks.db.client, key) }),
}));
vi.mock("@/lib/rate-limit", () => ({ enforceUserRateLimit: vi.fn() }));

import * as changes from "@/app/api/sale-change-events/route";
import { createSupabaseSaleReminderStore } from "@/lib/sale-reminders-store";
import { createSupabaseWeeklyDigestStore } from "@/lib/weekly-digest-store";
import * as favorites from "./route";

const USER = "user-1";
const SALE = "0b6f2d5e-1c3a-4e8b-9f7d-2a4c6e8b0d11";
const EVENT = "9a1b3c5d-7e9f-4a2b-8c4d-6e8f0a2b4c33";
const URL_OF_SALE = "https://annonces.example/vente-1";
const NOW = "2026-11-03T06:45:00.000Z";
const absence = { status: "withdrawn", source_absence: { source: "licitor" } };

function seed(sale: FakeRow, exclusions: FakeRow[] = [], exclusionsRead?: "unreadable") {
  const reason = sale.source_absence ? { reason: "source_absence" } : {};
  const summary = { field: "status", previousValue: "upcoming", currentValue: sale.status };
  const row = {
    user_id: USER,
    sale_id: SALE,
    watch_kind: "favorite",
    watch_id: "fav-1",
    detected_at: NOW,
    read_at: null,
    dismissed_at: null,
  };
  mocks.db = createFakeSupabase(
    {
      user_favorites: [{ id: "fav-1", user_id: USER, sale_id: SALE, created_at: "2026-10-01" }],
      auction_sales: [
        { id: SALE, source_url: URL_OF_SALE, property_type: "house", city: "Bordeaux", ...sale },
      ],
      document_reading_exclusions: exclusions,
      user_sale_change_events: [
        {
          ...row,
          id: EVENT,
          event_kind: "status_changed",
          severity: sale.source_absence ? "important" : "urgent",
          fingerprint: "status_changed:status:upcoming:withdrawn",
          summary_label: "Statut",
          change_summary: { ...summary, ...reason },
        },
        {
          ...row,
          id: "price",
          event_kind: "price_changed",
          severity: "info",
          fingerprint: "price",
          summary_label: "Mise à prix modifiée",
          change_summary: { previousValue: 90_000, currentValue: 80_000 },
        },
      ],
      user_sale_watch_snapshots: [
        { ...row, snapshot: { status: "upcoming", saleDate: null, startingPriceEur: 80_000 } },
      ],
    },
    exclusionsRead === "unreadable"
      ? {
          results: {
            document_reading_exclusions: {
              data: null,
              error: { code: "57014", message: "timeout" },
              count: null,
            },
          },
        }
      : {},
  );
  mocks.requireAuth.mockResolvedValue({
    userId: USER,
    supabase: mocks.db.client,
    claims: { sub: USER },
    accountTier: "premium",
    userRole: "user",
    isAdmin: false,
  });
}

/** Tout ce que le compte reçoit de sa vente suivie : favoris, changements lus, relevés et modifiés. */
async function everythingServed(...args: Parameters<typeof seed>) {
  const request = (method: string, body?: unknown) =>
    new Request("https://immojudis.test/api", {
      method,
      body: body ? JSON.stringify(body) : undefined,
    });
  const read = async (response: Response) => {
    // Seul le numéro de la requête change d'une réponse à l'autre.
    const { requestId: _requestId, ...body } = await response.json();
    return { status: response.status, body };
  };
  seed(...args);
  const listed = await read(await favorites.GET(request("GET")));
  const events = await read(await changes.GET(request("GET")));
  const patched = await read(
    await changes.PATCH(request("PATCH", { eventId: EVENT, action: "read" })),
  );
  seed(...args);
  mocks.db.tables.user_sale_change_events = [];
  const monitored = await read(await changes.POST(request("POST")));
  return { listed, events, patched, monitored };
}

const kinds = (served: { body: { events: Array<{ eventKind: string }> } }) =>
  served.body.events.map(({ eventKind }) => eventKind);

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers({ toFake: ["Date"], now: new Date(NOW) });
  for (const method of ["info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
});

describe("vente suivie retirée : les favoris et les changements lus ensemble", () => {
  const exclusion = [{ source_url: URL_OF_SALE, reason: "opposition" }];

  it("rend la même chose d'une vente exclue de la lecture et d'une vente sans trace", async () => {
    const untraced = await everythingServed({ status: "withdrawn" });
    const excluded = await everythingServed(absence, exclusion);

    expect(excluded).toEqual(untraced);
    expect(excluded.listed.body).toMatchObject({ unavailableSaleIds: [SALE], withdrawnSales: [] });
    expect(kinds(excluded.events)).toEqual(["price_changed"]);
    expect(excluded.patched.status).toBe(404);
    expect(kinds(excluded.monitored)).toEqual([]);
  });

  it("garde le changement d'une vente qu'on peut nommer, ou revenue à la vente", async () => {
    const named = await everythingServed(absence);
    expect(named.listed.body.withdrawnSales).toHaveLength(1);
    expect(kinds(named.events)).toEqual(["status_changed", "price_changed"]);
    expect(named.patched.status).toBe(200);
    expect(kinds(named.monitored)).toEqual(["status_changed"]);

    seed(absence, exclusion);
    mocks.db.tables.auction_sales[0].status = "upcoming";
    const back = await changes.GET(new Request("https://immojudis.test/api"));
    expect((await back.json()).events).toHaveLength(2);
  });

  it("retire aussi le changement quand les exclusions sont illisibles", async () => {
    const served = await everythingServed(absence, [], "unreadable");
    expect(served.listed.body.withdrawnSales).toEqual([]);
    expect(kinds(served.events)).toEqual(["price_changed"]);
  });

  it("donne aux emails le même changement neutre dans les deux cas", async () => {
    const since = new Date("2026-11-01T00:00:00Z");
    const emailed = async (...args: Parameters<typeof seed>) => {
      seed(...args);
      const stores = [createSupabaseSaleReminderStore(), createSupabaseWeeklyDigestStore()];
      const events = await Promise.all(
        stores.map((store) => store.recentChangeEvents(USER, [SALE], since)),
      );
      return events.map((list) => list.find(({ id }) => id === EVENT)?.changeSummary);
    };
    const neutral = { field: "status", previousValue: "upcoming", currentValue: "withdrawn" };
    const expected = { ...neutral, reason: "unexplained" };
    expect(await emailed({ status: "withdrawn" })).toEqual([expected, expected]);
    expect(await emailed(absence, exclusion)).toEqual([expected, expected]);
    expect((await emailed(absence))[0]).toMatchObject({ reason: "source_absence" });
  });
});

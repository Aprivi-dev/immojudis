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
import { collectAccountData } from "@/lib/privacy-account-export";
import { createSupabaseSaleReminderStore } from "@/lib/sale-reminders-store";
import { createSupabaseWeeklyDigestStore } from "@/lib/weekly-digest-store";
import * as favorites from "./route";

const USER = "user-1";
const SALE = "0b6f2d5e-1c3a-4e8b-9f7d-2a4c6e8b0d11";
const EVENT = "9a1b3c5d-7e9f-4a2b-8c4d-6e8f0a2b4c33";
const URL_OF_SALE = "https://annonces.example/vente-1";
const NOW = "2026-11-03T06:45:00.000Z";
/** Tables que le compte ne lit pas lui-même : le site les lit avec le rôle de service. */
const SERVED_BY_THE_SITE = ["user_sale_change_events", "user_sale_watch_snapshots"];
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
  const dispatch = { user_id: USER, sale_id: SALE, mode: "on", status: "sent", sent_at: NOW };
  const headline = sale.source_absence ? "Annonce disparue de la source" : "Vente retirée";
  mocks.db = createFakeSupabase(
    {
      sale_reminder_dispatches: [
        {
          ...dispatch,
          id: "reminder",
          reminder_kind: "status_changed",
          payload: { headline, ...summary, currentValue: "withdrawn", detectedAt: NOW },
        },
        {
          ...dispatch,
          id: "audience",
          reminder_kind: "audience_j7",
          payload: { headline: "Audience dans 7 jours", detail: "10 h" },
        },
      ],
      sale_result_dispatches: [
        {
          ...dispatch,
          id: "result",
          result_kind: "withdrawn",
          payload: { origin: "status_event", status: "withdrawn", ...reason },
        },
      ],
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
          users: { [USER]: { id: USER } },
          results: {
            document_reading_exclusions: {
              data: null,
              error: { code: "57014", message: "timeout" },
              count: null,
            },
          },
        }
      : { users: { [USER]: { id: USER } } },
  );
  mocks.requireAuth.mockResolvedValue({
    userId: USER,
    supabase: {
      ...mocks.db.client,
      from: (table: string) => {
        if (SERVED_BY_THE_SITE.includes(table)) throw new Error(`permission denied: ${table}`);
        return mocks.db.client.from(table);
      },
    },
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

describe("copie des données du compte", () => {
  const exclusion = [{ source_url: URL_OF_SALE, reason: "opposition" }];
  const exported = async (...args: Parameters<typeof seed>) => {
    seed(...args);
    const { tables } = await collectAccountData(USER);
    return tables;
  };
  const withdrawal = (tables: Awaited<ReturnType<typeof exported>>) =>
    tables["user_sale_change_events.user_id"].rows.find(({ id }) => id === EVENT);

  it("est la même pour une vente exclue de la lecture et pour une vente sans trace", async () => {
    const untraced = await exported({ status: "withdrawn" });
    const excluded = await exported(absence, exclusion);

    expect(excluded).toEqual(untraced);
    expect(excluded["user_sale_change_events.user_id"].rows).toHaveLength(2);
    expect(excluded["user_sale_watch_snapshots.user_id"].rows).toHaveLength(1);
    expect(withdrawal(excluded)).toMatchObject({
      summary_label: "Annonce retirée du catalogue",
      detected_at: NOW,
      read_at: null,
      dismissed_at: null,
    });
  });

  it("garde le même contenu neutre pour une vente en quarantaine", async () => {
    const quarantined = { ...absence, status: "quarantined", catalogue_quarantined: true };
    seed(quarantined, exclusion);
    const row = mocks.db.tables.user_sale_change_events[0];
    row.change_summary = { ...(row.change_summary as FakeRow), currentValue: "withdrawn" };
    const { tables } = await collectAccountData(USER);
    expect(withdrawal(tables)).toEqual(withdrawal(await exported({ status: "withdrawn" })));
  });

  const payloads = (tables: Awaited<ReturnType<typeof exported>>) =>
    ["sale_reminder_dispatches.user_id", "sale_result_dispatches.user_id"].flatMap((name) =>
      tables[name].rows.map(({ payload }) => payload),
    );

  it("garde les emails envoyés, sans motif, quelle que soit la raison", async () => {
    const quarantined = { ...absence, status: "quarantined", catalogue_quarantined: true };
    const served = [
      payloads(await exported({ status: "withdrawn" })),
      payloads(await exported(absence, exclusion)),
      payloads(await exported(quarantined)),
    ];
    seed(absence);
    mocks.db.tables.auction_sales = [];
    served.push(payloads((await collectAccountData(USER)).tables));

    for (const answer of served) {
      expect(answer).toEqual([
        {
          headline: "Annonce retirée du catalogue",
          field: "status",
          previousValue: "upcoming",
          currentValue: "withdrawn",
          detectedAt: NOW,
        },
        { headline: "Audience dans 7 jours", detail: "10 h" },
        { origin: "status_event", status: "withdrawn" },
      ]);
    }
    expect(payloads(await exported(absence))).toMatchObject([
      { headline: "Annonce disparue de la source" },
      { headline: "Audience dans 7 jours" },
      { reason: "source_absence" },
    ]);
  });

  it("garde le motif d'une vente que le site nomme", async () => {
    expect(withdrawal(await exported(absence))).toMatchObject({
      change_summary: { reason: "source_absence" },
    });
  });
});

describe("vente suivie retirée : les favoris et les changements lus ensemble", () => {
  const exclusion = [{ source_url: URL_OF_SALE, reason: "opposition" }];

  it("rend la même chose d'une vente exclue de la lecture et d'une vente sans trace", async () => {
    const untraced = await everythingServed({ status: "withdrawn" });
    const excluded = await everythingServed(absence, exclusion);

    expect(excluded).toEqual(untraced);
    expect(excluded.listed.body).toMatchObject({ unavailableSaleIds: [SALE], withdrawnSales: [] });
    expect(kinds(excluded.events)).toEqual([]);
    expect(excluded.patched.status).toBe(404);
    expect(kinds(excluded.monitored)).toEqual([]);
    expect(excluded.monitored.body).toMatchObject({ changeCount: 0, insertedEventCount: 0 });
    // Le journal d'usage est lisible par le compte : les mêmes nombres que la réponse.
    expect(mocks.db.rows("feature_usage_events", { event_key: "sale_changes.monitored" })).toEqual([
      expect.objectContaining({
        metadata: expect.objectContaining({ change_count: 0, inserted_event_count: 0 }),
      }),
    ]);
    // Filtre de lecture : le changement relevé est bien enregistré, et rien n'est supprimé.
    expect(mocks.db.rows("user_sale_change_events", { sale_id: SALE })).toHaveLength(1);
  });

  it("garde en base tout l'historique masqué, et le rend quand la vente revient", async () => {
    seed(absence, exclusion);
    const get = async () =>
      (await (await changes.GET(new Request("https://immojudis.test/api"))).json()).events;
    expect(await get()).toEqual([]);
    expect(mocks.db.rows("user_sale_change_events", { sale_id: SALE })).toHaveLength(2);
    mocks.db.tables.auction_sales[0].status = "upcoming";
    expect(await get()).toHaveLength(2);
  });

  it("garde les changements d'une vente qu'on peut nommer", async () => {
    const named = await everythingServed(absence);
    expect(named.listed.body.withdrawnSales).toHaveLength(1);
    expect(kinds(named.events)).toEqual(["status_changed", "price_changed"]);
    expect(named.patched.status).toBe(200);
    expect(kinds(named.monitored)).toEqual(["status_changed"]);
  });

  it("retire aussi le changement quand les exclusions sont illisibles", async () => {
    const served = await everythingServed(absence, [], "unreadable");
    expect(served.listed.body.withdrawnSales).toEqual([]);
    expect(kinds(served.events)).toEqual([]);
  });

  it("fait échouer la lecture des emails quand les exclusions sont illisibles", async () => {
    for (const store of [createSupabaseSaleReminderStore(), createSupabaseWeeklyDigestStore()]) {
      seed(absence, [], "unreadable");
      const read = store.recentChangeEvents(USER, [SALE], new Date("2026-11-01T00:00:00Z"));
      await expect(read).rejects.toMatchObject({ code: "57014" });
    }
  });

  it("donne aux emails le même changement neutre dans les deux cas", async () => {
    const since = new Date("2026-11-01T00:00:00Z");
    const emailed = async (...args: Parameters<typeof seed>) => {
      seed(...args);
      const stores = [createSupabaseSaleReminderStore(), createSupabaseWeeklyDigestStore()];
      const events = await Promise.all(
        stores.map((store) => store.recentChangeEvents(USER, [SALE], since)),
      );
      // Les autres changements d'une vente dont le site ne dit rien ne partent pas non plus.
      const others = events.flat().filter(({ id }) => id !== EVENT);
      expect(others).toHaveLength(!args[0].source_absence || args[1] ? 0 : 1);
      return events.map((list) => list.find(({ id }) => id === EVENT)?.changeSummary);
    };
    const neutral = { field: "status", previousValue: "upcoming", currentValue: "withdrawn" };
    const expected = { ...neutral, reason: "unexplained" };
    expect(await emailed({ status: "withdrawn" })).toEqual([expected, expected]);
    expect(await emailed(absence, exclusion)).toEqual([expected, expected]);
    expect((await emailed(absence))[0]).toMatchObject({ reason: "source_absence" });
  });
});

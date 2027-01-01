import { beforeEach, describe, expect, it, vi } from "vitest";
import { createFakeSupabase, type FakeRow, type FakeSupabase } from "@/test/fake-supabase";

const mocks = vi.hoisted(() => ({
  db: null as unknown as FakeSupabase,
  selects: [] as Array<{ table: string; columns: string }>,
  failingTable: null as string | null,
}));

// Client de service simulé : aucune politique de lecture, seul le filtre du code écarte les lignes
// d'un autre compte. Chaque `select` est noté pour vérifier les colonnes lues ; la lecture de
// `failingTable` rend une erreur de la base.
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    from: (table: string) => {
      if (table === mocks.failingTable) {
        const failed = {
          select: () => failed,
          in: async () => ({ data: null, error: { code: "57014", message: "statement timeout" } }),
        };
        return failed;
      }
      const query = mocks.db.client.from(table);
      const select = query.select.bind(query);
      query.select = (columns = "*", options = {}) => {
        mocks.selects.push({ table, columns });
        return select(columns, options);
      };
      return query;
    },
  },
}));

import { listPropertyReportShareLinks } from "./property-reports";

const OWNER = "owner-1";
const SALE = "sale-1";
const WITHDRAWN_SALE = "sale-2";
const FUTURE = "2099-01-15T10:00:00.000Z";
const auth = { userId: OWNER } as never;

function report(overrides: FakeRow): FakeRow {
  return {
    user_id: OWNER,
    sale_id: SALE,
    report_snapshot: { marker: "CONTENU-8844" },
    ceiling_snapshot: { marker: "PLAFOND-8845" },
    share_enabled: true,
    share_token_hash: "a".repeat(64),
    shared_at: "2026-12-01T10:00:00.000Z",
    share_expires_at: FUTURE,
    share_view_count: 4,
    ...overrides,
  };
}

beforeEach(() => {
  vi.restoreAllMocks();
  mocks.selects = [];
  mocks.failingTable = null;
  mocks.db = createFakeSupabase({
    saved_property_reports: [
      // Le plus ancien d'abord : la liste rendue doit venir de l'ordre de la requête.
      report({ id: "withdrawn", sale_id: WITHDRAWN_SALE, shared_at: "2026-11-20T10:00:00.000Z" }),
      report({ id: "active" }),
      // Vente absente de la vue (supprimée du catalogue).
      report({ id: "gone", sale_id: "sale-gone", shared_at: "2026-11-10T10:00:00.000Z" }),
      report({ id: "other-account", user_id: "owner-2" }),
      report({ id: "disabled", share_enabled: false, share_token_hash: null }),
      report({ id: "expired", share_expires_at: "2026-01-01T00:00:00.000Z" }),
      report({ id: "no-token", share_token_hash: null }),
    ],
    v_auction_sales_app: [
      {
        id: SALE,
        property_type: "house",
        city: "Bordeaux",
        sale_date: "2027-01-20T09:00:00Z",
        app_surface_m2: null,
        habitable_surface_m2: 85,
      },
      { id: WITHDRAWN_SALE, property_type: "apartment", city: "Lyon", sale_date: null },
    ],
    auction_sales: [
      { id: SALE, status: "upcoming", catalogue_quarantined: false },
      { id: WITHDRAWN_SALE, status: "upcoming", catalogue_quarantined: true },
    ],
  });
});

describe("listPropertyReportShareLinks", () => {
  it.each([
    ["sans nouvelle date connue", null, "Maison de 85\u00a0m² à Bordeaux"],
    ["à une date passée", "2020-03-12T09:00:00Z", "Maison de 85\u00a0m² à Bordeaux"],
    [
      "à une date connue",
      "2099-03-12T09:00:00Z",
      "Maison de 85\u00a0m² à Bordeaux – vente du 12 mars 2099",
    ],
  ])("vente reportée %s : jamais l'ancienne audience", async (_label, newDate, title) => {
    const [sale] = mocks.db.tables.v_auction_sales_app!;
    Object.assign(sale!, {
      status: "postponed",
      postponed_new_date: newDate,
      ...(newDate && { sale_date: newDate }),
    });
    const { links } = await listPropertyReportShareLinks({ auth });
    expect(links[0]).toMatchObject({ id: "active", title });
  });

  it("lists the active links of the account only, newest first, titled by the server", async () => {
    const response = await listPropertyReportShareLinks({ auth });

    expect(response).toEqual({
      links: [
        {
          id: "active",
          sharedAt: "2026-12-01T10:00:00.000Z",
          expiresAt: FUTURE,
          title: "Maison de 85\u00a0m² à Bordeaux – vente du 20 janvier 2027",
        },
        // Vente qui n'est plus publiée : le lien reste à couper, sans ses faits.
        {
          id: "withdrawn",
          sharedAt: "2026-11-20T10:00:00.000Z",
          expiresAt: FUTURE,
          title: "Annonce retirée du catalogue",
        },
        // Vente absente de la vue : même titre.
        {
          id: "gone",
          sharedAt: "2026-11-10T10:00:00.000Z",
          expiresAt: FUTURE,
          title: "Annonce retirée du catalogue",
        },
      ],
    });
  });

  it("still lists the links, under a title that asserts nothing, when the facts of the sales cannot be read", async () => {
    mocks.failingTable = "v_auction_sales_app";
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const response = await listPropertyReportShareLinks({ auth });

    expect(response.links.map(({ id, title }) => ({ id, title }))).toEqual([
      { id: "active", title: "Titre indisponible" },
      { id: "withdrawn", title: "Titre indisponible" },
      { id: "gone", title: "Titre indisponible" },
    ]);
    expect(warn).toHaveBeenCalledOnce();
    const logged = JSON.parse(String(warn.mock.calls[0][0]));
    expect(logged).toEqual({
      scope: "property-reports.share-links",
      event: "sale_facts_failed",
      message: "statement timeout",
    });
    expect(JSON.stringify(logged)).not.toContain(OWNER);
  });

  it("leaves the expired links out before the bound, so that they never take an active link's place", async () => {
    mocks.db.tables.saved_property_reports = [
      ...Array.from({ length: 120 }, (_, index) =>
        report({
          id: `expired-${index}`,
          shared_at: new Date(Date.UTC(2026, 5, 1) + index * 3_600_000).toISOString(),
          share_expires_at: "2026-07-01T00:00:00.000Z",
        }),
      ),
      ...Array.from({ length: 5 }, (_, index) =>
        report({
          id: `active-${index}`,
          shared_at: new Date(Date.UTC(2026, 0, 1) + index * 3_600_000).toISOString(),
          share_expires_at: index === 0 ? null : FUTURE,
        }),
      ),
    ];

    const { links } = await listPropertyReportShareLinks({ auth });

    expect(links.map(({ id }) => id)).toEqual([
      "active-4",
      "active-3",
      "active-2",
      "active-1",
      "active-0",
    ]);
  });

  it("returns at most the 100 newest links and reads the sales by batches of 100 at most", async () => {
    mocks.db.tables.saved_property_reports = Array.from({ length: 150 }, (_, index) =>
      report({
        id: `link-${index}`,
        sale_id: `sale-${index}`,
        shared_at: new Date(Date.UTC(2026, 0, 1) + index * 3_600_000).toISOString(),
      }),
    );
    mocks.db.tables.v_auction_sales_app = Array.from({ length: 150 }, (_, index) => ({
      id: `sale-${index}`,
      property_type: "house",
      city: "Bordeaux",
      sale_date: null,
    }));
    mocks.db.tables.auction_sales = Array.from({ length: 150 }, (_, index) => ({
      id: `sale-${index}`,
      status: "upcoming",
      catalogue_quarantined: false,
    }));

    const { links } = await listPropertyReportShareLinks({ auth });

    expect(links).toHaveLength(100);
    expect(links[0].id).toBe("link-149");
    expect(links[99].id).toBe("link-50");
    expect(links.every(({ title }) => title === "Maison à Bordeaux")).toBe(true);
    const idLists = mocks.db.queries.flatMap(({ filters }) =>
      filters.filter(({ op }) => op === "in").map(({ value }) => value as unknown[]),
    );
    expect(idLists.length).toBeGreaterThan(0);
    expect(Math.max(...idLists.map((ids) => ids.length))).toBeLessThanOrEqual(100);
  });

  it("reads only the columns of the link, never the content of the report", async () => {
    const serialized = JSON.stringify(await listPropertyReportShareLinks({ auth }));

    expect(mocks.selects.find(({ table }) => table === "saved_property_reports")).toEqual({
      table: "saved_property_reports",
      columns: "id,sale_id,shared_at,share_expires_at",
    });
    for (const marker of ["CONTENU", "PLAFOND", "aaaa", SALE]) {
      expect(serialized).not.toContain(marker);
    }
  });

  it("does not depend on the offer: no plan, subscription or profile is read", async () => {
    await listPropertyReportShareLinks({ auth });

    expect([...new Set(mocks.db.queries.map(({ table }) => table))].sort()).toEqual([
      "auction_sales",
      "saved_property_reports",
      "v_auction_sales_app",
    ]);
  });

  it("reads no sale when the account has no active link", async () => {
    mocks.db.tables.saved_property_reports = [report({ id: "other-account", user_id: "owner-2" })];

    await expect(listPropertyReportShareLinks({ auth })).resolves.toEqual({ links: [] });
    expect(mocks.db.queries.map(({ table }) => table)).toEqual(["saved_property_reports"]);
  });
});

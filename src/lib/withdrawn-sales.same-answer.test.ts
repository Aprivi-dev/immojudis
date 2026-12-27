import { globSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { createFakeSupabase, type FakeRow, type FakeSupabase } from "@/test/fake-supabase";

const mocks = vi.hoisted(() => ({ db: null as unknown as FakeSupabase }));

// Le faux client rend la ligne entière à une sélection qui porte un alias. Chaque alias devient ici le nom de sa
// colonne : seules les colonnes demandées sortent, comme en base (la lecture du tribunal refuse une colonne de trop).
vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: {
    rpc: (name: string, args: FakeRow) => mocks.db.client.rpc(name, args),
    from: (table: string) => {
      const query = mocks.db.client.from(table);
      const select = query.select.bind(query);
      query.select = (columns, options) =>
        select(columns?.replace(/(\w+):[\w>-]+/g, "$1"), options);
      return query;
    },
  },
}));

vi.mock("@/integrations/supabase/auth-middleware", () => ({
  bearerTokenFromRequest: () => "token",
  requireSupabaseAuthContext: async () => account("premium"),
}));
vi.mock("@/lib/rate-limit");

import { getAdjudicationPriceStatisticsForSale } from "@/lib/adjudication-price-statistics-repository";
import { getFeaturedReferencedLawyerForSale } from "@/lib/featured-lawyers";
import { lawyerDirectoryQuerySchema, listLawyerDirectory } from "@/lib/lawyer-directory";
import { getOutcomeGraphForecastForSale } from "@/lib/outcome-graph-repository";
import { getReport } from "@/lib/property-report/repository";
import { listPropertyReports, type SupabaseClient } from "@/lib/property-reports";
import { getSharedSaleComparison, listSaleAnalysisSets } from "@/lib/sale-analysis-sets";
import { loadVisibleSaleLocation } from "@/lib/sale-location.server";
import {
  listSaleChangeEvents,
  monitorUserSaleChanges,
  updateSaleChangeEventState,
} from "@/lib/sale-change-monitor";
import { hashShareToken } from "@/lib/share-token";
import { readJudicialSaleCourt } from "@/lib/tribunal-judicial-activity-repository";

const USER = "user-1";
const SALE = "0b6f2d5e-1c3a-4e8b-9f7d-2a4c6e8b0d11";
const ONLINE = "0b6f2d5e-1c3a-4e8b-9f7d-2a4c6e8b0d12";
const TOKEN = "abcDEF123_-abcDEF123_-abcDEF123_";
const URL_OF_SALE = "https://annonces.example/vente-1";
const absence = { status: "withdrawn", source_absence: { source: "licitor" } };
const NOW = new Date("2026-11-03T06:45:00.000Z");
const marker = { publication_identity_conflict: "source" };
const conflict = { ...marker, catalogue_quarantined: true, raw_payload: marker };

function seed(sale: FakeRow | null, exclusions: FakeRow[] = []) {
  const row = {
    property_type: "house",
    city: "Bordeaux",
    sale_venue_type: "tribunal",
    sale_verification_status: "verified",
    tribunal_code: "tj-bordeaux",
    raw_payload: {},
  };
  const set = { id: "set-1", user_id: USER, name: "Ma sélection", analysis_kind: "comparison" };
  mocks.db = createFakeSupabase({
    auction_sales: [
      { ...row, id: ONLINE, source_url: "https://annonces.example/vente-2", status: "upcoming" },
      ...(sale ? [{ ...row, id: SALE, source_url: URL_OF_SALE, ...sale }] : []),
    ],
    document_reading_exclusions: exclusions,
    user_sale_analysis_sets: [
      {
        ...set,
        is_archived: false,
        share_token_hash: hashShareToken(TOKEN),
        shared_at: "2026-10-01T10:00:00.000Z",
        share_expires_at: "2099-01-01T00:00:00.000Z",
        shared_snapshot: { version: 1, items: [{ id: SALE }, { id: ONLINE }] },
      },
    ],
    user_sale_analysis_items: [
      { id: "item-1", user_id: USER, analysis_set_id: "set-1", sale_id: SALE, item_order: 0 },
    ],
    saved_property_reports: [{ id: "report-1", user_id: USER, sale_id: SALE, report_snapshot: {} }],
    user_favorites: [{ id: "favorite-1", user_id: USER, sale_id: SALE }],
    user_sale_change_events: [
      { id: "change-1", user_id: USER, sale_id: SALE, event_kind: "price_changed" },
    ],
    user_sale_watch_snapshots: [
      {
        user_id: USER,
        sale_id: SALE,
        watch_kind: "favorite",
        watch_id: "favorite-1",
        snapshot: { status: "upcoming" },
      },
    ],
  });
}

function account(accountTier: "free" | "premium") {
  return {
    userId: USER,
    supabase: {
      ...mocks.db.client,
      // La politique de lecture de la base ne rend à un compte que les ventes en ligne : aucune des ventes d'ici.
      from: (table: string) =>
        mocks.db.client.from(table === "auction_sales" ? "v_auction_sales_app" : table),
    },
    claims: { sub: USER },
    accountTier,
    userRole: "user",
    isAdmin: false,
  } as unknown as SupabaseAuthContext;
}

async function everyAnswer(...args: Parameters<typeof seed>) {
  seed(...args);
  const supabase = mocks.db.client as unknown as SupabaseClient;
  const reads: Record<string, () => Promise<unknown>> = {
    comparisonFree: () => listSaleAnalysisSets({ auth: account("free") }),
    comparisonAnalyse: () => listSaleAnalysisSets({ auth: account("premium") }),
    sharedComparison: () => getSharedSaleComparison(TOKEN),
    report: () => getReport(supabase, USER, "report-1"),
    reports: () => listPropertyReports({ auth: account("premium") }),
    location: () => loadVisibleSaleLocation(SALE),
    featuredLawyer: () => getFeaturedReferencedLawyerForSale({ saleId: SALE }),
    lawyers: () => listLawyerDirectory(lawyerDirectoryQuerySchema.parse({ saleId: SALE })),
    outcome: () => getOutcomeGraphForecastForSale(SALE),
    statistics: () => getAdjudicationPriceStatisticsForSale(SALE),
    court: () => readJudicialSaleCourt(SALE),
    changes: () => listSaleChangeEvents({ auth: account("premium"), saleId: SALE }),
    changeRead: () =>
      updateSaleChangeEventState({ auth: account("premium"), eventId: "change-1", action: "read" }),
    monitored: () => monitorUserSaleChanges({ auth: account("premium"), now: NOW }),
  };
  const answers: Record<string, unknown> = {};
  for (const [name, read] of Object.entries(reads)) {
    answers[name] = await read().catch(
      (error: Error) => `${(error as { status?: number }).status ?? 500}: ${error.message}`,
    );
  }
  return answers;
}

/** La réponse de chaque route GET du site, hors administration et tâches planifiées, à cette vente dans l'adresse. */
async function everyRoute(...args: Parameters<typeof seed>) {
  seed(...args);
  const answers: Record<string, string> = {};
  for (const file of globSync("src/app/api/**/route.ts", {
    exclude: ["src/app/api/{admin,cron}/**"],
  })) {
    const { GET } = await import(/* @vite-ignore */ resolve(file));
    if (!GET) continue;
    const response: Response = await GET(new Request(`https://immojudis.test/?saleId=${SALE}`), {
      params: Promise.resolve({ id: SALE, token: TOKEN }),
    });
    answers[file] = `${response.status} ${await response.text()}`
      .replace(/"requestId":"[^"]+"/, "")
      .replace(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, "");
  }
  return answers;
}

beforeEach(() => {
  vi.stubGlobal("fetch", () => Promise.reject(new Error("Aucun appel réseau dans ce test.")));
  vi.stubEnv("ADJUDICATION_PRICE_STATISTICS_ENABLED", "true");
  for (const method of ["info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
});

describe("vente dont le site ne dit rien", () => {
  const unanswered: [string, FakeRow | null, FakeRow[]][] = [
    ["exclue de la lecture", absence, [{ source_url: URL_OF_SALE, reason: "opposition" }]],
    ["annulée sans trace", { status: "cancelled" }, []],
    ["retirée sans trace", { status: "withdrawn" }, []],
    ["en quarantaine", { ...absence, status: "quarantined", catalogue_quarantined: true }, []],
    ["en quarantaine pour un conflit d'identité", { status: "upcoming", ...conflict }, []],
  ];

  it.each(unanswered)(
    "%s : mêmes réponses qu'une vente introuvable",
    async (_, sale, exclusions) => {
      const missing = await everyAnswer(null);
      expect(await everyAnswer(sale, exclusions)).toEqual(missing);
      expect(missing).toMatchObject({
        comparisonFree: { sets: [{ items: [{ sale: null }] }] },
        sharedComparison: { items: [{ id: ONLINE }], withdrawnCount: 1 },
        report: expect.stringContaining("introuvable"),
        reports: { reports: [] },
        location: null,
        featuredLawyer: expect.stringContaining("introuvable"),
        lawyers: expect.stringContaining("introuvable"),
        outcome: expect.stringContaining("introuvable"),
        statistics: expect.stringContaining("introuvable"),
        court: expect.stringContaining("404: Vente introuvable"),
        changes: { events: [] },
        changeRead: expect.stringContaining("404: Vente introuvable"),
        monitored: { changeCount: 0, insertedEventCount: 0, events: [] },
      });
    },
  );

  // Une route ajoutée est appelée d'office. Ce contrôle ne dit rien de celle qui exige un autre paramètre que la vente,
  // ou qui lit une donnée absente de `seed` : elle répond alors pareil dans tous les cas.
  it("aucune route ne la distingue d'une vente introuvable", async () => {
    const missing = await everyRoute(null);
    for (const [name, sale, exclusions] of unanswered) {
      expect(await everyRoute(sale, exclusions), name).toEqual(missing);
    }
  }, 30_000);

  it("garde l'affichage et les accès payants d'une vente retirée que le site nomme", async () => {
    expect(await everyAnswer(absence)).toMatchObject({
      comparisonFree: { sets: [{ items: [{ sale: { status: "Annonce retirée du catalogue" } }] }] },
      sharedComparison: { withdrawnCount: 0 },
      report: { id: "report-1" },
      reports: { reports: [{ id: "report-1" }] },
      outcome: { saleId: SALE },
      statistics: expect.stringContaining("No reviewed national"),
      court: { tribunal_code: "tj-bordeaux" },
      changes: { events: [{ id: "change-1" }] },
      changeRead: { event: { id: "change-1" } },
      monitored: { changeCount: 1, insertedEventCount: 1, events: [{ saleId: SALE }] },
    });
  });

  it.each(["past", "adjudicated"])("rend le tribunal d'une vente « %s »", async (status) => {
    expect(await everyAnswer({ status })).toMatchObject({
      court: { tribunal_code: "tj-bordeaux" },
    });
  });
});

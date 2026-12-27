import { randomUUID } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { createFakeSupabase, type FakeRow, type FakeSupabase } from "@/test/fake-supabase";

const mocks = vi.hoisted(() => ({ db: null as unknown as FakeSupabase }));

vi.mock("@/integrations/supabase/client.server", () => ({
  supabaseAdmin: new Proxy({}, { get: (_, key) => Reflect.get(mocks.db.client, key) }),
}));

import { getFeaturedReferencedLawyerForSale } from "@/lib/featured-lawyers";
import { createApprovedEvidenceSignedUrl } from "@/lib/information-agent-evidence-url";
import { lawyerDirectoryQuerySchema, listLawyerDirectory } from "@/lib/lawyer-directory";
import { getOutcomeGraphForecastForSale } from "@/lib/outcome-graph-repository";
import { getReport } from "@/lib/property-report/repository";
import { listPropertyReports, type SupabaseClient } from "@/lib/property-reports";
import { getSharedSaleComparison, listSaleAnalysisSets } from "@/lib/sale-analysis-sets";
import { loadVisibleSaleLocation } from "@/lib/sale-location.server";
import { hashShareToken } from "@/lib/share-token";

const USER = "user-1";
const SALE = "0b6f2d5e-1c3a-4e8b-9f7d-2a4c6e8b0d11";
const ONLINE = "0b6f2d5e-1c3a-4e8b-9f7d-2a4c6e8b0d12";
const TOKEN = "abcDEF123_-abcDEF123_-abcDEF123_";
const URL_OF_SALE = "https://annonces.example/vente-1";
const PUBLIC_PATH = `${SALE}/${randomUUID()}/photo-${randomUUID()}.webp`;
const absence = { status: "withdrawn", source_absence: { source: "licitor" } };

function seed(sale: FakeRow | null, exclusions: FakeRow[] = []) {
  const row = { property_type: "house", city: "Bordeaux", raw_payload: {} };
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
    information_agent_fact_candidates: [
      {
        id: "fact",
        sale_id: SALE,
        status: "accepted",
        proposed_value: { public_path: PUBLIC_PATH },
      },
    ],
  });
}

function account(accountTier: "free" | "premium") {
  return {
    userId: USER,
    supabase: mocks.db.client,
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
    attachment: () => createApprovedEvidenceSignedUrl(PUBLIC_PATH),
  };
  const answers: Record<string, unknown> = {};
  for (const [name, read] of Object.entries(reads)) {
    answers[name] = await read().catch((error: Error) => `${error.name}: ${error.message}`);
  }
  return answers;
}

beforeEach(() => {
  for (const method of ["info", "warn", "error"] as const) {
    vi.spyOn(console, method).mockImplementation(() => undefined);
  }
});

describe("vente dont le site ne dit rien", () => {
  it.each<[string, FakeRow | null, FakeRow[]]>([
    ["exclue de la lecture", absence, [{ source_url: URL_OF_SALE, reason: "opposition" }]],
    ["annulée sans trace", { status: "cancelled" }, []],
    ["retirée sans trace", { status: "withdrawn" }, []],
    ["en quarantaine", { ...absence, status: "quarantined", catalogue_quarantined: true }, []],
  ])("%s : mêmes réponses qu'une vente introuvable", async (_, sale, exclusions) => {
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
      attachment: null,
    });
  });

  it("garde l'affichage d'une vente retirée que le site nomme", async () => {
    expect(await everyAnswer(absence)).toMatchObject({
      comparisonFree: { sets: [{ items: [{ sale: { status: "Annonce retirée du catalogue" } }] }] },
      sharedComparison: { withdrawnCount: 0 },
      report: { id: "report-1" },
      reports: { reports: [{ id: "report-1" }] },
    });
  });
});

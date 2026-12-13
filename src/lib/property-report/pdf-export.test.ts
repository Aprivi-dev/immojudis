import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { EXAMPLE_SALE_RECORDS } from "@/lib/example-sale";
import { hashShareToken } from "@/lib/share-token";
import type { AuctionSale } from "@/lib/types";
import { buildPlanEntitlements } from "./entitlements";

/**
 * Le PDF d'un rapport, du rapport enregistré aux octets lus par un lecteur PDF (pdf.js) : le même
 * rapport, enregistré par `savePropertyReport`, est exporté puis ouvert par sa page partagée.
 * Seuls la base et les services autour (offre, estimation, quotas) sont simulés.
 */

const mocks = vi.hoisted(() => ({
  savedRow: null as Record<string, unknown> | null,
  recordPdfExport: vi.fn(),
  rpc: vi.fn(),
}));

const SALE_ID = "51515151-5151-4515-8515-515151515151";
const REPORT_ID = "a1b2c3d4-0000-4000-8000-00000000beef";
const TOKEN = "abcDEF123_-abcDEF123_-abcDEF123";
const ANALYSIS = buildPlanEntitlements("analyse");
const { sale: exampleSale, marketEstimate } = EXAMPLE_SALE_RECORDS.bordeaux;
const sale = { ...exampleSale, id: SALE_ID } as AuctionSale;

vi.mock("@/lib/entitlements.server", () => ({
  assertFeatureEntitlementVia: async () => ({ plan: ANALYSIS, door: "plan" }),
  resolvePlanEntitlements: async () => ANALYSIS,
  getSaleForDoor: async () => ({ sale, enrichmentKey: null }),
}));
vi.mock("@/lib/property-report/repository", () => ({
  getActiveComparableSales: async () => ({ scopeLabel: "Même ville", sales: [] }),
  getCadastralParcels: async () => [],
  getDpeDiagnostics: async () => [],
  getUrbanPlanningSignals: async () => [],
  getValuationBacktestForReport: async () => null,
  getExistingReportId: async () => null,
  getReport: async () => mocks.savedRow,
  getReportSaleId: async () => SALE_ID,
  getSale: async () => sale,
  recordPdfExport: mocks.recordPdfExport,
}));
vi.mock("@/integrations/supabase/client.server", () => {
  const from = (table: string) => {
    const query = {
      select: () => query,
      eq: () => query,
      upsert: (row: Record<string, unknown>) => {
        mocks.savedRow = {
          ...row,
          id: REPORT_ID,
          user_notes: row.user_notes ?? null,
          export_count: 0,
          last_exported_at: null,
          share_enabled: true,
          share_token: null,
          share_token_hash: hashShareToken(TOKEN),
          shared_at: "2026-12-01T10:00:00.000Z",
          share_expires_at: null,
          share_view_count: 0,
          created_at: "2026-12-01T10:00:00.000Z",
          updated_at: "2026-12-01T10:00:00.000Z",
        };
        return query;
      },
      single: async () => ({ data: mocks.savedRow, error: null }),
      maybeSingle: async () => ({
        data:
          table === "user_profiles"
            ? { account_tier: "premium", user_role: "user" }
            : table === "saved_property_reports"
              ? mocks.savedRow
              : null,
        error: null,
      }),
    };
    return query;
  };
  return { supabaseAdmin: { from, rpc: mocks.rpc } };
});
vi.mock("@/lib/rate-limit", () => ({ enforceDailyOperationLimits: async () => undefined }));
vi.mock("@/lib/sale-market-estimates", () => ({
  getPrecomputedMarketEstimate: async () => marketEstimate,
}));
vi.mock("@/lib/rent-reference.server", () => ({ loadSaleRentReference: async () => null }));
vi.mock("@/lib/usage", () => ({ recordFeatureUsageEvent: vi.fn() }));
vi.mock("@/lib/launch-offer.server", () => ({ hasActiveSignupTrial: async () => false }));

import { exportPropertyReportPdf, savePropertyReport } from "@/lib/property-reports";
import SharedReportPage from "@/app/reports/shared/[token]/page";

const auth = {
  userId: "user-1",
  claims: {},
  accountTier: "free",
  userRole: "user",
  isAdmin: false,
  supabase: {},
} as unknown as SupabaseAuthContext;
const request = new Request("https://immojudis.test/api/property-reports", { method: "POST" });

async function pdfText(bytes: Uint8Array): Promise<string> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const loadingTask = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    disableFontFace: true,
    stopAtErrors: true,
  });
  const document = await loadingTask.promise;
  const pages: string[] = [];
  for (let number = 1; number <= document.numPages; number += 1) {
    const content = await (await document.getPage(number)).getTextContent();
    pages.push(content.items.map((item) => ("str" in item ? item.str : "")).join("\n"));
  }
  await loadingTask.destroy();
  // Les espaces insécables des montants (« 87 500 € ») deviennent des espaces simples.
  return pages.join("\n").replace(/\u00a0/g, " ");
}

/** Le montant écrit après `label` (« Mise à prix: 87 500 € » → « 87 500 € »). */
function amountAfter(text: string, label: string): string {
  const match = text.match(new RegExp(`${label}\\s*:\\s*([\\d ]+ €(?:/m²)?)`));
  if (!match) throw new Error(`« ${label} » absent du texte`);
  return match[1];
}

async function exportSavedReport() {
  await savePropertyReport({
    auth,
    input: { saleId: SALE_ID, reportKind: "opportunity" } as never,
    request,
  });
  return exportPropertyReportPdf({ auth, reportId: REPORT_ID, request });
}

beforeEach(() => {
  mocks.savedRow = null;
  mocks.recordPdfExport.mockReset().mockResolvedValue(undefined);
  mocks.rpc.mockReset().mockResolvedValue({ data: 1, error: null });
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("export PDF d'un rapport enregistré", () => {
  it("rend un vrai PDF, lisible, nommé en ASCII d'après le titre automatique et l'identifiant", async () => {
    const pdf = await exportSavedReport();
    const raw = new TextDecoder("latin1").decode(pdf.bytes);

    expect(pdf.contentType).toBe("application/pdf");
    expect(raw.startsWith("%PDF-1.4")).toBe(true);
    expect(raw.trimEnd().endsWith("%%EOF")).toBe(true);
    expect(pdf.bytes.byteLength).toBeGreaterThan(1024);
    expect(pdf.filename).toMatch(/^[a-z0-9-]+-a1b2c3d4\.pdf$/);
    expect(pdf.filename).toBe("rapport-appartement-bordeaux-gironde-a1b2c3d4.pdf");
    expect(mocks.recordPdfExport).toHaveBeenCalledOnce();
    expect(mocks.recordPdfExport).toHaveBeenCalledWith(auth, mocks.savedRow);
  });

  it("n'écrit le titre libre stocké d'un ancien rapport ni dans le PDF ni dans le nom du fichier", async () => {
    await savePropertyReport({
      auth,
      input: { saleId: SALE_ID, reportKind: "opportunity" } as never,
      request,
    });
    const stored = mocks.savedRow!;
    const snapshot = stored.report_snapshot as { sale: Record<string, unknown> };
    // Sans titre de vente dans l'instantané, le PDF se rabat sur le titre du rapport.
    mocks.savedRow = {
      ...stored,
      title: "TITRE-LIBRE-5531",
      report_snapshot: { ...snapshot, sale: { ...snapshot.sale, title: null } },
    };

    const pdf = await exportPropertyReportPdf({ auth, reportId: REPORT_ID, request });
    const raw = new TextDecoder("latin1").decode(pdf.bytes);
    const text = await pdfText(pdf.bytes);
    // /Info /Title est écrit en UTF-16BE hexadécimal : on cherche aussi sous cette forme.
    const hex = Array.from("TITRE-LIBRE", (char) =>
      char.charCodeAt(0).toString(16).padStart(4, "0"),
    )
      .join("")
      .toUpperCase();

    expect(text).not.toContain("TITRE-LIBRE");
    expect(raw).not.toContain("TITRE-LIBRE");
    expect(raw.toUpperCase()).not.toContain(hex);
    expect(pdf.filename).toBe("rapport-appartement-bordeaux-gironde-a1b2c3d4.pdf");
    expect(text).toContain("Titre: Rapport Appartement - Bordeaux Gironde");
  });

  it("garde les accents, l'euro et le m² dans le texte lu par un lecteur PDF", async () => {
    const text = await pdfText((await exportSavedReport()).bytes);

    expect(text).toContain("Rapport Appartement - Bordeaux Gironde");
    expect(text).toMatch(/Mise à prix: [\d ]+ €/);
    expect(text).toMatch(/Référence médiane: [\d ]+ €\/m²/);
  });

  it("n'écrit ni null, ni NaN, ni montant nul inventé, et aucune section réservée en Analyse", async () => {
    const text = await pdfText((await exportSavedReport()).bytes);

    expect(text).not.toMatch(/\bnull\b|undefined|NaN/);
    expect(text).not.toMatch(/: 0 €/);
    expect(text).not.toContain("réservée");
    // Une valeur absente du rapport s'écrit comme telle.
    expect(text).toMatch(/non renseigné|à compléter|À confirmer/);
  });

  it("donne la même mise à prix, le même plafond, la même médiane et le même coût que la page partagée", async () => {
    const text = await pdfText((await exportSavedReport()).bytes);
    const page = renderToStaticMarkup(
      await SharedReportPage({ params: Promise.resolve({ token: TOKEN }) }),
    )
      .replace(/<[^>]+>/g, "\n")
      .replace(/&#x27;/g, "'")
      .replace(/\u00a0|\u202f/g, " ");
    const onPage = (label: string) => {
      const match = page.match(new RegExp(`${label}\\n+([\\d ]+ €(?:/m²)?)`));
      if (!match) throw new Error(`« ${label} » absent de la page`);
      return match[1];
    };

    const startingPrice = amountAfter(text, "Mise à prix");
    const ceiling = amountAfter(text, "Enchère plafond \\(simulation\\)");
    const median = amountAfter(text, "Référence médiane");
    const totalCost = amountAfter(text, "Coût complet à la mise à prix");

    expect(startingPrice).not.toBe("0 €");
    expect(onPage("Mise à prix")).toBe(startingPrice);
    expect(onPage("Enchère plafond \\(simulation\\)")).toBe(ceiling);
    expect(onPage("Prix/m² médian")).toBe(median);
    expect(onPage("Coût complet")).toBe(totalCost);
  });
});

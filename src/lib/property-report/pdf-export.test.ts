import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SupabaseAuthContext } from "@/integrations/supabase/auth-middleware";
import { EXAMPLE_SALE_RECORDS } from "@/lib/example-sale";
import { hashShareToken } from "@/lib/share-token";
import { PARTIAL_RIGHTS_MENTION } from "@/lib/partial-rights";
import type { AuctionSale } from "@/lib/types";
import { buildPlanEntitlements } from "./entitlements";

/**
 * Le PDF d'un rapport, du rapport enregistré aux octets lus par un lecteur PDF (pdf.js) : le même
 * rapport, enregistré par `savePropertyReport`, est exporté puis ouvert par sa page partagée.
 * Seuls la base et les services autour (offre, estimation, quotas) sont simulés.
 */

const mocks = vi.hoisted(() => ({
  partialRights: false,
  savedRow: null as Record<string, unknown> | null,
  recordPdfExport: vi.fn(),
  rpc: vi.fn(),
}));

const SALE_ID = "51515151-5151-4515-8515-515151515151";
const REPORT_ID = "a1b2c3d4-0000-4000-8000-00000000beef";
const TOKEN = "abcDEF123_-abcDEF123_-abcDEF123";
const ANALYSIS = buildPlanEntitlements("analyse");
const { sale: exampleSale, marketEstimate } = EXAMPLE_SALE_RECORDS.bordeaux;
const saleWithGuarantee = { ...exampleSale, id: SALE_ID } as AuctionSale;
let sale = saleWithGuarantee;

/** La même vente sans aucun montant de garantie : ni procédure, ni bloc source, ni annonce. */
function saleWithoutGuarantee(): AuctionSale {
  const copy = structuredClone(saleWithGuarantee);
  const blocks = copy.source_blocks as {
    consignation?: unknown;
    sale_procedure: { rules: { guarantee: { amount_eur?: unknown } } };
  };
  delete blocks.consignation;
  delete blocks.sale_procedure.rules.guarantee.amount_eur;
  return copy;
}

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
vi.mock("@/lib/pieces-dpe.server", () => ({ readPiecesDpeClasses: async () => new Map() }));
vi.mock("@/lib/rate-limit", () => ({ enforceDailyOperationLimits: async () => undefined }));
vi.mock("@/lib/sale-market-estimates", () => ({
  getStoredSaleMarketContext: async () =>
    mocks.partialRights
      ? { ok: false, error: "refusée", estimate: null, code: "PARTIAL_RIGHTS" }
      : { ok: true, error: null, estimate: marketEstimate },
}));
vi.mock("@/lib/rent-reference.server", () => ({ loadSaleRentReference: async () => null }));
vi.mock("@/lib/usage", () => ({ recordFeatureUsageEvent: vi.fn() }));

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
  const match = text.match(new RegExp(`${label}\\n\\s*([\\d ]+ €(?:/m²)?)`));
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

/**
 * « Consignation » ne nomme que la consignation du prix, versée après la vente, et la Caisse des
 * dépôts et consignations : la somme remise avant d'enchérir est une garantie. Les passages de
 * `text` qui emploient le mot autrement ; `[]` quand il n'y en a aucun.
 */
function misnamedConsignations(text: string): string[] {
  return (
    text
      .replace(/dépôts et consignations|consignation du prix/gi, "")
      .match(/.{0,40}consignation.{0,40}/gi) ?? []
  );
}

/** Le texte du PDF, le HTML de la page partagée et les textes des analyses du rapport enregistré. */
async function guaranteeWording() {
  const text = await pdfText((await exportSavedReport()).bytes);
  const page = renderToStaticMarkup(
    await SharedReportPage({ params: Promise.resolve({ token: TOKEN }) }),
  );
  // Les textes des analyses, sans les identifiants en minuscules (`costed_with_consignation`).
  const texts = (value: unknown): string[] => {
    if (typeof value === "string") return /^[a-z_]+$/.test(value) ? [] : [value];
    if (value && typeof value === "object") return Object.values(value).flatMap(texts);
    return [];
  };
  const analyses = texts((mocks.savedRow?.report_snapshot as { analysis: unknown }).analysis);
  return { text, page, analyses };
}

beforeEach(() => {
  sale = saleWithGuarantee;
  mocks.savedRow = null;
  mocks.partialRights = false;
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

  it("garde les accents, l'euro et le m² dans le texte lu par un lecteur PDF", async () => {
    const text = await pdfText((await exportSavedReport()).bytes);

    expect(text).toContain("Rapport Appartement - Bordeaux Gironde");
    expect(text).toMatch(/Mise à prix\n\s*[\d ]+ €/);
    expect(text).toMatch(/Prix médian au m²\n\s*[\d ]+ €\/m²/);
  });

  it("n'écrit ni null, ni NaN, ni montant nul inventé, et aucune section réservée en Analyse", async () => {
    const text = await pdfText((await exportSavedReport()).bytes);

    expect(text).not.toMatch(/\bnull\b|undefined|NaN/);
    expect(text).not.toMatch(/(?:: |\n)-?0 €/);
    expect(text).not.toContain("réservée");
    // Une valeur absente du rapport s'écrit comme telle.
    expect(text).toMatch(/Non renseignés : /);
  });

  it("n'écrit ni clé technique, ni mot anglais, ni chemin de champ, ni mot sans accent", async () => {
    const { text, page } = await guaranteeWording();
    const shown = page.replace(/<[^>]+>/g, "\n");
    for (const said of [text, shown]) {
      const flat = said.replace(/https?:\/\/\S+|\S+@\S+/g, "").replace(/\s+/g, " ");
      expect(flat.match(/\b[a-z]+_[a-z_]+\b/g) ?? []).toEqual([]);
      expect(flat.match(/\b[a-z]+(?:\[\d+\])?\.[a-z]+(?:\[\d+\])?\b(?=:| )/g) ?? []).toEqual([]);
      expect(
        flat.match(
          /\b(?:neutral|positive|watch|unknown|missing|high|low|medium|demo|pending|extracted|partial|failed|POI|primary|surface_matched|matched|true|false|explicit|unavailable|inferred|observed|present|asset|sale|ambiguous|vacant|occupied|rented|free|bid|visits|judicial|tenant)\b/g,
        ) ?? [],
      ).toEqual([]);
      expect(flat.match(/\b(?:etre|pieces|marche|rattachee|A confirmer)\b/g) ?? []).toEqual([]);
      expect(flat).not.toMatch(/Données source[^·|]*[·|] \d+ ?(?:$|[-|·])/);
      expect(flat).not.toMatch(/\b(?:etat|usage|consignation): /);
    }
  });

  it("dit que les travaux ne sont pas déduits du plafond, dans le PDF et sur la page partagée", async () => {
    const { text, page } = await guaranteeWording();
    const note = "Travaux non déduits du plafond (budget indicatif : 10 200 € à 23 800 €)";
    for (const said of [text, page]) {
      expect(said.replace(/[\s\u202f]+/g, " ")).toContain(note);
    }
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
    const median = amountAfter(text, "Prix médian au m²");
    const totalCost = amountAfter(text, "Total des postes comptés");

    expect(startingPrice).not.toBe("0 €");
    expect(onPage("Mise à prix")).toBe(startingPrice);
    expect(onPage("Enchère plafond \\(simulation\\)")).toBe(ceiling);
    expect(onPage("Prix/m² médian")).toBe(median);
    expect(onPage("Coût complet à la mise à prix")).toBe(totalCost);
  });

  it("appelle « garantie » la somme remise avant d'enchérir, au tribunal : PDF, page et analyses", async () => {
    const { text, page, analyses } = await guaranteeWording();

    expect(sale.sale_venue_type).toBe("tribunal");
    expect(text).toMatch(/Garantie à remettre\n\s*9 500 €/);
    expect(misnamedConsignations(text)).toEqual([]);
    expect(page).toContain("Frais et garantie");
    expect(misnamedConsignations(page)).toEqual([]);
    expect(analyses.flatMap(misnamedConsignations)).toEqual([]);
  });

  it("appelle aussi « garantie » une garantie introuvable : PDF, page et analyses", async () => {
    sale = saleWithoutGuarantee();
    const { text, page, analyses } = await guaranteeWording();

    expect(sale.sale_venue_type).toBe("tribunal");
    // Rien de relevé : le montant calculé sur la mise à prix, dit calculé (`reportGuarantee`).
    expect(text).toMatch(/Garantie à remettre\n\s*9.500 € \(montant calculé\)/);
    expect(misnamedConsignations(text)).toEqual([]);
    expect(page).toContain("Frais et garantie");
    expect(misnamedConsignations(page)).toEqual([]);
    expect(analyses).toEqual(
      expect.arrayContaining([
        "Le montant exact de la garantie n'est pas confirmé dans les sources exploitées.",
        "Le montant de la garantie ou certains frais source ne sont pas encore confirmés.",
        "Montant, bénéficiaire ou forme de la garantie non confirmés.",
      ]),
    );
    expect(analyses.flatMap(misnamedConsignations)).toEqual([]);
  });
});

it("ni le rapport enregistré, ni le PDF, ni la page partagée ne citent l'occupation ou la copropriété", async () => {
  const quoted = (risk_label: string, excerpt: string) => ({
    risk_type: "legal",
    risk_label,
    severity: 4,
    evidence: excerpt,
    evidence_json: { excerpt, document_type: "pv_descriptif" },
    occurrences: [
      {
        document_url: "https://pieces.example.test/pv.pdf",
        document_label: "Procès-verbal descriptif",
        document_type: "pv_descriptif",
        page_number: 3,
        excerpt,
        confidence: 0.9,
      },
    ],
  });
  sale = {
    ...saleWithGuarantee,
    risks: [
      quoted("occupation", "Le logement est loué à un tiers, loyer de 512 euros."),
      quoted("copropriété", "Charges et frais de copropriété impayés : 7 431 euros, zone du lot."),
      quoted("amiante", "Conduit amianté relevé en cave."),
    ],
  };
  const text = (await pdfText((await exportSavedReport()).bytes)).replace(/\s+/g, " ");
  const page = renderToStaticMarkup(
    await SharedReportPage({ params: Promise.resolve({ token: TOKEN }) }),
  );
  const saved = JSON.stringify(mocks.savedRow?.report_snapshot);
  for (const output of [text, page, saved]) {
    expect(output).not.toMatch(/512 euros|loué à un tiers|7 431|impayés : /);
    expect(output).toContain("Conduit amianté");
  }
});

describe("vente dont l'annonce mentionne un droit partiel", () => {
  /** Ce qui demanderait encore de calculer ou de compléter l'estimation refusée. */
  const ASKS =
    /(?:calculer|renseigner|compléter|construire)[^.\n]*(?:estimation|fourchette|référence|marché|comparables)|(?:estimation|fourchette|référence|médiane|marché|comparables|plafond|P25-P75|Rayon DVF|cible)[^.\n]*à (?:compléter|calculer|construire)|élargir[^.\n]*comparables/i;

  it("le PDF et la page partagée disent le motif, sans demander l'estimation", async () => {
    mocks.partialRights = true;
    const { text, page, analyses } = await guaranteeWording();
    // Le PDF coupe ses lignes : la phrase se cherche sur le texte remis à plat.
    const flat = text.replace(/\s+/g, " ");
    expect(flat).toContain(`Montant non calculé : ${PARTIAL_RIGHTS_MENTION}`);
    for (const label of ["Valeur estimée", "Valeur médiane estimée"]) {
      expect(flat, label).toContain(`${label} Non calculée (${PARTIAL_RIGHTS_MENTION})`);
    }
    expect(analyses.join("\n")).toContain(`plafond non calculé (${PARTIAL_RIGHTS_MENTION})`);
    const shown = page.replace(/<[^>]+>/g, "\n");
    const said = [...text.split("\n"), ...shown.split("\n"), ...analyses];
    expect(said.filter((line) => ASKS.test(line))).toEqual([]);
    // Sur la page, l'intitulé et sa valeur sont deux paragraphes : ils se lisent ensemble.
    const metrics = [...page.matchAll(/<p[^>]*>([^<]+)<\/p><p[^>]*>([^<]+)<\/p>/g)].map(
      ([, label, value]) => `${label} : ${value}`,
    );
    // Dit une fois : sans médiane, la case de l'échantillon est masquée.
    expect(metrics).toContain(`Prix/m² médian : non calculé (${PARTIAL_RIGHTS_MENTION})`);
    expect(metrics.filter((line) => line.startsWith("Échantillon DVF"))).toEqual([]);
    expect(metrics.filter((line) => ASKS.test(line))).toEqual([]);
    expect([...said, ...metrics].join("\n")).not.toContain("faute de localisation");
  });
});

import { describe, expect, it, vi } from "vitest";
import type { Json } from "@/integrations/supabase/types";
import { EXAMPLE_MARKET_ESTIMATE, EXAMPLE_SALE } from "@/lib/example-sale";
import { DEFAULT_OPEN_FEE_REGIMES } from "@/lib/fee-regime-open";
import type { AuctionSale } from "@/lib/types";
import type { SavedReportRow } from "./saved-report";
import { createBlockPdf } from "../block-pdf";
import { reportDocument } from "./pdf/document";
import { buildCeilingSnapshot } from "./ceiling-snapshot";
import { buildPlanEntitlements } from "./entitlements";
import { reportPdfLines } from "@/test/pdf-block-lines";

vi.mock("@/lib/sale-market-estimates", () => ({ getStoredSaleMarketContext: vi.fn() }));

const { buildReportSnapshot } = await import("./analysis");

const NOTE =
  "Surface provisoire de 20\u00a0m² retenue pour les calculs : l'annonce ne publie pas la surface.";
const plan = buildPlanEntitlements("analyse");
const studio = {
  ...EXAMPLE_SALE,
  title: "Studio",
  property_type: "studio",
  app_surface_m2: null,
  habitable_surface_m2: null,
  carrez_surface_m2: null,
  rooms_count: null,
} as AuctionSale;
const measured = { ...studio, app_surface_m2: 18 } as AuctionSale;

/** Le rapport tel qu'il est enregistré : instantanés relus après un aller-retour JSON. */
function savedReport(sale: AuctionSale): SavedReportRow {
  const ceiling = buildCeilingSnapshot(sale, null, {}, DEFAULT_OPEN_FEE_REGIMES);
  const snapshot = buildReportSnapshot({
    sale,
    marketEstimate: EXAMPLE_MARKET_ESTIMATE,
    activeComparables: { scopeLabel: "", sales: [] },
    cadastreParcels: [],
    dpeDiagnostics: [],
    urbanPlanningSignals: [],
    valuationBacktest: null,
    ceilingSnapshot: ceiling,
    plan,
  });
  return {
    id: "report-studio",
    user_id: "user-1",
    sale_id: sale.id,
    report_kind: "opportunity",
    export_count: 0,
    last_exported_at: null,
    report_snapshot: JSON.parse(JSON.stringify(snapshot)) as Json,
    market_snapshot: {} as Json,
    environmental_snapshot: null,
    ceiling_snapshot: JSON.parse(JSON.stringify(ceiling)) as Json,
    share_enabled: false,
    shared_at: null,
    share_expires_at: null,
    share_view_count: 0,
    created_at: "2026-11-15T10:00:00.000Z",
    updated_at: "2026-11-15T10:00:00.000Z",
  };
}

/** Le texte écrit dans le PDF (opérateurs `Tj`), décodé du WinAnsi, une ligne affichée après l'autre. */
function pdfText(bytes: Uint8Array): string {
  const raw = Buffer.from(bytes).toString("latin1");
  return [...raw.matchAll(/\(((?:\\.|[^\\)])*)\) Tj/g)]
    .map(([, text]) =>
      text.replace(/\\([0-7]{3}|.)/g, (_, code: string) =>
        code.length === 3 ? String.fromCharCode(parseInt(code, 8)) : code,
      ),
    )
    .join(" ");
}

describe("rapport calculé sur une surface présumée", () => {
  it("garde la nature de la surface dans l'instantané", () => {
    expect(asSale(savedReport(studio))).toMatchObject({ surface: 20, surfaceKind: "estimated" });
    expect(asSale(savedReport(measured))).toMatchObject({ surface: 18, surfaceKind: "recorded" });
  });

  it("le PDF le dit avant la valeur, sur la première page et sur celle de l'estimation", () => {
    const lines = reportPdfLines(savedReport(studio), plan);
    const notes = lines.flatMap((line, index) => (line === NOTE ? [index] : []));
    const values = lines.flatMap((line, index) =>
      /^Valeur (médiane )?estimée/.test(line) ? [index] : [],
    );
    // En tête de la première page, puis de la page de la valeur.
    expect(notes).toHaveLength(2);
    expect(values).toHaveLength(2);
    expect(notes[0]).toBeLessThan(values[0]);
    expect(values[0]).toBeLessThan(notes[1]);
    expect(notes[1]).toBeLessThan(values[1]);

    const text = pdfText(createBlockPdf(reportDocument(savedReport(studio), plan)));
    expect(text).toContain(NOTE);
  });

  it("enregistre la surface sous la même forme que les rapports existants", () => {
    const large = { ...measured, app_surface_m2: 1_250 } as AuctionSale;
    expect(asSale(savedReport(large))).toMatchObject({ surfaceLabel: "1250 m²" });
    expect(asSale(savedReport(studio))).toMatchObject({ surfaceLabel: "20 m² estimés" });
  });

  it("le PDF et son dossier de financement mettent la surface en forme à l'affichage", () => {
    const large = { ...measured, app_surface_m2: 1_250 } as AuctionSale;
    const surfaces = (report: SavedReportRow) =>
      reportPdfLines(report, plan).filter((line) => /^Type et surface: |^Surface: /.test(line));
    const [retained, financing] = surfaces(savedReport(large));
    expect(retained).toMatch(/, 1\s250\sm²$/);
    expect(financing).toMatch(/^Surface: 1\s250\sm²$/);
    expect(surfaces(savedReport(studio))[0]).toMatch(/, 20\sm² estimés$/);

    // Rapport d'avant l'enregistrement de la nature : son texte seul dit que la surface est estimée.
    const old = savedReport(studio);
    delete (asSale(old) as Record<string, unknown>).surfaceKind;
    expect(surfaces(old)[0]).toMatch(/, 20 m² estimés$/);
  });

  it("aucune mention pour une surface mesurée", () => {
    const lines = reportPdfLines(savedReport(measured), plan);
    expect(lines.join("\n")).not.toContain("Surface provisoire");
    expect(pdfText(createBlockPdf(reportDocument(savedReport(measured), plan)))).not.toContain(
      "Surface provisoire",
    );
  });
});

function asSale(report: SavedReportRow): unknown {
  return (report.report_snapshot as { sale: unknown }).sale;
}

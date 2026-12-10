import { describe, expect, it, vi } from "vitest";
import type { Json } from "@/integrations/supabase/types";
import { EXAMPLE_MARKET_ESTIMATE, EXAMPLE_SALE } from "@/lib/example-sale";
import { DEFAULT_OPEN_FEE_REGIMES } from "@/lib/fee-regime-open";
import type { MarketEstimate } from "@/lib/market-server/types";
import type { SavedReportRow } from "../property-reports";
import { createTextPdf } from "../simple-pdf";
import { buildCeilingSnapshot } from "./ceiling-snapshot";
import { buildPlanEntitlements } from "./entitlements";
import { REPORT_PDF_HEADINGS, reportToPdfLines } from "./pdf";

vi.mock("@/lib/sale-market-estimates", () => ({ getPrecomputedMarketEstimate: vi.fn() }));

const { buildOpportunityAnalysis, buildReportSnapshot } = await import("./analysis");

const plan = buildPlanEntitlements("analyse");
const SENTENCE =
  "Médiane des ventes de l’intercommunalité : 2\u202f250 €/m² (40 ventes). Trop peu de ventes comparables pour donner une fourchette.";

/** Repli sur la médiane DVF agrégée, tel que le moteur le produit depuis le n° 50 : aucune fourchette. */
const AGGREGATE: MarketEstimate = {
  ...EXAMPLE_MARKET_ESTIMATE,
  source: "Statistiques DVF data.gouv",
  comparableMode: "geographic_aggregate",
  geographyLevel: "epci",
  geographyCode: "246500482",
  actionable: false,
  qualityScore: 44,
  qualityLabel: "fragile",
  sampleSize: 40,
  medianPricePerM2: 2_250,
  comparableMedianPricePerM2: null,
  estimatedValueEur: 113_000,
  estimatedValueLowEur: null,
  estimatedValueHighEur: null,
  p10PricePerM2: null,
  p25PricePerM2: null,
  p75PricePerM2: null,
  p90PricePerM2: null,
  observedP25PricePerM2: null,
  observedP75PricePerM2: null,
  minPricePerM2: null,
  maxPricePerM2: null,
  predictionInterval: undefined,
  recentTransactions: [],
};

const sale = { ...EXAMPLE_SALE, app_surface_m2: 50, occupancy_status: "vacant" };

function savedReport(marketEstimate: MarketEstimate): SavedReportRow {
  const ceiling = buildCeilingSnapshot(sale, null, {}, DEFAULT_OPEN_FEE_REGIMES);
  const snapshot = buildReportSnapshot({
    sale,
    marketEstimate,
    activeComparables: { scopeLabel: "", sales: [] },
    cadastreParcels: [],
    dpeDiagnostics: [],
    urbanPlanningSignals: [],
    valuationBacktest: null,
    ceilingSnapshot: ceiling,
    plan,
  });
  return {
    id: "report-aggregate",
    user_id: "user-1",
    sale_id: sale.id,
    report_kind: "opportunity",
    title: "Rapport repli",
    user_notes: null,
    export_count: 0,
    last_exported_at: null,
    report_snapshot: JSON.parse(JSON.stringify(snapshot)) as Json,
    market_snapshot: {} as Json,
    environmental_snapshot: null,
    ceiling_snapshot: JSON.parse(JSON.stringify(ceiling)) as Json,
    share_enabled: false,
    share_token: null,
    share_token_hash: null,
    shared_at: null,
    share_expires_at: null,
    share_view_count: 0,
    created_at: "2026-12-10T10:00:00.000Z",
    updated_at: "2026-12-10T10:00:00.000Z",
  };
}

describe("rapport sur un repli à la médiane DVF agrégée (n° 50)", () => {
  it("le PDF donne la médiane, son échelle et ses ventes, sans intervalle ni fourchette", () => {
    const lines = reportToPdfLines(savedReport(AGGREGATE), plan);
    const text = lines.join("\n");

    expect(lines).toContain(SENTENCE);
    expect(text).not.toContain("P25-P75");
    expect(lines.some((line) => line.startsWith("Échantillon:"))).toBe(false);
    expect(lines).toContain("Fourchette de valeur: à compléter");
    expect(
      createTextPdf({ title: "Rapport", lines, headings: REPORT_PDF_HEADINGS }).length,
    ).toBeGreaterThan(0);
  });

  it("garde l'intervalle P25-P75 des ventes comparables", () => {
    const text = reportToPdfLines(savedReport(EXAMPLE_MARKET_ESTIMATE), plan).join("\n");
    expect(text).toContain("Prix des comparables, intervalle P25-P75:");
    expect(text).not.toContain("Trop peu de ventes comparables");
  });

  it("ne tire aucune fourchette de valeur de la médiane seule", () => {
    const opportunity = buildOpportunityAnalysis({
      sale,
      surfaceM2: 50,
      surfaceKind: "recorded",
      marketEstimate: AGGREGATE,
      ceilingSnapshot: buildCeilingSnapshot(sale, null, {}, DEFAULT_OPEN_FEE_REGIMES),
    });
    expect(opportunity).toMatchObject({
      estimatedMarketValue: 112_500,
      estimatedMarketLow: null,
      estimatedMarketHigh: null,
    });
  });
});

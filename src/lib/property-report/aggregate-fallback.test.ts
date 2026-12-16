import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { Json } from "@/integrations/supabase/types";
import { EXAMPLE_MARKET_ESTIMATE, EXAMPLE_SALE } from "@/lib/example-sale";
import { DEFAULT_OPEN_FEE_REGIMES } from "@/lib/fee-regime-open";
import { NO_MARKET_PRICE_SENTENCE } from "@/lib/market-estimate-display";
import type { MarketEstimate } from "@/lib/market-server/types";
import type { PublicSharedPropertyReport } from "../property-reports";
import type { SavedReportRow } from "./saved-report";
import { createTextPdf } from "../simple-pdf";
import { buildCeilingSnapshot } from "./ceiling-snapshot";
import { buildPlanEntitlements } from "./entitlements";
import { REPORT_PDF_HEADINGS, reportToPdfLines } from "./pdf";

vi.mock("@/lib/sale-market-estimates", () => ({ getPrecomputedMarketEstimate: vi.fn() }));
// La page partagée lit le rapport par `getSharedPropertyReport` : il rend ici celui que la vraie
// lecture publique (`buildPublicSharedPropertyReport`) construit.
const shared = vi.hoisted(() => ({ report: vi.fn() }));
vi.mock("@/lib/property-reports", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/property-reports")>()),
  getSharedPropertyReport: shared.report,
}));

const { buildOpportunityAnalysis, buildReportSnapshot } = await import("./analysis");
const { buildPublicSharedPropertyReport } = await import("../property-reports");
const { default: SharedReportPage } = await import("@/app/reports/shared/[token]/page");

const plan = buildPlanEntitlements("analyse");
const SENTENCE =
  "Médiane des ventes de l’intercommunalité : 2 250 €/m² (40 ventes). Trop peu de ventes comparables pour donner une fourchette.";

/** Repli sur la médiane DVF agrégée, tel que le moteur le produit depuis le n° 50 : aucune fourchette. */
const AGGREGATE: MarketEstimate = {
  ...EXAMPLE_MARKET_ESTIMATE,
  source: "Statistiques DVF data.gouv",
  comparableMode: "geographic_aggregate",
  geographyLevel: "epci",
  geographyCode: "246500482",
  marketCell: "epci:246500482",
  actionable: false,
  radiusM: 2_000,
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
  deviationPct: null,
  recentTransactions: [],
};

/** Ventes comparables trop peu sûres pour une estimation fiable : fourchette d'au moins ±28 %. */
const UNRELIABLE_COMPARABLES: MarketEstimate = {
  ...EXAMPLE_MARKET_ESTIMATE,
  actionable: false,
  medianPricePerM2: 2_250,
  estimatedValueEur: 112_500,
  estimatedValueLowEur: 81_000,
  estimatedValueHighEur: 144_000,
  deviationPct: null,
};

/** Bien libre de 50 m² mis à prix 60 000 € : la relecture lisait « Décote apparente: 47 % ». */
const sale = {
  ...EXAMPLE_SALE,
  app_surface_m2: 50,
  starting_price_eur: 60_000,
  occupancy_status: "vacant",
};

const json = (value: unknown) => JSON.parse(JSON.stringify(value)) as Json;

function savedReport(
  marketEstimate: MarketEstimate,
  reshape: (snapshot: Record<string, unknown>) => Record<string, unknown> = (snapshot) => snapshot,
): SavedReportRow {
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
    export_count: 0,
    last_exported_at: null,
    report_snapshot: json(reshape(json(snapshot) as Record<string, unknown>)),
    // L'estimation figée avec le rapport, comme `savePropertyReport` l'enregistre.
    market_snapshot: json(marketEstimate),
    environmental_snapshot: null,
    ceiling_snapshot: json(ceiling),
    share_enabled: true,
    shared_at: "2026-12-10T10:00:00.000Z",
    share_expires_at: null,
    share_view_count: 0,
    created_at: "2026-12-10T10:00:00.000Z",
    updated_at: "2026-12-10T10:00:00.000Z",
  };
}

/**
 * Un rapport enregistré avant le n° 50 sur un repli : l'estimation figée porte la marge fixe autour
 * de la médiane, et l'analyse l'écart, la valeur du bien, les quartiles et la fourchette qui en
 * découlaient.
 */
const LEGACY_AGGREGATE: MarketEstimate = {
  ...AGGREGATE,
  comparableMode: "geographic_aggregate",
  estimatedValueLowEur: 81_000,
  estimatedValueHighEur: 144_000,
  p10PricePerM2: 1_620,
  p25PricePerM2: 1_830,
  p75PricePerM2: 2_670,
  p90PricePerM2: 2_880,
  predictionInterval: {
    coverageTarget: 0.8,
    method: "geographic_aggregate_fallback",
    p10PricePerM2: 1_620,
    p50PricePerM2: 2_250,
    p90PricePerM2: 2_880,
    conformalExpansionPct: 28,
  },
};

function legacyAnalysis(snapshot: Record<string, unknown>): Record<string, unknown> {
  const analysis = snapshot.analysis as Record<string, Record<string, unknown>>;
  const { aggregateMedianNote: _note, ...valueEstimate } = analysis.valueEstimate;
  return {
    ...snapshot,
    analysis: {
      ...analysis,
      valueEstimate: { ...valueEstimate, p25PricePerM2: 1_830, p75PricePerM2: 2_670 },
      opportunity: {
        ...analysis.opportunity,
        apparentDiscountPct: 47,
        apparentDiscountNote: null,
        estimatedMarketValue: 112_500,
        estimatedMarketLow: 81_000,
        estimatedMarketHigh: 144_000,
        estimatedMarketRangeLabel: "Fourchette de valeur estimée",
      },
      marketComparablesAnalysis: {
        ...analysis.marketComparablesAnalysis,
        priceRangeLabel: "1 830 €/m² à 2 670 €/m²",
      },
      valuationAudit: {
        ...analysis.valuationAudit,
        checkpoints: (analysis.valuationAudit.checkpoints as Record<string, unknown>[]).map(
          (checkpoint) =>
            checkpoint.key === "deviation"
              ? {
                  ...checkpoint,
                  status: "ok",
                  detail: "47 % sous la médiane DVF.",
                  action: "Tester le plafond avec frais, travaux et concurrence d'audience.",
                }
              : checkpoint,
        ),
      },
    },
  };
}

async function sharedPageText(report: SavedReportRow): Promise<string> {
  const publicReport: PublicSharedPropertyReport = buildPublicSharedPropertyReport(report);
  shared.report.mockResolvedValue(publicReport);
  const html = renderToStaticMarkup(
    await SharedReportPage({ params: Promise.resolve({ token: "test" }) }),
  );
  return html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
}

/** « Échantillon: 40 vente(s) comparable(s) » (PDF), « Échantillon DVF 40 vente(s) comparable(s) » (page). */
const SAMPLE_OF_COMPARABLES = /Échantillon[^.\n]*vente\(s\) comparable\(s\)/;

/** Ligne du contrôle d'écart de l'audit, distincte de la ligne « Écart avec le marché » de l'opportunité. */
const deviationLine = (lines: string[]) =>
  lines.find((line) => line.includes("Mise à prix vs médiane DVF"));

describe("rapport sur un repli à la médiane DVF agrégée (n° 50)", () => {
  it("le PDF donne la médiane, son échelle et ses ventes, sans intervalle ni fourchette", () => {
    const lines = reportToPdfLines(savedReport(AGGREGATE), plan);
    const text = lines.join("\n");

    expect(lines).toContain(SENTENCE);
    expect(text).not.toContain("P25-P75");
    expect(lines.some((line) => line.startsWith("Échantillon:"))).toBe(false);
    expect(lines).toContain("Fourchette de valeur: à compléter");
    // Pas de rayon pour un repli : son échelle.
    expect(lines).toContain("Échelle DVF: ventes de l’intercommunalité");
    expect(text).not.toContain("Rayon DVF");
    expect(
      createTextPdf({ title: "Rapport", lines, headings: REPORT_PDF_HEADINGS }).length,
    ).toBeGreaterThan(0);
  });

  it("garde l'intervalle P25-P75 des ventes comparables", () => {
    const text = reportToPdfLines(savedReport(EXAMPLE_MARKET_ESTIMATE), plan).join("\n");
    expect(text).toContain("Prix des comparables, intervalle P25-P75:");
    expect(text).not.toContain("Trop peu de ventes comparables");
  });

  it("ne tire ni fourchette ni valeur du bien de la médiane seule", () => {
    const opportunity = buildOpportunityAnalysis({
      sale,
      surfaceM2: 50,
      surfaceKind: "recorded",
      marketEstimate: AGGREGATE,
      ceilingSnapshot: buildCeilingSnapshot(sale, null, {}, DEFAULT_OPEN_FEE_REGIMES),
    });
    expect(opportunity).toMatchObject({
      estimatedMarketValue: null,
      estimatedMarketValueNote: "non calculée (médiane de repli, pas de ventes comparables)",
      estimatedMarketLow: null,
      estimatedMarketHigh: null,
      apparentDiscountPct: null,
      apparentDiscountNote: "non calculé (médiane de repli, pas de ventes comparables)",
    });
  });

  it("bien libre : aucun écart en pourcentage, ni dans l'opportunité ni dans l'audit", async () => {
    const report = savedReport(AGGREGATE);
    const lines = reportToPdfLines(report, plan);

    expect(lines).toContain(
      "Écart avec le marché: non calculé (médiane de repli, pas de ventes comparables)",
    );
    expect(lines).toContain(
      "Valeur médiane estimée: non calculée (médiane de repli, pas de ventes comparables)",
    );
    expect(deviationLine(lines)).not.toMatch(/%|^- OK/);
    expect(deviationLine(lines)).toContain("Non renseigné");

    const page = await sharedPageText(report);
    expect(page).toContain(
      "Écart avec le marché non calculé (médiane de repli, pas de ventes comparables)",
    );
    expect(page).not.toMatch(/\d+ ?%\s*sous la médiane/);
  });

  it("idem pour une estimation par ventes comparables non fiable", async () => {
    const report = savedReport(UNRELIABLE_COMPARABLES);
    const lines = reportToPdfLines(report, plan);

    expect(lines).toContain(
      "Écart avec le marché: non calculé (estimation par ventes comparables non fiable)",
    );
    expect(deviationLine(lines)).not.toMatch(/%|^- OK/);
    // La fourchette d'au moins ±28 % reste : c'est le comportement actuel du moteur.
    expect(lines.join("\n")).toContain("Fourchette de valeur estimée");

    const page = await sharedPageText(report);
    expect(page).toContain(
      "Écart avec le marché non calculé (estimation par ventes comparables non fiable)",
    );
  });
});

describe("rapport enregistré avant le n° 50 sur un repli (instantané ancien)", () => {
  const legacy = () => savedReport(LEGACY_AGGREGATE, legacyAnalysis);

  it("le PDF ne montre ni quartiles, ni fourchette, ni échantillon, ni pourcentage", () => {
    const lines = reportToPdfLines(legacy(), plan);
    const text = lines.join("\n");

    expect(text).not.toContain("P25-P75");
    expect(text).not.toContain("Fourchette de valeur estimée");
    expect(text).not.toMatch(SAMPLE_OF_COMPARABLES);
    expect(text).not.toContain("47 %");
    expect(lines).toContain(SENTENCE);
    expect(lines).toContain(
      "Écart avec le marché: non calculé (médiane de repli, pas de ventes comparables)",
    );
    expect(deviationLine(lines)).not.toMatch(/%|^- OK/);
  });

  it("la page partagée non plus", async () => {
    const page = await sharedPageText(legacy());

    expect(page).not.toContain("P25-P75");
    expect(page).not.toContain("Fourchette de valeur estimée");
    expect(page).not.toMatch(SAMPLE_OF_COMPARABLES);
    expect(page).not.toContain("1 830 €/m² à 2 670 €/m²");
    expect(page).not.toMatch(/47\s*%/);
    expect(page.replace(/[\u00a0\u202f]/g, " ")).toContain(
      SENTENCE.replace(/[\u00a0\u202f]/g, " "),
    );
  });

  it("une ancienne médiane départementale n'est plus donnée : la phrase sans chiffre", async () => {
    const departmental: MarketEstimate = {
      ...LEGACY_AGGREGATE,
      geographyLevel: "department",
      geographyCode: "65",
      marketCell: "department:65",
      sampleSize: 4_812,
    };
    const report = savedReport(departmental, legacyAnalysis);
    const lines = reportToPdfLines(report, plan);

    expect(lines).toContain(NO_MARKET_PRICE_SENTENCE);
    expect(lines).toContain("Référence médiane: à compléter");
    expect(lines.join("\n")).not.toMatch(/Médiane des ventes du département|Échelle DVF|Rayon DVF/);

    const page = await sharedPageText(report);
    expect(page).toContain(NO_MARKET_PRICE_SENTENCE);
    expect(page).not.toContain("du département");
  });
});

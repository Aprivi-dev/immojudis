import { describe, expect, it, vi } from "vitest";
import type { Json } from "@/integrations/supabase/types";
import type { DpeClass, StructuredDpeDiagnostic } from "@/lib/dpe";
import { buildDpeAnalysis } from "@/lib/dpe-analysis";
import { EXAMPLE_MARKET_ESTIMATE, EXAMPLE_SALE } from "@/lib/example-sale";
import { DEFAULT_OPEN_FEE_REGIMES } from "@/lib/fee-regime-open";
import { buildCeilingSnapshot } from "@/lib/property-report/ceiling-snapshot";
import { buildPlanEntitlements } from "@/lib/property-report/entitlements";
import { reportPdfLines } from "@/test/pdf-block-lines";
import type { SavedReportRow } from "@/lib/property-report/saved-report";
import { applyClientSearchFilters } from "@/lib/search/search-filters";
import type { AuctionSale } from "@/lib/types";

vi.mock("@/lib/sale-market-estimates", () => ({ getStoredSaleMarketContext: vi.fn() }));

const { buildReportSnapshot } = await import("@/lib/property-report/analysis");

const ADEME_NOTICE =
  "DPE rapproché par adresse (base ADEME) : il peut concerner un autre logement de l’immeuble.";

function saleWithListingDpe(
  dpeClass: DpeClass | null,
  sourceBlocks: Record<string, unknown> = dpeClass ? { dpe_classe: dpeClass } : {},
): AuctionSale {
  return {
    ...(EXAMPLE_SALE as unknown as AuctionSale),
    source_blocks: sourceBlocks,
    source_blocks_by_source: {},
    documents: [],
    documents_rich: [],
    risks: [],
  };
}

function ademe(dpeClass: DpeClass): StructuredDpeDiagnostic {
  return {
    diagnosticNumber: "2133E0178774F",
    dpeClass,
    gesClass: "B",
    establishedAt: "2025-05-10",
    validUntil: "2035-05-09",
    propertyType: "appartement",
    surfaceM2: 41,
    energyConsumptionKwhM2Year: 120,
    emissionsKgCo2M2Year: 12,
    confidence: 0.95,
    sourceApi: "ADEME DPE Open Data",
  };
}

/** Ce que lisent le rapport enregistré et son PDF, après l'aller-retour JSON du stockage. */
function report(
  sale: AuctionSale,
  dpeDiagnostics: StructuredDpeDiagnostic[],
  piecesDpeClass: DpeClass | null = null,
) {
  const plan = buildPlanEntitlements("analyse");
  const snapshot = JSON.parse(
    JSON.stringify(
      buildReportSnapshot({
        sale,
        marketEstimate: EXAMPLE_MARKET_ESTIMATE,
        activeComparables: { scopeLabel: "", sales: [] },
        cadastreParcels: [],
        dpeDiagnostics,
        piecesDpeClass,
        urbanPlanningSignals: [],
        valuationBacktest: null,
        ceilingSnapshot: buildCeilingSnapshot(
          sale,
          EXAMPLE_MARKET_ESTIMATE,
          {},
          DEFAULT_OPEN_FEE_REGIMES,
        ),
        plan,
      }),
    ),
  );
  const row = {
    id: "report-dpe",
    user_id: "user-dpe",
    sale_id: sale.id,
    report_kind: "opportunity",
    export_count: 0,
    last_exported_at: null,
    report_snapshot: snapshot as Json,
    market_snapshot: {} as Json,
    environmental_snapshot: null,
    ceiling_snapshot: null,
    share_enabled: false,
    shared_at: null,
    share_expires_at: null,
    share_view_count: 0,
    created_at: "2026-12-10T10:00:00.000Z",
    updated_at: "2026-12-10T10:00:00.000Z",
  } as SavedReportRow;
  return {
    dpe: snapshot.analysis.dpe as { class: string | null; notice: string | null },
    missingDocuments: snapshot.analysis.legalAttentionAnalysis.missingDocuments as string[],
    pdfLines: reportPdfLines(row, plan),
    /** Le même rapport relu tel qu'enregistré avant l'ajout de `analysis.dpe.notice` (n° 47). */
    pdfLinesWithoutNotice: () => {
      delete snapshot.analysis.dpe.notice;
      return reportPdfLines(row, plan);
    },
  };
}

/** Classes que le filtre « DPE » de la recherche retient pour cette vente. */
function filteredClasses(sale: AuctionSale): DpeClass[] {
  return (["A", "B", "C", "D", "E", "F", "G"] as const).filter(
    (dpeClass) => applyClientSearchFilters([sale], { dpeClasses: [dpeClass] }, null).length > 0,
  );
}

describe("une seule règle DPE pour la fiche, le filtre et le rapport", () => {
  it("annonce seule : la fiche, le filtre et le rapport disent F", () => {
    const sale = saleWithListingDpe("F");
    expect(buildDpeAnalysis(sale).class).toBe("F");
    expect(filteredClasses(sale)).toEqual(["F"]);
    const { dpe, pdfLines } = report(sale, []);
    expect(dpe).toMatchObject({ class: "F", notice: null });
    expect(pdfLines.some((line) => line.includes("ADEME"))).toBe(false);
  });

  it("pièce : sa classe entre au rapport sans diagnostic de l’ADEME, et passe devant lui", () => {
    const sale = saleWithListingDpe(null);
    expect(report(sale, [], "D").dpe).toMatchObject({ class: "D", notice: null });
    expect(report(sale, [ademe("G")], "D").dpe).toMatchObject({
      class: "D",
      notice: "Les pièces indiquent DPE D ; la base ADEME indique DPE G pour cette adresse.",
    });
  });

  it("ADEME seule : le rapport donne la classe rapprochée par adresse, en le disant", () => {
    const sale = saleWithListingDpe(null);
    // La fiche et la recherche ne lisent pas la base ADEME : ni classe, ni filtre retenu.
    expect(buildDpeAnalysis(sale).class).toBeNull();
    expect(filteredClasses(sale)).toEqual([]);
    const { dpe, pdfLines } = report(sale, [ademe("G")]);
    expect(dpe).toMatchObject({ class: "G", notice: ADEME_NOTICE });
    expect(pdfLines.some((line) => line.includes(ADEME_NOTICE))).toBe(true);
  });

  it("concordants : la même classe partout, sans phrase d’écart", () => {
    const sale = saleWithListingDpe("F");
    expect(buildDpeAnalysis(sale, [ademe("F")]).class).toBe("F");
    expect(filteredClasses(sale)).toEqual(["F"]);
    const { dpe, pdfLines } = report(sale, [ademe("F")]);
    expect(dpe).toMatchObject({ class: "F", notice: null });
    expect(pdfLines.join("\n")).toContain("numéro 2133E0178774F");
  });

  it("contradictoires : la classe de l’annonce partout, l’écart dans le rapport", () => {
    const sale = saleWithListingDpe("F");
    const gap = "L’annonce indique DPE F ; la base ADEME indique DPE C pour cette adresse.";
    expect(buildDpeAnalysis(sale, [ademe("C")])).toMatchObject({ class: "F", notice: gap });
    expect(filteredClasses(sale)).toEqual(["F"]);
    const { dpe, pdfLines } = report(sale, [ademe("C")]);
    expect(dpe).toMatchObject({ class: "F", notice: gap });
    expect(pdfLines.some((line) => line.includes(gap))).toBe(true);
    // Le numéro et la classe GES du diagnostic ADEME ne sont pas attribués au bien.
    expect(pdfLines).toContain("DPE: Non renseignés : classe GES, consommation, émissions, numéro");
  });

  it("aucun : ni classe, ni filtre retenu, ni phrase", () => {
    const sale = saleWithListingDpe(null);
    expect(buildDpeAnalysis(sale).class).toBeNull();
    expect(filteredClasses(sale)).toEqual([]);
    expect(report(sale, []).dpe).toMatchObject({ class: null, notice: null });
  });
});

describe("rapport : la classe de l’annonce compte comme diagnostic fourni", () => {
  const DIAGNOSTICS_NOT_QUALIFIED = "Les diagnostics techniques ne sont pas encore qualifiés";

  it("classe Avoventes (`dpe_class`) : classe E affichée, « Diagnostics techniques » non réclamés", () => {
    const sale = saleWithListingDpe(null, { dpe_class: "E" });
    const { dpe, missingDocuments, pdfLines } = report(sale, []);
    expect(dpe).toMatchObject({ class: "E", notice: null });
    expect(missingDocuments).not.toContain("Diagnostics techniques");
    expect(pdfLines.some((line) => line === "Classe DPE: E")).toBe(true);
    expect(pdfLines.some((line) => line.includes(DIAGNOSTICS_NOT_QUALIFIED))).toBe(false);
  });

  it('valeur hors classe (`dpe: "Vierge"`) : ni classe, ni valeur brute, diagnostics réclamés', () => {
    const sale = saleWithListingDpe(null, { dpe: "Vierge" });
    expect(buildDpeAnalysis(sale).class).toBeNull();
    expect(filteredClasses(sale)).toEqual([]);
    const { dpe, missingDocuments, pdfLines } = report(sale, []);
    expect(dpe.class).toBeNull();
    expect(missingDocuments).toContain("Diagnostics techniques");
    expect(pdfLines.some((line) => line.includes(DIAGNOSTICS_NOT_QUALIFIED))).toBe(true);
    // « Vierge » peut figurer comme extrait de la source, jamais comme classe.
    expect(pdfLines.some((line) => /(DPE|classe):? *vierge/i.test(line))).toBe(false);
  });
});

describe("rapport enregistré avant la phrase DPE (`notice`)", () => {
  it("le PDF se lit sans la phrase, sans erreur ni « undefined »", () => {
    const { pdfLinesWithoutNotice } = report(saleWithListingDpe("F"), [ademe("C")]);
    const lines = pdfLinesWithoutNotice();
    expect(lines.some((line) => line === "Classe DPE: F")).toBe(true);
    expect(lines.some((line) => line.includes("ADEME indique"))).toBe(false);
    expect(lines.some((line) => /undefined|null/.test(line))).toBe(false);
  });
});

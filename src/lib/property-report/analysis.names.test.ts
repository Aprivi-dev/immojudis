import { describe, expect, it, vi } from "vitest";
import { EXAMPLE_MARKET_ESTIMATE, EXAMPLE_SALE } from "@/lib/example-sale";
import { DEFAULT_OPEN_FEE_REGIMES } from "@/lib/fee-regime-open";
import type { AuctionSale } from "@/lib/types";
import { buildCeilingSnapshot } from "./ceiling-snapshot";
import { buildPlanEntitlements } from "./entitlements";
import { redactReportSnapshot } from "./snapshot-redaction";

vi.mock("@/lib/sale-market-estimates", () => ({ getStoredSaleMarketContext: vi.fn() }));

const { buildReportSnapshot } = await import("./analysis");

/** Le rapport enregistré puis relu, avec les mêmes champs dans les blocs fusionnés et par source. */
function readReport(blocks: Record<string, unknown>) {
  const sale: AuctionSale = {
    ...(EXAMPLE_SALE as unknown as AuctionSale),
    description: null,
    source_description: null,
    source_blocks: blocks,
    source_blocks_by_source: { "licitor:primary": blocks },
    documents_rich: [],
    risks: [],
  };
  const { analysis } = redactReportSnapshot(
    buildReportSnapshot({
      sale,
      marketEstimate: EXAMPLE_MARKET_ESTIMATE,
      activeComparables: { scopeLabel: "", sales: [] },
      cadastreParcels: [],
      dpeDiagnostics: [],
      urbanPlanningSignals: [],
      valuationBacktest: null,
      ceilingSnapshot: buildCeilingSnapshot(
        sale,
        EXAMPLE_MARKET_ESTIMATE,
        {},
        DEFAULT_OPEN_FEE_REGIMES,
      ),
      plan: buildPlanEntitlements("analyse"),
    }),
  ) as { analysis: { occupancyAnalysis: { status: string; evidence: { excerpt: string }[] } } };
  return analysis;
}

describe("nom reconnu grâce au champ où il est écrit", () => {
  it.each([
    [{ locataire: "Kylian DUVALLIER loué" }, "loué"],
    [{ occupation: { occupant: "MARTIN Paul bail" } }, "bail"],
    [{ locataire: "Kylian DUVALLIER" }, "Un particulier"],
  ])("%j : le nom ne sort pas du rapport", (blocks, excerpt) => {
    const analysis = readReport(blocks);
    expect(JSON.stringify(analysis)).not.toMatch(/Kylian|DUVALLIER|MARTIN|Paul/);
    expect(analysis.occupancyAnalysis.evidence.map((item) => item.excerpt)).toContain(excerpt);
  });

  it("un texte sans nom reste tel quel", () => {
    const analysis = readReport({ occupation: { locataire: "Bail de trois ans, loyer 500 €" } });
    expect(analysis.occupancyAnalysis.evidence.map((item) => item.excerpt)).toContain(
      "Bail de trois ans, loyer 500 €",
    );
  });
});

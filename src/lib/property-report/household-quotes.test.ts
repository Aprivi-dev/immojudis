import { describe, expect, it } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { buildOccupancyAnalysis } from "@/lib/occupation-analysis";
import type { SaleRisk } from "@/lib/types";
import { occupancyWithoutRiskQuotes, withoutHouseholdQuotes } from "./household-quotes";

const QUOTE = "Le logement est loué à un tiers suivant bail en cours.";
const risk = (risk_label: string): SaleRisk => ({
  risk_type: "legal",
  risk_label,
  severity: 4,
  evidence: QUOTE,
  evidence_json: { excerpt: QUOTE, document_label: "Procès-verbal descriptif" },
  occurrences: [
    {
      document_url: null,
      document_label: "Procès-verbal descriptif",
      document_type: "pv_descriptif",
      page_number: 3,
      excerpt: QUOTE,
      confidence: 0.9,
    },
  ],
});

describe("citations d'un rapport partagé ou exporté", () => {
  it.each(["occupation", "copropriété"])("%s : le point reste, sa phrase part", (label) => {
    const [kept] = withoutHouseholdQuotes([risk(label)]);
    expect(kept).toMatchObject({ risk_label: label, severity: 4 });
    expect(JSON.stringify(kept)).not.toContain(QUOTE);
    expect(kept.occurrences?.[0].page_number).toBe(3);
  });

  it("laisse les autres sujets tels quels", () => {
    expect(withoutHouseholdQuotes([risk("amiante")])).toEqual([risk("amiante")]);
    expect(withoutHouseholdQuotes(null)).toEqual([]);
  });

  it("l'analyse d'occupation garde le statut lu dans l'extrait, sans l'extrait", () => {
    const analysis = buildOccupancyAnalysis({
      ...EXAMPLE_SALE,
      occupancy_status: null,
      description: null,
      source_description: null,
      source_blocks: null,
      documents_rich: [],
      risks: [risk("occupation")],
    } as unknown as typeof EXAMPLE_SALE);
    expect(JSON.stringify(analysis)).toContain(QUOTE);
    const shown = occupancyWithoutRiskQuotes(analysis);
    expect(shown.status).toBe("rented");
    expect(JSON.stringify(shown)).not.toContain(QUOTE);
  });
});

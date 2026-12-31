import { describe, expect, it } from "vitest";
import { buildAuctionCostAnalysis } from "@/lib/auction-cost-analysis";
import { buildCadastralAnalysis } from "@/lib/cadastre-analysis";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import { buildLegalAttentionAnalysis } from "@/lib/legal-attention-analysis";
import { buildOccupancyAnalysis } from "@/lib/occupation-analysis";
import { computeAcquisitionCosts } from "@/lib/profitability";

describe("legal attention analysis", () => {
  it("prioritizes missing major legal documents before bidding", () => {
    const sale = {
      ...EXAMPLE_SALE,
      documents_rich: [],
      source_blocks: null,
      risks: [],
    };
    const analysis = buildLegalAttentionAnalysis({
      sale,
      documents: [],
      risks: [],
      cadastralAnalysis: buildCadastralAnalysis(sale),
      occupancyAnalysis: buildOccupancyAnalysis(sale),
      auctionCostAnalysis: buildAuctionCostAnalysis({
        sale,
        acquisition: computeAcquisitionCosts({ price: sale.starting_price_eur ?? 0 }),
      }),
      hasDiagnostics: false,
    });

    expect(analysis).toMatchObject({
      available: true,
      priority: "high",
      confidenceLabel: "Revue incomplète : pièces majeures manquantes",
    });
    expect(analysis.missingDocuments).toEqual(
      expect.arrayContaining([
        "Cahier des conditions",
        "PV descriptif ou constat",
        "Diagnostics techniques",
        "Plan ou référence cadastrale",
      ]),
    );
    expect(analysis.summary).toMatch(
      /^\d+ points de revue · \d+ prioritaires? · .*\d+ pièces manquantes\.$/,
    );
  });

  // Relecture juridique du 13/11/2026 : un occupant sans droit ni titre peut demander une
  // procédure distincte, le point reste prioritaire ; un bien occupé autrement est de priorité moyenne.
  it.each([
    ["squatted", "high", "Occupation sans droit ni titre signalée"],
    ["owner_occupied", "medium", "Anticiper délai de libération"],
    ["occupied", "medium", "Anticiper délai de libération"],
  ])(
    "sets the occupation item of a %s sale to %s priority",
    (occupancy_status, priority, reason) => {
      const sale = {
        ...EXAMPLE_SALE,
        occupancy_status,
        description: "Appartement.",
        source_description: null,
        llm_display_description: null,
        about_description: null,
        investment_summary: null,
        risk_notes: null,
        source_blocks: {},
        source_blocks_by_source: {},
        documents_rich: [],
        risks: [],
      };
      const analysis = buildLegalAttentionAnalysis({
        sale,
        documents: [],
        risks: [],
        cadastralAnalysis: buildCadastralAnalysis(sale),
        occupancyAnalysis: buildOccupancyAnalysis(sale),
        auctionCostAnalysis: buildAuctionCostAnalysis({
          sale,
          acquisition: computeAcquisitionCosts({ price: sale.starting_price_eur ?? 0 }),
        }),
        hasDiagnostics: false,
      });
      const item = analysis.items.find((entry) => entry.key === "occupation_risk");
      expect(item?.priority).toBe(priority);
      expect(item?.reason).toContain(reason);
    },
  );

  it("nomme la pièce d'un risque par son libellé, jamais par son nom de fichier", () => {
    const [risk] = EXAMPLE_SALE.risks ?? [];
    const occurrence = {
      ...risk.occurrences?.[0],
      document_label: "PV_Testeur_Jean.pdf",
      document_url: "https://example.test/pieces/PV_Testeur_Jean.pdf",
    };
    const risks = [{ ...risk, occurrences: [occurrence] }] as typeof EXAMPLE_SALE.risks;
    const analysis = buildLegalAttentionAnalysis({
      sale: EXAMPLE_SALE,
      documents: [],
      risks: risks ?? [],
      cadastralAnalysis: buildCadastralAnalysis(EXAMPLE_SALE),
      occupancyAnalysis: buildOccupancyAnalysis(EXAMPLE_SALE),
      auctionCostAnalysis: buildAuctionCostAnalysis({
        sale: EXAMPLE_SALE,
        acquisition: computeAcquisitionCosts({ price: EXAMPLE_SALE.starting_price_eur ?? 0 }),
      }),
      hasDiagnostics: true,
    });

    const item = analysis.items.find(({ key }) => key === `risk_${risk.risk_type}`);
    expect(item?.source).toBe("Pièce jointe");
  });

  it("turns sourced risks into prioritized legal attention items", () => {
    const sale = {
      ...EXAMPLE_SALE,
      risks: [
        {
          risk_type: "servitude_access",
          risk_label: "Servitude d'accès à vérifier",
          severity: 3,
          evidence: "Servitude mentionnée dans le cahier des conditions.",
          occurrences: [
            {
              document_label: "Cahier des conditions",
              document_type: "cahier_conditions_vente",
              document_url: "/cahier.pdf",
              excerpt: "Servitude de passage à confirmer.",
              page_number: 8,
              confidence: 0.82,
            },
          ],
        },
      ],
    };
    const analysis = buildLegalAttentionAnalysis({
      sale,
      documents: sale.documents_rich ?? [],
      risks: sale.risks ?? [],
      cadastralAnalysis: buildCadastralAnalysis(sale),
      occupancyAnalysis: buildOccupancyAnalysis(sale),
      auctionCostAnalysis: buildAuctionCostAnalysis({
        sale,
        acquisition: computeAcquisitionCosts({ price: sale.starting_price_eur ?? 0 }),
      }),
      hasDiagnostics: true,
    });

    expect(analysis.priority).toBe("high");
    expect(analysis.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          key: "risk_servitude_access",
          priority: "high",
          source: "Cahier des conditions",
          action: "Contrôler l'impact sur usage, accès et revente.",
        }),
      ]),
    );
  });

  it("garde chaque risque relevé, même quand plusieurs sont de la même famille", () => {
    const labels = ["amiante", "termites", "plomb", "travaux", "servitude", "bail", "indivision"];
    const risks = [...labels, "termites"].map((risk_label, index) => ({
      risk_type: labels.indexOf(risk_label) < 4 ? "physical" : "legal",
      risk_label,
      // Le doublon, dernier, est plus grave que le premier relevé de « termites ».
      severity: index === labels.length ? 3 : 1,
      evidence: `Mention « ${risk_label} » n° ${index}.`,
    })) as NonNullable<typeof EXAMPLE_SALE.risks>;
    const { items } = buildLegalAttentionAnalysis({
      sale: EXAMPLE_SALE,
      documents: [],
      risks,
      cadastralAnalysis: buildCadastralAnalysis(EXAMPLE_SALE),
      occupancyAnalysis: buildOccupancyAnalysis(EXAMPLE_SALE),
      auctionCostAnalysis: buildAuctionCostAnalysis({
        sale: EXAMPLE_SALE,
        acquisition: computeAcquisitionCosts({ price: EXAMPLE_SALE.starting_price_eur ?? 0 }),
      }),
      hasDiagnostics: false,
    });

    const found = items.filter(({ key }) => key.startsWith("risk_"));
    expect(found.map(({ label }) => label).sort()).toEqual([...labels].sort());
    expect(found.find(({ label }) => label === "termites")).toMatchObject({
      priority: "high",
      reason: "Mention « termites » n° 7.",
    });
  });

  it("keeps completed files in review mode when operational checks remain", () => {
    const sale = {
      ...EXAMPLE_SALE,
      occupancy_status: "free",
      source_blocks: {
        cadastral_section: "AB",
        numero_parcelle: "123",
        consignation: 9_200,
        dpe_classe: "D",
      },
    };
    const analysis = buildLegalAttentionAnalysis({
      sale,
      documents: sale.documents_rich ?? [],
      risks: [],
      cadastralAnalysis: buildCadastralAnalysis(sale),
      occupancyAnalysis: buildOccupancyAnalysis(sale),
      auctionCostAnalysis: buildAuctionCostAnalysis({
        sale,
        acquisition: computeAcquisitionCosts({ price: sale.starting_price_eur ?? 0 }),
      }),
      hasDiagnostics: true,
    });

    expect(analysis.available).toBe(true);
    expect(analysis.missingDocuments).toEqual([]);
    expect(analysis.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: "conditions_review" }),
        expect.objectContaining({ key: "cadastre_confirm" }),
      ]),
    );
    expect(analysis.disclaimer).toContain("ne constitue pas un avis juridique");
    expect(analysis.disclaimer).toContain("par les pièces officielles ou un avocat ;");
  });
});

describe("pièces manquantes du dossier", () => {
  const missing = (label: string) =>
    buildLegalAttentionAnalysis({
      sale: EXAMPLE_SALE,
      documents: [{ url: "https://docs.test/piece.pdf", label, type: "pdf" }] as NonNullable<
        typeof EXAMPLE_SALE.documents_rich
      >,
      risks: [],
      cadastralAnalysis: buildCadastralAnalysis(EXAMPLE_SALE),
      occupancyAnalysis: buildOccupancyAnalysis(EXAMPLE_SALE),
      auctionCostAnalysis: buildAuctionCostAnalysis({ sale: EXAMPLE_SALE, acquisition: null }),
      hasDiagnostics: true,
    }).missingDocuments.filter((name) => /Cahier|PV/.test(name));

  const CONDITIONS = "Cahier des conditions";
  const PV = "PV descriptif ou constat";

  it.each([
    ["PV d'assemblée générale", [CONDITIONS, PV]],
    ["Conditions de visite", [CONDITIONS, PV]],
    ["Relevé des charges", [CONDITIONS, PV]],
    ["CCV.pdf", [PV]],
    ["Cahier des conditions de vente", [PV]],
    ["PV descriptif", [CONDITIONS]],
    ["Constat de commissaire de justice", [CONDITIONS]],
  ])("avec « %s »", (label, expected) => {
    expect(missing(label)).toEqual(expected);
  });
});

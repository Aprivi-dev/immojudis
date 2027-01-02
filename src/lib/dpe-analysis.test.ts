import { describe, expect, it } from "vitest";
import { buildDpeAnalysis } from "@/lib/dpe-analysis";
import { EXAMPLE_SALE } from "@/lib/example-sale";

describe("DPE analysis", () => {
  it("keeps technical provenance separate from the readable evidence excerpt", () => {
    const analysis = buildDpeAnalysis({
      ...EXAMPLE_SALE,
      source_blocks: {
        sale_procedure: {
          verification: { case_sources: [{ label: "Diagnostics techniques.pdf" }] },
        },
      },
      source_blocks_by_source: {},
      documents_rich: [],
      risks: [],
    });
    expect(analysis.evidence).toContainEqual(
      expect.objectContaining({
        excerpt: "Diagnostics techniques.pdf",
        sourceField: "sale_procedure.verification.case_sources[0].label",
      }),
    );
    expect(analysis.evidence.every((item) => !item.excerpt.includes("sale_procedure"))).toBe(true);
    expect(analysis.class).toBeNull();
  });
  it("does not label a building letter in a source page as an energy rating", () => {
    const analysis = buildDpeAnalysis({
      ...EXAMPLE_SALE,
      source_blocks: {
        page_text: "Appartement à Toulouse, bâtiment A. Diagnostics techniques disponibles.",
      },
      source_blocks_by_source: {},
      documents_rich: [],
      risks: [],
    });
    expect(analysis.class).toBeNull();
    expect(analysis.impactLevel).toBe("unknown");
    expect(analysis.renovationPriority).toBe("unknown");
    expect(analysis.evidence.every((item) => item.label === "Indice diagnostic")).toBe(true);
  });

  it("presents an ADEME-only diagnostic as matched by address, not as the property's own", () => {
    const analysis = buildDpeAnalysis(
      {
        ...EXAMPLE_SALE,
        source_blocks: null,
        risks: [],
      },
      [
        {
          diagnosticNumber: "2133E0178774F",
          dpeClass: "E",
          gesClass: "C",
          establishedAt: "2025-05-10",
          validUntil: "2035-05-09",
          propertyType: "maison",
          surfaceM2: 82.4,
          energyConsumptionKwhM2Year: 294.2,
          emissionsKgCo2M2Year: 42,
          confidence: 0.92,
          sourceApi: "ADEME DPE Open Data",
        },
      ],
    );

    expect(analysis).toMatchObject({
      available: true,
      class: "E",
      gesClass: "C",
      status: "known",
      confidence: "medium",
      confidenceLabel: "Classe DPE détectée à confirmer",
      notice:
        "DPE rapproché par adresse (base ADEME) : il peut concerner un autre logement de l’immeuble.",
      source: "ademe",
      diagnostic: {
        diagnosticNumber: "2133E0178774F",
      },
    });
    expect(analysis.evidence[0]).toMatchObject({
      source: "ADEME DPE Open Data",
      excerpt: "Diagnostic 2133E0178774F · DPE E",
    });
  });

  it("keeps the listing class when ADEME disagrees, and states the gap", () => {
    const analysis = buildDpeAnalysis(
      { ...EXAMPLE_SALE, source_blocks: { dpe_classe: "F" }, risks: [] },
      [
        {
          diagnosticNumber: "2133E0178774F",
          dpeClass: "C",
          gesClass: "B",
          establishedAt: "2025-05-10",
          validUntil: "2035-05-09",
          propertyType: "appartement",
          surfaceM2: 41,
          energyConsumptionKwhM2Year: 120,
          emissionsKgCo2M2Year: 12,
          confidence: 0.95,
          sourceApi: "ADEME DPE Open Data",
        },
      ],
    );

    expect(analysis).toMatchObject({
      class: "F",
      gesClass: null,
      source: "source_blocks",
      confidenceLabel: "Classe DPE structurée",
      diagnostic: null,
      notice: "L’annonce indique DPE F ; la base ADEME indique DPE C pour cette adresse.",
    });
    expect(analysis.evidence[0]).toMatchObject({ source: "Données source", excerpt: "DPE F" });
  });

  it("keeps the class written in the file before the ADEME one, and states the gap", () => {
    const ademe = {
      diagnosticNumber: "2133E0178774F",
      dpeClass: "C" as const,
      gesClass: "B" as const,
      establishedAt: "2025-05-10",
      validUntil: "2035-05-09",
      propertyType: "appartement",
      surfaceM2: 41,
      energyConsumptionKwhM2Year: null,
      emissionsKgCo2M2Year: null,
      confidence: 0.8,
      sourceApi: null,
    };
    const sale = {
      ...EXAMPLE_SALE,
      source_blocks: { page_text: "Le DPE F est annexé au cahier." },
      source_blocks_by_source: {},
      documents_rich: [],
      risks: [],
    };
    expect(buildDpeAnalysis(sale, [ademe])).toMatchObject({
      class: "F",
      gesClass: null,
      source: "source_blocks",
      confidenceLabel: "Classe DPE détectée à confirmer",
      diagnostic: null,
      notice: "Le dossier indique DPE F ; la base ADEME indique DPE C pour cette adresse.",
    });
  });

  it.each([
    "Logement de classe énergie G : interdit à la location en 2025.",
    "Le DPE F est annexé au cahier.",
  ])("ne lit jamais la classe dans l'extrait d'un risque : « %s »", (evidence) => {
    const analysis = buildDpeAnalysis({
      ...EXAMPLE_SALE,
      source_blocks: null,
      source_blocks_by_source: {},
      documents_rich: [],
      risks: [{ risk_type: "physical", risk_label: "DPE", severity: 1, evidence }],
    });
    expect(analysis).toMatchObject({ class: null, source: null, renovationPriority: "unknown" });
    expect(new Set(analysis.evidence.map(({ label }) => label))).toEqual(
      new Set(["Indice diagnostic"]),
    );
  });

  it("builds a high-confidence analysis from structured DPE source data", () => {
    const analysis = buildDpeAnalysis({
      ...EXAMPLE_SALE,
      source_blocks: {
        dpe_classe: "F",
      },
      risks: [],
    });

    expect(analysis).toMatchObject({
      available: true,
      class: "F",
      status: "known",
      confidence: "high",
      impactLevel: "risk",
      renovationPriority: "high",
    });
    expect(analysis.nextActions).toEqual(
      expect.arrayContaining([
        "Chiffrer un scénario de rénovation énergétique avant de fixer l’enchère plafond.",
      ]),
    );
  });

  it("marks diagnostic documents as DPE to read when no class is structured", () => {
    const analysis = buildDpeAnalysis({
      ...EXAMPLE_SALE,
      source_blocks: null,
      risks: [],
      documents_rich: [
        {
          url: "/diagnostics.pdf",
          label: "Diagnostics techniques",
          type: "diagnostics_techniques",
          document_type: "diagnostics_techniques",
          extraction_status: "downloaded",
        },
      ],
    });

    expect(analysis).toMatchObject({
      available: true,
      class: null,
      status: "document_to_read",
      confidenceLabel: "Diagnostic repéré, classe à lire",
      source: "documents",
    });
  });

  it("uses risk evidence as a low-confidence diagnostic signal", () => {
    const analysis = buildDpeAnalysis({
      ...EXAMPLE_SALE,
      source_blocks: null,
      documents_rich: [],
      risks: [
        {
          risk_type: "physical",
          risk_label: "travaux",
          severity: 4,
          evidence:
            "Le diagnostic mentionne une ventilation insuffisante et une isolation à reprendre.",
        },
      ],
    });

    expect(analysis).toMatchObject({
      available: true,
      status: "risk_evidence",
      confidence: "low",
      impactLevel: "unknown",
    });
    expect(analysis.evidence[0]).toMatchObject({
      label: "Indice diagnostic",
      source: "Preuves de risques",
    });
  });
});

describe("nombre d'indices", () => {
  it.each([
    [["DPE classe D."], /^DPE D · impact énergétique neutre · 1 indice dans les sources\.$/],
    [
      ["DPE classe D.", "Diagnostic amiante annexé."],
      /^DPE D · impact énergétique neutre · [2-9] indices dans les sources\.$/,
    ],
  ])("%j", (texts, summary) => {
    const analysis = buildDpeAnalysis({
      ...EXAMPLE_SALE,
      description: null,
      source_description: null,
      llm_display_description: null,
      about_description: null,
      investment_summary: null,
      risk_notes: null,
      source_blocks: Object.fromEntries(texts.map((text, index) => [`bloc_${index}`, text])),
      source_blocks_by_source: {},
      documents_rich: [],
      score_factors: [],
      risks: [],
    });
    expect(analysis.summary).toMatch(summary);
  });
});

describe("texte montré", () => {
  it("nomme la pièce et le champ, sans type ni chemin", () => {
    const { evidence } = buildDpeAnalysis({
      ...EXAMPLE_SALE,
      source_blocks: { dpe_classe: "D" },
      source_blocks_by_source: { "licitor:primary": { dpe_classe: "D" } },
      documents_rich: [
        {
          url: null,
          label: "Diagnostics - exemple",
          type: "diagnostics_techniques",
          document_type: "diagnostics_techniques",
        },
      ] as never,
      risks: [],
    });
    expect(evidence.map(({ source, excerpt }) => `${source} | ${excerpt}`)).toEqual(
      expect.arrayContaining([
        "Données source | Classe DPE : D",
        "Données source Licitor | Classe DPE : D",
        "Pièces du dossier | Diagnostics - exemple",
      ]),
    );
  });
});

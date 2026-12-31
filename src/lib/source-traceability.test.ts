import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import type { MarketEstimate } from "@/lib/market.server";
import { buildReportTraceability } from "@/lib/source-traceability";

const MARKET_ESTIMATE: MarketEstimate = {
  source: "DVF Cerema",
  yearsBack: 3,
  areaKind: "urban",
  commune: "Bordeaux",
  medianPricePerM2: 2_000,
  p25PricePerM2: 1_800,
  p75PricePerM2: 2_300,
  minPricePerM2: 1_500,
  maxPricePerM2: 2_800,
  sampleSize: 12,
  parcelSampleSize: 0,
  totalNearbySampleSize: 16,
  outliersRemoved: 1,
  radiusM: 900,
  qualityScore: 76,
  qualityLabel: "correcte",
  qualityWarnings: [],
  comparableMode: "surface_matched",
  surfaceMinM2: 56,
  surfaceMaxM2: 104,
  deviationPct: null,
  addressHistory: [],
  recentTransactions: [],
};

describe("source traceability", () => {
  it("preserves the complete document inventory after deduplicating identical URLs", () => {
    const documents = Array.from({ length: 20 }, (_, index) => ({
      url: `https://example.test/document-${index}.pdf`,
      label: `Pièce ${index}`,
      type: "pdf",
      extraction_status: null,
    }));
    const result = buildReportTraceability({
      sale: {
        ...EXAMPLE_SALE,
        documents_rich: [documents[0], ...documents],
        documents: [],
        sale_procedure: null,
        source_blocks: null,
        source_blocks_by_source: null,
      },
      marketEstimate: null,
    });
    const entries = result.entries.filter((entry) => entry.kind === "judicial_document");
    expect(entries).toHaveLength(20);
    expect(entries.at(-1)?.url).toBe(documents[19].url);
    expect(entries.filter((entry) => entry.url === documents[0].url)).toHaveLength(1);
  });

  it("builds a report manifest from listing, documents, risk evidence and market sources", () => {
    const traceability = buildReportTraceability({
      sale: {
        ...EXAMPLE_SALE,
        source_urls: ["/ressources", "https://example.test/vente/demo"],
        documents_rich: (EXAMPLE_SALE.documents_rich ?? []).map((document, index) => ({
          ...document,
          url: `https://example.test/piece-${index}.pdf`,
        })),
      },
      marketEstimate: MARKET_ESTIMATE,
      generatedAt: "2026-07-06T10:00:00.000Z",
    });

    expect(traceability.generatedAt).toBe("2026-07-06T10:00:00.000Z");
    expect(traceability.entries.map((entry) => entry.kind)).toEqual(
      expect.arrayContaining([
        "judicial_listing",
        "judicial_document",
        "surface_evidence",
        "risk_evidence",
        "market_estimate",
      ]),
    );
    expect(
      traceability.entries.some((entry) => entry.url === "https://example.test/vente/demo"),
    ).toBe(true);
    expect(traceability.entries.some((entry) => entry.label.includes("PV descriptif"))).toBe(true);
    expect(traceability.limitations.join(" ")).toContain("Aucun rendement");
    expect(traceability.complianceNotice).toContain("sans promesse de gain");
    expect(traceability.complianceNotice).toContain(
      "et consultez votre avocat ou votre notaire avant toute enchère.",
    );
  });

  it("dit le motif d'une vente refusée, pas une localisation ou une surface manquante", () => {
    const { limitations } = buildReportTraceability({
      sale: EXAMPLE_SALE,
      marketEstimate: null,
      marketRefusal: "l’annonce mentionne une nue-propriété",
    });
    expect(limitations).toContain(
      "L'estimation de marché n'est pas calculée : l’annonce mentionne une nue-propriété.",
    );
    expect(limitations.join(" ")).not.toContain("faute de localisation");
  });

  it("adds explicit limitations when the market estimate or structured evidence is missing", () => {
    const traceability = buildReportTraceability({
      sale: {
        ...EXAMPLE_SALE,
        surface_evidence: null,
        risks: null,
      },
      marketEstimate: null,
      generatedAt: "2026-07-06T10:00:00.000Z",
    });

    expect(traceability.limitations).toEqual(
      expect.arrayContaining([
        "L'estimation de marché n'a pas pu être calculée, faute de localisation ou de surface exploitable.",
        "La surface retenue n'est pas encore rattachée à une preuve structurée.",
        "Ce rapport ne contient aucun risque relevé automatiquement dans les pièces. Cela ne veut pas dire qu’il n’y en a pas : la lecture complète des pièces reste indispensable.",
      ]),
    );
  });

  it.each([
    ["extracted", "Texte lu"],
    ["partial", "Texte lu en partie"],
    ["incomplete", "Texte lu en partie"],
    ["pending", "Lecture à venir"],
    ["failed", "Texte non lu"],
    ["empty", "Texte non lu"],
    ["demo", "Pièce référencée"],
    [null, "Pièce référencée"],
  ])("dit en français une pièce de type et de statut codés (%s)", (extraction_status, status) => {
    const { entries } = buildReportTraceability({
      sale: {
        ...EXAMPLE_SALE,
        source_blocks: null,
        documents: [],
        documents_rich: [
          {
            url: "https://example.test/a.pdf",
            label: "Cahier",
            type: "cahier_conditions_vente",
            extraction_status,
          },
        ] as never,
      },
      marketEstimate: MARKET_ESTIMATE,
    });
    expect(entries.find((entry) => entry.kind === "judicial_document")).toMatchObject({
      label: "Cahier",
      sourceName: "Cahier des conditions",
      confidenceLabel: status,
    });
    expect(entries.find((entry) => entry.kind === "surface_evidence")?.sourceName).toBe(
      "PV descriptif",
    );
    expect(entries.find((entry) => entry.kind === "market_estimate")?.detail).toBe(
      "12 comparables, rayon 900 m, surfaces comparables.",
    );
  });

  it("n'écrit aucun mot sans ses accents", () => {
    const source = readFileSync(join(__dirname, "source-traceability.ts"), "utf8");
    expect(source).not.toMatch(
      /\b(?:rattache|rattachee|etre|recoupe|recoupes|pieces|energetique|geocode|geocodee|collectee|decision|complementaire|caracteres|metre|erronnee|confronte|qualifie|chiffre|marche|references|qualites|defauts|annees|analysees|donnees|echantillon|structuree|calculee|etabli)\b(?=[^"`\n]* [^"`\n]*["`])/i,
    );
  });

  it("tracks structured cadastral parcels as report sources", () => {
    const traceability = buildReportTraceability({
      sale: EXAMPLE_SALE,
      marketEstimate: null,
      cadastreParcels: [
        {
          parcelKey: "33063-AB-0123",
          parcelId: "33063000AB0123",
          codeInsee: "33063",
          department: "33",
          city: "Bordeaux",
          section: "AB",
          parcelNumber: "0123",
          surfaceM2: 480,
          centroidLat: 44.8378,
          centroidLng: -0.5792,
          matchKind: "point_intersection",
          confidence: 0.88,
          sourceApi: "API Carto Cadastre",
        },
      ],
      generatedAt: "2026-07-06T10:00:00.000Z",
    });

    expect(traceability.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "cadastral_context",
          label: "Parcelle cadastrale",
          sourceName: "API Carto Cadastre",
          confidenceLabel: "88%",
        }),
      ]),
    );
  });

  it("tracks ADEME DPE diagnostics as report sources", () => {
    const traceability = buildReportTraceability({
      sale: EXAMPLE_SALE,
      marketEstimate: null,
      dpeDiagnostics: [
        {
          diagnosticNumber: "2133E0178774F",
          dpeClass: "E",
          gesClass: "C",
          establishedAt: "2025-05-10",
          validUntil: "2035-05-09",
          propertyType: "maison",
          address: "10 Rue Exemple 33000 Bordeaux",
          city: "Bordeaux",
          postalCode: "33000",
          inseeCode: "33063",
          department: "33",
          surfaceM2: 82.4,
          energyConsumptionKwhM2Year: 294.2,
          emissionsKgCo2M2Year: 42,
          latitude: 44.8378,
          longitude: -0.5792,
          matchKind: "geo_distance",
          confidence: 0.92,
          sourceApi: "ADEME DPE Open Data",
        },
      ],
      generatedAt: "2026-07-06T10:00:00.000Z",
    });

    expect(traceability.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "dpe_context",
          label: "Diagnostic DPE",
          sourceName: "ADEME DPE Open Data",
          confidenceLabel: "92%",
        }),
      ]),
    );
  });

  it("tracks structured urban planning signals as report sources", () => {
    const traceability = buildReportTraceability({
      sale: EXAMPLE_SALE,
      marketEstimate: null,
      urbanPlanningSignals: [
        {
          signalKey: "servitude_123",
          signalKind: "servitude",
          label: "Servitudes et accès",
          status: "documented",
          priority: "high",
          sourceName: "Cahier des conditions",
          sourceKind: "pdf",
          documentUrl: "/cahier.pdf",
          documentLabel: "Cahier des conditions",
          documentType: "cahier_conditions_vente",
          pageNumber: 8,
          excerpt: "Servitude de passage à qualifier.",
          action: "Qualifier l'impact sur l'accès, l'usage, les travaux et la revente.",
          confidence: 0.91,
          updatedAt: "2026-07-06T10:00:00.000Z",
        },
      ],
      generatedAt: "2026-07-06T10:00:00.000Z",
    });

    expect(traceability.entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "urban_planning_context",
          label: "Servitudes et accès",
          sourceName: "Cahier des conditions",
          confidenceLabel: "91%",
        }),
      ]),
    );
  });
});

describe("source de l'estimation", () => {
  it.each([
    [1, "1 comparable, rayon 900 m"],
    [12, "12 comparables, rayon 900 m"],
  ])("%i vente : %s", (sampleSize, detail) => {
    const { entries } = buildReportTraceability({
      sale: EXAMPLE_SALE,
      marketEstimate: { ...MARKET_ESTIMATE, sampleSize },
    });
    expect(entries.find((entry) => entry.kind === "market_estimate")?.detail).toContain(detail);
  });
});

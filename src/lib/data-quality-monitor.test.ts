import { describe, expect, it } from "vitest";
import { buildDataQualityReport, DATA_QUALITY_SALE_COLUMNS } from "@/lib/data-quality-monitor";
import type { AuctionSale } from "@/lib/types";

const NOW = new Date("2026-07-06T08:00:00.000Z");

describe("data quality monitor", () => {
  it("keeps the full scan projection limited to fields used by quality metrics", () => {
    expect(new Set(DATA_QUALITY_SALE_COLUMNS).size).toBe(DATA_QUALITY_SALE_COLUMNS.length);
    expect(DATA_QUALITY_SALE_COLUMNS).toEqual(
      expect.arrayContaining([
        "sale_procedure",
        "sale_verification_status",
        "id",
        "title",
        "property_type",
        "starting_price_eur",
        "sale_date",
        "latitude",
        "longitude",
        "occupancy_status",
        "app_surface_m2",
        "habitable_surface_m2",
        "carrez_surface_m2",
        "rooms_count",
        "score_confidence",
        "risks",
        "documents",
        "documents_rich",
        "source_blocks",
        "status",
        "updated_at",
      ]),
    );
    for (const omittedColumn of [
      "source_checks",
      "source_conflicts",
      "analysis_status",
      "source_presence",
      "description",
      "source_description",
      "llm_display_description",
      "about_description",
      "visit_dates",
      "media",
      "score_factors",
      "source_blocks_by_source",
      "quality_flags",
    ]) {
      expect(DATA_QUALITY_SALE_COLUMNS).not.toContain(omittedColumn);
    }
  });

  it("keeps every report metric unchanged when unused sale fields are removed", () => {
    const richStudioSale = saleFixture({
      id: "rich-studio",
      title: "Studio avec plan cadastral",
      property_type: "studio",
      app_surface_m2: null,
      habitable_surface_m2: null,
      carrez_surface_m2: null,
      rooms_count: null,
      occupancy_status: "vacant",
      score_confidence: 0.82,
      risk_notes: "Parcelle cadastrale AB 123 à vérifier.",
      source_blocks: { dpe_classe: "C", parcelle: "AB 123" },
      documents_rich: [
        {
          url: "https://example.test/cahier.pdf",
          label: "Cahier des conditions",
          type: "conditions",
          extraction_status: "completed",
        },
        {
          url: "https://example.test/dpe.pdf",
          label: "Diagnostic DPE",
          type: "diagnostic",
          extraction_status: "completed",
        },
        {
          url: "https://example.test/cadastre.pdf",
          label: "Plan cadastral",
          type: "cadastre",
          extraction_status: "completed",
        },
      ],
      risks: [
        {
          risk_type: "servitude_access",
          risk_label: "Servitude d'accès à vérifier",
          severity: 3,
          evidence: "Servitude mentionnée dans le cahier des conditions.",
          occurrences: [
            {
              document_url: "https://example.test/cahier.pdf",
              document_label: "Cahier des conditions",
              document_type: "conditions",
              page_number: 8,
              excerpt: "Servitude de passage à confirmer.",
              confidence: 0.82,
            },
          ],
        },
      ],
    });
    const projectedStudioSale = Object.fromEntries(
      DATA_QUALITY_SALE_COLUMNS.map((column) => [column, richStudioSale[column]]),
    ) as unknown as AuctionSale;
    const reportOptions = {
      runs: [{ status: "succeeded", finished_at: "2026-07-06T06:00:00.000Z" }],
      now: NOW,
      adminEmail: "admin@example.test",
    };

    expect(buildDataQualityReport({ sales: [projectedStudioSale], ...reportOptions })).toEqual(
      buildDataQualityReport({ sales: [richStudioSale], ...reportOptions }),
    );
  });

  it("builds twelve compact priorities in date order without mutating or exposing full sale payloads", () => {
    const sales = Array.from({ length: 15 }, (_, index) =>
      saleFixture({
        id: `weak-${String(index).padStart(2, "0")}`,
        sale_date: "2026-08-01T08:00:00Z",
        score_confidence: 0.2,
        description: "Long source payload",
        documents_rich: [],
      }),
    ).reverse();
    sales.push(saleFixture({ id: "undated", sale_date: null, score_confidence: 0.1 }));
    const originalIds = sales.map((sale) => sale.id);
    const report = buildDataQualityReport({ sales, now: NOW });
    expect(report.prioritySales.map((sale) => sale.id)).toEqual(
      Array.from({ length: 12 }, (_, index) => `weak-${String(index).padStart(2, "0")}`),
    );
    expect(report.prioritySales[0].flags).toEqual([
      "confiance faible",
      "documents manquants",
      "occupation",
    ]);
    expect(report.prioritySales[0]).not.toHaveProperty("description");
    expect(report.prioritySales[0]).not.toHaveProperty("documents_rich");
    expect(sales.map((sale) => sale.id)).toEqual(originalIds);
  });

  it("limits priority inspection to the first 500 dated sales while metrics cover the whole catalogue", () => {
    const sales = Array.from({ length: 500 }, (_, index) =>
      saleFixture({
        id: `healthy-${index}`,
        sale_date: "2026-08-01T08:00:00Z",
        score_confidence: 0.8,
        occupancy_status: "vacant",
      }),
    );
    sales.push(
      saleFixture({ id: "later-weak", sale_date: "2026-09-01T08:00:00Z", score_confidence: 0.1 }),
    );
    const report = buildDataQualityReport({ sales, now: NOW });
    expect(report.sampleSize).toBe(501);
    expect(report.prioritySales).toEqual([]);
  });

  it("distinguishes missing documents from unenriched documents and uses the report surface rules", () => {
    const sale = saleFixture({
      score_confidence: 0.8,
      occupancy_status: "vacant",
      app_surface_m2: null,
      habitable_surface_m2: 72,
      documents_rich: [],
      documents: ["https://example.test/conditions.pdf"],
    });
    const report = buildDataQualityReport({ sales: [sale], now: NOW });
    expect(report.prioritySales[0].flags).toEqual(["documents non enrichis"]);
  });

  it("marks product capabilities healthy when sales have the required enrichment", () => {
    const sales = [
      saleFixture({
        id: "sale-1",
        primary_source: "avoventes",
        documents_rich: [
          {
            url: "https://example.test/cahier.pdf",
            label: "Cahier des conditions",
            type: "conditions",
            extraction_status: "completed",
          },
          {
            url: "https://example.test/dpe.pdf",
            label: "Diagnostic DPE",
            type: "diagnostic",
            extraction_status: "completed",
          },
          {
            url: "https://example.test/cadastre.pdf",
            label: "Plan cadastral",
            type: "cadastre",
            extraction_status: "completed",
          },
        ],
        source_blocks: { dpe_classe: "C" },
      }),
      saleFixture({
        id: "sale-2",
        primary_source: "info_encheres",
        city: "Bordeaux",
        department: "33",
        source_blocks: { parcelle: "AB 123", dpe_classe: "D" },
      }),
    ];

    const report = buildDataQualityReport({
      sales,
      runs: [{ status: "succeeded", finished_at: "2026-07-06T06:00:00.000Z" }],
      now: NOW,
    });

    expect(report.overallStatus).toBe("healthy");
    expect(report.freshness).toMatchObject({
      freshnessStatus: "healthy",
      activeSales: 2,
      staleActiveSales: 0,
      hoursSinceLastSuccessfulRun: 2,
    });
    expect(metric(report.capabilities, "opportunity_report")).toMatchObject({
      pct: 100,
      status: "healthy",
    });
    expect(metric(report.fields, "cadastre")).toMatchObject({
      pct: 100,
      status: "healthy",
    });
    expect(metric(report.fields, "sale_procedure")).toMatchObject({
      pct: 100,
      status: "healthy",
    });
    expect(report.sourceCoverage).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: "avoventes", count: 1 }),
        expect.objectContaining({ source: "info_encheres", count: 1 }),
      ]),
    );
  });

  it("surfaces priority gaps when enrichment needed by paid features is missing", () => {
    const report = buildDataQualityReport({
      sales: [
        saleFixture({
          id: "sale-missing",
          latitude: null,
          longitude: null,
          app_surface_m2: null,
          habitable_surface_m2: null,
          carrez_surface_m2: null,
          documents_rich: [],
          documents: null,
          source_blocks: {},
          llm_display_description: null,
          updated_at: "2026-06-01T08:00:00.000Z",
        }),
      ],
      runs: [{ status: "failed", finished_at: "2026-07-01T08:00:00.000Z" }],
      now: NOW,
    });

    expect(report.overallStatus).toBe("critical");
    expect(report.freshness).toMatchObject({
      freshnessStatus: "critical",
      staleActiveSales: 1,
    });
    expect(metric(report.capabilities, "market_estimate")).toMatchObject({
      pct: 0,
      status: "critical",
    });
    expect(report.priorityGaps.map((gap) => gap.key)).toContain("market_estimate");
    expect(report.sourceCoverage[0]).toMatchObject({
      missingLocation: 1,
      missingSurface: 1,
      missingDocuments: 1,
    });
  });

  it("names the location metric after what it counts: a latitude and a longitude, whatever their source", () => {
    const report = buildDataQualityReport({
      sales: [
        saleFixture({ id: "source-point", source_blocks: null }),
        saleFixture({ id: "no-point", latitude: null }),
      ],
      runs: [],
      now: NOW,
    });

    expect(metric(report.fields, "location")).toMatchObject({
      label: "Latitude et longitude renseignées",
      pct: 50,
    });
  });

  it("no longer tracks the AI display summary, which the pipeline stopped producing", () => {
    const report = buildDataQualityReport({
      sales: [
        saleFixture({
          id: "sale-without-ai-summary",
          llm_display_description: null,
          about_description: null,
          score_confidence: 0.8,
          occupancy_status: "vacant",
        }),
      ],
      runs: [{ status: "succeeded", finished_at: "2026-07-06T06:00:00.000Z" }],
      now: NOW,
    });

    expect(report.fields.map((field) => field.key)).not.toContain("ai_description");
    expect(report.priorityGaps.map((gap) => gap.key)).not.toContain("ai_description");
    expect(report.sourceCoverage[0]).not.toHaveProperty("missingAiDescription");
    expect(report.sourceCoverage[0].weakCount).toBe(0);
    expect(report.prioritySales).toEqual([]);
  });

  it("no longer measures the withdrawn third-party API feed", () => {
    const report = buildDataQualityReport({
      sales: [saleFixture({ tribunal: null, tribunal_code: null, tribunal_name: null })],
      now: NOW,
    });

    expect(report.capabilities.map((capability) => capability.key)).not.toContain(
      "investor_api_feed",
    );
    expect(report.priorityGaps.map((gap) => gap.key)).not.toContain("investor_api_feed");
  });
});

function metric<T extends { key: string }>(items: T[], key: string): T {
  const item = items.find((candidate) => candidate.key === key);
  if (!item) throw new Error(`Metric ${key} missing`);
  return item;
}

function saleFixture(overrides: Partial<AuctionSale> = {}): AuctionSale {
  return {
    id: "sale-1",
    title: "Appartement judiciaire",
    description: null,
    source_description: null,
    llm_display_description:
      "Appartement judiciaire synthétisé automatiquement avec localisation, audience et pièces utiles.",
    about_description: null,
    city: "Lyon",
    department: "69",
    postal_code: "69003",
    address: "10 rue de test",
    tribunal: "TJ Lyon",
    tribunal_code: "tj-lyon",
    tribunal_name: "Tribunal judiciaire de Lyon",
    tribunal_city: "Lyon",
    sale_venue_type: "tribunal",
    sale_legal_framework: "judicial_seizure",
    sale_verification_status: "cross_checked",
    sale_procedure: {
      schema_version: "sale_procedure_v1",
      ruleset_version: "fr_auction_participation_2026-08-20",
      venue_type: "tribunal",
      legal_framework: "judicial_seizure",
      venue_name: "Tribunal judiciaire de Lyon",
      venue_address: null,
      participation_mode: "in_person",
      organizer_name: null,
      organizer_type: "pursuing_lawyer",
      organizer_contact: null,
      eligible_bar: "Barreau de Lyon",
      rules: {
        lawyer_required: true,
        lawyer_note: "Avocat du barreau compétent.",
        bid_method: "lawyer_mandate",
        guarantee: {
          amount_eur: 12_000,
          rate_pct: 10,
          minimum_eur: 3_000,
          status: "regulatory_verified",
          note: "Garantie légale minimale.",
        },
        financing_condition: false,
        cooling_off_period: false,
        payment_deadline_days: 60,
        overbid: {
          allowed: true,
          minimum_increase_pct: 10,
          window_days: 10,
          note: "Acte d'avocat.",
        },
      },
      verification: {
        status: "cross_checked",
        verified_at: "2026-07-06T07:00:00.000Z",
        case_source_count: 1,
        case_sources: [
          {
            kind: "listing",
            label: "Annonce",
            source_name: "Avoventes",
            url: "https://example.test/vente",
          },
        ],
        regulatory_sources: [],
        facts: [],
        issues: [],
      },
    },
    property_type: "apartment",
    starting_price_eur: 120_000,
    sale_date: "2026-08-20T09:00:00.000Z",
    visit_dates: null,
    lawyer_name: null,
    lawyer_contact: null,
    adjudication_price_eur: null,
    latitude: 45.75,
    longitude: 4.85,
    occupancy_status: "unknown",
    habitable_surface_m2: 72,
    carrez_surface_m2: null,
    land_surface_m2: null,
    app_surface_m2: 72,
    app_surface_kind: "habitable",
    surface_scope: null,
    surface_source: "document",
    surface_confidence: 0.8,
    surface_evidence: "Surface habitable 72 m2",
    rooms_count: 3,
    bedrooms_count: 2,
    bathrooms_count: null,
    parking_count: null,
    has_garden: null,
    has_terrace: null,
    has_garage: null,
    has_pool: null,
    has_air_conditioning: null,
    has_double_glazing: null,
    investment_score: 78,
    investment_summary: null,
    score_version: null,
    score_confidence: null,
    score_factors: null,
    risk_notes: "Parcelle AB 123 mentionnée dans les pièces.",
    source_name: "Avoventes",
    source_url: "https://example.test/vente",
    primary_source: "avoventes",
    source_urls: ["https://example.test/vente"],
    source_blocks: { dpe_classe: "C" },
    source_blocks_by_source: null,
    dedupe_confidence: null,
    quality_flags: null,
    documents: null,
    documents_rich: [
      {
        url: "https://example.test/cahier.pdf",
        label: "Cahier des conditions",
        type: "conditions",
        extraction_status: "completed",
      },
    ],
    media: null,
    risks: [],
    status: "active",
    created_at: "2026-07-01T08:00:00.000Z",
    updated_at: "2026-07-06T07:00:00.000Z",
    ...overrides,
  };
}

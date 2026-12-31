import { describe, expect, it } from "vitest";
import { buildAudienceReadinessAnalysis } from "@/lib/audience-readiness-analysis";
import type { LegalAttentionAnalysis } from "@/lib/legal-attention-analysis";
import type { OccupancyAnalysis } from "@/lib/occupation-analysis";
import type { RenovationAnalysis } from "@/lib/renovation-analysis";
import { EXAMPLE_SALE } from "@/lib/example-sale";

const now = new Date("2026-07-06T12:00:00.000Z");

describe("audience readiness analysis", () => {
  it.each([
    ["2026-09-10T14:30:00Z", "2026-09-10T10:00:00Z", 0, "today"],
    ["2026-09-10T22:30:00Z", "2026-09-10T20:00:00Z", 1, "week"],
    ["2026-09-10T00:30:00Z", "2026-09-09T22:30:00Z", 0, "today"],
    ["2026-03-29T10:00:00Z", "2026-03-28T10:00:00Z", 1, "week"],
    ["2026-10-25T11:00:00Z", "2026-10-24T10:00:00Z", 1, "week"],
    ["2026-09-09T14:30:00Z", "2026-09-10T10:00:00Z", -1, "past"],
  ])("counts French calendar days for %s at %s", (saleDate, clock, days, urgency) => {
    const analysis = buildAudienceReadinessAnalysis({
      sale: { ...EXAMPLE_SALE, sale_date: saleDate },
      documents: [],
      occupancyAnalysis: occupancyAnalysis("free"),
      renovationAnalysis: renovationAnalysis("good"),
      legalAttentionAnalysis: legalAttentionAnalysis("low"),
      bidCeilingAvailable: true,
      now: new Date(clock),
    });
    expect(analysis.daysUntilAudience).toBe(days);
    expect(analysis.urgency).toBe(urgency);
    if (days === 0) expect(analysis.urgencyLabel).toBe("Audience aujourd'hui");
  });

  // Relecture juridique du 13/11/2026 : un statut d'occupation repéré n'est « fait » que confirmé
  // par le PV descriptif ; sans lui, la ligne reste à vérifier et le dit.
  it.each([
    [[], "watch", "Libre. Aucun PV descriptif repéré pour confirmer ce statut."],
    [
      [
        {
          url: "https://example.test/pv.pdf",
          label: "PV descriptif",
          type: "pv_descriptif",
          extraction_status: null,
        },
      ],
      "done",
      "Libre.",
    ],
  ])(
    "marks the occupation line done only with a descriptive report",
    (documents, status, detail) => {
      const analysis = buildAudienceReadinessAnalysis({
        sale: EXAMPLE_SALE,
        documents,
        occupancyAnalysis: occupancyAnalysis("free"),
        renovationAnalysis: renovationAnalysis("good"),
        legalAttentionAnalysis: legalAttentionAnalysis("low"),
        bidCeilingAvailable: true,
        now,
      });
      const line = analysis.checklist.find((item) => item.key === "occupation");
      expect(line?.status).toBe(status);
      expect(line?.detail).toBe(detail);
    },
  );

  it.each(["", "javascript:alert(1)", "https://example.test/conditions.pdf"])(
    "requires a usable document URL before marking conditions present: %s",
    (url) => {
      const analysis = buildAudienceReadinessAnalysis({
        sale: EXAMPLE_SALE,
        documents: [
          {
            url,
            label: "Cahier des conditions",
            type: "cahier_conditions",
            extraction_status: null,
          },
        ],
        occupancyAnalysis: occupancyAnalysis("free"),
        renovationAnalysis: renovationAnalysis("light_refresh"),
        legalAttentionAnalysis: legalAttentionAnalysis("low"),
        bidCeilingAvailable: true,
        now,
      });
      expect(analysis.checklist.find((item) => item.key === "conditions")?.status).toBe(
        url.startsWith("https:") ? "done" : "to_do",
      );
    },
  );
  it("recovers the actual dated visit from source text when the structured field only names the organizer", () => {
    const analysis = buildAudienceReadinessAnalysis({
      sale: {
        ...EXAMPLE_SALE,
        visit_dates: ["SAS MAS LABORIE Commissaires de Justice."],
        source_description: "Visite le jeudi 3 septembre 2026 à 11 h 00. SAS MAS LABORIE.",
        source_blocks: {},
        source_blocks_by_source: {},
      },
      documents: [],
      occupancyAnalysis: occupancyAnalysis("free"),
      renovationAnalysis: renovationAnalysis("light_refresh"),
      legalAttentionAnalysis: legalAttentionAnalysis("low"),
      bidCeilingAvailable: true,
      now: new Date("2026-09-09T12:00:00Z"),
    });
    expect(analysis.visitDates.some((date) => date.includes("3 septembre 2026"))).toBe(true);
    expect(analysis.checklist.find((item) => item.key === "visits")).toMatchObject({
      status: "watch",
      detail: "Les créneaux datés repérés sont passés. Aucun nouveau rendez-vous confirmé.",
    });
  });
  it.each([
    ["2026-07-03 à 11:00", "watch"],
    ["Sur rendez-vous", "watch"],
    ["2026-07-06 à 11:00", "done"],
    ["2026-07-09 à 11:00", "done"],
  ])("qualifies the visit mention %s without assuming attendance", (visit, status) => {
    const analysis = buildAudienceReadinessAnalysis({
      sale: {
        ...EXAMPLE_SALE,
        visit_dates: [visit],
        source_blocks: {},
        source_blocks_by_source: {},
      },
      documents: [],
      occupancyAnalysis: occupancyAnalysis("free"),
      renovationAnalysis: renovationAnalysis("light_refresh"),
      legalAttentionAnalysis: legalAttentionAnalysis("low"),
      bidCeilingAvailable: true,
      now,
    });
    expect(analysis.checklist.find((item) => item.key === "visits")?.status).toBe(status);
  });

  it("marks a sale ready when the key audience controls are present", () => {
    const analysis = buildAudienceReadinessAnalysis({
      sale: EXAMPLE_SALE,
      documents: (EXAMPLE_SALE.documents_rich ?? []).map((document, index) => ({
        ...document,
        url: `https://example.test/document-${index}.pdf`,
      })),
      occupancyAnalysis: occupancyAnalysis("free"),
      renovationAnalysis: renovationAnalysis("light_refresh"),
      legalAttentionAnalysis: legalAttentionAnalysis("low"),
      bidCeilingAvailable: true,
      now,
    });

    expect(analysis).toMatchObject({
      status: "ready",
      urgency: "later",
      progressPct: 100,
      highPriorityOpenCount: 0,
    });
    expect(analysis.checklist.find((item) => item.key === "consignation")).toMatchObject({
      status: "done",
    });
    expect(analysis.nextActions).toEqual([
      "Planifier un dernier contrôle des pièces et de la garantie avant l'audience.",
    ]);
    expect(analysis.limitations).toContain(
      "Les modalités d'audience, de garantie et de paiement doivent être confirmées dans les pièces officielles ou auprès de votre avocat.",
    );
  });

  it.each([
    [
      2_000,
      "watch",
      "Montant de l’annonce (2\u202f000 €) inférieur à la règle : à vérifier dans le cahier.",
    ],
    [3_000, "to_do", "Montant, bénéficiaire ou forme de la garantie non confirmés."],
  ])(
    "does not mark done a published guarantee of %s € that the legal rule sets aside",
    (amount, status, detail) => {
      const analysis = buildAudienceReadinessAnalysis({
        sale: { ...EXAMPLE_SALE, source_blocks: { consignation: amount } },
        documents: [],
        occupancyAnalysis: occupancyAnalysis("free"),
        renovationAnalysis: renovationAnalysis("good"),
        legalAttentionAnalysis: legalAttentionAnalysis("low"),
        bidCeilingAvailable: true,
        now,
      });
      expect(analysis.checklist.find((item) => item.key === "consignation")).toMatchObject({
        status,
        detail,
      });
    },
  );

  it("flags urgent preparation when the audience is close and priority controls are open", () => {
    const analysis = buildAudienceReadinessAnalysis({
      sale: {
        ...EXAMPLE_SALE,
        sale_date: "2026-07-09T09:00:00+02:00",
        visit_dates: [],
        documents_rich: [],
        occupancy_status: "unknown",
        source_blocks: { ...EXAMPLE_SALE.source_blocks, consignation: undefined },
      },
      documents: [],
      occupancyAnalysis: occupancyAnalysis("to_confirm"),
      renovationAnalysis: renovationAnalysis("unknown"),
      legalAttentionAnalysis: legalAttentionAnalysis("high"),
      bidCeilingAvailable: false,
      now,
    });

    expect(analysis).toMatchObject({
      status: "urgent",
      urgency: "week",
      daysUntilAudience: 3,
    });
    expect(analysis.highPriorityOpenCount).toBeGreaterThanOrEqual(4);
    expect(analysis.nextActions[0]).toContain("garantie");
    expect(analysis.decisionImpact).toBe(
      "Ne pas déposer de garantie sans traiter les points prioritaires restants.",
    );
  });

  it("keeps missing audience dates explicit", () => {
    const analysis = buildAudienceReadinessAnalysis({
      sale: {
        ...EXAMPLE_SALE,
        sale_date: null,
      },
      documents: EXAMPLE_SALE.documents_rich ?? [],
      occupancyAnalysis: occupancyAnalysis("free"),
      renovationAnalysis: renovationAnalysis("good"),
      legalAttentionAnalysis: legalAttentionAnalysis("low"),
      bidCeilingAvailable: true,
      now,
    });

    expect(analysis).toMatchObject({
      status: "missing_date",
      urgency: "unknown",
      daysUntilAudience: null,
    });
    expect(analysis.decisionImpact).toContain("date stabilisée");
  });
});

function occupancyAnalysis(status: OccupancyAnalysis["status"]): OccupancyAnalysis {
  return {
    available: true,
    status,
    label: status,
    confidence: status === "to_confirm" ? "low" : "high",
    confidenceLabel: "Statut test",
    hasLeaseSignal: false,
    hasEvictionSignal: false,
    evidence: [],
    sources: [],
    summary: status === "free" ? "Libre." : "Occupation à confirmer.",
    decisionImpact: "",
    nextActions: ["Confirmer l'occupation exacte dans les pièces."],
    limitations: [],
  };
}

function renovationAnalysis(status: RenovationAnalysis["status"]): RenovationAnalysis {
  return {
    available: status !== "unknown",
    status,
    label: status,
    priority: status === "unknown" ? "unknown" : status === "heavy_works" ? "high" : "medium",
    priorityLabel: "Test",
    budgetLevel: status === "unknown" ? "unknown" : "light",
    confidence: status === "unknown" ? "low" : "medium",
    confidenceLabel: "Signal travaux test",
    budgetRange:
      status === "unknown"
        ? null
        : { lowEur: 6_000, highEur: 15_000, lowPerM2: 150, highPerM2: 350, surfaceM2: 42 },
    evidence: [],
    sources: [],
    summary: status === "unknown" ? "État à qualifier." : "Travaux qualifiés.",
    decisionImpact: "",
    nextActions: ["Reporter l'enveloppe travaux dans le calcul d’enchère plafond."],
    limitations: [],
  };
}

function legalAttentionAnalysis(
  priority: LegalAttentionAnalysis["priority"],
): LegalAttentionAnalysis {
  return {
    available: true,
    priority,
    confidenceLabel: "Revue test",
    items: [],
    missingDocuments: [],
    summary: priority === "low" ? "Points juridiques contrôlés." : "Points juridiques ouverts.",
    nextActions: ["Relire le cahier des conditions."],
    disclaimer: "Test.",
  };
}

describe("nombres accordés", () => {
  const analysisOf = (sale_date: string, visit_dates: string[]) =>
    buildAudienceReadinessAnalysis({
      sale: {
        ...EXAMPLE_SALE,
        sale_date,
        visit_dates,
        source_blocks: {},
        source_blocks_by_source: {},
      },
      documents: [],
      occupancyAnalysis: occupancyAnalysis("free"),
      renovationAnalysis: renovationAnalysis("good"),
      legalAttentionAnalysis: legalAttentionAnalysis("low"),
      bidCeilingAvailable: true,
      now,
    });

  it.each([
    ["2026-07-07T10:00:00Z", "1 jour avant audience"],
    ["2026-07-08T10:00:00Z", "2 jours avant audience"],
    ["2026-07-26T10:00:00Z", "20 jours avant audience"],
    ["2026-09-04T10:00:00Z", "60 jours avant audience"],
  ])("audience le %s : %s", (saleDate, label) => {
    expect(analysisOf(saleDate, []).urgencyLabel).toBe(label);
  });

  it.each([
    [["2026-07-09 à 11:00"], "1 créneau daté encore à venir"],
    [["2026-07-09 à 11:00", "2026-07-10 à 11:00"], "2 créneaux datés encore à venir"],
  ])("visites %j : %s", (visits, text) => {
    const visit = analysisOf("2026-09-04T10:00:00Z", visits).checklist.find(
      (item) => item.key === "visits",
    );
    expect(visit?.detail).toContain(text);
  });

  it("accorde le résumé", () => {
    const { summary, highPriorityOpenCount } = analysisOf("2026-09-04T10:00:00Z", []);
    expect(highPriorityOpenCount).toBeGreaterThan(1);
    expect(summary).toMatch(
      /\d+\/\d+ éléments renseignés \(\d+ %\) · \d+ points prioritaires ouverts\.$/,
    );
  });
});

describe("pièces repérées dans la liste d'audience", () => {
  const present = (label: string) =>
    buildAudienceReadinessAnalysis({
      sale: EXAMPLE_SALE,
      documents: [
        { url: "https://example.test/piece.pdf", label, type: "pdf", extraction_status: null },
      ],
      occupancyAnalysis: occupancyAnalysis("free"),
      renovationAnalysis: renovationAnalysis("good"),
      legalAttentionAnalysis: legalAttentionAnalysis("low"),
      bidCeilingAvailable: true,
      now,
    }).checklist.flatMap(({ key, detail }) => (detail === "Pièce repérée." ? [key] : []));

  it.each([
    ["Conditions de visite", 0],
    ["PV d'assemblée générale", 0],
    ["CCV.pdf", 1],
    ["Cahier des conditions de vente", 1],
  ])("%s : %i pièce attendue repérée", (label, count) => {
    expect(present(label)).toHaveLength(count);
  });
});

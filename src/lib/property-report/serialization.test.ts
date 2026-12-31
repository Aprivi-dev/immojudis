import { describe, expect, it } from "vitest";
import type { AppSaleRow } from "@/lib/property-reports";
import { rentabilityLabel } from "@/lib/profitability";
import { buildPlanEntitlements } from "./entitlements";
import type { SavedReportRow } from "./saved-report";
import {
  appSaleRowToAuctionSale,
  attachPlan,
  formatReportPercent,
  normalizeDemographicSignals,
  normalizeEvidence,
  normalizeNeighborhoodSignals,
  normalizeSourceTrace,
  normalizeUrbanPlanningItems,
  opportunityScoreLabel,
  opportunitySummary,
} from "./serialization";

describe("opportunityScoreLabel", () => {
  it("reprend les paliers et les mots neutres du score de rentabilité (P5, J1)", () => {
    for (const score of [100, 80, 79, 65, 64, 50, 49, 0]) {
      expect(opportunityScoreLabel(score)).toBe(rentabilityLabel(score));
    }
    expect(opportunityScoreLabel(70)).toBe("Score moyen (hypothèses à confirmer)");
    expect(opportunityScoreLabel(null)).toBe("À compléter");
  });
});

describe("attachPlan", () => {
  it("applique le filtre des textes à la lecture du rapport", () => {
    const report = attachPlan(
      {
        id: "report-1",
        report_snapshot: {
          sourceFingerprint: "abc123",
          sale: { city: "Lyon" },
          sourceTraceability: {
            entries: [{ kind: "surface_evidence", detail: "Bien occupé par la famille Testeur." }],
          },
        },
      } as unknown as SavedReportRow,
      buildPlanEntitlements("analyse"),
    );

    expect(report.report_snapshot).toEqual({
      sourceFingerprint: "abc123",
      sale: { city: "Lyon" },
      sourceTraceability: {
        entries: [
          {
            id: "surface_evidence-0",
            kind: "surface_evidence",
            detail: "Bien occupé par la famille.",
          },
        ],
      },
    });
  });
});

describe("appSaleRowToAuctionSale", () => {
  it("retire le nom des particuliers des textes qui entrent dans un rapport partagé", () => {
    const row = {
      id: "sale-1",
      city: "Lyon",
      description: "Appartement occupé par Monsieur Pierre DUPONT suivant bail.",
      source_description:
        "À la requête de Monsieur Henri FAURE, demeurant 14 rue des Lilas 69003 Lyon.",
      source_blocks: { detail: { Occupation: "Locataire Madame Sara LOPEZ" } },
      source_blocks_by_source: { "source:1": { Occupation: "occupé par Madame Eva ROY" } },
      risks: [
        {
          risk_type: "occupancy",
          risk_label: "Locataire en place",
          severity: 2,
          evidence: "bail consenti à Monsieur Olivier MOREAU",
        },
      ],
    } as unknown as AppSaleRow;

    const sale = appSaleRowToAuctionSale(row);

    expect(sale.city).toBe("Lyon");
    expect(sale.description).toBe("Appartement occupé par un occupant suivant bail.");
    expect(sale.source_description).toBe("À la requête du créancier poursuivant.");
    expect(sale.source_blocks).toEqual({ detail: { Occupation: "Locataire" } });
    expect(sale.source_blocks_by_source).toEqual({
      "source:1": { Occupation: "occupé par un occupant" },
    });
    expect(sale.risks?.[0].evidence).toBe("bail consenti à un locataire");
    expect(JSON.stringify(sale)).not.toMatch(/DUPONT|FAURE|LOPEZ|MOREAU|ROY/);
  });

  it("laisse une fiche sans nom de particulier telle quelle", () => {
    const row = {
      id: "sale-2",
      description: "Occupé, locataire en place. Local commercial occupé par la SARL Dupont Frères.",
      risks: [],
    } as unknown as AppSaleRow;

    expect(appSaleRowToAuctionSale(row).description).toBe(row.description);
  });
});

describe("normalizeEvidence", () => {
  it("écrit chaque pièce « libellé | source | extrait », sans case vide, huit au plus", () => {
    const items = [
      { label: "Bail", source: "Cahier des conditions", excerpt: "loué depuis 2019" },
      { label: "DPE", source: "", excerpt: "classe E" },
      { label: "", source: "", excerpt: "" },
      "texte libre",
      ...Array.from({ length: 10 }, (_, index) => ({ label: `Pièce ${index}` })),
    ];

    const lines = normalizeEvidence(items);

    expect(lines[0]).toBe("Bail | Cahier des conditions | loué depuis 2019");
    expect(lines[1]).toBe("DPE | classe E");
    expect(lines[2]).toBe("Pièce 0");
    expect(lines).toHaveLength(8);
    expect(normalizeEvidence(null)).toEqual([]);
  });
});

describe("lignes identiques", () => {
  const twice = [
    { label: "Bail", source: "Données source Licitor", excerpt: "loué", detail: "loué" },
    { label: "Bail", source: "Données source Licitor", excerpt: "loué", detail: "loué" },
  ];

  it.each([
    ["preuves", normalizeEvidence],
    ["urbanisme", normalizeUrbanPlanningItems],
    ["quartier", normalizeNeighborhoodSignals],
    ["démographie", normalizeDemographicSignals],
  ])("une seule ligne : %s", (_label, normalize) => {
    expect(normalize(twice)).toEqual(["Bail | Données source Licitor | loué"]);
  });
});

describe("formatReportPercent", () => {
  it("écrit un pourcentage de 0 à 100 avec une décimale au plus, « — » s'il manque", () => {
    expect(formatReportPercent(12.34)).toBe("12,3 %");
    expect(formatReportPercent(8)).toBe("8 %");
    expect(formatReportPercent(null)).toBe("—");
    expect(formatReportPercent("12")).toBe("—");
  });
});

describe("opportunitySummary", () => {
  const summary = (apparentDiscountPct: number | null) =>
    opportunitySummary({
      apparentDiscountPct,
      grossYieldPct: null,
      score: 70,
      ceilingAvailable: true,
    });

  it("écrit le sens de l'écart avec le marché, en valeur absolue", () => {
    expect(summary(20)).toBe("score 70/100 · mise à prix 20 % sous la valeur estimée");
    expect(summary(-15)).toBe("score 70/100 · mise à prix 15 % au-dessus de la valeur estimée");
  });

  it("garde un écart nul sans sens, et rien sans écart", () => {
    expect(summary(0)).toBe("score 70/100 · écart avec le marché 0 %");
    expect(summary(null)).toBe("score 70/100");
  });
});

it("relit en français les sources d'un rapport enregistré avec des codes", () => {
  const [document, surface, listing] = normalizeSourceTrace([
    {
      kind: "judicial_document",
      label: "Cahier",
      sourceName: "cahier_conditions_vente",
      confidenceLabel: "Statut extracted",
      limitation: "Le contenu doit etre confronte au document officiel complet et a ses annexes.",
    },
    { kind: "surface_evidence", label: "Surface retenue", sourceName: "source text" },
    { kind: "judicial_listing", label: "Annonce de vente", sourceName: "licitor" },
  ]);
  expect(document).toMatchObject({
    label: "Cahier",
    sourceName: "Cahier des conditions",
    confidenceLabel: "Texte lu",
    limitation: "Le contenu doit être confronté au document officiel complet et à ses annexes.",
  });
  expect(surface).toMatchObject({
    sourceName: "Texte de l’annonce",
    confidenceLabel: "À confirmer",
  });
  expect(listing.sourceName).toBe("Licitor");
});

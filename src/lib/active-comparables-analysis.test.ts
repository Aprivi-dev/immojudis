import { describe, expect, it } from "vitest";
import { buildActiveComparablesAnalysis } from "@/lib/active-comparables-analysis";
import { EXAMPLE_SALE } from "@/lib/example-sale";

const now = new Date("2026-07-06T12:00:00.000Z");

describe("active comparables analysis", () => {
  it("does not recommend or increase confidence for several rejected candidates", () => {
    const analysis = buildActiveComparablesAnalysis({
      sale: EXAMPLE_SALE,
      candidates: ["one", "two", "three"].map((id) => ({
        ...EXAMPLE_SALE,
        id,
        property_type: "house",
        investment_score: 95,
      })),
      scopeLabel: "Même ville",
      now,
    });
    expect(analysis.status).toBe("candidates_only");
    expect(analysis.confidence).toBe("low");
    expect(analysis.items.every((item) => item.matchScore < 70)).toBe(true);
    expect(analysis.summary).toContain("Aucun bien retenu");
    expect(analysis.summary).not.toContain("Meilleur candidat");
    expect(analysis.nextActions.join(" ")).not.toContain("meilleurs matches");
    expect(analysis.nextActions.join(" ")).toContain("Ne pas utiliser");
  });

  it("does not promote a distant same-type listing to a local comparable", () => {
    const analysis = buildActiveComparablesAnalysis({
      sale: { ...EXAMPLE_SALE, city: "VALRAS-PLAGE", department: "34" },
      candidates: [
        {
          ...EXAMPLE_SALE,
          id: "saint-fons",
          city: "Saint-Fons",
          department: "69",
          investment_score: 95,
        },
      ],
      scopeLabel: "Même type de bien",
      now,
    });
    expect(analysis.status).toBe("candidates_only");
    expect(analysis.items[0].matchScore).toBeLessThan(70);
    expect(analysis.items[0].reasons[0]).toContain("Hors du secteur");
    expect(analysis.summary).not.toContain("proche(s)");
  });
  it("n'a pas de prix au m² pour un comparable en droit partiel", () => {
    const candidate = { ...EXAMPLE_SALE, starting_price_eur: 95_000, app_surface_m2: 50 };
    const { items } = buildActiveComparablesAnalysis({
      sale: EXAMPLE_SALE,
      candidates: [
        { ...candidate, id: "partial", partial_rights: true },
        { ...candidate, id: "full", partial_rights: false },
      ],
      scopeLabel: "Même ville",
      now,
    });
    const prices = Object.fromEntries(items.map((item) => [item.id, item.pricePerM2]));
    expect(prices).toEqual({ partial: null, full: 1_900 });
  });

  it("ranks active sales by type, location, surface, price and upcoming audience", () => {
    const analysis = buildActiveComparablesAnalysis({
      sale: EXAMPLE_SALE,
      scopeLabel: "Même ville et même type de bien",
      now,
      candidates: [
        {
          ...EXAMPLE_SALE,
          id: "close-match",
          title: "Appartement T2 comparable",
          starting_price_eur: 95_000,
          app_surface_m2: 66,
          sale_date: "2026-09-20T09:00:00+02:00",
          investment_score: 76,
        },
        {
          ...EXAMPLE_SALE,
          id: "same-department-house",
          title: "Maison éloignée",
          city: "Libourne",
          property_type: "house",
          starting_price_eur: 280_000,
          app_surface_m2: 140,
          investment_score: 52,
        },
      ],
    });

    expect(analysis).toMatchObject({
      available: true,
      status: "matched",
      confidence: "medium",
    });
    expect(analysis.items[0]).toMatchObject({
      id: "close-match",
      matchLabel: "Très comparable",
      pricePerM2: 1439,
    });
    expect(analysis.items[0].matchScore).toBeGreaterThan(analysis.items[1].matchScore);
    expect(analysis.items[0].reasons).toEqual(expect.arrayContaining(["Surface très proche"]));
    expect(analysis.nextActions).toContain(
      "Prioriser les audiences selon date, garantie et niveau d'opportunité.",
    );
  });

  it("keeps weak candidates visible without overstating confidence", () => {
    const analysis = buildActiveComparablesAnalysis({
      sale: EXAMPLE_SALE,
      scopeLabel: "Même département",
      now,
      candidates: [
        {
          ...EXAMPLE_SALE,
          id: "weak-candidate",
          city: "Arcachon",
          property_type: "house",
          app_surface_m2: 160,
          starting_price_eur: 350_000,
          sale_date: "2026-11-01T09:00:00+01:00",
        },
      ],
    });

    expect(analysis).toMatchObject({
      available: true,
      status: "candidates_only",
      confidence: "low",
    });
    expect(analysis.items[0].matchLabel).toBe("Éloigné");
    expect(analysis.decisionImpact).toContain("candidats");
  });

  // Avant le lot 12, deux biens de type `unknown` ou `other` recevaient le bonus « Même type ».
  it.each(["unknown", "other"])(
    "ne donne l'étiquette « même type » à aucun candidat d'un sujet de type %s",
    (propertyType) => {
      const analysis = buildActiveComparablesAnalysis({
        sale: { ...EXAMPLE_SALE, property_type: propertyType },
        candidates: [propertyType, "apartment", "house"].map((type) => ({
          ...EXAMPLE_SALE,
          id: `candidate-${type}`,
          property_type: type,
        })),
        scopeLabel: "Même ville",
        now,
      });
      expect(analysis.items).toHaveLength(3);
      for (const item of analysis.items) {
        expect(item.reasons.join(" | ")).not.toContain("Même type");
        expect(item.reasons[0]).toBe("Type de bien différent ou non confirmé");
        expect(item.matchScore).toBeLessThan(70);
      }
    },
  );

  it("donne l'étiquette « même type » à un candidat de la même famille", () => {
    const analysis = buildActiveComparablesAnalysis({
      sale: { ...EXAMPLE_SALE, property_type: "apartment" },
      candidates: [{ ...EXAMPLE_SALE, id: "same-family", property_type: "apartment" }],
      scopeLabel: "Même ville et même type de bien",
      now,
    });
    expect(analysis.items[0].reasons).toContain("Même type : Appartement");
  });

  it.each([
    [["house"], '1 candidat dans "Même ville".'],
    [["house", "house"], '2 candidats dans "Même ville".'],
    [["apartment"], '1 bien actif dans "Même ville", dont 1 retenu selon'],
    [["apartment", "house"], '2 biens actifs dans "Même ville", dont 1 retenu selon'],
    [["apartment", "apartment"], '2 biens actifs dans "Même ville", dont 2 retenus selon'],
  ])("accorde le résumé avec le nombre de biens (%j)", (types, start) => {
    const { summary } = buildActiveComparablesAnalysis({
      sale: { ...EXAMPLE_SALE, property_type: "apartment" },
      candidates: types.map((property_type, index) => ({
        ...EXAMPLE_SALE,
        id: `candidate-${index}`,
        property_type,
      })),
      scopeLabel: "Même ville",
      now,
    });
    expect(summary).toContain(start);
  });

  it("marks the feature missing without active candidates", () => {
    const analysis = buildActiveComparablesAnalysis({
      sale: EXAMPLE_SALE,
      candidates: [],
      scopeLabel: "Même ville",
      now,
    });

    expect(analysis).toMatchObject({
      available: false,
      status: "missing",
      confidenceLabel: "Aucun comparable actif exploitable",
      items: [],
    });
    expect(analysis.nextActions[0]).toContain("Élargir");
  });
});

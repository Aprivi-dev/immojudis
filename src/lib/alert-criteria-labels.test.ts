import { describe, expect, it } from "vitest";
import {
  alertCriteriaSummary,
  alertSalesPath,
  normalizeAlertFrequency,
} from "./alert-criteria-labels";

const base = {
  department: null,
  city: null,
  property_type: null,
  max_price_eur: null,
  min_surface_m2: null,
  occupancy_status: null,
  min_investment_score: null,
  max_price_per_m2: null,
  min_yield_pct: null,
  min_market_discount_pct: null,
  dpe_classes: [],
  require_house_with_land: false,
  advanced_criteria: {},
};

describe("alertCriteriaSummary", () => {
  it("décrit les critères publics en phrases simples", () => {
    const summary = alertCriteriaSummary({
      ...base,
      city: "Bordeaux",
      department: "Gironde",
      property_type: "apartment",
      max_price_eur: 150000,
      min_surface_m2: 40,
      advanced_criteria: { sale_type: "tribunal" },
    });
    expect(summary).toEqual([
      "Lieu : Bordeaux, Gironde",
      "Vente : au tribunal",
      "Bien : Appartement",
      expect.stringMatching(/^Mise à prix maximale : 150\s000\s€$/),
      "Surface minimale : 40 m²",
    ]);
  });

  it("garde la majuscule de « État » dans le type de vente", () => {
    expect(alertCriteriaSummary({ ...base, advanced_criteria: { sale_type: "state" } })).toEqual([
      "Vente : de l’État",
    ]);
  });

  it("n'invente aucun critère quand l'alerte est ouverte", () => {
    expect(alertCriteriaSummary(base)).toEqual([]);
  });

  it("dit le sens de l'écart minimal, qui ne vaut que pour les biens déclarés libres", () => {
    expect(alertCriteriaSummary({ ...base, min_market_discount_pct: 20 })).toEqual([
      "Mise à prix au moins 20 % sous la valeur estimée (seulement pour les biens déclarés libres)",
    ]);
  });

  it("dit que le rendement minimal écarte les biens occupés", () => {
    expect(alertCriteriaSummary({ ...base, min_yield_pct: 6 })).toEqual([
      "Rendement brut minimal à la mise à prix : 6 %, hors biens occupés (les biens loués restent inclus)",
    ]);
    // 0 ne demande rien, même dans une alerte déjà enregistrée.
    expect(alertCriteriaSummary({ ...base, min_yield_pct: 0 })).toEqual([]);
    expect(alertSalesPath({ ...base, min_yield_pct: 0 })).toBe("/sales");
  });

  it("n'emploie aucun jargon interne", () => {
    const text = alertCriteriaSummary({
      ...base,
      min_investment_score: 60,
      min_yield_pct: 6,
      dpe_classes: ["A", "B"],
      require_house_with_land: true,
    }).join(" ");
    // Le même nom que le filtre qui a créé l'alerte (« Tous les filtres » du catalogue).
    expect(text).toContain("Score d’investissement : 60 sur 100 au moins");
    expect(text).not.toMatch(/borné|évaluation/i);
    expect(text).toContain("DPE : A, B");
  });
});

describe("normalizeAlertFrequency", () => {
  it("replie « instant » sur quotidienne", () => {
    expect(normalizeAlertFrequency("instant")).toBe("daily");
    expect(normalizeAlertFrequency("daily")).toBe("daily");
    expect(normalizeAlertFrequency("weekly")).toBe("weekly");
  });
});

describe("alertSalesPath", () => {
  it("ramène à /sales sans paramètre quand l'alerte n'a aucun critère", () => {
    expect(alertSalesPath(base)).toBe("/sales");
  });

  it("reprend les critères publics et avancés de l'alerte", () => {
    const url = new URL(
      alertSalesPath({
        ...base,
        department: "33",
        property_type: "house",
        max_price_eur: 200000,
        min_yield_pct: 6,
        dpe_classes: ["D", "E"],
        require_house_with_land: true,
        advanced_criteria: {
          sale_type: "notary",
          min_sale_date: "2026-11-01",
          query: "bordeaux",
          around_address: "Libourne",
          around_radius_km: 15,
          source: "sales_search",
        },
      }),
      "https://immojudis.test",
    );
    expect(url.pathname).toBe("/sales");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      department: "33",
      homeTypes: "house",
      maxPrice: "200000",
      minYield: "6",
      dpe: "D,E",
      houseWithLand: "true",
      saleType: "notary",
      minSaleDate: "2026-11-01",
      query: "bordeaux",
      aroundAddress: "Libourne",
      aroundRadius: "15",
    });
  });

  it("ignore un type de vente inconnu", () => {
    expect(alertSalesPath({ ...base, advanced_criteria: { sale_type: "autre" } })).toBe("/sales");
  });
});

describe("texte d'une ancienne alerte", () => {
  it.each([
    ["maison Lyon", "Texte : maison Lyon"],
    ["Bretagne", "Lieu : Bretagne"],
    ["66, 65, 05", "Lieu : 66, 65, 05"],
    ["33000", "Lieu : 33000"],
  ])("« %s » : %s", (query, label) => {
    expect(alertCriteriaSummary({ ...base, advanced_criteria: { query } })).toEqual([label]);
  });
});

describe("critère « Tribunal »", () => {
  it("se lit dans les critères avancés, en texte", () => {
    expect(
      alertCriteriaSummary({ ...base, advanced_criteria: { tribunal: "TJ Bobigny" } }),
    ).toEqual(["Tribunal : TJ Bobigny"]);
    expect(alertCriteriaSummary({ ...base, advanced_criteria: { tribunal: 12 } })).toEqual([]);
  });

  it("revient dans la recherche du catalogue (filtre « tribunal »)", () => {
    expect(alertSalesPath({ ...base, advanced_criteria: { tribunal: "TJ Bobigny" } })).toBe(
      "/sales?tribunal=TJ+Bobigny",
    );
  });
});

describe("critère « Pépites seulement »", () => {
  it("se lit dans les critères avancés, en texte", () => {
    expect(
      alertCriteriaSummary({ ...base, city: "Pau", advanced_criteria: { pepite_only: true } }),
    ).toEqual(["Lieu : Pau", "Pépites seulement"]);
    expect(alertCriteriaSummary({ ...base, advanced_criteria: {} })).toEqual([]);
    expect(alertCriteriaSummary({ ...base, advanced_criteria: { pepite_only: "oui" } })).toEqual(
      [],
    );
  });

  it("revient dans la recherche du catalogue (filtre et adresse de l'alerte)", () => {
    expect(
      alertSalesPath({ ...base, city: "Pau", advanced_criteria: { pepite_only: true } }),
    ).toMatch(/pepite=true/);
    expect(alertSalesPath({ ...base, city: "Pau" })).not.toMatch(/pepite/);
  });
});

describe("code postal", () => {
  it("se lit comme le lieu de l'alerte et revient dans la recherche du catalogue", () => {
    const alert = { ...base, advanced_criteria: { postal_code: "33000" } };
    expect(alertCriteriaSummary(alert)).toEqual(["Lieu : 33000"]);
    expect(alertSalesPath(alert)).toBe("/sales?query=33000");
  });
});

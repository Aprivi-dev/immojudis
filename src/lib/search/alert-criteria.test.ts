import { describe, expect, it } from "vitest";
import {
  alertPlaceFromSearch,
  countAlertableSearchFilters,
  unfollowedAlertCriteria,
  unfollowedAlertNote,
} from "./alert-criteria";
import type { SalesSearchParams } from "./search-url-state";

describe("ce qu'une alerte suit d'une recherche", () => {
  it("ne compte pas « sous la fourchette » ni « sans point à vérifier » parmi les critères d'une alerte", () => {
    expect(countAlertableSearchFilters({ belowRange: true, noPointsToVerify: true })).toBe(0);
    expect(countAlertableSearchFilters({ city: "Pau", belowRange: true })).toBe(1);
    expect(unfollowedAlertCriteria({ noPointsToVerify: true })).toEqual(["sans point à vérifier"]);
    expect(unfollowedAlertCriteria({ city: "Pau" })).toEqual([]);
  });

  it("nomme chaque critère qu'une alerte ne suit pas, et ne le compte pas comme critère d'alerte", () => {
    const search = {
      viewport: { south: 44, north: 45, west: -1, east: 0 },
      homeTypes: ["house", "apartment"],
      minPrice: 50_000,
      maxSqft: 90,
      minBeds: 2,
      minBaths: 1,
      keywords: "jardin",
      yearBuilt: 1990,
      openHouse: true,
      visitSoon: true,
      belowRange: true,
      noPointsToVerify: true,
    };
    expect(unfollowedAlertNote(search)).toBe(
      "Non suivi par l’alerte : zone affichée sur la carte, plusieurs types de bien à la fois, mise à prix minimum, surface maximum, chambres, salles de bain, mots-clés, année de construction, visite renseignée, visite dans les 7 jours, mise à prix sous la fourchette, sans point à vérifier.",
    );
    expect(countAlertableSearchFilters(search)).toBe(0);
    expect(countAlertableSearchFilters({ ...search, maxPrice: 200_000 })).toBe(1);
  });

  // Une clé ajoutée à `SalesSearchParams` ne compile pas tant qu'elle n'est pas rangée ici.
  const ALERT_ROLES: {
    [Key in keyof Required<SalesSearchParams>]: [
      "suivi" | "non suivi" | "hors critère",
      Required<SalesSearchParams>[Key],
    ];
  } = {
    minSaleDate: ["suivi", "2027-01-01"],
    maxSaleDate: ["suivi", "2027-02-01"],
    saleType: ["suivi", "tribunal"],
    city: ["suivi", "Pau"],
    department: ["suivi", "33"],
    tribunal: ["suivi", "TJ Bobigny"],
    query: ["suivi", "Pau"],
    maxPrice: ["suivi", 200_000],
    minSqft: ["suivi", 40],
    occupancy: ["suivi", "vacant"],
    dpeClasses: ["suivi", ["A"]],
    minScore: ["suivi", 60],
    maxPricePerM2: ["suivi", 2_000],
    minYield: ["suivi", 6],
    minMarketDiscount: ["suivi", 20],
    houseWithLand: ["suivi", true],
    aroundAddress: ["suivi", "1 rue de la Paix, Paris"],
    pepite: ["suivi", true],
    transactionType: ["non suivi", "sold"],
    viewport: ["non suivi", { south: 44, north: 45, west: -1, east: 0 }],
    // Un seul type est suivi : voir le test suivant.
    homeTypes: ["non suivi", ["house", "apartment"]],
    minPrice: ["non suivi", 50_000],
    maxSqft: ["non suivi", 90],
    minBeds: ["non suivi", 2],
    minBaths: ["non suivi", 1],
    keywords: ["non suivi", "jardin"],
    yearBuilt: ["non suivi", 1990],
    openHouse: ["non suivi", true],
    visitSoon: ["non suivi", true],
    belowRange: ["non suivi", true],
    noPointsToVerify: ["non suivi", true],
    // Ne réduisent pas la liste, ou complètent un autre critère (rayon d'une adresse).
    status: ["hors critère", ["upcoming"]],
    aroundRadius: ["hors critère", 10],
    sort: ["hors critère", "price_asc"],
    page: ["hors critère", 2],
    limit: ["hors critère", 24],
    map: ["hors critère", true],
    searchAsMove: ["hors critère", true],
  };

  it.each(Object.entries(ALERT_ROLES))(
    "range le critère %s pour l'alerte",
    (key, [role, value]) => {
      const search: SalesSearchParams = { [key]: value };
      expect(unfollowedAlertCriteria(search)).toHaveLength(role === "non suivi" ? 1 : 0);
      expect(countAlertableSearchFilters(search)).toBe(role === "suivi" ? 1 : 0);
    },
  );

  it("ne dit rien quand l'alerte suit tous les critères", () => {
    expect(
      unfollowedAlertNote({
        query: "Bordeaux",
        homeTypes: ["house"],
        maxPrice: 200_000,
        minSqft: 40,
        saleType: "tribunal",
        dpeClasses: ["A"],
        pepite: true,
      }),
    ).toBeNull();
  });

  it.each([
    [{ query: "Bordeaux" }, { city: "Bordeaux" }],
    [
      { query: "Bordeaux", department: "33" },
      { city: "Bordeaux", department: "33" },
    ],
    [{ query: "Gironde" }, { department: "33" }],
    [{ query: "33000" }, { postalCode: "33000" }],
    [{ query: "Nouvelle-Aquitaine" }, { query: "Nouvelle-Aquitaine" }],
    [{ query: "66, 65, 05" }, { query: "66, 65, 05" }],
    [{ query: "20" }, { query: "20" }],
    [
      { query: "26", department: "33" },
      { department: "33", query: "26" },
    ],
    [{ query: "Pau", city: "Bordeaux" }, { city: "Bordeaux" }],
    [{}, {}],
  ])("lit le lieu d'alerte de %o", (search, place) => {
    expect(alertPlaceFromSearch(search)).toEqual(place);
  });

  it("dit qu'un texte en plus de la ville choisie n'est pas suivi", () => {
    expect(unfollowedAlertCriteria({ query: "Pau", city: "Bordeaux" })).toEqual([
      "texte de la recherche",
    ]);
  });

  it("suit « Seulement les pépites »", () => {
    expect(countAlertableSearchFilters({ pepite: true })).toBe(1);
    expect(unfollowedAlertCriteria({ pepite: true })).toEqual([]);
  });
});

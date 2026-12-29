import { afterEach, describe, expect, it, vi } from "vitest";
import {
  SORT_OPTIONS,
  applyClientSearchFilters,
  cityDepartmentConflict,
  dataFiltersFromSearch,
  countActiveSearchFilters,
  dataSortFromSearch,
  hasClientOnlyFilters,
  saleIsInViewport,
  sortClientSearchResults,
  visibleSearchSort,
  alertPlaceFromSearch,
  countAlertableSearchFilters,
  unfollowedAlertCriteria,
  unfollowedAlertNote,
} from "./search-filters";
import {
  salesSearchToUrlRecord,
  validateSalesSearch,
  type SalesSearchParams,
  type ViewportBounds,
} from "./search-url-state";
import type { AuctionSale } from "@/lib/types";

describe("ventes passées (`transactionType: sold`)", () => {
  const NOW = new Date("2026-10-19T10:00:00Z"); // 12 h à Paris.
  const hearing = (saleDate: string) =>
    ({ id: saleDate, status: "upcoming", sale_date: saleDate }) as unknown as AuctionSale;
  const sold = (sale: AuctionSale) =>
    applyClientSearchFilters([sale], { transactionType: "sold" }, null, { now: NOW }).length > 0;

  it("suit la règle de la fiche : une vente est passée quand son jour, à Paris, est passé", () => {
    expect(sold(hearing("2026-10-18T12:00:00Z"))).toBe(true);
    // 23 h 30 UTC le 18 = 1 h 30 le 19 à Paris : la vente est aujourd'hui.
    expect(sold(hearing("2026-10-18T23:30:00Z"))).toBe(false);
    expect(sold(hearing("2026-10-20T12:00:00Z"))).toBe(false);
  });

  it("ne dit pas passée une audience d'aujourd'hui, avant comme après son heure", () => {
    expect(sold(hearing("2026-10-19T12:00:00Z"))).toBe(false);
    expect(sold(hearing("2026-10-19T07:00:00Z"))).toBe(false);
  });

  it("suit la clôture d'une vente ouverte aux offres plusieurs jours", () => {
    const until = (closes_at: string) => {
      const opens_at = "2026-10-12T08:00:00Z";
      return { ...hearing(opens_at), sale_procedure: { sale_window: { opens_at, closes_at } } };
    };
    expect(sold(until("2026-10-22T16:00:00Z"))).toBe(false);
    expect(sold(until("2026-10-19T09:00:00Z"))).toBe(true);
  });
});

describe("filtre « prix au m² maximal »", () => {
  const studio = {
    id: "studio",
    property_type: "studio",
    title: "Studio",
    starting_price_eur: 100_000,
    app_surface_m2: null,
    source_blocks: null,
  } as unknown as AuctionSale;

  it("écarte un studio sans surface publiée : son prix au m² (20 m² présumés) serait inventé", () => {
    // 100 000 € / 20 m² = 5 000 €/m² : sous le plafond de 6 000 €/m², il passerait sans cette règle.
    expect(applyClientSearchFilters([studio], { maxPricePerM2: 6_000 }, null)).toEqual([]);
  });

  it("garde un studio dont la surface est publiée", () => {
    const measured = { ...studio, app_surface_m2: 25 } as AuctionSale;
    expect(applyClientSearchFilters([measured], { maxPricePerM2: 6_000 }, null)).toEqual([
      measured,
    ]);
  });

  it("écarte un droit partiel, qui reste dans la recherche ordinaire", () => {
    const partial = { ...studio, app_surface_m2: 25, partial_rights: true } as AuctionSale;
    expect(applyClientSearchFilters([partial], { maxPricePerM2: 6_000 }, null)).toEqual([]);
    expect(applyClientSearchFilters([partial], { maxPrice: 200_000 }, null)).toEqual([partial]);
  });
});

describe("filtre « rendement minimal »", () => {
  const sale = {
    id: "sale-yield",
    department: "23",
    starting_price_eur: 100_000,
    app_surface_m2: 50,
    app_surface_kind: "habitable",
    source_blocks: null,
  } as unknown as AuctionSale;
  const reference = (rentPerM2: number) => ({
    rentPerM2,
    source: "anil_commune" as const,
    reliability: "reliable" as const,
    segment: "apt_all" as const,
    communeCode: "23096",
    lowPerM2: null,
    highPerM2: null,
    observations: 100,
    vintage: 2025,
    sourceUpdatedOn: "2025-12-11",
  });

  it("uses the commune rent that the server resolved", () => {
    const search = { minYield: 6 };

    expect(applyClientSearchFilters([sale], search, null, { rents: () => reference(12) })).toEqual([
      sale,
    ]);
    expect(applyClientSearchFilters([sale], search, null, { rents: () => reference(6) })).toEqual(
      [],
    );
  });

  it("drops a property that is not a dwelling, whatever the rent", () => {
    const land = { ...sale, property_type: "land" } as AuctionSale;

    expect(
      applyClientSearchFilters([land], { minYield: 1 }, null, { rents: () => reference(40) }),
    ).toEqual([]);
  });

  it("écarte un droit partiel, dont le loyer serait celui d'une pleine propriété", () => {
    const partial = { ...sale, partial_rights: true } as AuctionSale;

    expect(
      applyClientSearchFilters([partial], { minYield: 1 }, null, { rents: () => reference(12) }),
    ).toEqual([]);
  });

  it("falls back to the department rent, and drops a department without any reference", () => {
    const covered = { ...sale, department: "33" } as AuctionSale;

    // 14 EUR/m² in Gironde: about 7.5 % of the total cost.
    expect(applyClientSearchFilters([covered], { minYield: 6 }, null)).toEqual([covered]);
    expect(applyClientSearchFilters([sale], { minYield: 1 }, null)).toEqual([]);
  });
});

describe("filtre « visite dans les 7 jours »", () => {
  afterEach(() => vi.useRealTimers());

  const withVisit = (id: string, ...visit_dates: string[]) =>
    ({ id, visit_dates, source_blocks: null }) as unknown as AuctionSale;

  it("est un filtre du navigateur, compté parmi les filtres actifs", () => {
    expect(hasClientOnlyFilters({ visitSoon: true })).toBe(true);
    expect(countActiveSearchFilters({ visitSoon: true })).toBe(1);
    expect(hasClientOnlyFilters({})).toBe(false);
  });

  it("ne garde que les ventes dont une visite à date publiée tombe dans les 7 jours", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-20T08:00:00Z"));
    const items = [
      withVisit("bientot", "2026-10-22 à 14:00"),
      withVisit("lointaine", "2026-11-12 à 14:00"),
      withVisit("sans-annee", "mardi 27 octobre"),
      withVisit("libre", "Sur rendez-vous"),
      withVisit("aucune"),
    ];
    expect(
      applyClientSearchFilters(items, { visitSoon: true }, null).map((item) => item.id),
    ).toEqual(["bientot"]);
    expect(applyClientSearchFilters(items, {}, null)).toHaveLength(5);
  });
});

describe("ville suivie de son département", () => {
  it.each([
    ["Saint-Denis (93)", "Saint-Denis", ["93"]],
    ["Lyon (Rhône)", "Lyon", ["69"]],
    ["Bastia (20)", "Bastia", ["2A", "2B"]],
    ["Paris (75012)", "Paris (75012)", undefined],
    ["Saint-Denis", "Saint-Denis", undefined],
  ])("%s", (city, name, departments) => {
    expect(dataFiltersFromSearch({ city })).toMatchObject({ city: name, departments });
  });

  it.each([
    [{ city: "Paris (12)" }, "Paris", "75012"],
    [{ city: "Paris (01)" }, "Paris", "75001"],
    [{ city: "Lyon (3)" }, "Lyon", "69003"],
    [{ city: "marseille (8)" }, "marseille", "13008"],
    [{ city: "Paris (12e)" }, "Paris", "75012"],
    [{ city: "Paris (1er)" }, "Paris", "75001"],
    [{ city: "Paris (1ᵉʳ)" }, "Paris", "75001"],
    [{ city: "Paris (2nd)" }, "Paris", "75002"],
    [{ city: "Paris (2nde)" }, "Paris", "75002"],
    [{ city: "Paris (12ᵉ)" }, "Paris", "75012"],
    [{ city: "Paris ( 12e )" }, "Paris", "75012"],
    [{ city: "Marseille (8ème)" }, "Marseille", "13008"],
    [{ city: "Marseille (13 arrdt)" }, "Marseille", "13013"],
    [{ city: "Lyon (3e)" }, "Lyon", "69003"],
    [{ city: "Marseille (8ème)" }, "Marseille", "13008"],
    // « 13 » serait le département, « 13e » est l'arrondissement.
    [{ city: "Marseille (13e)" }, "Marseille", "13013"],
    [{ city: "Paris (12)", query: "75012" }, "Paris", "75012"],
    // Deux arrondissements à la fois : aucune ville ne s'écrit ainsi, donc aucune vente.
    [{ city: "Paris (12)", query: "75011" }, "Paris (12)", "75011"],
    // Le département de la ville, et une ville sans arrondissement.
    [{ city: "Marseille (13)" }, "Marseille", undefined],
    // Écrits sans parenthèses : cherchés dans le nom de la ville, sans code postal.
    [{ city: "Paris 12e" }, "Paris 12e", undefined],
    [{ city: "Paris 12" }, "Paris 12", undefined],
    [{ city: "Lyon 3" }, "Lyon 3", undefined],
    [{ city: "Paris" }, "Paris", undefined],
    [{ query: "75012" }, undefined, "75012"],
    [{ city: "Bordeaux (12)" }, "Bordeaux", undefined],
    // Un code postal général ou un Cedex avant la parenthèse ne change pas l'arrondissement.
    [{ city: "75000 Paris (12)" }, "Paris", "75012"],
    [{ city: "Paris cedex (12)" }, "Paris", "75012"],
    [{ city: "69000 Paris (12)" }, "69000 Paris (12)", undefined],
    [{ city: "75380 Paris Cedex (08)" }, "75380 Paris Cedex (08)", undefined],
    [{ city: "69100 Lyon (3)" }, "69100 Lyon (3)", undefined],
    [{ city: "75000 - Paris (12)" }, "Paris", "75012"],
    [{ city: "Paris, 75000 (12)" }, "Paris", "75012"],
    [{ city: "Marseille (13, 14e)" }, "Marseille (13, 14e)", undefined],
    [{ city: "75011 Paris (12)" }, "75011 Paris (12)", undefined],
    // Un arrondissement qui n'existe pas : le texte reste tel quel.
    [{ city: "Lyon (12)" }, "Lyon (12)", undefined],
    [{ city: "Lyon (12e)" }, "Lyon (12e)", undefined],
  ])("lit l'arrondissement entre parenthèses : %o", (search, city, postal_code) => {
    expect(dataFiltersFromSearch(search)).toMatchObject({ city, postal_code });
  });

  it("garde le texte tapé dans l'adresse, et relit la même recherche depuis elle", () => {
    const record = salesSearchToUrlRecord({ city: "Saint-Denis (93)" });
    expect(record).toMatchObject({ city: "Saint-Denis (93)" });
    expect(record.department).toBeUndefined();
    expect(dataFiltersFromSearch(validateSalesSearch(record))).toMatchObject({
      city: "Saint-Denis",
      departments: ["93"],
    });
  });

  it("applique aussi le filtre « Département », et dit quand les deux se contredisent", () => {
    const conflict = { city: "Saint-Denis (93)", department: "75" };
    expect(dataFiltersFromSearch(conflict).departments).toEqual(["__no_department__"]);
    expect(cityDepartmentConflict(conflict)).toBe(
      "La ville « Saint-Denis (93) » n’est pas dans le département choisi (75) : retirez l’un des deux critères.",
    );
    for (const department of [undefined, "93", "Seine-Saint-Denis", "Île-de-France"]) {
      const search = { city: "Saint-Denis (93)", department };
      expect(dataFiltersFromSearch(search).departments).toEqual(["93"]);
      expect(cityDepartmentConflict(search)).toBeNull();
    }
    expect(cityDepartmentConflict({ city: "Saint-Denis", department: "75" })).toBeNull();
  });
});

describe("sales search filters", () => {
  it("filters the family on the server and consistently in derived local results", () => {
    expect(dataFiltersFromSearch({ saleType: "notary" })).toMatchObject({
      sale_venue_type: "notary",
    });
    expect(hasClientOnlyFilters({ saleType: "notary" })).toBe(false);
    expect(countActiveSearchFilters({ saleType: "notary" })).toBe(1);
    const items = ["tribunal", "notary", "state", "online", "unknown"].map(
      (type) => ({ id: type, sale_venue_type: type }) as AuctionSale,
    );
    expect(applyClientSearchFilters(items, { saleType: "notary" }, null).map((s) => s.id)).toEqual([
      "notary",
    ]);
    expect(applyClientSearchFilters(items, { saleType: "unknown" }, null).map((s) => s.id)).toEqual(
      ["online", "unknown"],
    );
  });

  it.each([
    [
      "Nouvelle-Aquitaine",
      { departments: ["16", "17", "19", "23", "24", "33", "40", "47", "64", "79", "86", "87"] },
    ],
    ["Gironde", { departments: ["33"] }],
    ["33", { departments: ["33"] }],
    ["33000", { postal_code: "33000" }],
    ["Bordeaux", { keywords: "Bordeaux" }],
  ])("turns the main query %s into the expected data filter", (query, expected) => {
    expect(dataFiltersFromSearch({ query })).toMatchObject(expected);
  });

  it("accepts a department name in the dedicated department filter", () => {
    expect(dataFiltersFromSearch({ department: "département de la Gironde" })).toMatchObject({
      departments: ["33"],
    });
  });

  it("keeps all free-text terms when advanced keywords are also present", () => {
    expect(dataFiltersFromSearch({ query: "Bordeaux", keywords: "maison jardin" })).toMatchObject({
      keywords: "Bordeaux maison jardin",
    });
  });

  it("passes viewport bounds to server-side filters", () => {
    const viewport: ViewportBounds = {
      east: 1.28,
      north: 45.43,
      south: 43.96,
      west: -1.75,
    };

    expect(dataFiltersFromSearch({ viewport })).toMatchObject({ viewport });
    expect(hasClientOnlyFilters({ viewport })).toBe(false);
  });

  it("ne balaye le catalogue pour le tri par distance que si une adresse est saisie", () => {
    expect(hasClientOnlyFilters({ sort: "distance" })).toBe(false);
    expect(hasClientOnlyFilters({ sort: "distance", aroundAddress: "10 rue de Rivoli" })).toBe(
      true,
    );
    // Sans centre, le tri client ne change pas l'ordre venu du serveur.
    const rows = [sale("b", 44.8, -0.5), sale("a", 43.8, 4.3)];
    expect(
      sortClientSearchResults(rows, { sort: "distance" }, null).map((item) => item.id),
    ).toEqual(["b", "a"]);
  });

  it("trie par chambres côté serveur, sans balayage du catalogue", () => {
    expect(dataSortFromSearch("beds_desc")).toBe("beds_desc");
    expect(hasClientOnlyFilters({ sort: "beds_desc" })).toBe(false);
    expect(hasClientOnlyFilters({ sort: "beds_desc", dpeClasses: ["A"] })).toBe(true);
  });

  it("trie par chambres seules : inconnu en dernier, après toute valeur connue, sans repli sur les pièces", () => {
    const rows = [
      { id: "inconnu", bedrooms_count: null, rooms_count: null },
      { id: "pieces-seules", bedrooms_count: null, rooms_count: 6 },
      { id: "zero", bedrooms_count: 0, rooms_count: 1 },
      { id: "deux-a", bedrooms_count: 2, rooms_count: 3 },
      { id: "trois", bedrooms_count: 3, rooms_count: 4 },
      { id: "deux-b", bedrooms_count: 2, rooms_count: 5 },
      // Rien n'interdit en base une valeur négative : elle reste avant l'inconnu, comme côté serveur.
      { id: "negatif", bedrooms_count: -1, rooms_count: 2 },
    ] as unknown as AuctionSale[];
    // À égalité (deux chambres, ou nombre inconnu), l'ordre reçu est conservé.
    expect(sortClientSearchResults(rows, { sort: "beds_desc" }, null).map((s) => s.id)).toEqual([
      "trois",
      "deux-a",
      "deux-b",
      "zero",
      "negatif",
      "inconnu",
      "pieces-seules",
    ]);
  });

  it("« Mieux renseignées d’abord » classe par complétude, pour tous les publics", () => {
    for (const sort of [undefined, "relevance", "distance"] as const) {
      expect(dataSortFromSearch(sort)).toBe("completeness_desc");
      expect(dataSortFromSearch(sort, { allowInvestmentScore: true })).toBe("completeness_desc");
    }
  });

  it("réserve le score d'investissement à l'offre Analyse", () => {
    expect(dataSortFromSearch("score_desc", { allowInvestmentScore: true })).toBe("score_desc");
    // Visiteur ou Découverte arrivé avec cette valeur dans l'URL : tri par défaut.
    expect(dataSortFromSearch("score_desc")).toBe("completeness_desc");
    expect(dataSortFromSearch("score_desc", { allowInvestmentScore: false })).toBe(
      "completeness_desc",
    );
    expect(visibleSearchSort("score_desc")).toBe("relevance");
    expect(visibleSearchSort("score_desc", { allowInvestmentScore: true })).toBe("score_desc");
    expect(visibleSearchSort(undefined)).toBe("relevance");
    expect(visibleSearchSort("price_asc")).toBe("price_asc");
  });

  it("n'affiche pas un tri que la liste n'applique pas : chambres ou distance en aperçu, distance sans adresse", () => {
    expect(visibleSearchSort("beds_desc", { preview: true })).toBe("relevance");
    expect(visibleSearchSort("distance", { preview: true, hasCenter: true })).toBe("relevance");
    expect(visibleSearchSort("beds_desc")).toBe("beds_desc");
    expect(visibleSearchSort("distance")).toBe("relevance");
    expect(visibleSearchSort("distance", { hasCenter: true })).toBe("distance");
    expect(visibleSearchSort("price_asc", { preview: true })).toBe("price_asc");
  });

  it("traduit chaque option de tri explicite", () => {
    expect(dataSortFromSearch("sale_date_asc")).toBe("date_asc");
    expect(dataSortFromSearch("newest")).toBe("date_desc");
    expect(dataSortFromSearch("price_asc")).toBe("price_asc");
    expect(dataSortFromSearch("price_desc")).toBe("price_desc");
    expect(dataSortFromSearch("sqft_desc")).toBe("surface_desc");
  });

  it("propose « Mieux renseignées d’abord » et un tri « Score d’investissement » réservé à Analyse", () => {
    expect(SORT_OPTIONS[0]).toEqual({ label: "Mieux renseignées d’abord", value: "relevance" });
    expect(SORT_OPTIONS).toContainEqual({ label: "Score d’investissement", value: "score_desc" });
  });

  it("filters visible sales when the map viewport changes", () => {
    const bordeauxViewport: ViewportBounds = {
      east: -0.1,
      north: 45.1,
      south: 44.5,
      west: -0.9,
    };
    const bordeauxSale = sale("bordeaux", 44.8378, -0.5792);
    const parisSale = sale("paris", 48.8566, 2.3522);
    const hiddenSale = sale("hidden", null, null);

    expect(saleIsInViewport(bordeauxSale, bordeauxViewport)).toBe(true);
    expect(saleIsInViewport(parisSale, bordeauxViewport)).toBe(false);
    expect(
      applyClientSearchFilters(
        [bordeauxSale, parisSale, hiddenSale],
        { viewport: bordeauxViewport },
        null,
      ).map((item) => item.id),
    ).toEqual(["bordeaux"]);
  });

  it("applies region, postal-code and accent-insensitive city searches on loaded results", () => {
    const bordeauxSale = {
      ...sale("bordeaux", 44.8378, -0.5792),
      city: "Bordeaux",
      department: "33",
      postal_code: "33000",
    };
    const nimesSale = {
      ...sale("nimes", 43.8367, 4.3601),
      city: "Nîmes",
      department: "30",
      postal_code: "30000",
    };

    expect(
      applyClientSearchFilters(
        [bordeauxSale, nimesSale],
        { query: "Nouvelle-Aquitaine" },
        null,
      ).map((item) => item.id),
    ).toEqual(["bordeaux"]);
    expect(
      applyClientSearchFilters([bordeauxSale, nimesSale], { query: "33000" }, null).map(
        (item) => item.id,
      ),
    ).toEqual(["bordeaux"]);
    expect(
      applyClientSearchFilters([bordeauxSale, nimesSale], { query: "Nimes" }, null).map(
        (item) => item.id,
      ),
    ).toEqual(["nimes"]);
  });
});

describe("filtres « sous la fourchette » et « sans point à vérifier »", () => {
  const NOW = new Date("2026-11-10T12:00:00Z");
  /** Vente à venir dont rien ne reste ouvert : surface, date, occupation connues. */
  const complete = (id: string, extra: Record<string, unknown> = {}) =>
    ({
      id,
      status: "upcoming",
      sale_date: "2026-12-10T09:00:00Z",
      app_surface_m2: 60,
      app_surface_kind: "habitable",
      occupancy_status: "vacant",
      sale_verification_status: "cross_checked",
      ...extra,
    }) as unknown as AuctionSale;
  const ids = (sales: AuctionSale[]) => sales.map((item) => item.id);

  it("se lisent sur les lignes déjà chargées : balayage complet, jamais côté catalogue", () => {
    expect(hasClientOnlyFilters({ belowRange: true })).toBe(true);
    expect(hasClientOnlyFilters({ noPointsToVerify: true })).toBe(true);
    expect(dataFiltersFromSearch({ belowRange: true, noPointsToVerify: true })).toEqual(
      dataFiltersFromSearch({}),
    );
  });

  it("comptent parmi les filtres actifs, mais pas parmi ceux d'une alerte", () => {
    expect(countActiveSearchFilters({ belowRange: true })).toBe(1);
    expect(countActiveSearchFilters({ belowRange: true, noPointsToVerify: true })).toBe(2);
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

  describe("pépites seulement", () => {
    const sales = [complete("pepite-1"), complete("autre"), complete("PEPITE-2")];

    it("ne garde que les ventes de la liste publique, sans tenir compte de la casse", () => {
      const pepiteSaleIds = new Set(["pepite-1", "pepite-2"]);
      expect(
        ids(applyClientSearchFilters(sales, { pepite: true }, null, { pepiteSaleIds })),
      ).toEqual(["pepite-1", "PEPITE-2"]);
    });

    it("ne passe aucune vente quand la liste n'a pas été lue, jamais toutes", () => {
      expect(ids(applyClientSearchFilters(sales, { pepite: true }, null))).toEqual([]);
      expect(
        ids(applyClientSearchFilters(sales, { pepite: true }, null, { pepiteSaleIds: null })),
      ).toEqual([]);
    });

    it("sans le filtre, la liste est ignorée", () => {
      expect(
        ids(applyClientSearchFilters(sales, {}, null, { pepiteSaleIds: new Set(["pepite-1"]) })),
      ).toEqual(["pepite-1", "autre", "PEPITE-2"]);
    });

    it("est un filtre lu sur les lignes, compté, et que les alertes savent enregistrer", () => {
      expect(hasClientOnlyFilters({ pepite: true })).toBe(true);
      expect(countActiveSearchFilters({ pepite: true })).toBe(1);
      expect(countAlertableSearchFilters({ pepite: true })).toBe(1);
      expect(unfollowedAlertCriteria({ pepite: true })).toEqual([]);
      // Ce n'est pas un tri : il ne change pas les filtres de données ni l'ordre par défaut.
      expect(dataFiltersFromSearch({ pepite: true })).toEqual(dataFiltersFromSearch({}));
      expect(dataSortFromSearch(undefined)).toBe("completeness_desc");
    });
  });

  describe("sous la fourchette", () => {
    const sales = [complete("under"), complete("near"), complete("occupied-under")];

    it("ne garde que les ventes que la base range sous la fourchette", () => {
      const underRangeSaleIds = new Set(["under"]);
      expect(
        ids(applyClientSearchFilters(sales, { belowRange: true }, null, { underRangeSaleIds })),
      ).toEqual(["under"]);
    });

    it("ne passe aucune vente quand la liste n'a pas été lue, jamais toutes", () => {
      expect(ids(applyClientSearchFilters(sales, { belowRange: true }, null))).toEqual([]);
      expect(
        ids(
          applyClientSearchFilters(sales, { belowRange: true }, null, { underRangeSaleIds: null }),
        ),
      ).toEqual([]);
    });

    it("écarte un bien occupé, loué ou occupé par son propriétaire, même listé", () => {
      const occupied = ["occupied", "rented", "owner_occupied", "Occupé par le propriétaire"].map(
        (status, index) => complete(`occ-${index}`, { occupancy_status: status }),
      );
      const underRangeSaleIds = new Set([...occupied.map((item) => item.id), "free"]);
      expect(
        ids(
          applyClientSearchFilters([...occupied, complete("free")], { belowRange: true }, null, {
            underRangeSaleIds,
          }),
        ),
      ).toEqual(["free"]);
    });

    it("garde un bien libre ou d'occupation inconnue ou non lue", () => {
      const underRangeSaleIds = new Set(["a", "b", "c"]);
      const candidates = [
        complete("a", { occupancy_status: "vacant" }),
        complete("b", { occupancy_status: "unknown" }),
        complete("c", { occupancy_status: undefined }),
      ];
      expect(
        ids(
          applyClientSearchFilters(candidates, { belowRange: true }, null, { underRangeSaleIds }),
        ),
      ).toEqual(["a", "b", "c"]);
    });

    it("se combine avec les autres filtres", () => {
      const underRangeSaleIds = new Set(["under", "near"]);
      const priced = [
        complete("under", { starting_price_eur: 50_000 }),
        complete("near", { starting_price_eur: 150_000 }),
      ];
      expect(
        ids(
          applyClientSearchFilters(priced, { belowRange: true, maxPrice: 100_000 }, null, {
            underRangeSaleIds,
          }),
        ),
      ).toEqual(["under"]);
    });
  });

  describe("sans point à vérifier", () => {
    const search = { noPointsToVerify: true };

    it("écarte une vente qui laisse un point ouvert, garde celle qui n'en laisse aucun", () => {
      const candidates = [
        complete("complete"),
        complete("no-surface", { app_surface_m2: null }),
        complete("no-date", { sale_date: null }),
        complete("conflict", { sale_verification_status: "conflict" }),
      ];
      expect(
        ids(
          applyClientSearchFilters(candidates, search, null, { occupancyVisible: true, now: NOW }),
        ),
      ).toEqual(["complete"]);
    });

    it("compte l'occupation inconnue seulement si le compte la lit, comme la carte", () => {
      const unknownOccupancy = complete("unknown-occupancy", { occupancy_status: null });
      expect(
        ids(
          applyClientSearchFilters([unknownOccupancy], search, null, {
            occupancyVisible: true,
            now: NOW,
          }),
        ),
      ).toEqual([]);
      expect(
        ids(
          applyClientSearchFilters([unknownOccupancy], search, null, {
            occupancyVisible: false,
            now: NOW,
          }),
        ),
      ).toEqual(["unknown-occupancy"]);
    });

    it("garde une vente passée ou retirée : rien n'y est à vérifier avant l'audience", () => {
      const closed = [
        complete("past", { status: "past", app_surface_m2: null }),
        complete("withdrawn", { status: "withdrawn", sale_date: null }),
      ];
      expect(ids(applyClientSearchFilters(closed, search, null, { now: NOW }))).toEqual([
        "past",
        "withdrawn",
      ]);
    });

    it("ne compte jamais comme manquant un champ absent de la ligne", () => {
      const bare = { id: "bare" } as AuctionSale;
      expect(
        ids(applyClientSearchFilters([bare], search, null, { occupancyVisible: true, now: NOW })),
      ).toEqual(["bare"]);
    });
  });

  it("les deux filtres se cumulent", () => {
    const candidates = [
      complete("both"),
      complete("under-only", { app_surface_m2: null }),
      complete("clean-only"),
    ];
    expect(
      ids(
        applyClientSearchFilters(candidates, { belowRange: true, noPointsToVerify: true }, null, {
          underRangeSaleIds: new Set(["both", "under-only"]),
          occupancyVisible: true,
          now: NOW,
        }),
      ),
    ).toEqual(["both"]);
  });
});

function sale(id: string, latitude: number | null, longitude: number | null): AuctionSale {
  return {
    id,
    title: id,
    latitude,
    longitude,
    source_blocks: null,
    documents_rich: null,
  } as AuctionSale;
}

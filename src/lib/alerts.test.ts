import { describe, expect, it } from "vitest";
import { alertMatchesSale } from "@/lib/alerts";
import { isHouseWithLand } from "@/lib/property-type-family";
import type { AuctionSale, UserWatchedZone } from "@/lib/types";

type AlertCriteria = Parameters<typeof alertMatchesSale>[0];

function makeSale(overrides: Partial<AuctionSale> = {}): AuctionSale {
  return {
    id: "sale-1",
    title: "Maison avec jardin",
    description: null,
    source_description: null,
    llm_display_description: null,
    about_description: null,
    city: "Bordeaux",
    department: "33",
    postal_code: null,
    address: null,
    tribunal: null,
    tribunal_code: null,
    tribunal_name: null,
    tribunal_city: null,
    property_type: "house",
    starting_price_eur: 100_000,
    sale_date: null,
    visit_dates: null,
    lawyer_name: null,
    lawyer_contact: null,
    adjudication_price_eur: null,
    latitude: null,
    longitude: null,
    occupancy_status: "vacant",
    habitable_surface_m2: 100,
    carrez_surface_m2: null,
    land_surface_m2: 220,
    app_surface_m2: 100,
    app_surface_kind: null,
    surface_scope: null,
    surface_source: null,
    surface_confidence: null,
    surface_evidence: null,
    rooms_count: 4,
    bedrooms_count: 3,
    bathrooms_count: 1,
    parking_count: null,
    has_garden: true,
    has_terrace: null,
    has_garage: null,
    has_pool: null,
    has_air_conditioning: null,
    has_double_glazing: null,
    investment_score: 82,
    investment_summary: null,
    score_version: null,
    score_confidence: null,
    score_factors: null,
    risk_notes: null,
    source_name: null,
    source_url: null,
    primary_source: null,
    source_urls: null,
    source_blocks: { dpe_classe: "B" },
    source_blocks_by_source: null,
    dedupe_confidence: null,
    quality_flags: null,
    documents: null,
    documents_rich: [],
    media: null,
    risks: null,
    status: "active",
    created_at: null,
    updated_at: null,
    ...overrides,
  };
}

function makeAlert(overrides: Partial<AlertCriteria> = {}): AlertCriteria {
  return {
    city: "Bordeaux",
    department: "33",
    property_type: "house",
    max_price_eur: 150_000,
    min_surface_m2: 80,
    // Ancienne valeur du filtre « Libre », que des alertes enregistrées gardent (`currentFilterValue`).
    occupancy_status: "free",
    min_investment_score: 70,
    max_price_per_m2: 1_500,
    min_yield_pct: 10,
    min_market_discount_pct: 20,
    dpe_classes: ["B"],
    require_house_with_land: true,
    ...overrides,
  };
}

function makeWatchedZone(overrides: Partial<UserWatchedZone> = {}): UserWatchedZone {
  return {
    id: "zone-1",
    user_id: "user-1",
    name: "Bordeaux centre",
    zone_kind: "radius",
    department: "33",
    city: null,
    postal_code_prefix: null,
    center_lat: 44.8378,
    center_lng: -0.5792,
    radius_km: 8,
    alert_defaults: {},
    is_active: true,
    created_at: "2026-07-06T10:00:00.000Z",
    updated_at: "2026-07-06T10:00:00.000Z",
    ...overrides,
  };
}

describe("alert price per m² criterion", () => {
  const alert = makeAlert({
    city: null,
    department: null,
    property_type: null,
    max_price_eur: null,
    min_surface_m2: null,
    occupancy_status: null,
    min_investment_score: null,
    min_yield_pct: null,
    min_market_discount_pct: null,
    dpe_classes: [],
    require_house_with_land: false,
    max_price_per_m2: 6_000,
  });
  const studio = makeSale({
    property_type: "studio",
    title: "Studio",
    starting_price_eur: 100_000,
    app_surface_m2: null,
    habitable_surface_m2: null,
    carrez_surface_m2: null,
    rooms_count: null,
  });

  it("ne rapproche pas un studio sans surface publiée : 20 m² présumés ne font pas un prix au m²", () => {
    // 100 000 € / 20 m² = 5 000 €/m², sous le plafond de 6 000 €/m².
    expect(alertMatchesSale(alert, studio).matches).toBe(false);
  });

  it("rapproche un studio dont la surface est publiée", () => {
    const measured = makeSale({ ...studio, app_surface_m2: 25, app_surface_kind: "habitable" });
    expect(alertMatchesSale(alert, measured).matches).toBe(true);
    // Un droit partiel n'a pas de prix au m² à comparer.
    expect(alertMatchesSale(alert, { ...measured, partial_rights: true }).matches).toBe(false);
  });
});

describe("alert yield criterion", () => {
  const sale = makeSale({
    department: "23",
    starting_price_eur: 100_000,
    app_surface_m2: 50,
    app_surface_kind: "habitable",
  });
  const alert = makeAlert({
    city: null,
    department: null,
    property_type: null,
    max_price_eur: null,
    min_surface_m2: null,
    occupancy_status: null,
    min_investment_score: null,
    max_price_per_m2: null,
    min_market_discount_pct: null,
    dpe_classes: [],
    require_house_with_land: false,
    min_yield_pct: 6,
  });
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

  it("ne retient pas un droit partiel", () => {
    const partial = { ...sale, partial_rights: true };
    expect(alertMatchesSale(alert, partial, { rents: () => reference(12) }).matches).toBe(false);
  });

  it("measures the yield with the commune rent of the context", () => {
    // 50 m² x 12 EUR x 12 months = 7 200 EUR a year over about 112 000 EUR of total cost: above 6 %.
    expect(alertMatchesSale(alert, sale, { rents: () => reference(12) })).toMatchObject({
      matches: true,
      reasons: expect.arrayContaining(["rendement"]),
    });
    // 6 EUR/m²: about 3 %.
    expect(alertMatchesSale(alert, sale, { rents: () => reference(6) })).toEqual({
      matches: false,
      reasons: ["rendement estimé insuffisant"],
    });
  });

  it("un rendement minimal de 0 ne demande rien, même dans une alerte déjà enregistrée", () => {
    const result = alertMatchesSale(
      { ...alert, min_yield_pct: 0 },
      { ...sale, occupancy_status: "occupied" },
      { rents: () => reference(12) },
    );
    expect(result.matches).toBe(true);
    expect(result.reasons).not.toContain("rendement");
  });

  it("distingue un rendement trop bas d'un rendement qui n'est pas estimé (bien occupé)", () => {
    expect(
      alertMatchesSale(
        alert,
        { ...sale, occupancy_status: "occupied" },
        { rents: () => reference(12) },
      ),
    ).toEqual({ matches: false, reasons: ["pas de rendement estimé"] });
  });

  it("gives no yield, so no match, to a property that is not a dwelling", () => {
    for (const property_type of ["land", "parking", "garage", "local commercial", "building"]) {
      const item = { ...sale, property_type, department: "33" };
      expect(
        alertMatchesSale(alert, item, { rents: () => reference(12) }).matches,
        property_type,
      ).toBe(false);
    }
  });

  it("keeps the department rent when no reference is given, and never invents one", () => {
    // Department 23 has no department rent: no yield, so no match.
    expect(alertMatchesSale(alert, sale).matches).toBe(false);
    expect(alertMatchesSale(alert, sale, { rents: () => null }).matches).toBe(false);
  });
});

describe("département de l'alerte", () => {
  const match = (alertDepartment: string | null, saleDepartment: string | null) =>
    alertMatchesSale(
      // Sans critère de rendement : le loyer de référence dépend du département et masquerait le test.
      makeAlert({ department: alertDepartment, min_yield_pct: null }),
      makeSale({ department: saleDepartment }),
      { marketDiscountPct: 30 },
    );

  it("compare les codes des deux côtés : le catalogue contient parfois le nom du département", () => {
    expect(match("33", "Gironde").matches).toBe(true);
    expect(match("Gironde", "33").matches).toBe(true);
    expect(match("33", "33").matches).toBe(true);
    expect(match("2A", "Corse-du-Sud").matches).toBe(true);
    expect(match("31", "Haute-Garonne").matches).toBe(true);
  });

  it("ne confond pas deux départements", () => {
    const result = match("33", "Landes");
    expect(result).toMatchObject({ matches: false, reasons: ["département différent"] });
    expect(match("33", "40").matches).toBe(false);
    expect(match("33", "Dordogne").matches).toBe(false);
  });

  it("ne retient pas une vente sans département quand l'alerte en demande un", () => {
    expect(match("33", null).matches).toBe(false);
    expect(match("33", "").matches).toBe(false);
  });

  it("ne compare tel quel (sans casse ni accents) qu'un texte qui n'est pas un département connu", () => {
    expect(match("Zone Test", "zone test").matches).toBe(true);
    expect(match("Zone Test", "33").matches).toBe(false);
  });
});

describe("smart alert matching", () => {
  it("respects the saved sale family, including judicial-origin notarial sales", () => {
    const alert = makeAlert({ advanced_criteria: { sale_type: "notary" } });
    expect(
      alertMatchesSale(alert, makeSale({ sale_venue_type: "tribunal" }), { marketDiscountPct: 30 })
        .matches,
    ).toBe(false);
    expect(
      alertMatchesSale(
        alert,
        makeSale({ sale_venue_type: "notary", sale_legal_framework: "judicial_partition" }),
        { marketDiscountPct: 30 },
      ).matches,
    ).toBe(true);
  });

  it("matches a sale when all advanced criteria are satisfied", () => {
    const result = alertMatchesSale(makeAlert(), makeSale(), { marketDiscountPct: 28 });

    expect(result.matches).toBe(true);
    expect(result.reasons).toEqual(
      expect.arrayContaining(["prix au m²", "rendement", "DPE B", "terrain", "écart marché"]),
    );
  });

  it("rejects a sale when a house with land is required but absent", () => {
    const result = alertMatchesSale(
      makeAlert(),
      makeSale({
        title: "Maison de ville",
        property_type: "house",
        land_surface_m2: null,
        has_garden: false,
      }),
      { marketDiscountPct: 28 },
    );

    expect(isHouseWithLand(makeSale())).toBe(true);
    expect(result).toEqual({
      matches: false,
      reasons: ["maison avec terrain absente"],
    });
  });

  it("requires an explicit market discount context for discount alerts", () => {
    const result = alertMatchesSale(
      makeAlert({
        min_market_discount_pct: 25,
        require_house_with_land: false,
      }),
      makeSale(),
    );

    expect(result).toEqual({
      matches: false,
      reasons: ["décote marché insuffisante"],
    });
  });

  it("adds the watched zone to successful alert reasons", () => {
    const result = alertMatchesSale(
      makeAlert({ min_market_discount_pct: null }),
      makeSale({
        latitude: 44.84,
        longitude: -0.58,
      }),
      { watchedZone: makeWatchedZone() },
    );

    expect(result.matches).toBe(true);
    expect(result.reasons).toContain("rayon Bordeaux centre");
  });

  it("rejects a sale outside the watched zone", () => {
    const result = alertMatchesSale(
      makeAlert({ min_market_discount_pct: null }),
      makeSale({
        latitude: 45.764,
        longitude: 4.8357,
      }),
      { watchedZone: makeWatchedZone() },
    );

    expect(result).toEqual({
      matches: false,
      reasons: ["hors zone surveillée"],
    });
  });
});

it("rejects an alert match outside the saved local sale-date range", () => {
  const alert = makeAlert({
    advanced_criteria: { min_sale_date: "2026-09-11", max_sale_date: "2026-09-30" },
  });
  expect(alertMatchesSale(alert, makeSale({ sale_date: "2026-10-01T08:00:00Z" }))).toEqual({
    matches: false,
    reasons: ["vente hors période"],
  });
});

describe("recherche texte enregistrée dans l'alerte (query)", () => {
  const open = {
    department: null,
    max_price_eur: null,
    min_surface_m2: null,
    occupancy_status: null,
    min_investment_score: null,
    max_price_per_m2: null,
    min_yield_pct: null,
    min_market_discount_pct: null,
    dpe_classes: [],
    require_house_with_land: false,
    property_type: null,
  } satisfies Partial<AlertCriteria>;
  const alertWithQuery = (query: unknown) =>
    makeAlert({ ...open, advanced_criteria: { source: "sales_search", query } });
  const matches = (query: unknown, sale: Partial<AuctionSale>) =>
    alertMatchesSale(alertWithQuery(query), makeSale(sale)).matches;

  it("traite un code de département comme un filtre département", () => {
    expect(matches("26", { department: "26" })).toBe(true);
    expect(alertMatchesSale(alertWithQuery("26"), makeSale({ department: "33" }))).toEqual({
      matches: false,
      reasons: ["secteur différent"],
    });
  });

  it("couvre les codes à zéro initial, corses et d'outre-mer", () => {
    expect(matches("07", { department: "07" })).toBe(true);
    expect(matches("07", { department: "74" })).toBe(false);
    expect(matches("2A", { department: "2A" })).toBe(true);
    expect(matches("974", { department: "974" })).toBe(true);
    expect(matches("974", { department: "33" })).toBe(false);
  });

  it("accepte le nom du département et un code postal", () => {
    expect(matches("Drôme", { department: "26" })).toBe(true);
    expect(matches("33000", { postal_code: "33000" })).toBe(true);
    expect(matches("33000", { postal_code: "75001" })).toBe(false);
  });

  it("lit une liste de départements comme chacun de ces départements", () => {
    expect(matches("66, 65, 05", { department: "65" })).toBe(true);
    expect(matches("66, 65, 05", { department: "05" })).toBe(true);
    expect(matches("66, 65, 05", { department: "33" })).toBe(false);
  });

  it("n'écarte rien pour une requête vide ou un texte libre", () => {
    for (const query of [null, "", "  ", "jardin piscine", 12]) {
      expect(matches(query, {})).toBe(true);
    }
  });
});

/** Une alerte sans aucun critère : chaque cas ajoute le sien. */
const EMPTY_CRITERIA: Partial<AlertCriteria> = {
  city: null,
  department: null,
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

describe("commune d'une alerte", () => {
  const matches = (
    alert: Partial<AlertCriteria>,
    sale: Partial<AuctionSale>,
    zone: Partial<UserWatchedZone> | null = null,
  ) =>
    alertMatchesSale(
      { ...makeAlert(), ...EMPTY_CRITERIA, ...alert },
      makeSale(sale),
      zone
        ? { watchedZone: { is_active: true, zone_kind: "city", ...zone } as UserWatchedZone }
        : {},
    ).matches;

  it.each([
    ["Lyon", { city: "Lyon 3ème" }],
    ["Marseille", { city: "Marseille 8e arrondissement" }],
    ["Paris", { city: "PARIS 12E" }],
    ["Paris", { city: "Paris 1er Arrondissement" }],
    ["St-Étienne", { city: "Saint-Étienne" }],
    ["Saint Etienne", { city: "ST-ETIENNE" }],
    ["Ste-Maxime", { city: "Sainte-Maxime" }],
    ["Paris 12e", { city: "Paris 12ème arrondissement" }],
    ["Paris 12e", { city: "Paris", postal_code: "75012" }],
    ["Paris 16", { city: "Paris", postal_code: "75116" }],
    ["Marseille 8e", { city: "Marseille", postal_code: "13008" }],
  ])("« %s » reconnaît %o", (city, sale) => {
    expect(matches({ city }, sale)).toBe(true);
    expect(matches({}, sale, { city })).toBe(true);
  });

  it.each([
    ["Lyon", { city: "Lyons-la-Forêt" }],
    ["Paris", { city: "Paris-l'Hôpital" }],
    ["Lyon 3e", { city: "Lyon 7ème" }],
    ["Lyon 3e", { city: "Lyon" }],
    ["Paris 12e", { city: "Paris 13e", postal_code: "75011" }],
    ["Paris 12e", { city: "Paris 2e" }],
  ])("« %s » écarte %o", (city, sale) => {
    expect(matches({ city }, sale)).toBe(false);
    expect(matches({}, sale, { city })).toBe(false);
  });

  it("sépare deux communes de même nom par le département, quand il est connu", () => {
    const reunion = { city: "Saint-Denis", department: "974" };
    expect(matches({ city: "St-Denis", department: "93" }, reunion)).toBe(false);
    expect(matches({}, reunion, { city: "St-Denis", department: "93" })).toBe(false);
    expect(matches({ city: "St-Denis", department: "974" }, reunion)).toBe(true);
  });

  it("lit le département d'une zone par son code ou par son nom", () => {
    const zone = { zone_kind: "department", department: "33" } as const;
    expect(matches({}, { department: "Gironde" }, zone)).toBe(true);
    expect(matches({}, { department: "26" }, zone)).toBe(false);
  });
});

describe("code postal d'une alerte", () => {
  it.each([
    ["75016", "75116"],
    ["75116", "75016"],
  ])(
    "suit le 16e arrondissement de Paris sous ses deux codes : %s et %s",
    (wanted, postal_code) => {
      const sale = makeSale({ postal_code });
      const alert = { ...makeAlert(), ...EMPTY_CRITERIA };
      const zone = { is_active: true, zone_kind: "postal_code", postal_code_prefix: wanted };
      expect(
        alertMatchesSale({ ...alert, advanced_criteria: { postal_code: wanted } }, sale).matches,
      ).toBe(true);
      expect(alertMatchesSale(alert, sale, { watchedZone: zone as UserWatchedZone }).matches).toBe(
        true,
      );
    },
  );

  it("retient les ventes de ce code postal, pas le reste du département", () => {
    const matches = (postal_code: string | null) =>
      alertMatchesSale(
        { ...makeAlert(), ...EMPTY_CRITERIA, advanced_criteria: { postal_code: "33000" } },
        makeSale({ postal_code }),
      ).matches;
    expect(matches("33000")).toBe(true);
    expect(matches("33 000")).toBe(true);
    expect(matches("33800")).toBe(false);
    expect(matches(null)).toBe(false);
  });
});

describe("alerte « Seulement les pépites »", () => {
  const pepiteAlert = (overrides: Partial<AlertCriteria> = {}) =>
    makeAlert({
      city: null,
      department: null,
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
      advanced_criteria: { pepite_only: true },
      ...overrides,
    });

  it("ne retient que les ventes de la liste publique des pépites", () => {
    const pepiteSaleIds = new Set(["sale-1"]);
    const hit = alertMatchesSale(pepiteAlert(), makeSale({ id: "SALE-1" }), { pepiteSaleIds });
    expect(hit.matches).toBe(true);
    // Un mot, jamais un montant.
    expect(hit.reasons).toContain("pépite");
    expect(
      alertMatchesSale(pepiteAlert(), makeSale({ id: "sale-2" }), { pepiteSaleIds }).matches,
    ).toBe(false);
  });

  it("ne retient aucune vente quand la liste n'est pas fournie, jamais toutes", () => {
    expect(alertMatchesSale(pepiteAlert(), makeSale()).matches).toBe(false);
    expect(alertMatchesSale(pepiteAlert(), makeSale(), { pepiteSaleIds: null }).matches).toBe(
      false,
    );
  });

  it("n'agit pas sur une alerte qui ne le demande pas", () => {
    const plain = pepiteAlert({ advanced_criteria: {} });
    const result = alertMatchesSale(plain, makeSale(), { pepiteSaleIds: new Set() });
    expect(result.matches).toBe(true);
    expect(result.reasons).not.toContain("pépite");
  });

  it("se cumule avec les autres critères de l'alerte", () => {
    const pepiteSaleIds = new Set(["sale-1"]);
    expect(
      alertMatchesSale(pepiteAlert({ city: "Lyon" }), makeSale(), { pepiteSaleIds }).matches,
    ).toBe(false);
  });
});

describe("alerte par tribunal (advanced_criteria.tribunal)", () => {
  const tribunalAlert = (tribunal: unknown) =>
    makeAlert({
      city: null,
      department: null,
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
      advanced_criteria: { tribunal },
    });
  const bobigny = makeSale({
    tribunal: "TJ Bobigny",
    tribunal_name: "Tribunal judiciaire de Bobigny",
    tribunal_city: "Bobigny",
    tribunal_code: "justice_tj_1_93",
  });

  it("retient les ventes du tribunal, sans tenir compte de la casse ni des accents", () => {
    const hit = alertMatchesSale(tribunalAlert("TJ Bobigny"), bobigny);
    expect(hit.matches).toBe(true);
    // Un mot, jamais un montant.
    expect(hit.reasons).toContain("tribunal");
    expect(alertMatchesSale(tribunalAlert("bóbigny"), bobigny).matches).toBe(true);
    expect(alertMatchesSale(tribunalAlert("BOBIGNY"), bobigny).matches).toBe(true);
  });

  it("écarte les ventes d'un autre tribunal et celles sans tribunal renseigné", () => {
    const other = makeSale({ tribunal: "TJ Nanterre", tribunal_name: null, tribunal_code: null });
    expect(alertMatchesSale(tribunalAlert("TJ Bobigny"), other).matches).toBe(false);
    const unknown = makeSale({ tribunal: null, tribunal_name: null, tribunal_city: null });
    expect(alertMatchesSale(tribunalAlert("TJ Bobigny"), unknown).matches).toBe(false);
  });

  it("ignore un critère vide ou qui n'est pas du texte", () => {
    for (const value of [undefined, null, "", "  ", 42, { nom: "Bobigny" }]) {
      const result = alertMatchesSale(tribunalAlert(value), makeSale({ tribunal: "TJ Nanterre" }));
      expect(result.matches).toBe(true);
      expect(result.reasons).not.toContain("tribunal");
    }
  });
});

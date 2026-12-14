import { describe, expect, it } from "vitest";
import {
  buildMapboxSaleFeatureCollection,
  formatMapboxMarkerPrice,
  isApproximatePosition,
  isUnverifiedPrecision,
  isMunicipalityCenter,
  saleIdsAtSamePositions,
} from "@/lib/mapbox-sales";
import type { AuctionSale } from "@/lib/types";

describe("mapbox sale features", () => {
  it("builds GeoJSON markers only for geocoded sales", () => {
    const collection = buildMapboxSaleFeatureCollection([
      sale({
        id: "sale-geocoded",
        title: "Maison familiale - plafond recommandé 220 000 euros",
        property_type: "house",
        city: "Bordeaux",
        tribunal_city: "Bordeaux",
        tribunal_name: "TJ Bordeaux",
        sale_date: "2026-10-12",
        starting_price_eur: 180_000,
        latitude: 44.837789,
        longitude: -0.57918,
        location_precision: "address",
        source_blocks: { dpe_classe: "D" },
      }),
      sale({
        id: "sale-no-latitude",
        title: "Appartement non géocodé",
        longitude: 2.3522,
      }),
      sale({
        id: "sale-no-longitude",
        title: "Maison non géocodée",
        latitude: 48.8566,
      }),
    ]);

    expect(collection.type).toBe("FeatureCollection");
    expect(collection.features).toHaveLength(1);
    expect(collection.features[0]).toEqual({
      type: "Feature",
      geometry: {
        type: "Point",
        coordinates: [-0.57918, 44.837789],
      },
      properties: {
        saleId: "sale-geocoded",
        priceLabel: "180K€",
        pepite: 0,
        approx: 0,
        stackSize: 1,
        stackRank: 0,
      },
    });
  });

  it("n'émet que les propriétés lues par les couches et le clic, rien de la fiche", () => {
    const [feature] = buildMapboxSaleFeatureCollection([
      sale({
        id: "a",
        title: "Maison",
        city: "Bordeaux",
        tribunal_city: "Bordeaux",
        sale_date: "2026-10-12",
        starting_price_eur: 90_000,
        latitude: 44.8,
        longitude: -0.5,
        source_blocks: { dpe_classe: "D" },
        pepite: true,
      }),
    ]).features;
    expect(Object.keys(feature.properties).sort()).toEqual([
      "approx",
      "pepite",
      "priceLabel",
      "saleId",
      "stackRank",
      "stackSize",
    ]);
  });

  describe("plusieurs ventes au même point", () => {
    const at = { latitude: 45.764043, longitude: 4.835659 };
    const stack = (sales: AuctionSale[]) =>
      buildMapboxSaleFeatureCollection(sales).features.map(({ properties }) => [
        properties.saleId,
        properties.stackSize,
        properties.stackRank,
      ]);

    it("compte les ventes d'une même position affichée ; seule la première a le rang 0", () => {
      expect(
        stack([
          sale({ id: "a", ...at }),
          sale({ id: "seule", latitude: 45.75, longitude: 4.85 }),
          sale({ id: "b", ...at }),
          sale({ id: "c", ...at }),
        ]),
      ).toEqual([
        ["a", 3, 0],
        ["seule", 1, 0],
        ["b", 3, 1],
        ["c", 3, 2],
      ]);
    });

    it("ne rapproche que des coordonnées identiques, sans arrondi de son cru", () => {
      expect(
        stack([sale({ id: "a", ...at }), sale({ id: "b", ...at, latitude: at.latitude + 1e-6 })]),
      ).toEqual([
        ["a", 1, 0],
        ["b", 1, 0],
      ]);
    });

    it("dessine une pépite de la pile en premier, pour que son anneau reste visible", () => {
      expect(
        stack([
          sale({ id: "a", ...at }),
          sale({ id: "pepite", ...at, pepite: true }),
          sale({ id: "c", ...at }),
        ]),
      ).toEqual([
        ["a", 3, 1],
        ["pepite", 3, 0],
        ["c", 3, 2],
      ]);
    });

    it("ne compte pas une vente sans position ou hors de France", () => {
      expect(
        stack([
          sale({ id: "a", ...at }),
          sale({ id: "commune-bloquee", latitude: null, longitude: null }),
          sale({ id: "b", ...at }),
        ]),
      ).toEqual([
        ["a", 2, 0],
        ["b", 2, 1],
      ]);
    });

    it("retrouve toutes les ventes des points visés, pile par pile, par rang et sans doublon", () => {
      const collection = buildMapboxSaleFeatureCollection([
        sale({ id: "a", ...at }),
        sale({ id: "voisine", latitude: 45.7641, longitude: 4.8357 }),
        sale({ id: "pepite", ...at, pepite: true }),
        sale({ id: "loin", latitude: 43.3, longitude: 5.4 }),
      ]);
      expect(saleIdsAtSamePositions(collection, ["pepite"])).toEqual(["pepite", "a"]);
      expect(saleIdsAtSamePositions(collection, ["voisine", "a", "pepite", "inconnue"])).toEqual([
        "voisine",
        "pepite",
        "a",
      ]);
      expect(saleIdsAtSamePositions(collection, ["loin"])).toEqual(["loin"]);
      expect(saleIdsAtSamePositions(collection, ["inconnue"])).toEqual([]);
    });
  });

  it("ne trace pas un point hors de France ni (0, 0)", () => {
    const collection = buildMapboxSaleFeatureCollection([
      sale({ id: "paris", latitude: 48.8566, longitude: 2.3522 }),
      sale({ id: "zero", latitude: 0, longitude: 0 }),
      sale({ id: "inverse", latitude: 2.35, longitude: 48.85 }),
      sale({ id: "maroc", latitude: 33.57, longitude: -7.59 }),
      sale({ id: "reunion", latitude: -21.11, longitude: 55.53 }),
    ]);
    expect(collection.features.map((feature) => feature.properties.saleId)).toEqual([
      "paris",
      "reunion",
    ]);
  });

  it("marque approx un centre de commune, une précision inconnue ou un point de source non vérifié", () => {
    const at = { latitude: 44.8, longitude: -0.5 };
    const approx = (overrides: Partial<AuctionSale>) =>
      buildMapboxSaleFeatureCollection([sale({ id: "x", ...at, ...overrides })]).features[0]
        .properties.approx;

    expect(approx({ location_precision: "municipality" })).toBe(1);
    expect(approx({ location_precision: " Municipality " })).toBe(1);
    expect(approx({ quality_flags: ["unverified_source_coordinates"] })).toBe(1);
    expect(approx({ location_precision: "address" })).toBe(0);
    expect(approx({ location_precision: "parcel" })).toBe(0);
    expect(approx({ location_precision: "street" })).toBe(0);
    expect(approx({ location_precision: "address", quality_flags: ["probable_duplicate"] })).toBe(
      0,
    );
    // Précision nulle ou inconnue : rien ne dit que le point est celui du bien.
    expect(approx({ location_precision: null, quality_flags: ["probable_duplicate"] })).toBe(1);
    // Colonne non lue par la vue : rien n'est affirmé.
    expect(approx({})).toBe(0);
    expect(approx({ location_precision: "unknown" })).toBe(1);
    expect(approx({ location_precision: " " })).toBe(1);
  });

  it("dit qu'une précision est non vérifiée seulement quand elle est absente ou inconnue", () => {
    for (const location_precision of [null, "", "unknown", "département"]) {
      expect(isUnverifiedPrecision({ location_precision }), String(location_precision)).toBe(true);
    }
    // Colonne non lue (vues de recherche et d'aperçu) : ni pointillé ni mention.
    expect(isUnverifiedPrecision({})).toBe(false);
    expect(isUnverifiedPrecision({ location_precision: undefined })).toBe(false);
    for (const location_precision of ["address", "parcel", "street", " Street ", "municipality"]) {
      expect(isUnverifiedPrecision({ location_precision }), location_precision).toBe(false);
    }
  });

  it("distingue le centre de commune d'un simple point douteux", () => {
    expect(isMunicipalityCenter({ location_precision: "municipality" })).toBe(true);
    expect(isMunicipalityCenter({ location_precision: "address" })).toBe(false);
    expect(
      isApproximatePosition({
        quality_flags: ["unverified_source_coordinates"],
        location_precision: "address",
      }),
    ).toBe(true);
    expect(
      isMunicipalityCenter({
        location_precision: "address",
      }),
    ).toBe(false);
  });

  it("formats compact marker price labels", () => {
    expect(formatMapboxMarkerPrice(null)).toBe("Prix");
    expect(formatMapboxMarkerPrice(0)).toBe("Prix");
    expect(formatMapboxMarkerPrice(-1)).toBe("Prix");
    expect(formatMapboxMarkerPrice(180_000)).toBe("180K€");
    expect(formatMapboxMarkerPrice(1_200_000)).toBe("1,2M€");
    expect(formatMapboxMarkerPrice(12_000_000)).toBe("12M€");
  });
});

function sale(overrides: Partial<AuctionSale>): AuctionSale {
  return {
    id: "sale",
    title: null,
    description: null,
    source_description: null,
    llm_display_description: null,
    about_description: null,
    city: null,
    department: null,
    postal_code: null,
    address: null,
    tribunal: null,
    tribunal_code: null,
    tribunal_name: null,
    tribunal_city: null,
    property_type: null,
    starting_price_eur: null,
    sale_date: null,
    visit_dates: null,
    lawyer_name: null,
    lawyer_contact: null,
    adjudication_price_eur: null,
    latitude: null,
    longitude: null,
    occupancy_status: null,
    habitable_surface_m2: null,
    carrez_surface_m2: null,
    land_surface_m2: null,
    app_surface_m2: null,
    app_surface_kind: null,
    surface_scope: null,
    surface_source: null,
    surface_confidence: null,
    surface_evidence: null,
    rooms_count: null,
    bedrooms_count: null,
    bathrooms_count: null,
    parking_count: null,
    has_garden: null,
    has_terrace: null,
    has_garage: null,
    has_pool: null,
    has_air_conditioning: null,
    has_double_glazing: null,
    investment_score: null,
    investment_summary: null,
    score_version: null,
    score_confidence: null,
    score_factors: null,
    risk_notes: null,
    source_name: null,
    source_url: null,
    primary_source: null,
    source_urls: null,
    source_blocks: null,
    source_blocks_by_source: null,
    dedupe_confidence: null,
    quality_flags: null,
    documents: null,
    documents_rich: null,
    media: null,
    risks: null,
    status: null,
    created_at: null,
    updated_at: null,
    ...overrides,
  };
}

import { describe, expect, it } from "vitest";
import { EXAMPLE_SALE } from "@/lib/example-sale";
import type { AuctionSale } from "@/lib/types";
import {
  COMPARE_SALE_PARAM,
  buildSaleComparisonSnapshot,
  compareSaleIdFromParam,
  comparedSaleSurface,
  readSaleComparisonSnapshot,
  restoreSaleComparison,
  toComparedSale,
  type ComparedSale,
  type SelectedSale,
} from "./sale-comparison";

const sale: ComparedSale = {
  id: "c2500000-0000-4000-8000-000000000001",
  city: " Bordeaux ",
  department: "33",
  propertyType: "apartment",
  venueType: "tribunal",
  saleDate: "2026-10-12T09:00:00.000Z",
  closesAt: "2026-11-27T17:00:00.000Z",
  startingPriceEur: 50_000,
  surfaceM2: 42,
  surfaceKind: "habitable",
  occupancy: "libre",
  rooms: 2,
  bedrooms: 1,
  bathrooms: 1,
};

describe("« Comparer » d'une fiche : /sales?comparer=<id>", () => {
  it("porte le nom attendu par le lien de la fiche", () => {
    expect(COMPARE_SALE_PARAM).toBe("comparer");
  });

  it("ne retient qu'un identifiant de vente (UUID), en minuscules", () => {
    expect(compareSaleIdFromParam("52D72DE3-D795-492E-BE50-58EB72D2EB47")).toBe(
      "52d72de3-d795-492e-be50-58eb72d2eb47",
    );
    expect(compareSaleIdFromParam(" 52d72de3-d795-492e-be50-58eb72d2eb47 ")).toBe(
      "52d72de3-d795-492e-be50-58eb72d2eb47",
    );
    // La règle des routes (`@/lib/uuid`) : tout UUID hexadécimal, sans version ni variante exigées.
    expect(compareSaleIdFromParam("11111111-1111-1111-1111-111111111111")).toBe(
      "11111111-1111-1111-1111-111111111111",
    );
    for (const value of [null, undefined, "", "abc", "52d72de3", "../admin", "1 OR 1=1"]) {
      expect(compareSaleIdFromParam(value)).toBeNull();
    }
  });
});

describe("saved sale comparison snapshot", () => {
  it("round-trips only the versioned public comparison fields", () => {
    const snapshot = buildSaleComparisonSnapshot([sale], "2026-09-07T08:00:00.000Z");
    expect(snapshot).toEqual({
      version: 1,
      capturedAt: "2026-09-07T08:00:00.000Z",
      items: [{ ...sale, city: "Bordeaux" }],
    });
    expect(readSaleComparisonSnapshot(snapshot)).toEqual(snapshot.items);
  });

  it("drops unknown fields, invalid identifiers, duplicates and unsafe values", () => {
    const parsed = readSaleComparisonSnapshot({
      version: 1,
      items: [
        { ...sale, title: "Adresse privée", investmentScore: 99, rooms: 1.5 },
        { ...sale, city: "duplicate" },
        { ...sale, id: "javascript:alert(1)" },
        { ...sale, id: "c2500000-0000-4000-8000-000000000002", startingPriceEur: Infinity },
      ],
    });

    expect(parsed).toHaveLength(2);
    expect(parsed[0]).not.toHaveProperty("title");
    expect(parsed[0]).not.toHaveProperty("investmentScore");
    expect(parsed[0].rooms).toBeNull();
    expect(parsed[1].startingPriceEur).toBeNull();
  });

  it("garde le report et les champs retenus, sans rien d'inconnu", () => {
    const [kept] = readSaleComparisonSnapshot({
      version: 1,
      items: [{ ...sale, postponed: true, withheld: ["price", "bidCeiling", 3] }],
    });
    expect(kept).toMatchObject({ postponed: true, withheld: ["price"] });
  });

  it("garde la nouvelle date d'une vente reportée, du catalogue à la sauvegarde", () => {
    const postponed_new_date = "2027-03-12T08:30:00Z";
    const compared = toComparedSale(
      { ...EXAMPLE_SALE, id: sale.id, status: "postponed", postponed_new_date } as AuctionSale,
      null,
    );
    const [kept] = readSaleComparisonSnapshot(buildSaleComparisonSnapshot([compared]));
    expect(Date.parse(kept.postponedNewDate!)).toBe(Date.parse(postponed_new_date));
  });

  it("garde la mention d'un droit partiel, du catalogue à la sauvegarde", () => {
    for (const partial_rights of [true, false]) {
      const compared = toComparedSale(
        { ...EXAMPLE_SALE, id: sale.id, partial_rights } as AuctionSale,
        null,
      );
      const [kept] = readSaleComparisonSnapshot(buildSaleComparisonSnapshot([compared]));
      expect(kept.partialRights).toBe(partial_rights);
    }
    expect(toComparedSale(EXAMPLE_SALE, null)).not.toHaveProperty("partialRights");
  });

  it("n'enregistre ni enchère plafond, ni visite, ni point à vérifier", () => {
    const [saved] = buildSaleComparisonSnapshot([
      {
        ...sale,
        pointsToVerify: ["surface"],
        bidCeilingEur: 125_000,
        visits: ["2 janvier 2027"],
      } as SelectedSale,
    ]).items;
    expect(Object.keys(saved).sort()).toEqual([
      "bathrooms",
      "bedrooms",
      "city",
      "closesAt",
      "department",
      "id",
      "occupancy",
      "propertyType",
      "rooms",
      "saleDate",
      "startingPriceEur",
      "surfaceKind",
      "surfaceM2",
      "venueType",
    ]);
  });

  it("rejects unversioned and oversized payload structures", () => {
    expect(readSaleComparisonSnapshot({ items: [sale] })).toEqual([]);
    expect(readSaleComparisonSnapshot({ version: 2, items: [sale] })).toEqual([]);
    expect(readSaleComparisonSnapshot(null)).toEqual([]);
  });
});

describe("surface comparée et sa nature, pour le prix au m²", () => {
  const compare = (overrides: Partial<AuctionSale>) =>
    toComparedSale({ ...EXAMPLE_SALE, ...overrides } as AuctionSale, null);

  it("la surface publiée est une mesure", () => {
    expect(comparedSaleSurface(compare({ app_surface_m2: 42 }))).toEqual({
      value: 42,
      kind: "recorded",
    });
  });

  it("un studio sans surface publiée n'a pas de surface : jamais les 20 m² présumés", () => {
    const studio = compare({
      property_type: "studio",
      title: "Studio",
      app_surface_m2: null,
      habitable_surface_m2: null,
      carrez_surface_m2: null,
    } as Partial<AuctionSale>);
    expect(comparedSaleSurface(studio)).toEqual({ value: null, kind: "none" });
  });

  it("une comparaison enregistrée garde la même règle", () => {
    const [saved] = readSaleComparisonSnapshot(buildSaleComparisonSnapshot([sale]));
    expect(comparedSaleSurface(saved)).toEqual({ value: 42, kind: "recorded" });
  });

  it("restaure une sauvegarde avec sa date, sans jamais la réenregistrer", () => {
    const saved = buildSaleComparisonSnapshot(
      [toComparedSale({ id: "7d335032-e935-4550-9347-ed22b0f63449" } as AuctionSale, null)],
      "2026-12-01T10:00:00.000Z",
    );
    const restored = restoreSaleComparison(saved);
    expect(restored[0].savedAt).toBe("2026-12-01T10:00:00.000Z");
    expect(restoreSaleComparison({ ...saved, capturedAt: "?" })[0].savedAt).toBeNull();
    expect(buildSaleComparisonSnapshot(restored).items[0]).not.toHaveProperty("savedAt");
  });
});

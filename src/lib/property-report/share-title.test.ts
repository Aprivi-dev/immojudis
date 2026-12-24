import { describe, expect, it } from "vitest";
import { shareTitle } from "./share-title";

describe("shareTitle", () => {
  it("names the sale by its type, its town and its date, in Paris time", () => {
    expect(
      shareTitle({
        propertyType: "house",
        surfaceM2: null,
        city: "Bordeaux",
        saleDate: "2026-10-23T22:30:00.000Z",
      }),
    ).toBe("Maison à Bordeaux – vente du 24 octobre 2026");
  });

  it("adds the surface of the catalogue when it is known, to tell two lots of a hearing apart", () => {
    expect(
      shareTitle({
        propertyType: "apartment",
        surfaceM2: 42.4,
        city: "Paris",
        saleDate: "2027-01-20T09:00:00.000Z",
      }),
    ).toBe("Appartement de 42\u00a0m² à Paris – vente du 20 janvier 2027");
  });

  it.each([null, 0, -3, Number.NaN])("leaves out a surface of %s", (surfaceM2) => {
    expect(
      shareTitle({ propertyType: "apartment", surfaceM2, city: "Paris", saleDate: null }),
    ).toBe("Appartement à Paris");
  });

  it("reads the label a saved report keeps as well as the catalogue code", () => {
    expect(
      shareTitle({ propertyType: "Appartement", surfaceM2: null, city: "Lyon", saleDate: null }),
    ).toBe("Appartement à Lyon");
  });

  it("leaves out a missing fact instead of inventing it", () => {
    expect(
      shareTitle({ propertyType: null, surfaceM2: null, city: "  ", saleDate: "pas une date" }),
    ).toBe("Bien immobilier");
  });

  it("only says the listing left the catalogue when the sale can no longer be read", () => {
    expect(shareTitle(null)).toBe("Annonce retirée du catalogue");
  });
});

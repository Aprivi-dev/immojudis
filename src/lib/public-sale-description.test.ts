import { describe, expect, it } from "vitest";
import { landSurface, roomsPhrase, saleAmenities } from "./public-sale-description";
import type { AuctionSale } from "./types";

const sale = (fields: Partial<AuctionSale>) => fields as AuctionSale;

describe("faits publics d'une vente", () => {
  it("décrit les pièces, le terrain et les équipements d'une maison", () => {
    const house = sale({
      property_type: "house",
      rooms_count: 5,
      bedrooms_count: 3,
      land_surface_m2: 781,
      has_garden: true,
      has_pool: false,
      has_double_glazing: true,
      parking_count: 2,
    });
    expect(roomsPhrase(house)).toBe("5 pièces dont 3 chambres");
    expect(landSurface(house)).toBe("781 m²");
    expect(saleAmenities(house)).toEqual(["Jardin", "Double vitrage", "2 places de stationnement"]);
  });

  it("tait la parcelle de copropriété d'un appartement et un équipement inconnu", () => {
    const apartment = sale({ property_type: "apartment", land_surface_m2: 1200, has_garden: null });
    expect(landSurface(apartment)).toBeNull();
    expect(saleAmenities(apartment)).toEqual([]);
  });
});

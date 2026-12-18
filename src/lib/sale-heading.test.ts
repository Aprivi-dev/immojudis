import { describe, expect, it } from "vitest";
import type { AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import type { AuctionSale } from "@/lib/types";
import { saleBlockedFields, saleHeading } from "./sale-heading";

/** Un champ que la relecture IA retient (relecture prête). */
function held(fieldKey: string): AiReviewProjectionReadModel {
  return {
    auction_sale_id: "a",
    field_key: fieldKey as AiReviewProjectionReadModel["field_key"],
    review_state: "unresolved",
    citation_status: "not_required",
    is_publishable: false,
    source_name: "Source",
    source_url: "https://a.fr/1",
  } as unknown as AiReviewProjectionReadModel;
}
const review = (...fields: string[]) => ({
  aiReviewProjections: fields.map(held),
  aiReviewStatus: "ready" as const,
});
const blocked = (...fields: string[]) => saleBlockedFields(review(...fields));

const apartment = {
  id: "a",
  property_type: "apartment",
  city: "Aix-En-Provence",
  app_surface_m2: 45,
  title: "Appartement 45 m²",
} as unknown as AuctionSale;

const shop = {
  id: "b",
  property_type: "commercial",
  city: "Lyon",
  app_surface_m2: 120,
  title: "Local commercial loué au 12 rue Secrète",
} as unknown as AuctionSale;

describe("saleHeading", () => {
  it("donne le titre court, jamais le titre stocké de la vente", () => {
    expect(saleHeading(apartment)).toEqual({
      text: "Appartement de 45 m² à Aix-en-Provence",
      city: "Aix-en-Provence",
      typeBlocked: false,
    });
    expect(saleHeading(shop).text).toBe("Local commercial de 120 m² à Lyon");
  });

  it("laisse dehors une surface, une commune ou un type retenus", () => {
    expect(saleHeading(apartment, blocked("property.habitable_surface_m2")).text).toBe(
      "Appartement à Aix-en-Provence",
    );
    expect(saleHeading(apartment, blocked("property.city"))).toEqual({
      text: "Appartement de 45 m²",
      city: null,
      typeBlocked: false,
    });
    expect(saleHeading(shop, blocked("property.property_type"))).toEqual({
      text: "Type de bien à confirmer à Lyon",
      city: "Lyon",
      typeBlocked: true,
    });
    expect(saleHeading(shop, blocked("property.property_type", "property.city")).text).toBe(
      "Type de bien à confirmer",
    );
  });
});

describe("saleBlockedFields", () => {
  it("lit les champs retenus de la relecture, et rien sans relecture", () => {
    expect(blocked("sale.starting_price_eur", "property.carrez_surface_m2")).toEqual({
      type: false,
      city: false,
      surface: "property.carrez_surface_m2",
      price: true,
      date: false,
    });
    expect(saleBlockedFields({ aiReviewStatus: "disabled" })).toEqual({
      type: false,
      city: false,
      surface: null,
      price: false,
      date: false,
    });
  });
});

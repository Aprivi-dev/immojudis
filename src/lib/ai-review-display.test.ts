import { describe, expect, it } from "vitest";
import type { AiReviewProjectionReadModel } from "@/lib/ai-review-guard";
import type { AuctionSale } from "@/lib/types";
import { getDisplaySurface, getMarketValuationSurfaces } from "@/lib/surface";
import { saleForAiReviewDisplay } from "./ai-review-display";

const sale = {
  id: "sale-1",
  title: "Appartement à Lyon",
  property_type: "apartment",
  city: "Lyon",
  postal_code: "69003",
  address: "12 rue de la République",
  tribunal_city: "Lyon",
  sale_date: "2026-12-10T14:00:00Z",
  starting_price_eur: 80000,
  parking_count: 1,
} as unknown as AuctionSale;

function projection(
  field_key: string,
  blocking: boolean,
  extra: Partial<AiReviewProjectionReadModel> = {},
): AiReviewProjectionReadModel {
  return {
    auction_sale_id: "sale-1",
    field_key,
    review_state: blocking ? "unverified" : "resolved",
    citation_status: blocking ? "unverified" : "verified",
    is_publishable: !blocking,
    source_name: null,
    source_url: null,
    ...extra,
  };
}

describe("saleForAiReviewDisplay", () => {
  it("returns the sale untouched when the review is disabled", () => {
    expect(saleForAiReviewDisplay(sale, null, "disabled")).toBe(sale);
  });

  it("masks the city and the address of an unlocked sale whose city row is blocking", () => {
    // What /api/sales/ai-review returns for an unlocked sale: the blocking row of a field outside
    // the bid ceiling is kept (the unlocked view exposes the address), publishable rows are dropped.
    const guarded = saleForAiReviewDisplay(
      sale,
      [projection("property.city", true), projection("property.parking_count", false)],
      "ready",
    );

    expect(guarded.city).toBeNull();
    expect(guarded.postal_code).toBeNull();
    expect(guarded.address).toBeNull();
    expect(guarded.tribunal_city).toBeNull();
    // Le titre stocké nomme la commune : il ne passe pas dans la copie d'affichage.
    expect(guarded.title).toBeNull();
    expect(guarded.parking_count).toBe(1);
    expect(guarded.starting_price_eur).toBe(80000);
  });

  it("masks the sale date when its row is blocking", () => {
    const guarded = saleForAiReviewDisplay(
      { ...sale, postponed_new_date: "2027-03-12T08:30:00Z" },
      [projection("sale.sale_date", true)],
      "ready",
    );
    expect(guarded.sale_date).toBeNull();
    expect(guarded.postponed_new_date).toBeNull();
    expect(guarded.city).toBe("Lyon");
  });

  it("keeps the address when the city row is publishable", () => {
    const guarded = saleForAiReviewDisplay(sale, [projection("property.city", false)], "ready");
    expect(guarded.address).toBe("12 rue de la République");
    expect(guarded.city).toBe("Lyon");
  });

  // Appartement sans surface publiée : un studio (titre) ou un T1 (pièces) a une surface présumée,
  // sauf quand la relecture retient la surface ou le type.
  const small = {
    ...sale,
    title: "Studio",
    app_surface_m2: null,
    habitable_surface_m2: 18,
    carrez_surface_m2: null,
    land_surface_m2: null,
    rooms_count: 1,
  } as unknown as AuctionSale;

  it("ne présume aucune surface quand la relecture retient la surface", () => {
    const guarded = saleForAiReviewDisplay(
      small,
      [projection("property.habitable_surface_m2", true)],
      "ready",
    );
    expect(getDisplaySurface(guarded)).toMatchObject({ value: null, kind: "none", label: "—" });
    expect(getMarketValuationSurfaces(guarded).builtSurfaceM2).toBeNull();
    expect(guarded.rooms_count).toBe(1);
  });

  it("ne déduit rien du titre stocké quand la relecture retient le type", () => {
    const guarded = saleForAiReviewDisplay(
      { ...small, habitable_surface_m2: null, rooms_count: null },
      [projection("property.property_type", true)],
      "ready",
    );
    expect(guarded.title).toBeNull();
    expect(getDisplaySurface(guarded)).toMatchObject({ value: null, kind: "none" });
    expect(getMarketValuationSurfaces(guarded).builtSurfaceM2).toBeNull();
  });
});

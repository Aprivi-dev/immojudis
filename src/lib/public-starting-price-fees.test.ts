import { describe, expect, it } from "vitest";
import { computeAcquisitionCosts } from "@/lib/profitability";
import type { AuctionSale } from "@/lib/types";
import { publicStartingPriceFees } from "./public-starting-price-fees";

const TRIBUNAL_SALE = {
  id: "sale-1",
  department: "33",
  property_type: "apartment",
  sale_venue_type: "tribunal",
  starting_price_eur: 100_000,
  app_surface_m2: 50,
} as unknown as AuctionSale;

describe("frais de la vente à la mise à prix (fiche publique, calculés par le serveur)", () => {
  it("donne les frais du barème du tribunal à la mise à prix, avec le libellé de la ligne du calcul", () => {
    const expected = computeAcquisitionCosts({ price: 100_000, department: "33" });
    expect(publicStartingPriceFees(TRIBUNAL_SALE)).toEqual({
      stepLabel: "Frais de la vente",
      amount: Math.round(expected.acquisitionFeesTotal),
    });
    expect(publicStartingPriceFees(TRIBUNAL_SALE)!.amount).toBeGreaterThan(0);
  });

  it("ne donne aucun montant sans mise à prix publiée", () => {
    for (const starting_price_eur of [null, 0, -1]) {
      expect(publicStartingPriceFees({ ...TRIBUNAL_SALE, starting_price_eur })).toBeNull();
    }
  });

  it("ne donne aucun montant sans régime de frais sûr : vente domaniale, notariale au mode illisible", () => {
    expect(publicStartingPriceFees({ ...TRIBUNAL_SALE, sale_venue_type: "state" })).toBeNull();
    expect(publicStartingPriceFees({ ...TRIBUNAL_SALE, sale_venue_type: "notary" })).toBeNull();
  });
});

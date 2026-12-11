import { describe, expect, it } from "vitest";
import {
  NOTARY_AUCTION_EMOLUMENT_BRACKETS,
  NOTARY_AUCTION_ORGANIZATION_FEE_RATE,
  NOTARY_ONLINE_EMOLUMENT_BRACKETS,
} from "@/lib/fee-regime-notary-scale";
import { computeAcquisitionCosts, DEFAULTS } from "@/lib/profitability";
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

const CANDLE_SALE = {
  ...TRIBUNAL_SALE,
  sale_venue_type: "notary",
  sale_conditions: { procedure: "notarial_auction", price_nature: "mise_a_prix" },
} as unknown as AuctionSale;

const ONLINE_SALE = {
  ...TRIBUNAL_SALE,
  sale_venue_type: "notary",
  sale_conditions: {
    procedure: "online_tender",
    price_nature: "first_offer_possible",
    negotiation_fee_payer: "ACQUEREUR",
    negotiation_fee_rate: 0.05,
    advertising_fees_eur: 900,
  },
} as unknown as AuctionSale;

describe("frais de la vente à la mise à prix (fiche publique, calculés par le serveur)", () => {
  it("donne les frais du barème du tribunal à la mise à prix, avec le libellé de la ligne du calcul", () => {
    const expected = computeAcquisitionCosts({ price: 100_000, department: "33" });
    expect(publicStartingPriceFees(TRIBUNAL_SALE)).toEqual({
      stepLabel: "Frais de la vente",
      amount: Math.round(expected.acquisitionFeesTotal),
      preliminaryFees: DEFAULTS.fpt,
      lawyerFees: DEFAULTS.lawyerFees,
    });
    expect(publicStartingPriceFees(TRIBUNAL_SALE)!.amount).toBeGreaterThan(0);
  });

  it("renvoie les hypothèses par défaut que le calcul du tribunal a comptées dans le montant", () => {
    const fees = publicStartingPriceFees(TRIBUNAL_SALE)!;
    expect(fees.preliminaryFees).toBe(5_000);
    expect(fees.lawyerFees).toBe(1_500);
    const without = computeAcquisitionCosts({
      price: 100_000,
      department: "33",
      fpt: 0,
      lawyerFees: 0,
    });
    expect(fees.amount - Math.round(without.acquisitionFeesTotal)).toBe(6_500);
  });

  it("vente notariale aux conditions lisibles : le barème du notaire, sans frais préalables ni avocat", () => {
    const candle = computeAcquisitionCosts({
      price: 100_000,
      department: "33",
      fpt: 0,
      lawyerFees: 0,
      emolumentBrackets: NOTARY_AUCTION_EMOLUMENT_BRACKETS,
      organizationFeeRate: NOTARY_AUCTION_ORGANIZATION_FEE_RATE,
    });
    expect(publicStartingPriceFees(CANDLE_SALE)).toEqual({
      stepLabel: "Frais de la vente",
      amount: Math.round(candle.acquisitionFeesTotal),
      preliminaryFees: 0,
      lawyerFees: 0,
    });

    const online = computeAcquisitionCosts({
      price: 100_000,
      department: "33",
      fpt: 0,
      lawyerFees: 0,
      emolumentBrackets: NOTARY_ONLINE_EMOLUMENT_BRACKETS,
      negotiationFeeRate: 0.05,
      advertisingFees: 900,
    });
    expect(publicStartingPriceFees(ONLINE_SALE)).toEqual({
      stepLabel: "Frais de l’opération",
      amount: Math.round(online.acquisitionFeesTotal),
      preliminaryFees: 0,
      lawyerFees: 0,
    });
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

  it("ne donne aucun montant pour une vente notariale quand la configuration n'ouvre que le tribunal", () => {
    expect(publicStartingPriceFees(CANDLE_SALE, ["tribunal"])).toBeNull();
    expect(publicStartingPriceFees(ONLINE_SALE, ["tribunal"])).toBeNull();
    expect(publicStartingPriceFees(TRIBUNAL_SALE, ["tribunal"])).not.toBeNull();
  });
});

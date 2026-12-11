import { describe, expect, it } from "vitest";
import { parseSaleType, saleVenueMatchesType, SALE_FAMILIES } from "./sale-types";
import { getSaleProcedure } from "./sale-procedure";
import {
  announcedSaleEventLabel,
  paymentDeadlineDelay,
  paymentDeadlineLabel,
  preparationStepsTitle,
  saleEventKind,
  saleEventLabel,
  saleVenueLabel,
} from "./sale-procedure-labels";
import type { AuctionSale } from "./types";

describe("sale family vocabulary", () => {
  it.each(["tribunal", "notary", "state", "unknown"])("accepts %s as a filter", (value) => {
    expect(parseSaleType(value)).toBe(value);
  });
  it("keeps participation separate from the organizer", () => {
    expect(parseSaleType("online")).toBeUndefined();
    expect(saleVenueMatchesType("online", "unknown")).toBe(true);
    expect(saleVenueMatchesType("notary", "tribunal")).toBe(false);
    expect(saleVenueLabel("online")).toBe("Organisateur à confirmer");
    expect(getSaleProcedure({ sale_venue_type: "online" } as AuctionSale).participationMode).toBe(
      "online",
    );
    expect(SALE_FAMILIES.map((family) => family.type)).toEqual(["tribunal", "notary", "state"]);
  });
  it("reserves audience vocabulary for the tribunal", () => {
    expect(saleEventLabel("tribunal")).toBe("Audience");
    expect(saleEventLabel("notary")).toBe("Vente");
    expect(saleEventLabel("state")).toBe("Vente");
  });
  it("names the appointment of the sale after its venue", () => {
    expect(saleEventKind("tribunal")).toBe("audience");
    expect(saleEventKind("notary")).toBe("seance");
    expect(saleEventKind("state")).toBe("echeance");
    expect(saleEventKind("online")).toBeNull();
    expect(saleEventKind("unknown")).toBeNull();
  });
  it("titles the list of steps after the appointment of the sale", () => {
    expect(preparationStepsTitle("tribunal")).toBe("Préparer mon audience");
    expect(preparationStepsTitle("notary")).toBe("Préparer ma séance");
    expect(preparationStepsTitle("state")).toBe("Préparer mon échéance");
    expect(preparationStepsTitle("online")).toBe("Vos prochaines étapes");
    expect(preparationStepsTitle("unknown")).toBe("Vos prochaines étapes");
  });
  it("says the payment deadline in months for a seizure, in days otherwise", () => {
    expect(paymentDeadlineDelay(60)).toBe("2 mois");
    expect(paymentDeadlineDelay(45)).toBe("45 jours");
    expect(paymentDeadlineLabel(60)).toBe("2 mois après l’adjudication définitive");
    expect(paymentDeadlineLabel(45)).toBe("45 jours après l’adjudication");
    expect(paymentDeadlineLabel(null)).toBe("À confirmer dans les conditions de vente");
  });
  it("names the announced date of the sale after its appointment", () => {
    expect(announcedSaleEventLabel("tribunal")).toBe("Audience annoncée");
    expect(announcedSaleEventLabel("notary")).toBe("Séance annoncée");
    expect(announcedSaleEventLabel("state")).toBe("Échéance annoncée");
    expect(announcedSaleEventLabel("online")).toBe("Date annoncée");
    expect(announcedSaleEventLabel("unknown")).toBe("Date annoncée");
  });
});

describe("notarial and State sales", () => {
  it("affiche par défaut le notarial et le domanial, et ne les masque que sur demande explicite", async () => {
    const { visibleSaleTypeOptions, visibleSaleFamilies } = await import("./sale-types");
    expect(visibleSaleTypeOptions({}).map((option) => option.value)).toEqual([
      "tribunal",
      "notary",
      "state",
      "unknown",
    ]);
    expect(visibleSaleFamilies({})).toHaveLength(3);
    const hidden = { NEXT_PUBLIC_NOTARY_STATE_PILOTS_ENABLED: "false" };
    expect(visibleSaleTypeOptions(hidden).map((option) => option.value)).toEqual([
      "tribunal",
      "unknown",
    ]);
    expect(visibleSaleFamilies(hidden).map((family) => family.type)).toEqual(["tribunal"]);
  });
});

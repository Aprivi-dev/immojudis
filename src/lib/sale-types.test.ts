import { describe, expect, it } from "vitest";
import { parseSaleType, saleVenueMatchesType, SALE_FAMILIES } from "./sale-types";
import { getSaleProcedure } from "./sale-procedure";
import {
  announcedSaleEventLabel,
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

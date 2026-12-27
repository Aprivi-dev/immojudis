import { describe, expect, it } from "vitest";
import { postponedNewDay, postponedSaleLabel } from "./postponed-sale";

const NOW = new Date("2027-01-10T10:00:00Z");

describe("vente reportée", () => {
  it("dit la nouvelle date connue et à venir, sinon la date à confirmer", () => {
    const label = (date: string | null | undefined) => postponedSaleLabel(date, undefined, NOW);
    expect(label("2027-03-12T08:30:00Z")).toBe("Vente reportée au 12 mars 2027");
    expect(label("2027-01-10T08:00:00Z")).toBe("Vente reportée au 10 janvier 2027");
    for (const date of ["2027-01-09T08:00:00Z", null, undefined, "illisible"]) {
      expect(label(date)).toBe("Vente reportée · nouvelle date à confirmer");
    }
  });

  it("lit le jour au fuseau du bien", () => {
    // 21 h le 11 mars en Guadeloupe, déjà le 12 à Paris.
    expect(postponedNewDay("2027-03-12T01:00:00Z", "America/Guadeloupe", NOW)).toBe("11 mars 2027");
    expect(postponedNewDay("2027-03-12T01:00:00Z", undefined, NOW)).toBe("12 mars 2027");
  });
});

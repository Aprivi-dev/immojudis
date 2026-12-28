import { describe, expect, it } from "vitest";
import { postponedDue, postponedNewDay, postponedSaleLabel } from "./postponed-sale";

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

  it("vaut jusqu'à la clôture de ses offres, jamais jusqu'à celle de l'ancien calendrier", () => {
    const due = (postponedNewDate: string | null, closesAt: string | null, timeZone?: string) =>
      postponedDue({ postponedNewDate, closesAt, timeZone }, NOW);
    const opened = "2027-01-08T08:00:00Z";
    const closing = (day: string) => ({ day, closing: true });
    expect(due(opened, "2027-01-20T11:00:00Z")).toEqual(closing("20 janvier 2027"));
    expect(due("2027-01-12T08:00:00Z", "2027-01-20T11:00:00Z")).toEqual(closing("20 janvier 2027"));
    expect(due(opened, "2027-01-10T10:00:00Z")).toBeNull();
    // Une clôture à minuit s'écrit comme le jour qui s'achève : il compte en entier.
    expect(due(opened, "2027-01-10")).toEqual(closing("10 janvier 2027"));
    expect(due(opened, "2027-01-21T01:00:00Z", "America/Guadeloupe")).toEqual(
      closing("20 janvier 2027"),
    );
    expect(due(opened, null)).toBeNull();
    expect(due(null, "2027-01-20T11:00:00Z")).toBeNull();
    // Nouvelle date le jour de la clôture, à son heure, à une autre, ou au minuit qui la termine.
    expect(due("2027-01-20T11:00:00Z", "2027-01-20T11:00:00Z")).toEqual(closing("20 janvier 2027"));
    expect(due("2027-01-20T16:00:00Z", "2027-01-20T11:00:00Z")).toEqual(closing("20 janvier 2027"));
    expect(due("2027-01-20T23:00:00Z", "2027-01-20")).toEqual(closing("20 janvier 2027"));
    // Offres closes à 10 h, séance du même jour à 17 h : la nouvelle date reste celle de la séance.
    expect(due("2027-01-10T16:00:00Z", "2027-01-10T09:00:00Z")).toEqual({
      day: "10 janvier 2027",
      closing: false,
    });
    const later = "2027-03-12T08:30:00Z";
    expect(due(later, "2027-01-20T11:00:00Z")).toEqual({ day: "12 mars 2027", closing: false });
  });

  it("lit le jour au fuseau du bien", () => {
    // 21 h le 11 mars en Guadeloupe, déjà le 12 à Paris.
    expect(postponedNewDay("2027-03-12T01:00:00Z", "America/Guadeloupe", NOW)).toBe("11 mars 2027");
    expect(postponedNewDay("2027-03-12T01:00:00Z", undefined, NOW)).toBe("12 mars 2027");
  });
});

import { describe, expect, it } from "vitest";
import { reportSaleSchedule } from "./report-sale-schedule";

describe("report schedule shared by PDF and web", () => {
  it("identifies an audience slot without calling it a bidding window", () => {
    const rows = reportSaleSchedule({
      saleSession: {
        opens_at: "2026-09-16T13:00:00Z",
        closes_at: "2026-09-16T17:00:00Z",
      },
    });
    expect(rows.map((row) => row.label)).toEqual(["Début de séance", "Fin de séance annoncée"]);
  });
  it("keeps both boundaries with their French hours", () => {
    const rows = reportSaleSchedule({
      saleWindow: {
        opens_at: "2026-09-16T13:00:00Z",
        closes_at: "2026-09-17T13:00:00Z",
      },
    });
    expect(rows.map((row) => row.label)).toEqual(["Ouverture", "Clôture"]);
    expect(rows[0].value).toContain("16 septembre 2026");
    expect(rows[1].value).toContain("17 septembre 2026");
    expect(rows.every((row) => row.value.includes("15 h 00"))).toBe(true);
  });
  it("writes an end at Paris midnight as the day it closes, without an hour", () => {
    const bounds = { opens_at: "2026-12-20T08:00:00Z", closes_at: "2026-12-24T23:00:00Z" };
    for (const schedule of [{ saleWindow: bounds }, { saleSession: bounds }]) {
      expect(reportSaleSchedule(schedule)[1].value).toBe("24 décembre 2026");
    }
  });
  it("does not invent an hour for an older date-only snapshot", () => {
    expect(reportSaleSchedule({ saleDate: "2026-09-16" })).toEqual([
      { label: "Date de vente", value: "16 septembre 2026" },
    ]);
  });
  it("says a sale is postponed when its new date is unknown", () => {
    expect(reportSaleSchedule({ saleDate: null, postponedToUnknownDate: true })).toEqual([
      { label: "Date de vente", value: "Vente reportée · nouvelle date à confirmer" },
    ]);
    expect(reportSaleSchedule({ saleDate: null })[0].value).toBe("Date non renseignée");
  });
});

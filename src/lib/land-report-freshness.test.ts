import { describe, expect, it } from "vitest";
import { landReportCoverage, mergeLandReport, nextLandReportCheck } from "./land-report-freshness";
import { landCheck, landReport, PARCEL } from "@/test/land-report-fixtures";
import type { LandParcel, LandRuleEvidence, LandZone } from "./land-report-types";

const OUTAGE = { status: "unavailable" } as const;
const OLD = "2026-12-01T00:00:00.000Z";
const zone = { id: "z", label: "UB", documentId: "doc" } as LandZone;
const rule = { id: "r", text: "9 mètres" } as LandRuleEvidence;
const risksOutage = { checks: [landCheck("risks", OUTAGE)] };
const rulesOutage = { checks: [landCheck("rules", { ...OUTAGE, retriable: true })] };
const planningOutage = {
  parcels: [],
  checks: [landCheck("cadastre.parcels", OUTAGE)],
};

describe("ce qu'un dossier a pu lire", () => {
  it("sources muettes, vides ou non interrogées", () => {
    expect(landReportCoverage(landReport())).toEqual({ planning: true, risks: true, rules: true });
    expect(
      landReportCoverage(
        landReport({
          planning: { checks: [landCheck("gpu", { status: "empty" })] },
          risks: { checks: [landCheck("ppri", { status: "not_checked" })] },
        }),
      ),
    ).toEqual({ planning: true, risks: true, rules: true });
    expect(
      landReportCoverage(
        landReport({ planning: planningOutage, risks: risksOutage, rules: rulesOutage }),
      ),
    ).toEqual({ planning: false, risks: false, rules: false });
  });

  it("un règlement illisible le restera : ce n'est pas une panne", () => {
    const report = landReport({ rules: { checks: [landCheck("rules", OUTAGE)] } });
    expect(landReportCoverage(report).rules).toBe(true);
  });

  it("le géocodage en panne ne compte pas quand la référence a donné la parcelle", () => {
    const checks = [landCheck("geocode.address", OUTAGE)];
    const byAddress = [{ ...PARCEL, match: "address_point" } as LandParcel];
    expect(landReportCoverage(landReport({ planning: { checks } })).planning).toBe(true);
    expect(
      landReportCoverage(landReport({ planning: { checks, parcels: byAddress } })),
    ).toMatchObject({
      planning: false,
    });
  });
});

describe("nouvelle lecture d'un dossier gardé", () => {
  const previous = landReport({
    generatedAt: OLD,
    planning: { zones: [zone] },
    rules: { rules: [rule] },
  });

  it("remplace tout quand tout a été relu", () => {
    const next = landReport({ planning: { zones: [zone] } });
    expect(mergeLandReport(previous, next)).toMatchObject({
      generatedAt: next.generatedAt,
      rules: { rules: [] },
    });
  });

  it("garde l'ancien urbanisme, avec sa date, si le cadastre ne répond plus", () => {
    const merged = mergeLandReport(previous, landReport({ planning: planningOutage }));
    expect(merged.planning).toEqual(previous.planning);
    expect(merged.rules).toEqual(previous.rules);
    expect(merged.generatedAt).toBe(OLD);
  });

  it("garde les anciens risques lus au même endroit, jamais ceux d'une autre parcelle", () => {
    const here = landReport({ risks: risksOutage });
    expect(mergeLandReport(previous, here).risks).toEqual(previous.risks);
    const elsewhere = landReport({
      planning: { parcels: [{ ...PARCEL, id: "02691000AB0099" }] },
      risks: risksOutage,
    });
    expect(mergeLandReport(previous, elsewhere)).toMatchObject({
      generatedAt: elsewhere.generatedAt,
      risks: risksOutage,
    });
  });

  it("garde l'ancien règlement si les zones sont les mêmes", () => {
    const same = landReport({ planning: { zones: [zone] }, rules: rulesOutage });
    expect(mergeLandReport(previous, same).rules.rules).toEqual([rule]);
    const rezoned = landReport({
      planning: { zones: [{ ...zone, label: "N" }] },
      rules: rulesOutage,
    });
    expect(mergeLandReport(previous, rezoned).rules.rules).toEqual([]);
  });
});

it("revient à trente jours, ou après 1, 2, 4 puis 7 jours de pannes", () => {
  const now = new Date("2027-01-01T00:00:00.000Z");
  expect(
    [0, 1, 2, 3, 4, 9].map((count) => nextLandReportCheck(now, count).toISOString().slice(0, 10)),
  ).toEqual(["2027-01-31", "2027-01-02", "2027-01-03", "2027-01-05", "2027-01-08", "2027-01-08"]);
});

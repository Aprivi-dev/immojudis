import { describe, expect, it } from "vitest";
import {
  buildReleaseCalendar,
  formatReleaseDate,
  monthsBetween,
  releaseSituation,
} from "./release-calendar";
import { PAYMENT_DEADLINE_TEXTS, SURENCHERE_DEADLINE_TEXTS } from "./sale-deadlines";

describe("releaseSituation", () => {
  it("opens no calendar for a vacant or unknown property", () => {
    expect(releaseSituation("vacant")).toBeNull();
    expect(releaseSituation(null)).toBeNull();
    expect(releaseSituation("unknown")).toBeNull();
  });

  it("tells the owner, a tenant, a squatter and an unspecified occupant apart", () => {
    expect(releaseSituation("owner_occupied")).toBe("owner");
    expect(releaseSituation("rented")).toBe("rented");
    expect(releaseSituation("squatted")).toBe("squatted");
    expect(releaseSituation("occupied")).toBe("occupied");
  });
});

describe("buildReleaseCalendar", () => {
  it("chains the legal delays from the hearing: 10 days, 2 months, 2 months", () => {
    const calendar = buildReleaseCalendar({
      occupancyStatus: "owner_occupied",
      saleDate: "2027-01-14T08:30:00Z",
    });
    expect(calendar?.steps.map((step) => step.date)).toEqual([
      "2027-01-14",
      "2027-01-24",
      "2027-03-24",
      "2027-05-24",
      "2027-07-24",
    ]);
    expect(calendar?.window).toEqual({ earliest: "2027-05-24", prefectAnswerBy: "2027-07-24" });
    expect(calendar?.steps.map((step) => step.dateLabel)).toEqual([
      "Le",
      "Date indicative, sans report éventuel : le",
      "Au plus tard le",
      "Au plus tôt le",
      expect.stringContaining("réponse du préfet au plus tard le"),
    ]);
    expect(calendar?.steps.some((step) => step.title === "Trêve hivernale")).toBe(false);
  });

  it("takes the surenchère and payment texts from the deadlines module: payment is « au plus tard »", () => {
    const calendar = buildReleaseCalendar({
      occupancyStatus: "owner_occupied",
      saleDate: "2027-01-14T08:30:00Z",
    });
    const [, surenchere, payment] = calendar?.steps ?? [];
    expect(surenchere.detail).toBe(SURENCHERE_DEADLINE_TEXTS.step.detail);
    expect(surenchere.source?.label).toBe(
      "Code des procédures civiles d’exécution, art. R. 322-50 et R. 322-51 ; Code de procédure civile, art. 641 et 642",
    );
    expect(payment.detail).toBe(PAYMENT_DEADLINE_TEXTS.step.detail);
    expect([payment.dateLabel, payment.dateNote]).toEqual(["Au plus tard le", "(date indicative)"]);
    expect(payment.source?.label).toBe(
      "Code des procédures civiles d’exécution, art. R. 322-56, R. 322-58 et R. 322-64",
    );
    expect(JSON.stringify(payment)).not.toMatch(/au plus tôt/i);
    expect(calendar?.cautions).toContain(
      "Les dates sont calculées pour un prix payé à la dernière date possible. Si le prix est payé plus tôt, elles peuvent avancer : votre avocat vous dira à partir de quand le titre peut être exécuté.",
    );
  });

  it("pushes a release that falls in the winter truce to 1 April, and says so", () => {
    const calendar = buildReleaseCalendar({
      occupancyStatus: "owner_occupied",
      saleDate: "2026-07-15",
    });
    // 25 juillet, 25 septembre, 25 novembre : dans la trêve.
    expect(calendar?.window?.earliest).toBe("2027-04-01");
    expect(calendar?.steps.find((step) => step.title === "Trêve hivernale")?.date).toBe(
      "2027-04-01",
    );
    expect(calendar?.window?.prefectAnswerBy).toBe("2027-06-01");
  });

  it("gives the date of the prefect's implied refusal, never a release date", () => {
    const calendar = buildReleaseCalendar({ occupancyStatus: "occupied", saleDate: "2026-06-10" });
    expect(calendar?.window).toEqual({ earliest: "2026-10-20", prefectAnswerBy: "2026-12-20" });
    expect(JSON.stringify(calendar)).toContain("ne libère pas le bien");
    expect(calendar?.cautions[0]).toContain("ne dit pas qui occupe");
  });

  it("reads the hearing day in Paris time", () => {
    const calendar = buildReleaseCalendar({
      occupancyStatus: "owner_occupied",
      saleDate: "2027-01-13T23:30:00Z",
    });
    expect(calendar?.steps[0].date).toBe("2027-01-14");
  });

  it("keeps a month end when the next month is shorter", () => {
    const calendar = buildReleaseCalendar({
      occupancyStatus: "owner_occupied",
      saleDate: "2027-06-20",
    });
    // 30 juin + 2 mois = 30 août, + 2 mois = 30 octobre.
    expect(calendar?.steps[2].date).toBe("2027-08-30");
    expect(calendar?.steps[3].date).toBe("2027-10-30");
  });

  it("gives no date for a rented property: the lease goes on", () => {
    const calendar = buildReleaseCalendar({ occupancyStatus: "rented", saleDate: null });
    expect(calendar?.situation).toBe("rented");
    expect(calendar?.window).toBeNull();
    expect(calendar?.steps.every((step) => step.date === null)).toBe(true);
  });

  it("gives no date for a squatted property", () => {
    const calendar = buildReleaseCalendar({ occupancyStatus: "squatted", saleDate: "2027-01-14" });
    expect(calendar?.window).toBeNull();
    expect(calendar?.headline).toContain("sans droit ni titre");
  });

  it("returns nothing without a hearing date when the calendar depends on it", () => {
    expect(buildReleaseCalendar({ occupancyStatus: "owner_occupied", saleDate: null })).toBeNull();
    expect(buildReleaseCalendar({ occupancyStatus: "occupied", saleDate: "bientôt" })).toBeNull();
  });

  it("computes no date when the sale is not a seizure, with or without a hearing date", () => {
    for (const saleDate of ["2027-01-14", null]) {
      const calendar = buildReleaseCalendar({
        occupancyStatus: "owner_occupied",
        saleDate,
        seizure: false,
      });
      expect(calendar?.window).toBeNull();
      expect(calendar?.steps.length).toBeGreaterThan(0);
      expect(calendar?.steps.every((step) => step.date === null && step.dateLabel === null)).toBe(
        true,
      );
      expect(calendar?.headline).not.toContain("vaut titre d’expulsion");
      expect(calendar?.cautions[0]).toContain("ne vaut pas titre d’expulsion");
      expect(JSON.stringify(calendar)).not.toMatch(/20\d\d-\d\d-\d\d/);
    }
  });

  it("never states a cost", () => {
    for (const occupancyStatus of ["owner_occupied", "occupied", "rented", "squatted"]) {
      const calendar = buildReleaseCalendar({ occupancyStatus, saleDate: "2027-01-14" });
      expect(JSON.stringify(calendar)).not.toMatch(/€|euros/);
    }
  });
});

describe("monthsBetween and formatReleaseDate", () => {
  it("rounds a started month up", () => {
    expect(monthsBetween("2027-01-14", "2027-05-24")).toBe(5);
    expect(monthsBetween("2027-01-14", "2027-05-14")).toBe(4);
    expect(monthsBetween("2027-05-14", "2027-01-14")).toBe(0);
  });

  it("writes the first of the month as « 1er »", () => {
    expect(formatReleaseDate("2027-04-01")).toBe("1er avril 2027");
    expect(formatReleaseDate("2027-05-24")).toBe("24 mai 2027");
  });
});

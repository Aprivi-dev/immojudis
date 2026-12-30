import { describe, expect, it } from "vitest";
import { nextMonthlyCharge, subscriptionSchedule } from "./subscription-schedule";

const plain = (value: string | null) => value?.replace(/[\u00a0\u202f]/g, " ") ?? null;

describe("échéancier de l'abonnement", () => {
  it.each([
    ["2026-12-23T10:00:00.000Z", "2027-01-23T10:00:00.000Z"],
    ["2027-01-31T10:00:00.000Z", "2027-02-28T10:00:00.000Z"],
    ["2028-01-30T10:00:00.000Z", "2028-02-29T10:00:00.000Z"],
    ["2027-03-31T10:00:00.000Z", "2027-04-30T10:00:00.000Z"],
  ])("un mois après %s : %s", (start, next) => {
    expect(nextMonthlyCharge(new Date(start)).toISOString()).toBe(next);
  });

  it("dit les dates à l'heure de Paris, à partir du calcul de Stripe en UTC", () => {
    // 1er février, 0 h 30 à Paris : 31 janvier pour Stripe, qui prélève ensuite le 28 février à
    // 23 h 30 UTC, soit le 1er mars à Paris.
    const schedule = subscriptionSchedule(new Date("2027-01-31T23:30:00.000Z"), 0);
    expect(schedule.today).toBe("1er février 2027");
    expect(schedule.next).toBe("1er mars 2027");
  });

  it("montant du jour : prix moins déduction, jamais négatif, absent si elle est inconnue", () => {
    const amounts = (cents: number | null) => {
      const { todayAmount, deduction } = subscriptionSchedule(new Date(), cents);
      return [plain(todayAmount), plain(deduction)];
    };
    expect(amounts(0)).toEqual(["18 € TTC", null]);
    expect(amounts(900)).toEqual(["9 € TTC", "18 € moins 9 € d’achats déjà payés"]);
    expect(amounts(1_600)).toEqual(["2 € TTC", "18 € moins 16 € d’achats déjà payés"]);
    expect(amounts(2_700)[0]).toBe("0 € TTC");
    expect(amounts(null)).toEqual([null, null]);
  });
});

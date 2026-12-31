import { describe, expect, it } from "vitest";
import {
  sentAfterLastDay,
  WITHDRAWAL_LOOKBACK_DAYS,
  withdrawalDisplayEnd,
  withdrawalLastDay,
  withdrawalLegalEnd,
  withdrawalTiming,
  withinWithdrawalDisplay,
  withinWithdrawalLegalPeriod,
} from "@/lib/withdrawal-period";

const iso = (date: Date | null) => date?.toISOString() ?? null;

describe("délai de rétractation, calcul prudent", () => {
  it("achat payé le samedi 12/12/2026 à 0 h 10 : dernier jour reporté au lundi 28/12", () => {
    const paidAt = "2026-12-11T23:10:00Z"; // samedi 12 décembre, 0 h 10 à Paris
    // J0 = 12/12 ; 26/12 samedi (et 26 décembre d'Alsace-Moselle), 27/12 dimanche.
    expect(withdrawalLastDay(paidAt)).toBe("2026-12-28");
    expect(iso(withdrawalLegalEnd(paidAt))).toBe("2026-12-28T23:00:00.000Z"); // 29/12, 0 h 00 à Paris
    expect(iso(withdrawalDisplayEnd(paidAt))).toBe("2026-12-29T23:00:00.000Z");
    expect(withinWithdrawalDisplay(paidAt, new Date("2026-12-27T12:00:00Z"))).toBe(true);
  });

  it("achat payé le vendredi 11/12/2026 : 25/12 férié, puis samedi, dimanche, fin le lundi 28/12", () => {
    expect(withdrawalLastDay("2026-12-11T10:00:00Z")).toBe("2026-12-28");
  });

  it("passage à l'heure d'hiver : la fin reste minuit à Paris", () => {
    // Conclusion le dimanche 11/10/2026 ; 25/10 dimanche (changement d'heure), fin le lundi 26/10.
    const concludedAt = "2026-10-11T08:00:00Z";
    expect(withdrawalLastDay(concludedAt)).toBe("2026-10-26");
    expect(iso(withdrawalLegalEnd(concludedAt))).toBe("2026-10-26T23:00:00.000Z"); // UTC+1
  });

  it("passage à l'heure d'été (Pâques 2027) : la fin reste minuit à Paris", () => {
    // Conclusion le dimanche 14/03/2027 ; 28/03 dimanche de Pâques et changement d'heure, 29/03 lundi
    // de Pâques : fin le mardi 30/03.
    const concludedAt = "2027-03-14T09:00:00Z";
    expect(withdrawalLastDay(concludedAt)).toBe("2027-03-30");
    expect(iso(withdrawalLegalEnd(concludedAt))).toBe("2027-03-30T22:00:00.000Z"); // UTC+2
  });

  it("Vendredi saint et jours d'outre-mer reportent aussi la fin", () => {
    // 2027 : Vendredi saint le 26/03. Conclusion le 12/03 : dernier jour 26/03 → lundi 29/03 férié →
    // mardi 30/03.
    expect(withdrawalLastDay("2027-03-12T09:00:00Z")).toBe("2027-03-30");
    // 06/05/2027 + 14 = jeudi 20/05 ; 22/05 (Martinique) tombe un samedi : sans effet. 13/05/2027 + 14 =
    // jeudi 27/05 (Guadeloupe), 28/05 (Saint-Martin) : fin le lundi 31/05.
    expect(withdrawalLastDay("2027-05-13T09:00:00Z")).toBe("2027-05-31");
    // 20/12 (La Réunion) : conclusion le 06/12/2027, dernier jour lundi 20/12 → mardi 21/12.
    expect(withdrawalLastDay("2027-12-06T09:00:00Z")).toBe("2027-12-21");
  });

  it("26 décembre et chaque jour d'outre-mer, tombés en semaine, reportent la fin d'un jour", () => {
    // Le jour férié est le dernier jour (J0 + 14), un jour de semaine : seul lui reporte la fin.
    expect(withdrawalLastDay("2028-12-12T10:00:00Z")).toBe("2028-12-27"); // mardi 26/12/2028
    expect(withdrawalLastDay("2027-04-13T10:00:00Z")).toBe("2027-04-28"); // mardi 27/04 (Mayotte)
    // Vendredi 22/05/2026 (Martinique), puis samedi, dimanche, lundi de Pentecôte : mardi 26/05.
    expect(withdrawalLastDay("2026-05-08T10:00:00Z")).toBe("2026-05-26");
    expect(withdrawalLastDay("2027-05-27T10:00:00Z")).toBe("2027-06-11"); // jeudi 10/06 (Guyane)
    // Vendredi 09/10/2026 (Saint-Barthélemy), puis samedi et dimanche : lundi 12/10.
    expect(withdrawalLastDay("2026-09-25T10:00:00Z")).toBe("2026-10-12");
  });

  it("31 décembre : le délai passe l'année", () => {
    expect(withdrawalLastDay("2026-12-31T15:00:00Z")).toBe("2027-01-14");
    expect(iso(withdrawalLegalEnd("2026-12-31T15:00:00Z"))).toBe("2027-01-14T23:00:00.000Z");
    // 31/12 à 23 h 30 UTC : déjà le 1er janvier à Paris.
    expect(withdrawalLastDay("2026-12-31T23:30:00Z")).toBe("2027-01-15");
  });

  it("conclusion à 23 h 59 et à 0 h 00, heure de Paris : le jour civil de Paris compte", () => {
    expect(withdrawalLastDay("2026-11-02T22:59:00Z")).toBe("2026-11-16"); // lundi 2/11, 23 h 59
    expect(withdrawalLastDay("2026-11-02T23:00:00Z")).toBe("2026-11-17"); // mardi 3/11, 0 h 00
  });

  it("conclusion le même jour à Paris et à Wallis : la fin d'affichage suit la fin légale de 24 heures", () => {
    const paidAt = "2026-11-02T10:00:00Z"; // dernier jour lundi 16/11, fin le 17/11 à 0 h 00 (Paris)
    const between = new Date("2026-11-17T08:00:00Z");
    expect(withinWithdrawalLegalPeriod(paidAt, between)).toBe(false);
    expect(withinWithdrawalDisplay(paidAt, between)).toBe(true);
    expect(withinWithdrawalDisplay(paidAt, new Date("2026-11-17T23:00:00Z"))).toBe(false);
    expect(withinWithdrawalLegalPeriod(paidAt, new Date("2026-11-16T22:59:59Z"))).toBe(true);
  });

  it("les deux fins sont exclues : à l'instant même de la fin, le délai est passé", () => {
    const paidAt = "2026-11-02T10:00:00Z"; // fin légale le 17/11 à 0 h 00 (Paris), 23 h 00 UTC le 16
    expect(withinWithdrawalLegalPeriod(paidAt, new Date("2026-11-16T23:00:00Z"))).toBe(false);
    expect(withinWithdrawalDisplay(paidAt, new Date("2026-11-17T22:59:59.999Z"))).toBe(true);
    expect(withinWithdrawalDisplay(paidAt, new Date("2026-11-17T23:00:00Z"))).toBe(false);
  });

  it("rétractation envoyée dans le délai, dans la marge d'outre-mer, ou après", () => {
    const paidAt = "2026-11-02T10:00:00Z"; // dernier jour lundi 16/11, fin le 17/11 à 0 h 00 (Paris)
    const at = (iso: string) => withdrawalTiming(paidAt, new Date(iso));
    expect(at("2026-11-16T22:59:59Z")).toBe("in_time");
    expect(at("2026-11-16T23:00:00Z")).toBe("within_margin");
    expect(at("2026-11-17T22:59:59Z")).toBe("within_margin");
    expect(at("2026-11-17T23:00:00Z")).toBe("late");
    expect(withdrawalTiming(null, new Date("2026-11-17T23:00:00Z"))).toBeNull();
    expect(withdrawalTiming(paidAt, new Date("pas une date"))).toBeNull();
    // Seuls les deux derniers états demandent une confirmation de plus à l'exécution.
    expect(
      ["in_time", "within_margin", "late", null].map((timing) => sentAfterLastDay(timing as never)),
    ).toEqual([false, true, true, false]);
  });

  it("sans date lisible, le contrat reste affiché et compté dans le délai", () => {
    const now = new Date("2026-12-21T10:00:00Z");
    for (const missing of [null, "", "pas une date"]) {
      expect(withdrawalLegalEnd(missing)).toBeNull();
      expect(withinWithdrawalDisplay(missing, now)).toBe(true);
      expect(withinWithdrawalLegalPeriod(missing, now)).toBe(true);
    }
  });

  it("achat payé un vendredi soir à Paris, déjà samedi outre-mer : la marge couvre le report au lundi", () => {
    const paidAt = "2026-11-06T21:30:00Z"; // vendredi 22 h 30 à Paris, samedi 1 h 30 à La Réunion
    expect(withdrawalLastDay(paidAt)).toBe("2026-11-20");
    // Lundi 23/11 à minuit, La Réunion : 21 h à Paris.
    const reunionEnd = new Date("2026-11-23T20:00:00Z");
    expect(withinWithdrawalDisplay(paidAt, reunionEnd)).toBe(true);
    expect(withdrawalTiming(paidAt, reunionEnd)).toBe("within_margin");
    expect(iso(withdrawalDisplayEnd(paidAt))).toBe("2026-11-24T23:00:00.000Z");
  });

  it("la fin d'affichage n'est jamais avant la fin légale plus 24 heures, heure par heure sur un an", () => {
    for (let time = Date.UTC(2026, 0, 1); time < Date.UTC(2027, 0, 1); time += 3_600_000) {
      const concludedAt = new Date(time).toISOString();
      const margin =
        withdrawalDisplayEnd(concludedAt)!.getTime() - withdrawalLegalEnd(concludedAt)!.getTime();
      expect(margin).toBeGreaterThanOrEqual(86_400_000);
    }
  });

  it("le recul de lecture couvre toute fin d'affichage, jour par jour sur dix ans", () => {
    let longest = 0;
    // Midi UTC : premier instant du jour suivant à Wallis-et-Futuna, donc l'écart le plus long.
    for (let time = Date.UTC(2026, 0, 1, 12); time < Date.UTC(2036, 0, 1); time += 86_400_000) {
      const concludedAt = new Date(time).toISOString();
      const end = withdrawalDisplayEnd(concludedAt);
      longest = Math.max(longest, (end?.getTime() ?? 0) - time);
    }
    expect(longest).toBeLessThan(WITHDRAWAL_LOOKBACK_DAYS * 86_400_000);
  });
});

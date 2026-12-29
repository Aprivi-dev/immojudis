import { describe, expect, it } from "vitest";
import { DEPARTMENTS } from "./department-pages";
import {
  departmentAdjudications,
  departmentTrend,
  departmentTrends,
  formatChange,
} from "./observatory-departments.server";
import { confirmedDeclineCodes } from "./observatory-results.server";
import { studySource } from "./observatory-study.server";

const NUMBER_WORDS =
  "dix onze douze treize quatorze quinze seize dix-sept dix-huit dix-neuf vingt".split(" ");

const department = (code: string) => DEPARTMENTS.find((item) => item.code === code)!;

describe("adjudications par département", () => {
  it("couvre tous les départements, sauf ceux que la source ignore", () => {
    const missing = DEPARTMENTS.filter(({ code }) => !departmentAdjudications(code));
    expect(missing.map(({ code }) => code)).toEqual(["57", "67", "68", "976"]);
    expect(departmentAdjudications("30")?.map(({ year }) => year)).toEqual(
      Array.from({ length: 11 }, (_, index) => 2014 + index),
    );
  });

  it("ne donne une évolution que pour les départements assez fournis, rangés par nombre de ventes", () => {
    const trends = departmentTrends();
    expect(trends).toHaveLength(20);
    const averages = trends.map(({ lastAverage }) => lastAverage);
    expect(averages).toEqual([...averages].sort((a, b) => b - a));
    expect(departmentTrend(department("01"))).toBeNull();
  });

  it("n'appelle confirmée qu'une baisse publiable dont l'intervalle exclut zéro", () => {
    for (const code of confirmedDeclineCodes()) {
      const trend = departmentTrend(department(code));
      expect(trend, `${code} : évolution publiée`).not.toBeNull();
      expect(trend!.changeHigh, `${code} : haut de l'intervalle`).toBeLessThan(0);
    }
  });

  it("confirme autant de baisses que l'étude l'écrit", () => {
    const study = studySource();
    // Dix est le premier des nombres en lettres.
    const word = (count: number) => NUMBER_WORDS[count - 10];
    const confirmed = word(confirmedDeclineCodes().size);
    const written = study.matchAll(/baisse confirmée dans (\p{L}+) départements sur (\p{L}+)/giu);
    expect([...written].map(([, count, total]) => [count, total])).toEqual([
      [confirmed, word(departmentTrends().length)],
    ]);
    expect(study).toContain(`confirmée par nos deux calculs dans ${confirmed} d'entre eux`);
    expect(study).toContain("À Paris et en Essonne, l'évolution n'est pas établie");
    for (const code of ["75", "91"]) expect(confirmedDeclineCodes().has(code)).toBe(false);
  });

  it("écrit le signe d'une évolution, sauf pour zéro", () => {
    expect([-50.4, 5, 0.2].map((value) => formatChange(value).replace(/\s/g, " "))).toEqual([
      "−50 %",
      "+5 %",
      "0 %",
    ]);
  });
});

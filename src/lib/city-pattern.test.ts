import { describe, expect, it } from "vitest";
import { cityContainsPattern } from "./city-pattern";

const finds = (typed: string, stored: string) =>
  new RegExp(cityContainsPattern(typed), "i").test(stored);

describe("cityContainsPattern", () => {
  it.each([
    ["Saint-Etienne", "Saint-Étienne"],
    ["Orleans", "Orléans"],
    ["orléans", "ORLEANS"],
    ["Evry-Gregy", "Évry-Grégy-sur-Yerre"],
    ["Nimes", "NÎMES"],
    ["L'Haÿ", "L’Hay-les-Roses"],
    ["Ploeuc", "Plœuc-L'Hermitage"],
    ["Plœuc", "Ploeuc-sur-Lié"],
    ["Lyon", "Lyon 3ème"],
  ])("« %s » trouve « %s »", (typed, stored) => {
    expect(finds(typed, stored)).toBe(true);
  });

  it.each([
    ["Nice", "Metz"],
    ["Orleans", "Orly"],
    ["Saint-Etienne", "Saint-Antoine"],
    [".*", "Paris"],
    ["Paris (75)", "Paris"],
  ])("« %s » ne trouve pas « %s »", (typed, stored) => {
    expect(finds(typed, stored)).toBe(false);
  });

  it("ignore les espaces autour du texte", () => {
    expect(cityContainsPattern("  Pau ")).toBe(cityContainsPattern("Pau"));
  });
});

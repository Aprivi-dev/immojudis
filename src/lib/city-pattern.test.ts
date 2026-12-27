import { describe, expect, it } from "vitest";
import { cityContainsPattern, cityLikePattern } from "./city-pattern";

const finds = (typed: string, stored: string) =>
  new RegExp(cityContainsPattern(typed), "i").test(stored);

/** `unaccent(lower(city)) like '%' || unaccent(lower(p_city)) || '%'`, comme la recherche publique. */
const publicFinds = (typed: string, stored: string) => {
  const unaccent = (text: string) =>
    text.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("’", "'");
  const like = unaccent(cityLikePattern(typed))
    .replace(/[.*+?^${}()|[\]\\]/g, "\\$&")
    .replaceAll("%", ".*")
    .replaceAll("_", ".");
  return new RegExp(like).test(unaccent(stored));
};

describe("même lecture pour un compte connecté et un visiteur", () => {
  it.each([
    ["St-Etienne", "Saint-Étienne", true],
    ["st etienne", "SAINT ETIENNE", true],
    ["St. Étienne", "Saint-Étienne", true],
    ["Saint-Étienne", "St Etienne", true],
    ["St.Etienne", "Saint-Étienne", true],
    ["Saint-Étienne", "St.Etienne", true],
    ["Ste-Maxime", "Sainte-Maxime", true],
    ["Bourg St Maurice", "Bourg-Saint-Maurice", true],
    ["Aix en Provence", "Aix-en-Provence", true],
    ["Saint-Eti", "Saint-Étienne", true],
    ["Bordeaux", "Bordeaux", true],
    ["St-Etienne", "Sainte-Étienne", false],
    ["St-Etienne", "Saint-Denis", false],
    ["Brest", "Saint-Brieuc", false],
    // Ce que la recherche trouvait déjà reste trouvé.
    ["St. Etienne", "St. Etienne", true],
    ["Aix - Les Bains", "Aix - Les Bains", true],
    ["Paris", "Paris 12e", true],
    ["Paris 12e", "Paris 12e Arrondissement", true],
    ["Paris 12", "Paris 12e", true],
    ["Lyon 3", "Lyon 3ème", true],
  ])("« %s » et « %s » : %s", (typed, stored, found) => {
    expect([finds(typed, stored), publicFinds(typed, stored)]).toEqual([found, found]);
  });
});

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

import { describe, expect, it } from "vitest";
import {
  communeSearchWord,
  isSaleInCommune,
  readCommuneLabel,
  splitWrittenArrondissement,
} from "./same-commune";

describe("isSaleInCommune", () => {
  it("ne lit pas d'arrondissement au-delà de ceux de la ville", () => {
    expect(isSaleInCommune({ city: "Lyon", postal_code: "69100" }, "Lyon")).toBe(true);
    for (const wanted of ["Lyon 12", "Lyon (12)"]) {
      expect(isSaleInCommune({ city: "Lyon 3e", postal_code: null }, wanted)).toBe(false);
    }
  });

  it.each([
    ["Paris Cedex 12", null, "Paris 12e"],
    ["Paris XVIe", null, "Paris 16e"],
    ["Paris XVIe arrondissement", null, "Paris 16e"],
    ["Paris (75012)", null, "Paris 12e"],
    ["75012 Paris", null, "Paris 12e"],
    ["Paris 12e Arrdt", null, "Paris 12e"],
    ["Paris 2nd", null, "Paris 2e"],
    ["Lyon Cedex 03", null, "Lyon 3e"],
    ["MARSEILLE CEDEX 08", "13285", "Marseille 8e"],
    ["Paris", "75116", "Paris 16e"],
    ["Saint-Denis (974)", null, "Saint-Denis"],
    ["Villeurbanne Cedex", null, "Villeurbanne"],
  ])("« %s » (%s) est dans « %s »", (city, postal_code, wanted) => {
    expect(isSaleInCommune({ city, postal_code }, wanted)).toBe(true);
    expect(isSaleInCommune({ city, postal_code }, "Paris 5e")).toBe(false);
  });

  it("un nombre seul entre parenthèses après l'arrondissement n'en est pas un second", () => {
    const sale = { city: "Paris 12e (3)", postal_code: null };
    expect(isSaleInCommune(sale, "Paris 12e")).toBe(true);
    expect(isSaleInCommune(sale, "Paris")).toBe(true);
    expect(isSaleInCommune(sale, "Paris 3e")).toBe(false);
  });

  it.each([
    ["75012 Paris (3)", null, "Paris 12e", "Paris 3e"],
    ["Paris (75012) (3)", null, "Paris 12e", "Paris 3e"],
    ["Paris (3)", "75012", "Paris 12e", "Paris 3e"],
    ["75012 Paris - 3", null, "Paris 12e", "Paris 3e"],
    ["Paris 12e [3]", null, "Paris 12e", "Paris 3e"],
    ["Paris 12e - 3", null, "Paris 12e", "Paris 3e"],
    ["Paris 12 (3)", null, "Paris 12e", "Paris 3e"],
    ["Lyon 2e (Confluence)", null, "Lyon 2e", "Lyon 3e"],
    ["Paris 5e (Henri IV)", null, "Paris 5e", "Paris 4e"],
    ["Bordeaux (Chartrons)", null, "Bordeaux", "Paris"],
    ["Bordeaux (3)", null, "Bordeaux", "Paris"],
  ])("ni un lot ni un quartier : « %s » (%s) est dans « %s », pas « %s »", (...labels) => {
    const [city, postal_code, wanted, other] = labels;
    expect(isSaleInCommune({ city, postal_code }, wanted)).toBe(true);
    expect(isSaleInCommune({ city, postal_code }, other)).toBe(false);
  });

  it.each([
    ["Paris", "paris", []],
    ["Paris 3e", "paris", [3]],
    ["Paris 03", "paris", [3]],
    ["PARIS 3EME ARRONDISSEMENT", "paris", [3]],
    ["Lyon 3e Arrondissement", "lyon", [3]],
    ["Lyon - 3", "lyon", [3]],
    ["Paris (XVIe)", "paris", [16]],
    ["Paris 11e - 12e", "paris", [11, 12]],
    ["Paris 11 - 12", "paris 11 12", []],
    ["75012 (Paris)", "paris", [12]],
    ["Saint-Étienne", "saint etienne", []],
    ["L'Haÿ-les-Roses", "l hay les roses", []],
    ["Villeneuve-sur-Lot", "villeneuve sur lot", []],
  ])("garde la lecture de « %s »", (city, name, arrondissements) => {
    expect(readCommuneLabel(city)).toMatchObject({ name, arrondissements });
  });

  it("retient la vente par son code postal ou par son nom quand ils se contredisent", () => {
    const sale = { city: "Paris 11e", postal_code: "75012" };
    expect(isSaleInCommune(sale, "Paris 12e")).toBe(true);
    expect(isSaleInCommune(sale, "Paris 11e")).toBe(true);
    expect(isSaleInCommune(sale, "Paris 13e")).toBe(false);
  });

  it("lit « Paris (12) » comme le 12e, et « Marseille (13) » comme la ville entière", () => {
    const paris = (postal_code: string) => ({ city: "Paris", postal_code });
    expect(isSaleInCommune(paris("75012"), "Paris (12)")).toBe(true);
    expect(isSaleInCommune(paris("75011"), "Paris (12)")).toBe(false);
    expect(isSaleInCommune({ city: "Marseille", postal_code: "13001" }, "Marseille (13)")).toBe(
      true,
    );
  });

  it.each([
    ["75000 Paris (12)", "Paris 12e"],
    ["Paris (12) 75000", "Paris 12e"],
    ["Paris cedex (1)", "Paris 1er"],
    ["Lyon  Cedex  03", "Lyon 3e"],
    ["Marseille (13 arrdt)", "Marseille 13e"],
  ])("lit l'arrondissement de « %s »", (city, same) => {
    expect(readCommuneLabel(city)).toMatchObject({
      name: readCommuneLabel(same).name,
      arrondissements: readCommuneLabel(same).arrondissements,
      unknownArrondissements: [],
    });
  });

  it.each([
    ["Paris 11e et 12e", "paris", [11, 12]],
    ["Paris (11e et 12e)", "paris", [11, 12]],
    ["Paris 11ème et 12ème", "paris", [11, 12]],
    ["Paris 11ᵉ et 12ᵉ", "paris", [11, 12]],
    ["Paris 11e ou 12e", "paris", [11, 12]],
    ["Paris 11 et 12e", "paris", [11, 12]],
    ["Paris 10e, 11e et 12e", "paris", [10, 11, 12]],
    ["Paris 11e et 12e arrondissements", "paris", [11, 12]],
    ["Lyon 3e et 6e", "lyon", [3, 6]],
    ["Marseille 1er et 2nd", "marseille", [1, 2]],
    ["Paris 11e, 12e", "paris", [11, 12]],
    ["Paris 12e et Vincennes", "paris et vincennes", []],
    ["Paris et Lyon", "paris et lyon", []],
    ["Bois-Colombes et Colombes", "bois colombes et colombes", []],
    ["Paris 12e (2e étage)", "paris etage", []],
    ["Marseille (13)", "marseille", []],
    ["Marseille 8e 13", "marseille", [8]],
    ["Lyon 69 3e", "lyon", [3]],
    ["Paris 12e (3)", "paris", [12]],
    ["Paris 12e arrondissement (3)", "paris", [12]],
    ["Paris XIIe (13)", "paris", [12]],
    ["Marseille 8e (13)", "marseille", [8]],
    ["Paris 11e (12e)", "paris", [11, 12]],
    ["Paris Cedex (12)", "paris", [12]],
  ])("lit « %s » : « %s », arrondissements %j", (city, name, arrondissements) => {
    expect(readCommuneLabel(city)).toMatchObject({ name, arrondissements });
  });

  it("garde le département après un code postal : « 13000 Marseille (13) » est la ville entière", () => {
    expect(readCommuneLabel("13000 Marseille (13)").arrondissements).toEqual([]);
  });

  it("lit un code postal écrit avec une espace", () => {
    expect(isSaleInCommune({ city: "Paris", postal_code: "75 012" }, "Paris 12e")).toBe(true);
    expect(isSaleInCommune({ city: "75 012 Paris", postal_code: null }, "Paris 12e")).toBe(true);
  });

  it("réunit les deux codes postaux du 16e arrondissement", () => {
    for (const postal_code of ["75016", "75116"]) {
      expect(isSaleInCommune({ city: "Paris", postal_code }, "Paris 16e")).toBe(true);
    }
  });

  it("retient toujours une vente écrite comme l'alerte", () => {
    expect(isSaleInCommune({ city: "LYON 12", postal_code: null }, "Lyon 12")).toBe(true);
  });

  it("garde dans la commune une vente au Cedex sans arrondissement de ce numéro", () => {
    const sale = { city: "Marseille Cedex 20", postal_code: null };
    expect(isSaleInCommune(sale, "Marseille")).toBe(true);
    expect(isSaleInCommune(sale, "Marseille 2e")).toBe(false);
  });

  it("ne rapproche rien d'une vente sans ville", () => {
    expect(isSaleInCommune({ city: null, postal_code: "75012" }, "Paris")).toBe(false);
  });
});

describe("communeSearchWord", () => {
  it.each([
    ["St-Étienne", "etienne", "Saint-Étienne"],
    ["Paris 12e arrondissement", "paris", "Paris"],
    ["Saint-Lô", "lo", "ST LO"],
    ["Saintes", "saintes", "Saintes"],
    ["Pau", "pau", "PAU"],
  ])("« %s » se cherche par « %s », que contient « %s »", (city, word, stored) => {
    expect(communeSearchWord(city)).toBe(word);
    expect(stored.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase()).toContain(word);
    expect(isSaleInCommune({ city: stored, postal_code: null }, city)).toBe(
      city !== "Paris 12e arrondissement",
    );
  });
});

describe("splitWrittenArrondissement", () => {
  it.each([
    "Paris (1)",
    "Paris (12)",
    "Lyon (3)",
    "Marseille (8)",
    "Paris (12e)",
    "Paris (1er)",
    "Lyon (3 ème)",
    "Paris (2nd)",
    "Paris (2nde)",
    "Paris (12ᵉ)",
    "Paris (1ᵉʳ)",
    "Paris ( 12e )",
    "Paris (8ème)",
    "Paris (XIIe)",
    "Paris (12e arrondissement)",
    "Marseille (13 arrdt)",
    "Marseille (13)",
    "Marseille (13e)",
    "Lyon (12e)",
    "Lyon (12)",
    "Paris (75)",
    "Rodez (12)",
  ])("« %s » : le même arrondissement que pour les alertes", (text) => {
    const read = splitWrittenArrondissement(text);
    const fromPostalCode = readCommuneLabel(read?.city ?? "", read?.postalCode).arrondissements;
    expect(fromPostalCode).toEqual(readCommuneLabel(text).arrondissements);
  });

  it.each([
    "Paris (16e et 17e)",
    "Paris (16 et 17)",
    "Lyon (1er ou 2e)",
    "Paris (11e, 12e)",
    "Paris 11e et 12e",
    "Marseille (12e et 13)",
    "Paris (11e et 12e arrondissements)",
    "Paris (XVIe, XVIIe)",
    "Paris (75011, 12e)",
    "Paris (2e étage)",
    "Paris (12e, Bercy)",
  ])("« %s » : pas un seul arrondissement, le texte reste tel quel", (text) => {
    expect(splitWrittenArrondissement(text)).toBeNull();
  });
});

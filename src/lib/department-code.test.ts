import { describe, expect, it } from "vitest";
import {
  departmentCode,
  splitWrittenArrondissement,
  splitWrittenDepartment,
} from "./department-code";
import { readCommuneLabel } from "./same-commune";
import { FRENCH_DEPARTMENTS } from "./departments";

describe("departmentCode", () => {
  it("garde le code stocké, en majuscules", () => {
    expect(departmentCode("33")).toBe("33");
    expect(departmentCode(" 2a ")).toBe("2A");
    expect(departmentCode("971")).toBe("971");
  });

  it("retrouve le code de chaque département depuis son nom, sans le moteur de recherche", () => {
    for (const { code, name } of FRENCH_DEPARTMENTS) {
      expect(departmentCode(name), name).toBe(code);
    }
    expect(departmentCode("gironde")).toBe("33");
    expect(departmentCode("Seine et Marne")).toBe("77");
    expect(departmentCode("Cote d'Or")).toBe("21");
    expect(departmentCode("département de la Gironde")).toBe("33");
    expect(departmentCode("Département du Nord")).toBe("59");
  });

  it("ne devine pas un département à partir d'une région, d'une liste ou d'un texte", () => {
    for (const value of ["Corse", "Bretagne", "Gers et Landes", "Bordeaux", "", null, undefined]) {
      expect(departmentCode(value), String(value)).toBeNull();
    }
  });
});

describe("splitWrittenDepartment", () => {
  it.each([
    ["Saint-Denis (93)", "Saint-Denis", "93"],
    ["Lyon (Rhône)", "Lyon", "69"],
    ["Marseille (13)", "Marseille", "13"],
    ["Bastia (20)", "Bastia", "20"],
    ["Paris (12)", "Paris (12)", null],
    ["Marseille (12)", "Marseille (12)", null],
    ["Lyon (999)", "Lyon (999)", null],
    ["Rodez (999)", "Rodez (999)", null],
  ])("%s", (text, city, department) => {
    expect(splitWrittenDepartment(text)).toEqual({ city, department });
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
});

import { describe, expect, it } from "vitest";
import { constraintTexts, readableConstraintText } from "./constraint-text";

describe("texte d'une contrainte", () => {
  it.each([
    ["AC1 Périmètre délimité des abords", "Périmètre délimité des abords"],
    ["AC4 PSMV", "PSMV"],
    ["PM1 : zone inondable", "zone inondable"],
    ["Palais Rohan", "Palais Rohan"],
    ["A10 - secteur affecté par le bruit", "A10 - secteur affecté par le bruit"],
    ["Zone de publicités : ZP1", "Zone de publicités : ZP1"],
    ["AC1_Palais-Rohan_19970324_act.pdf", null],
    ["AC1_Palais-Rohan_mh", null],
    ["AC1", null],
    [null, null],
  ])("« %s » : %s", (value, expected) => {
    expect(readableConstraintText(value)).toBe(expected);
  });

  it("nomme la servitude, puis la précise, sans se répéter", () => {
    expect(constraintTexts(["Monument historique", "Palais Rohan", "AC1_Palais_mh"])).toEqual({
      label: "Monument historique",
      detail: "Palais Rohan",
    });
    expect(constraintTexts(["Alignement", "Alignement"])).toEqual({
      label: "Alignement",
      detail: null,
    });
  });
});

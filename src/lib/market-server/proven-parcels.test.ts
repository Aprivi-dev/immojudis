import { describe, expect, it } from "vitest";
import { isProvenParcel, provenParcelIds, type ProvenParcelReference } from "./proven-parcels";
import { officialDvfCommuneCode } from "./sources";

const ids = (
  reference: ProvenParcelReference,
  communeCode: string | null = "33063",
  postalCode = "33000",
) =>
  provenParcelIds([reference], {
    communeCode,
    officialCommuneCode: (code) => officialDvfCommuneCode(code, postalCode),
  });

describe("provenParcelIds", () => {
  it("écrit la référence comme un identifiant cadastral de 14 caractères", () => {
    expect(ids({ section: "A", number: "12" })).toEqual(["330630000A0012"]);
    expect(ids({ codeInsee: "31555", prefix: "844", section: "AN", number: "0112" })).toEqual([
      "31555844AN0112",
    ]);
    expect(ids({ codeInsee: "2A004", section: "AB", number: "7" })).toEqual(["2A004000AB0007"]);
  });

  it.each([
    ["75056", "75004", "75104000AE0003"],
    ["69123", "69003", "69383000AE0003"],
    ["13055", "13013", "13213000AE0003"],
  ])("porte le code de l'arrondissement : %s, %s", (city, postalCode, id) => {
    expect(ids({ section: "AE", number: "3" }, city, postalCode)).toEqual([id]);
  });

  it("ne donne rien sans commune sûre ni pour une référence incomplète", () => {
    expect(ids({ section: "AB", number: "12" }, null)).toEqual([]);
    expect(ids({ section: "", number: "12" })).toEqual([]);
    expect(ids({ section: "AB", number: "12 bis" })).toEqual([]);
  });
});

describe("isProvenParcel", () => {
  it("exige la même parcelle, et toutes celles d'une vente groupée", () => {
    const proven = ["33063000AB0012", "33063000AB0013"];
    expect(isProvenParcel("33063000AB0012", proven)).toBe(true);
    expect(isProvenParcel("33063000AB0012+33063000AB0013", proven)).toBe(true);
    expect(isProvenParcel("33063000AB0012+33063000AB0014", proven)).toBe(false);
    expect(isProvenParcel("33063000AB0014", proven)).toBe(false);
    expect(isProvenParcel("33063000AB0012", [])).toBe(false);
  });
});

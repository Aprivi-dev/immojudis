import { describe, expect, it } from "vitest";
import cases from "../../services/data-pipeline/tests/fixtures/commune_names_cases.json";
import { arrondissementNumber, communeLookupName } from "./commune-lookup-name";

// Mêmes cas que `services/data-pipeline/tests/test_commune_insee.py`.
describe("communeLookupName", () => {
  it.each(cases.lookup)("« $input » se cherche « $expected »", ({ input, expected }) => {
    expect(communeLookupName(input)).toBe(expected);
  });
});

describe("arrondissementNumber", () => {
  it.each(cases.arrondissement)("« $input » : $expected", ({ input, expected }) => {
    expect(arrondissementNumber(input)).toBe(expected);
  });
});

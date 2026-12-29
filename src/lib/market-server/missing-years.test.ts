import { describe, expect, it } from "vitest";
import { missingYearsWarning } from "./missing-years";

describe("millésimes manquants", () => {
  it.each([
    [[2024], "collecte incomplète : millésime 2024"],
    [[2023, 2024], "collecte incomplète : millésimes 2023, 2024"],
  ])("%j", (years, warning) => {
    expect(missingYearsWarning(years)).toBe(warning);
  });
});

import { expect, it } from "vitest";
import { typeset } from "./french-typesetting";

it("pose les apostrophes courbes et les espaces insécables", () => {
  expect(typeset("L'an « 1 » : 1 500 € ? 35 % ; 93 m²")).toBe(
    "L’an «\u00a01\u00a0»\u00a0: 1\u00a0500\u00a0€\u00a0? 35\u00a0%\u00a0; 93\u00a0m²",
  );
});

it("laisse les espaces entre une année et le nombre qui suit", () => {
  expect(typeset("en 2024, 114 actes")).toBe("en 2024, 114 actes");
});

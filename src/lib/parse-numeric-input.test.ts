import { describe, expect, it } from "vitest";
import {
  MAX_AMOUNT_EUR,
  formatNumericInput,
  numericInputError,
  readNumericInput,
  type NumericKind,
} from "./parse-numeric-input";

const read = (kind: NumericKind, cases: Array<[string, number | null | undefined]>) =>
  it.each(cases)(`${kind} « %s » : %s`, (raw, expected) => {
    expect(readNumericInput(raw, kind)).toBe(expected);
  });

describe("readNumericInput", () => {
  read("amount", [
    ["150.000", 150_000],
    ["150,000", 150_000],
    ["150 000", 150_000],
    ["150\u202f000\u00a0€", 150_000],
    ["150 000 euros", 150_000],
    ["150k", 150_000],
    ["150 K€", 150_000],
    ["1,5k", 1_500],
    ["2M", 2_000_000],
    ["1,5 M€", 1_500_000],
    ["0,3M", 300_000],
    ["2,3M", 2_300_000],
    ["900 €/mois", 900],
    ["2 m", undefined],
    ["60 m²", undefined],
    ["20 %", undefined],
    ["12 mois", undefined],
    ["150'000", undefined],
    ["150 000,-", undefined],
    ["12 500 € HT", undefined],
    ["1.250.000,50", 1_250_000.5],
    ["1,250,000.50", 1_250_000.5],
    ["1.250.000", 1_250_000],
    ["150000,50", 150_000.5],
    ["150000.5", 150_000.5],
    ["3 500 €/m²", 3_500],
    ["1.500", 1_500],
    ["150.", 150],
    ["0", 0],
    ["-12", -12],
    ["  ", null],
    ["1.500k", undefined],
    ["0.500", undefined],
    ["1500.000", undefined],
    ["1.25.000", undefined],
    ["1.250,000,50", undefined],
    ["1,250M", 1_250_000],
    ["1.250.000,505", undefined],
    ["150.0000", undefined],
    ["1e5", undefined],
    ["1e6", undefined],
    ["Infinity", undefined],
    ["1,2,3", undefined],
    ["cent", undefined],
    ["€", undefined],
    ["150 à 200", undefined],
  ]);
  read("surface", [
    ["60 m²", 60],
    ["60m2", 60],
    ["62.5", 62.5],
    ["62,5", 62.5],
    ["62,125", 62.125],
    ["1 500", 1_500],
    ["1.250,5", 1_250.5],
    ["1.500", undefined],
    ["60k", undefined],
    ["2M", undefined],
    ["60 €", undefined],
    ["60 %", undefined],
  ]);
  read("rate", [
    ["5.807", 5.807],
    ["5,807 %", 5.807],
    ["1.500", 1.5],
    ["12 mois", 12],
    [",5", 0.5],
    ["15 km", 15],
    ["5 €", undefined],
    ["5 m²", undefined],
    ["5k", undefined],
  ]);

  read("quantity", [
    ["12,5", 12.5],
    ["45 m²", 45],
    ["1.500", undefined],
  ]);

  it("relit ce qu'il écrit dans un champ", () => {
    for (const value of [0, 62.125, 150_000.5, 5.80665])
      expect(readNumericInput(formatNumericInput(value), "surface")).toBe(value);
  });
});

describe("numericInputError", () => {
  it("borne tout montant à un milliard d'euros, sauf limite propre au champ", () => {
    expect(MAX_AMOUNT_EUR).toBe(1_000_000_000);
    for (const text of ["1 000 000 000", "1000 M€", "850.000.000 €"])
      expect(numericInputError(text, "amount"), text).toBeNull();
    for (const text of ["99 999 999 999 €", "1000000001", "1e30", "1".padEnd(300, "0")])
      expect(numericInputError(text, "amount"), text).toMatch(
        text === "1e30" ? /^Montant illisible/ : /^1\s000\s000\s000\s€ au maximum\.$/,
      );
    expect(numericInputError("2000", "amount", { max: 1_000 })).toMatch(/^1\s000\s€ au maximum/);
    expect(numericInputError("2 000 000 000", "surface")).toBeNull();
  });

  it("dit l'illisible, le négatif et les limites, et rien d'une saisie valable ou vide", () => {
    expect(numericInputError("", "amount")).toBeNull();
    expect(numericInputError("150k", "amount")).toBeNull();
    expect(numericInputError("cent", "amount")).toMatch(/^Montant illisible/);
    expect(numericInputError("1.500", "surface")).toMatch(/^Surface illisible/);
    expect(numericInputError("-1", "amount")).toBe("0\u00a0€ au minimum.");
    expect(numericInputError("60", "rate", { max: 50, unit: "%" })).toBe("50\u00a0% au maximum.");
    expect(numericInputError("0,2", "rate", { min: 0.5, unit: "%" })).toBe(
      "0,5\u00a0% au minimum.",
    );
  });
});

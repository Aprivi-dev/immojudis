import { describe, expect, it } from "vitest";
import { parseProfileNumber } from "@/lib/investor-profile-number";

describe("parseProfileNumber", () => {
  const money = { max: 1_000_000, label: "Apport", decimals: false };
  const percent = { max: 50, label: "Marge cible", decimals: true };

  it("lit les séparateurs français et traite un champ vide comme une valeur absente", () => {
    expect(parseProfileNumber("40 000 €", money)).toEqual({ ok: true, value: 40_000 });
    expect(parseProfileNumber("12,5 %", percent)).toEqual({ ok: true, value: 12.5 });
    expect(parseProfileNumber("   ", money)).toEqual({ ok: true, value: null });
    expect(parseProfileNumber("340.000", money)).toEqual({ ok: true, value: 340_000 });
  });

  it("refuse le texte, les décimales d'un montant entier et le dépassement du maximum", () => {
    for (const raw of ["abc", "-4", "12,5", "1.50.000", "99999999999"]) {
      expect(parseProfileNumber(raw, money).ok).toBe(false);
    }
    // Trois et demi ou trois mille cinq cents : le pourcentage n'est pas deviné.
    for (const raw of ["abc", "-4", "3.500", "3. 500", "12,3 45", "15 ans", "15 mois", "15 km"]) {
      expect(parseProfileNumber(raw, percent).ok).toBe(false);
    }
    expect(parseProfileNumber("51", percent)).toEqual({
      ok: false,
      message: "Marge cible : le maximum est 50.",
    });
    expect(parseProfileNumber("185.000", percent).ok).toBe(false);
  });
});

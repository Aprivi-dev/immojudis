import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { completionText, SALE_INFORMATION_KINDS, saleCompletionSentence } from "./sale-completion";

describe("completionText", () => {
  it("nomme les types dans un ordre stable, quel que soit celui de la base", () => {
    expect(completionText(["visites", "surface", "occupation"])).toBe(
      "surface, occupation, dates de visite",
    );
  });

  it("ne dit pas « première pièce » à côté d'une pièce nommée", () => {
    expect(completionText(["piece"])).toBe("première pièce");
    expect(completionText(["piece", "proces_verbal"])).toBe("procès-verbal");
  });

  it("tait un type que cette version du site ne connaît pas", () => {
    expect(completionText(["inconnu", "surface"])).toBe("surface");
  });

  it("connaît tous les types que la base accepte au journal, et eux seuls", () => {
    const migration = readFileSync(
      "supabase/migrations/20270105002300_sale_completions.sql",
      "utf8",
    );
    const check = migration.match(/kind text not null check \(kind in \(([^)]*)\)/)?.[1] ?? "";
    expect([...check.matchAll(/'(\w+)'/g)].map((match) => match[1]).sort()).toEqual(
      [...SALE_INFORMATION_KINDS].sort(),
    );
  });
});

describe("saleCompletionSentence", () => {
  it("écrit la date en toutes lettres, au jour de Paris", () => {
    expect(
      saleCompletionSentence({
        completed_at: "2027-01-02T23:30:00+00:00",
        kinds: ["proces_verbal", "surface"],
      }),
    ).toBe("Complété le 3 janvier 2027 : surface, procès-verbal");
  });

  it("n'écrit rien sans complément, sans type connu ni date lisible", () => {
    expect(saleCompletionSentence(null)).toBeNull();
    expect(saleCompletionSentence({ completed_at: "2027-01-03T10:00:00Z", kinds: [] })).toBeNull();
    expect(saleCompletionSentence({ completed_at: "?", kinds: ["surface"] })).toBeNull();
  });
});

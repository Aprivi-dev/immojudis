import { describe, expect, it } from "vitest";
import { excerpt } from "@/lib/analysis-text";

const INTRO = "Maison de village sur deux niveaux, avec cour, cave et grenier aménageable.";
const FOUND = "Le logement est occupé par un locataire.";
const LONG = `${INTRO} ${INTRO} ${INTRO}`;

describe("excerpt", () => {
  it("rend un texte court entier", () => {
    expect(excerpt(`  ${INTRO}\n${FOUND} `)).toBe(`${INTRO} ${FOUND}`);
  });

  it("coupe après une phrase entière, et le dit", () => {
    expect(excerpt(LONG)).toBe(`${INTRO} ${INTRO} …`);
  });

  it("coupe une phrase trop longue après un mot entier", () => {
    const words = "parcelle boisée, ".repeat(20);
    const shown = excerpt(words);
    expect(shown).toMatch(/(?:parcelle|boisée)…$/);
    expect(shown.length).toBeLessThanOrEqual(180);
  });

  it("commence à la phrase repérée", () => {
    const found = (sentence: string) => sentence.includes("occupé");
    expect(excerpt(`${LONG} ${FOUND}`, found)).toBe(`… ${FOUND}`);
    const shown = excerpt(`${LONG} ${FOUND} ${LONG}`, found);
    expect(shown).toBe(`… ${FOUND} ${INTRO} …`);
    expect(shown.length).toBeLessThanOrEqual(180);
  });

  it("garde le passage repéré d'une phrase plus longue que la place", () => {
    const found = (text: string) => text.includes("occupé");
    const shown = excerpt(
      `${"parcelle boisée, ".repeat(20)}logement occupé, ${"cave, ".repeat(40)}`,
      found,
    );
    expect(shown).toMatch(/^… parcelle .*logement occupé(?:, cave)?…$/);
    expect(shown.length).toBeLessThanOrEqual(180);
  });

  it("commence au début quand aucune phrase n'est reconnue seule", () => {
    expect(excerpt(LONG, () => false)).toBe(excerpt(LONG));
  });
});

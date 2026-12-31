import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { withoutCeilingInstructions } from "./no-ceiling-wording";

const ANALYSES = [
  "active-comparables-analysis",
  "auction-cost-analysis",
  "audience-readiness-analysis",
  "demographic-analysis",
  "dpe-analysis",
  "legal-attention-analysis",
  "market-comparables-analysis",
  "neighborhood-analysis",
  "occupation-analysis",
  "renovation-analysis",
  "street-facade-analysis",
  "urban-planning-analysis",
  "valuation-audit",
];

/** Le point « Enchère plafond » est retiré entier : ses propres textes ne sont pas à remplacer. */
const CEILING_POINT =
  /^(?:Enchère plafond|Calcul de plafond|Plafond .*|Tester le plafond avec plusieurs .*|Saisir votre prix .*|Compléter marché, surface.*)$/;

it.each(ANALYSES)("%s : aucune phrase ne garde le plafond", (name) => {
  const source = readFileSync(`src/lib/${name}.ts`, "utf8").replace(
    /^\s*(?:\/\/|\*|\/\*).*$/gm,
    "",
  );
  const phrases = [...source.matchAll(/"([^"\n]*plafond[^"\n]*)"/gi)]
    .map(([, phrase]) => phrase)
    .filter((phrase) => !CEILING_POINT.test(phrase));
  expect(phrases.length).toBeGreaterThan(0);
  expect(phrases.filter((phrase) => /plafond/i.test(withoutCeilingInstructions(phrase)))).toEqual(
    [],
  );
});

it("garde le montant et le score écrits avec la phrase", () => {
  expect(
    withoutCeilingInstructions([
      "Tester le plafond avec 10 200 € à 23 800 €.",
      "Estimation robuste pour cadrer le plafond · score 90/100 · 0 point à surveiller.",
    ]),
  ).toEqual([
    "Comparer votre budget travaux à la fourchette de 10 200 € à 23 800 €.",
    "Estimation robuste · score 90/100 · 0 point à surveiller.",
  ]);
});

it("reconnaît la consigne d'un point juridique, pas celle d'un extrait", () => {
  const text = "Frais : Reporter tous les frais spécifiques dans la simulation de plafond.";
  expect(withoutCeilingInstructions({ legalAttentionPoints: [text], extract: text })).toEqual({
    legalAttentionPoints: ["Frais : Noter tous les frais annoncés."],
    extract: text,
  });
});

it("ne réécrit pas un extrait de pièce qui contient une phrase", () => {
  const extract =
    "Page 3 - Reporter tous les frais spécifiques dans la simulation de plafond. Suite.";
  expect(withoutCeilingInstructions({ extract })).toEqual({ extract });
});

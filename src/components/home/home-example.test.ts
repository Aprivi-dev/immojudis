import { describe, expect, it } from "vitest";
import { exampleHeadlineFigures } from "@/lib/example-sale";
import { BID_NOTCH, homeExample } from "./home-example";

const example = homeExample();

describe("l'exemple raconté par l'accueil", () => {
  it("donne les montants de /annonce-exemple", () => {
    const { feesAndWorks, ...headline } = exampleHeadlineFigures();
    expect(example).toMatchObject(headline);
    expect(headline.ceiling).toBe(136_000);
    // Le détail des dépenses fait leur total, à l'arrondi de l'enchère près.
    expect(example.maxTotalCost - example.ceiling).toBe(feesAndWorks);
    const { works, holding, fees } = example;
    expect(Math.abs(works + holding + fees - feesAndWorks)).toBeLessThan(BID_NOTCH);
  });

  it("la balance passe par le plafond : son coût total est celui à ne pas dépasser", () => {
    const { startingPrice, ceiling, maxTotalCost, totalCosts } = example;
    const at = (ceiling - startingPrice) / BID_NOTCH;
    expect(Number.isInteger(at)).toBe(true);
    // Le plafond est arrondi à l'enchère ronde du dessous : un cran de plus dépasserait.
    expect(totalCosts[at]).toBeLessThanOrEqual(maxTotalCost);
    expect(totalCosts[at + 1]).toBeGreaterThan(maxTotalCost);
  });

  it("le coût total monte à chaque cran, jusqu'à dépasser la valeur du bien", () => {
    const { totalCosts, marketValue } = example;
    for (let notch = 1; notch < totalCosts.length; notch += 1)
      expect(totalCosts[notch]).toBeGreaterThan(totalCosts[notch - 1]!);
    expect(totalCosts.at(-1)).toBeGreaterThan(marketValue);
  });
});

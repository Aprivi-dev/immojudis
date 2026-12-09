import { describe, expect, it } from "vitest";
import { computeCeilingPlan, evaluateBid, type CeilingHypotheses } from "@/lib/bid-ceiling-engine";
import { ceilingOverrunCost, overrunStep } from "@/lib/ceiling-overrun-cost";

function hypotheses(overrides: Partial<CeilingHypotheses> = {}): CeilingHypotheses {
  return {
    project: "habiter",
    profile: "equilibre",
    customMarginPct: null,
    surface: 80,
    startingPrice: 100_000,
    value: {
      amount: 200_000,
      source: "estimation",
      upperAmount: 230_000,
      reliability: "forte",
      sampleSize: 30,
      surfaceEstimated: false,
    },
    works: { key: "confort", amount: 40_000, contingencyPct: 10, months: 4 },
    occupation: { case: "libre", releaseMonths: 12, releaseCost: 3_000, rentedDiscountPct: 10 },
    carrying: {
      monthlyCharges: 200,
      annualPropertyTax: 1_200,
      monthlyInsurance: 15,
      financingRatePct: 4,
      resaleMonths: 4,
    },
    fees: { fpt: 5_000, lawyerFees: 1_500, department: "33", registrationRate: 0.0632 },
    feesSource: { fpt: "defaut", consignation: "regle" },
    rent: { monthly: 900, source: "estime", vacancyPct: 5, nonRecoverablePct: 7 },
    resale: { sellingCostsPct: 5 },
    consignation: null,
    ...overrides,
  };
}

/** Une petite vente : le plafond reste sous 50 000 €. */
const smallSale = (amount: number) =>
  hypotheses({
    works: { key: "aucun", amount: 0, contingencyPct: 10, months: 0 },
    value: { ...hypotheses().value, amount, upperAmount: amount },
  });

describe("overrunStep", () => {
  it("garde 10 000 € tant qu'ils ne dépassent pas 20 % du plafond", () => {
    expect(overrunStep(50_000)).toBe(10_000);
    expect(overrunStep(250_000)).toBe(10_000);
  });

  it("prend le plus grand pas rond sous 20 % du plafond pour une petite vente", () => {
    expect(overrunStep(49_500)).toBe(5_000);
    expect(overrunStep(25_000)).toBe(5_000);
    expect(overrunStep(24_500)).toBe(2_000);
    expect(overrunStep(9_500)).toBe(1_000);
    expect(overrunStep(5_000)).toBe(1_000);
    expect(overrunStep(4_500)).toBe(500);
  });

  it("ne descend pas sous 500 €, l'arrondi du plafond", () => {
    expect(overrunStep(500)).toBe(500);
  });
});

describe("ceilingOverrunCost", () => {
  it("au tribunal, lit l'écart de coût total du moteur au plafond et 10 000 € au-dessus", () => {
    const h = hypotheses();
    const plan = computeCeilingPlan(h);
    const cost = ceilingOverrunCost(h, plan);

    expect(plan.maxBid).toBeGreaterThanOrEqual(50_000);
    expect(cost).not.toBeNull();
    expect(cost!.ceiling).toBe(plan.maxBid);
    expect(cost!.step).toBe(10_000);
    expect(cost!.total).toBe(
      evaluateBid(h, plan, plan.maxBid + 10_000).totalCost -
        evaluateBid(h, plan, plan.maxBid).totalCost,
    );
    // Les parties du détail font le total, frais et coût de l'argent compris.
    expect(cost!.total).toBe(cost!.step + cost!.fees + cost!.financing);
    expect(cost!.fees).toBeGreaterThan(0);
    expect(cost!.financing).toBeGreaterThan(0);
  });

  it("ne passe pas par le taux moyen des frais : les frais fixes n'augmentent pas avec le prix", () => {
    const h = hypotheses();
    const plan = computeCeilingPlan(h);
    const cost = ceilingOverrunCost(h, plan)!;
    const atCeiling = evaluateBid(h, plan, plan.maxBid).fees;
    const averageRate = atCeiling.acquisitionFeesTotal / plan.maxBid;

    expect(cost.fees).toBe(
      Math.round(evaluateBid(h, plan, plan.maxBid + 10_000).fees.acquisitionFeesTotal) -
        Math.round(atCeiling.acquisitionFeesTotal),
    );
    expect(cost.fees).toBeLessThan(Math.round(averageRate * cost.step));
  });

  it("réduit le pas pour une petite vente et reste cohérent avec le moteur", () => {
    const h = smallSale(45_000);
    const plan = computeCeilingPlan(h);
    const cost = ceilingOverrunCost(h, plan)!;

    expect(plan.reachable).toBe(true);
    expect(plan.maxBid).toBeLessThan(50_000);
    expect(cost.step).toBeLessThan(10_000);
    expect(cost.step).toBeLessThanOrEqual(plan.maxBid * 0.2);
    expect(cost.total).toBe(
      evaluateBid(h, plan, plan.maxBid + cost.step).totalCost -
        evaluateBid(h, plan, plan.maxBid).totalCost,
    );
  });

  it("ne rend rien sans plafond : donnée manquante ou aucune enchère rentable", () => {
    const missing = hypotheses({ surface: null });
    expect(ceilingOverrunCost(missing, computeCeilingPlan(missing))).toBeNull();

    const unprofitable = smallSale(5_000);
    const plan = computeCeilingPlan(unprofitable);
    expect(plan.available && !plan.reachable).toBe(true);
    expect(ceilingOverrunCost(unprofitable, plan)).toBeNull();
  });
});

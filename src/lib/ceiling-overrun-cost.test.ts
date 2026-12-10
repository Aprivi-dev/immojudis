import { describe, expect, it } from "vitest";
import {
  BID_STEP,
  computeCeilingPlan,
  evaluateBid,
  type CeilingHypotheses,
} from "@/lib/bid-ceiling-engine";
import { ceilingOverrunCost, overrunCostShown, overrunStep } from "@/lib/ceiling-overrun-cost";
import {
  NOTARY_AUCTION_EMOLUMENT_BRACKETS,
  NOTARY_AUCTION_FEE_REGIME,
  NOTARY_ONLINE_EMOLUMENT_BRACKETS,
  NOTARY_ONLINE_FEE_REGIME,
} from "@/lib/fee-regime-notary";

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

/** Sans coût de l'argent : le coût total en plus se limite au prix et aux frais. */
const withoutFinancing = (overrides: Partial<CeilingHypotheses> = {}) =>
  hypotheses({ ...overrides, carrying: { ...hypotheses().carrying, financingRatePct: 0 } });

/** Vente notariale à la bougie : ni avocat ni frais préalables, frais d'organisation 2 % HT. */
const notaryAuctionFees: CeilingHypotheses["fees"] = {
  fpt: 0,
  lawyerFees: 0,
  department: "33",
  registrationRate: 0.0632,
  emolumentBrackets: NOTARY_AUCTION_EMOLUMENT_BRACKETS,
  organizationFeeRate: 0.02,
};

/** Vente notariale interactive (par offres) : négociation 4,5 % hors base des droits, publicité. */
const notaryOnlineFees: CeilingHypotheses["fees"] = {
  fpt: 0,
  lawyerFees: 0,
  department: "33",
  registrationRate: 0.0632,
  emolumentBrackets: NOTARY_ONLINE_EMOLUMENT_BRACKETS,
  negotiationFeeRate: 0.045,
  advertisingFees: 1_200,
};

/** Une petite vente : le plafond reste sous 50 000 €. */
const smallSale = (amount: number) =>
  hypotheses({
    works: { key: "aucun", amount: 0, contingencyPct: 10, months: 0 },
    value: { ...hypotheses().value, amount, upperAmount: amount },
    // Une mise à prix à l'échelle du bien : au-dessus du plafond, la ligne ne s'afficherait pas.
    startingPrice: 10_000,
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
    expect(BID_STEP).toBe(500);
  });
});

describe("ceilingOverrunCost", () => {
  it("au tribunal, lit l'écart de coût total du moteur au plafond et 10 000 € au-dessus", () => {
    const h = hypotheses();
    const plan = computeCeilingPlan(h);
    const cost = ceilingOverrunCost(h, plan);

    expect(plan.maxBid).toBeGreaterThanOrEqual(50_000);
    expect(cost).not.toBeNull();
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

  // Valeurs calculées à la main, sans le module. Hypothèses communes (`hypotheses()`, taux 0 %) :
  // valeur 200 000 € + 5 % (travaux « confort ») = 210 000 €, marge 10 % = 21 000 €, coût total
  // maximal 189 000 € ; travaux 40 000 € + 10 % = 44 000 € ; portage 4 mois x (200 + 1 200 / 12
  // + 15) = 1 260 € ; il reste 143 740 € pour le prix et ses frais. Au-dessus de 60 000 €, chaque
  // euro de prix tombe dans la dernière tranche du barème des émoluments.
  it("au tribunal, chiffre un dépassement calculé à la main (taux 0 %)", () => {
    // Émoluments HT jusqu'à 60 000 € : 6 500 x 7,256 % + 10 500 x 2,993 % + 43 000 x 1,995 %
    // = 471,64 + 314,265 + 857,85 = 1 643,755 €, puis 1,497 % HT (1,7964 % TTC).
    // Frais(p) = 1,2 x 1 643,755 + 1,7964 % (p - 60 000) + 6,32 % p (droits) + 0,1 % p (CSI)
    //          + 1 500 (avocat) + 5 000 (frais préalables) = 7 394,666 + 8,2164 % p.
    // Plafond : 1,082164 p + 7 394,666 <= 143 740, p <= 125 993,6, arrondi aux 500 € : 125 500 €.
    // Frais(125 500) = 17 706,248 -> 17 706 ; Frais(135 500) = 18 527,888 -> 18 528.
    // Écart : 822 € = émoluments + 179,64 (10 000 x 1,7964 %), droits + 632, CSI + 10, arrondis.
    const h = withoutFinancing();
    const plan = computeCeilingPlan(h);

    expect(plan.maxBid).toBe(125_500);
    expect(ceilingOverrunCost(h, plan)).toEqual({
      step: 10_000,
      total: 10_822,
      fees: 822,
      financing: 0,
    });
  });

  it("pour une vente notariale à la bougie, chiffre un dépassement calculé à la main", () => {
    // Émoluments HT jusqu'à 60 000 € : 6 500 x 7,74 % + 10 500 x 3,192 % + 43 000 x 2,129 %
    // = 503,10 + 335,16 + 915,47 = 1 753,73 €, puis 1,597 % HT (1,9164 % TTC).
    // Frais d'organisation : 2 % HT + TVA = 2,4 % p, dans la base des droits (1,024 p).
    // Frais(p) = 1,2 x 1 753,73 + 1,9164 % (p - 60 000) + 2,4 % p + 6,32 % x 1,024 p
    //          + 0,1 % x 1,024 p = 954,636 + 10,89048 % p (ni avocat ni frais préalables).
    // Plafond : 1,1089048 p + 954,636 <= 143 740, p <= 128 762,6 : 128 500 €.
    // Frais(128 500) = 14 948,9028 -> 14 949 ; Frais(138 500) = 16 037,9508 -> 16 038.
    // Écart : 1 089 € = émoluments + 191,64, organisation + 240, droits + 647,168, CSI + 10,24.
    const h = withoutFinancing({ regime: NOTARY_AUCTION_FEE_REGIME, fees: notaryAuctionFees });
    const plan = computeCeilingPlan(h);

    expect(plan.maxBid).toBe(128_500);
    expect(ceilingOverrunCost(h, plan)).toEqual({
      step: 10_000,
      total: 11_089,
      fees: 1_089,
      financing: 0,
    });
  });

  it("pour une vente par offres, chiffre un dépassement calculé à la main", () => {
    // Émoluments HT jusqu'à 60 000 € : 6 500 x 3,87 % + 10 500 x 1,596 % + 43 000 x 1,064 %
    // = 251,55 + 167,58 + 457,52 = 876,65 €, puis 0,799 % HT (0,9588 % TTC).
    // Base des droits : prix + publicité (1 200 €) ; la négociation (4,5 %) en est exclue.
    // Frais(p) = 1,2 x 876,65 + 0,9588 % (p - 60 000) + 4,5 % p + 1 200 + 6,32 % (p + 1 200)
    //          + 0,1 % (p + 1 200) = 1 753,74 + 11,8788 % p.
    // Plafond : 1,118788 p + 1 753,74 <= 143 740, p <= 126 910,8 : 126 500 €.
    // Frais(126 500) = 16 780,422 -> 16 780 ; Frais(136 500) = 17 968,302 -> 17 968.
    // Écart : 1 188 € = émoluments + 95,88, négociation + 450, droits + 632, CSI + 10.
    const h = withoutFinancing({ regime: NOTARY_ONLINE_FEE_REGIME, fees: notaryOnlineFees });
    const plan = computeCeilingPlan(h);

    expect(plan.maxBid).toBe(126_500);
    expect(ceilingOverrunCost(h, plan)).toEqual({
      step: 10_000,
      total: 11_188,
      fees: 1_188,
      financing: 0,
    });
  });

  it("garde des frais positifs et un détail qui fait le total, sur plusieurs fiches", () => {
    const sales: Array<[label: string, overrides: Partial<CeilingHypotheses>]> = [
      ["tribunal", {}],
      ["bougie", { regime: NOTARY_AUCTION_FEE_REGIME, fees: notaryAuctionFees }],
      ["offres", { regime: NOTARY_ONLINE_FEE_REGIME, fees: notaryOnlineFees }],
    ];
    // Sans portage : bien libre, sans travaux, à habiter (aucun mois à financer). Avec : occupé.
    const carrying: Array<[label: string, overrides: Partial<CeilingHypotheses>]> = [
      [
        "sans portage",
        {
          works: { key: "aucun", amount: 0, contingencyPct: 10, months: 0 },
          occupation: { ...hypotheses().occupation, case: "libre" },
        },
      ],
      ["portage (occupé)", { occupation: { ...hypotheses().occupation, case: "occupe" } }],
      ["portage (travaux)", {}],
    ];
    let checked = 0;
    for (const [sale, saleOverrides] of sales) {
      for (const [carry, carryOverrides] of carrying) {
        for (const amount of [12_000, 30_000, 80_000, 200_000, 450_000, 1_200_000]) {
          const h = hypotheses({
            ...saleOverrides,
            ...carryOverrides,
            value: { ...hypotheses().value, amount, upperAmount: amount * 1.15 },
            startingPrice: null,
          });
          const plan = computeCeilingPlan(h);
          const cost = ceilingOverrunCost(h, plan);
          if (!cost) continue;
          const context = `${sale}, ${carry}, valeur ${amount}`;
          expect(cost.fees, context).toBeGreaterThanOrEqual(0);
          expect(cost.financing, context).toBeGreaterThanOrEqual(0);
          expect(cost.step + cost.fees + cost.financing, context).toBe(cost.total);
          expect(cost.fees, context).toBe(
            Math.round(evaluateBid(h, plan, plan.maxBid + cost.step).fees.acquisitionFeesTotal) -
              Math.round(evaluateBid(h, plan, plan.maxBid).fees.acquisitionFeesTotal),
          );
          if (carry === "sans portage") expect(cost.financing, context).toBe(0);
          else expect(cost.financing, context).toBeGreaterThan(0);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThanOrEqual(36);
  });

  it("n'affiche rien pour un plafond sous cinq fois l'arrondi (pas au-delà de 20 %)", () => {
    const h = hypotheses();
    const plan = computeCeilingPlan(h);
    const small = { ...plan, maxBid: 5 * BID_STEP - BID_STEP, startingPriceGap: null };
    const smallest = { ...plan, maxBid: 5 * BID_STEP, startingPriceGap: null };

    expect(overrunCostShown(small)).toBe(false);
    expect(ceilingOverrunCost(h, small)).toBeNull();
    expect(overrunCostShown(smallest)).toBe(true);
    expect(ceilingOverrunCost(h, smallest)?.step).toBe(BID_STEP);
  });

  it("n'affiche rien quand le plafond est sous la mise à prix (ou la première offre) connue", () => {
    const below = hypotheses({ startingPrice: 150_000 });
    const belowPlan = computeCeilingPlan(below);
    expect(belowPlan.startingPriceGap).toBeLessThan(0);
    expect(ceilingOverrunCost(below, belowPlan)).toBeNull();

    const online = hypotheses({
      regime: NOTARY_ONLINE_FEE_REGIME,
      fees: notaryOnlineFees,
      startingPrice: 150_000,
    });
    const onlinePlan = computeCeilingPlan(online);
    expect(onlinePlan.startingPriceGap).toBeLessThan(0);
    expect(ceilingOverrunCost(online, onlinePlan)).toBeNull();

    // Au niveau du prix de départ, ou sans prix de départ connu, la ligne reste.
    const plan = computeCeilingPlan(hypotheses());
    const atStart = { ...plan, startingPriceGap: 0 };
    expect(ceilingOverrunCost(hypotheses(), atStart)).not.toBeNull();
    const unknown = hypotheses({ startingPrice: null });
    expect(ceilingOverrunCost(unknown, computeCeilingPlan(unknown))).not.toBeNull();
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

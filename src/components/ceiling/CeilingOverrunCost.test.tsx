// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { buildCeilingHypotheses, type CeilingUserChoices } from "@/lib/bid-ceiling-defaults";
import {
  BID_STEP,
  computeCeilingPlan,
  type CeilingHypotheses,
  type CeilingPlan,
} from "@/lib/bid-ceiling-engine";
import { ceilingOverrunCost } from "@/lib/ceiling-overrun-cost";
import {
  NOTARY_AUCTION_FEE_REGIME,
  NOTARY_ONLINE_FEE_REGIME,
  TRIBUNAL_FEE_REGIME,
  type FeeRegime,
} from "@/lib/fee-regime";
import { formatPrice } from "@/lib/format";
import type { MarketEstimate } from "@/lib/market.server";
import type { AuctionSale } from "@/lib/types";
import { CeilingOverrunCost } from "./CeilingOverrunCost";

afterEach(cleanup);

const sale = {
  id: "sale-1",
  department: "34",
  property_type: "apartment",
  occupancy_status: "vacant",
  starting_price_eur: 30_000,
  app_surface_m2: 80,
  app_surface_kind: "habitable",
} as unknown as AuctionSale;

const estimate = {
  actionable: true,
  estimatedValueEur: 160_000,
  medianPricePerM2: 2_000,
  p75PricePerM2: 2_200,
  qualityLabel: "forte",
  sampleSize: 20,
} as unknown as MarketEstimate;

/** Mots qu'un texte de calcul n'emploie pas (avis juridique) : il ne dit pas quoi enchérir. */
const FORBIDDEN =
  /conseil|recommand|garanti|décote|vous pouvez enchérir|jusqu[’']où|enchérir jusqu|n[’']hésitez/i;

function setup(
  item: AuctionSale = sale,
  regime?: FeeRegime,
  market = estimate,
  choices: CeilingUserChoices = {},
  tweakPlan: (plan: CeilingPlan) => CeilingPlan = (plan) => plan,
) {
  const hypotheses: CeilingHypotheses = buildCeilingHypotheses(item, market, choices, regime);
  const plan = tweakPlan(computeCeilingPlan(hypotheses));
  const view = render(<CeilingOverrunCost hypotheses={hypotheses} plan={plan} />);
  return { ...view, plan, cost: ceilingOverrunCost(hypotheses, plan) };
}

/** Bien libre, sans travaux, à habiter : aucun mois de portage, donc aucun coût de l'argent. */
const NO_CARRYING: CeilingUserChoices = {
  project: "habiter",
  occupation: "libre",
  works: { key: "aucun", amount: 0 },
};

/** Bien occupé : des mois de libération à financer, donc un coût de l'argent. */
const OCCUPIED: CeilingUserChoices = { occupation: "occupe" };

const onlineSale = {
  ...sale,
  sale_venue_type: "notary",
  sale_conditions: {
    procedure: "online_tender",
    first_offer_eur: 30_000,
    negotiation_fee_rate: 0.045,
    negotiation_fee_payer: "ACQUEREUR",
  },
} as unknown as AuctionSale;

describe("CeilingOverrunCost", () => {
  it("écrit le coût d'un dépassement de 10 000 € avec le montant du moteur", () => {
    const { cost } = setup(sale, undefined, estimate, OCCUPIED);
    const block = screen.getByTestId("ceiling-overrun");
    const summary = block.querySelector("summary")!;

    expect(cost).not.toBeNull();
    expect(summary.textContent).toBe(
      `${formatPrice(10_000)} d’enchère au-dessus de votre enchère plafond = ${formatPrice(cost!.total)} de coût total en plus, frais et portage compris`,
    );
    // L'icône ne porte aucun sens : le texte suffit, sans couleur.
    expect(summary.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("détaille les X € (prix, frais, coût de l'argent) et rappelle les hypothèses saisies", () => {
    const { cost, plan } = setup(sale, undefined, estimate, OCCUPIED);
    const block = within(screen.getByTestId("ceiling-overrun"));

    expect(cost!.financing).toBeGreaterThan(0);
    expect(block.getByText("Prix d’adjudication en plus")).toBeTruthy();
    expect(block.getByText("Frais de la vente en plus")).toBeTruthy();
    // Portage > 0 (bien occupé) : la ligne du coût de l'argent, avec son montant.
    const financingRow = block.getByText("Coût de l’argent en plus (portage)").parentElement!;
    expect(within(financingRow).getByRole("definition").textContent).toBe(
      formatPrice(cost!.financing),
    );
    expect(block.getByText("Coût total en plus")).toBeTruthy();
    const amounts = block.getAllByRole("definition").map((node) => node.textContent);
    expect(amounts).toContain(formatPrice(cost!.step));
    expect(amounts).toContain(formatPrice(cost!.fees));
    expect(amounts.at(-1)).toBe(formatPrice(cost!.total));
    expect(block.getByText(/^Calcul avec vos hypothèses : /).textContent).toBe(
      `Calcul avec vos hypothèses : coût total de l’opération pour une enchère de ${formatPrice(plan.maxBid)}, puis de ${formatPrice(plan.maxBid + 10_000)} (même calcul que le plafond).`,
    );
  });

  it("dit « frais compris » et n'écrit pas de ligne de portage quand le portage vaut 0", () => {
    const { cost } = setup(sale, undefined, estimate, NO_CARRYING);
    const block = screen.getByTestId("ceiling-overrun");

    expect(cost!.financing).toBe(0);
    expect(block.querySelector("summary")!.textContent).toBe(
      `${formatPrice(10_000)} d’enchère au-dessus de votre enchère plafond = ${formatPrice(cost!.total)} de coût total en plus, frais compris`,
    );
    expect(block.textContent).not.toMatch(/portage|Coût de l’argent/);
    expect(cost!.total).toBe(cost!.step + cost!.fees);
  });

  it.each([
    ["au tribunal", sale, TRIBUNAL_FEE_REGIME, "d’enchère au-dessus de votre enchère plafond"],
    [
      "à la bougie",
      {
        ...sale,
        sale_venue_type: "notary",
        sale_conditions: { procedure: "notarial_auction", deposit_eur: 12_000 },
      } as unknown as AuctionSale,
      NOTARY_AUCTION_FEE_REGIME,
      "d’enchère au-dessus de votre enchère plafond",
    ],
    [
      "par offres",
      onlineSale,
      NOTARY_ONLINE_FEE_REGIME,
      "d’offre au-dessus de votre offre plafond",
    ],
  ])(
    "garde une phrase correcte %s, avec le terme du plafond du régime",
    (_, item, regime, words) => {
      const { cost } = setup(item, regime, estimate, OCCUPIED);
      expect(screen.getByTestId("ceiling-overrun").querySelector("summary")!.textContent).toBe(
        `${formatPrice(10_000)} ${words} = ${formatPrice(cost!.total)} de coût total en plus, frais et portage compris`,
      );
    },
  );

  it("parle d'offre pour une vente par offres", () => {
    setup(onlineSale, NOTARY_ONLINE_FEE_REGIME);
    const text = screen.getByTestId("ceiling-overrun").textContent ?? "";

    expect(text).toMatch(/^10\s000\s€ d’offre au-dessus de votre offre plafond = /u);
    expect(text).toContain("coût total de l’opération pour une offre de ");
    expect(text).not.toMatch(/ench[èe]re|adjudication/i);
  });

  it("n'emploie aucun mot de conseil ni de garantie", () => {
    for (const choices of [OCCUPIED, NO_CARRYING]) {
      setup(sale, undefined, estimate, choices);
      expect(screen.getByTestId("ceiling-overrun").textContent).not.toMatch(FORBIDDEN);
      cleanup();
    }
    setup(onlineSale, NOTARY_ONLINE_FEE_REGIME);
    expect(screen.getByTestId("ceiling-overrun").textContent).not.toMatch(FORBIDDEN);
  });

  it("n'affiche rien quand le plafond est sous la mise à prix (ou la première offre) connue", () => {
    const below = setup({ ...sale, starting_price_eur: 400_000 } as AuctionSale);
    expect(below.plan.startingPriceGap).toBeLessThan(0);
    expect(below.container.innerHTML).toBe("");
    cleanup();

    const onlineBelow = setup(
      {
        ...onlineSale,
        sale_conditions: { ...onlineSale.sale_conditions, first_offer_eur: 400_000 },
      } as unknown as AuctionSale,
      NOTARY_ONLINE_FEE_REGIME,
    );
    expect(onlineBelow.plan.startingPriceGap).toBeLessThan(0);
    expect(onlineBelow.container.innerHTML).toBe("");
  });

  it("n'affiche rien pour un plafond sous cinq fois l'arrondi de l'enchère", () => {
    const tiny = setup(sale, undefined, estimate, {}, (plan) => ({
      ...plan,
      maxBid: 5 * BID_STEP - BID_STEP,
      startingPriceGap: null,
    }));
    expect(tiny.container.innerHTML).toBe("");
    cleanup();

    const smallest = setup(sale, undefined, estimate, {}, (plan) => ({
      ...plan,
      maxBid: 5 * BID_STEP,
      startingPriceGap: null,
    }));
    expect(smallest.container.textContent).toMatch(/^500\s€ d’enchère au-dessus de votre /u);
  });

  it("n'affiche rien sans plafond chiffré", () => {
    const { container } = setup(sale, undefined, null as unknown as MarketEstimate);
    expect(container.innerHTML).toBe("");
  });
});

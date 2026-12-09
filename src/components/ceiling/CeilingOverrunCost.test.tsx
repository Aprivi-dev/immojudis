// @vitest-environment jsdom

import { cleanup, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { buildCeilingHypotheses } from "@/lib/bid-ceiling-defaults";
import { computeCeilingPlan, type CeilingHypotheses } from "@/lib/bid-ceiling-engine";
import { ceilingOverrunCost } from "@/lib/ceiling-overrun-cost";
import { NOTARY_ONLINE_FEE_REGIME, type FeeRegime } from "@/lib/fee-regime";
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

function setup(item: AuctionSale = sale, regime?: FeeRegime, market = estimate) {
  const hypotheses: CeilingHypotheses = buildCeilingHypotheses(item, market, {}, regime);
  const plan = computeCeilingPlan(hypotheses);
  const view = render(<CeilingOverrunCost hypotheses={hypotheses} plan={plan} />);
  return { ...view, cost: ceilingOverrunCost(hypotheses, plan) };
}

describe("CeilingOverrunCost", () => {
  it("écrit le coût d'un dépassement de 10 000 € avec le montant du moteur", () => {
    const { cost } = setup();
    const block = screen.getByTestId("ceiling-overrun");
    const summary = block.querySelector("summary")!;

    expect(cost).not.toBeNull();
    expect(summary.textContent).toBe(
      `${formatPrice(10_000)} d’enchère au-dessus de votre limite = ${formatPrice(cost!.total)} une fois les frais comptés`,
    );
    // L'icône ne porte aucun sens : le texte suffit, sans couleur.
    expect(summary.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("détaille les X € (prix, frais, coût de l'argent) et rappelle les hypothèses saisies", () => {
    const { cost } = setup();
    const block = within(screen.getByTestId("ceiling-overrun"));

    expect(block.getByText("Prix d’adjudication en plus")).toBeTruthy();
    expect(block.getByText("Frais de la vente en plus")).toBeTruthy();
    expect(block.getByText("Coût total en plus")).toBeTruthy();
    const amounts = block.getAllByRole("definition").map((node) => node.textContent);
    expect(amounts).toContain(formatPrice(cost!.step));
    expect(amounts).toContain(formatPrice(cost!.fees));
    expect(amounts.at(-1)).toBe(formatPrice(cost!.total));
    expect(block.getByText(/^Calcul fait avec les hypothèses saisies : /).textContent).toContain(
      formatPrice(cost!.ceiling + cost!.step),
    );
  });

  it("parle d'offre pour une vente par offres", () => {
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
    setup(onlineSale, NOTARY_ONLINE_FEE_REGIME);
    const text = screen.getByTestId("ceiling-overrun").textContent ?? "";

    expect(text).toMatch(/^10\s000\s€ d’offre au-dessus de votre limite = /u);
    expect(text).not.toMatch(/ench[èe]re|adjudication/i);
  });

  it("n'emploie aucun mot de conseil ni de garantie", () => {
    setup();
    expect(screen.getByTestId("ceiling-overrun").textContent).not.toMatch(FORBIDDEN);
  });

  it("n'affiche rien sans plafond chiffré", () => {
    const { container } = setup(sale, undefined, null as unknown as MarketEstimate);
    expect(container.innerHTML).toBe("");
  });
});

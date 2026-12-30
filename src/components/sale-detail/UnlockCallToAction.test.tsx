// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PremiumFeaturePreview } from "@/components/PremiumFeaturePreview";

const mocks = vi.hoisted(() => ({ checkoutOpen: vi.fn() }));
vi.mock("@/hooks/use-analysis-checkout-open", () => ({
  useAnalysisCheckoutOpen: () => mocks.checkoutOpen(),
}));

import {
  ClosedForSale,
  ClosedForSaleBlock,
  ClosedForSaleProvider,
  UNLOCK_PANEL_ID,
} from "./UnlockCallToAction";

beforeEach(() => {
  mocks.checkoutOpen.mockReset();
  mocks.checkoutOpen.mockReturnValue(true);
});
afterEach(cleanup);

function renderLine(value: { linked: boolean } | null) {
  return render(
    <ClosedForSaleProvider value={value}>
      <p data-testid="line">
        <ClosedForSale />
      </p>
    </ClosedForSaleProvider>,
  );
}

describe("ClosedForSale, the line of a closed block", () => {
  it("says the block is closed and links to the unlock card when it offers a way to open the sale", () => {
    renderLine({ linked: true });

    expect(screen.getByTestId("line").textContent).toBe(
      "Fermé pour cette vente. Voir comment l’ouvrir.",
    );
    expect(screen.getByRole("link", { name: "Voir comment l’ouvrir" }).getAttribute("href")).toBe(
      `#${UNLOCK_PANEL_ID}`,
    );
  });

  it("tells which block each repeated link opens, through the title of its block", () => {
    render(
      <ClosedForSaleProvider value={{ linked: true }}>
        <ClosedForSaleBlock id="bloc" title="Travaux et état du bien" />
        <ClosedForSaleBlock id="bloc" title="Les statistiques du tribunal" />
        <h3 id="titre-bloc">Historique de la vente</h3>
        <p>
          <ClosedForSale describedBy="titre-bloc" />
        </p>
      </ClosedForSaleProvider>,
    );
    const links = screen.getAllByRole("link", { name: "Voir comment l’ouvrir" });
    // Same visible text, a different description for each block.
    expect(
      links.map(
        (link) => document.getElementById(link.getAttribute("aria-describedby")!)?.textContent,
      ),
    ).toEqual([
      "Travaux et état du bien",
      "Les statistiques du tribunal",
      "Historique de la vente",
    ]);
  });

  it("names no price, no count, no offer and offers no button", () => {
    renderLine({ linked: true });

    expect(document.body.textContent).not.toMatch(/€|\d|Analyse|Débloquer|Acheter|reviennent/);
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.getAllByRole("link")).toHaveLength(1);
  });

  it("has no link while the card offers no way to open the sale (payment return, sale not unlockable)", () => {
    renderLine({ linked: false });

    expect(screen.getByTestId("line").textContent).toBe("Fermé pour cette vente.");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("has no link outside the page of a sale closed for a free account", () => {
    renderLine(null);

    expect(screen.getByTestId("line").textContent).toBe("Fermé pour cette vente.");
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("gives a whole closed block its title, then the same single line", () => {
    render(
      <ClosedForSaleProvider value={{ linked: true }}>
        <ClosedForSaleBlock id="bloc" title="Travaux et état du bien" />
      </ClosedForSaleProvider>,
    );
    const block = screen.getByRole("region", { name: "Travaux et état du bien" });
    expect(block.textContent).toBe(
      "Travaux et état du bienFermé pour cette vente. Voir comment l’ouvrir.",
    );
    // No placeholder under a blur: nothing pretends to be the closed content.
    expect(block.querySelector("[aria-hidden]")).toBeNull();
    expect(block.querySelector(".blur-\\[5px\\]")).toBeNull();
  });

  it("renders inline content, placed in the paragraph of the block that hosts it", () => {
    const { container } = render(<ClosedForSale />);
    expect(container.innerHTML).toBe("Fermé pour cette vente.");
  });

  it("keeps a whole closed block without link while the card offers no way to open the sale", () => {
    render(
      <ClosedForSaleProvider value={{ linked: false }}>
        <ClosedForSaleBlock id="bloc" title="Les statistiques du tribunal" />
      </ClosedForSaleProvider>,
    );
    expect(screen.getByRole("region", { name: "Les statistiques du tribunal" }).textContent).toBe(
      "Les statistiques du tribunalFermé pour cette vente.",
    );
    expect(screen.queryByRole("link")).toBeNull();
  });
});

describe("PremiumFeaturePreview, outside the sale page", () => {
  it("keeps its single link to the offer, and never the line of a closed sale", () => {
    render(
      <ClosedForSaleProvider value={{ linked: true }}>
        <PremiumFeaturePreview title="Travaux" description="Description" />
      </ClosedForSaleProvider>,
    );
    expect(
      screen.getByRole("link", { name: "Découvrir l’offre Analyse" }).getAttribute("href"),
    ).toBe("/offres");
    expect(screen.queryByRole("link", { name: "Voir comment l’ouvrir" })).toBeNull();
    expect(screen.queryByRole("link", { name: /Débloquer/ })).toBeNull();
  });
});

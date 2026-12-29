// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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
  UNLOCK_PANEL_TITLE_ID,
} from "./UnlockCallToAction";

beforeEach(() => {
  mocks.checkoutOpen.mockReset();
  mocks.checkoutOpen.mockReturnValue(true);
  Element.prototype.scrollIntoView = vi.fn();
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

  it("scrolls to the unlock card and puts the focus on its title, wherever the page was", () => {
    // With a button (free unlock, purchase) or without (subscription alone, offer unreadable or
    // being read): the title takes the focus in every state of the card.
    for (const withButton of [true, false]) {
      const view = renderLine({ linked: true });
      const card = document.createElement("section");
      card.id = UNLOCK_PANEL_ID;
      const title = document.createElement("h2");
      title.id = UNLOCK_PANEL_TITLE_ID;
      title.tabIndex = -1;
      card.append(title);
      if (withButton) card.append(document.createElement("button"));
      document.body.append(card);
      const scroll = vi.fn();
      card.scrollIntoView = scroll;

      const click = fireEvent.click(screen.getByRole("link", { name: "Voir comment l’ouvrir" }));

      // The default (a hash change) is cancelled: the page would fall back to the first tab.
      expect(click).toBe(false);
      expect(scroll).toHaveBeenCalledWith({ block: "start" });
      expect(document.activeElement).toBe(title);
      card.remove();
      view.unmount();
    }
  });

  it("tells which block each repeated link opens, through the title of its block", () => {
    render(
      <ClosedForSaleProvider value={{ linked: true }}>
        <ClosedForSaleBlock title="Travaux et état du bien" />
        <ClosedForSaleBlock title="Les statistiques du tribunal" />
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
        <ClosedForSaleBlock title="Travaux et état du bien" />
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
        <ClosedForSaleBlock title="Les statistiques du tribunal" />
      </ClosedForSaleProvider>,
    );
    expect(screen.getByRole("region", { name: "Les statistiques du tribunal" }).textContent).toBe(
      "Les statistiques du tribunalFermé pour cette vente.",
    );
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("follows the hash when the card is not on the page", () => {
    renderLine({ linked: true });
    const link = screen.getByRole("link", { name: "Voir comment l’ouvrir" });
    expect(fireEvent.click(link)).toBe(true);
  });
});

describe("PremiumFeaturePreview, outside the sale page", () => {
  it("keeps its single link to the offer, and never the line of a closed sale", () => {
    render(
      <ClosedForSaleProvider value={{ linked: true }}>
        <PremiumFeaturePreview title="Travaux" description="Description" labels={["A"]} />
      </ClosedForSaleProvider>,
    );
    expect(
      screen.getByRole("link", { name: "Découvrir l’offre Analyse" }).getAttribute("href"),
    ).toBe("/offres");
    expect(screen.queryByRole("link", { name: "Voir comment l’ouvrir" })).toBeNull();
    expect(screen.queryByRole("link", { name: /Débloquer/ })).toBeNull();
  });

  it("makes the link to the offer the gold button once the subscription can be bought", () => {
    mocks.checkoutOpen.mockReturnValue(true);
    render(<PremiumFeaturePreview title="Titre" description="Description" labels={["A"]} />);
    expect(screen.getByRole("link", { name: "Découvrir l’offre Analyse" }).className).toContain(
      "bg-gold",
    );
  });

  it("keeps the discreet link while the subscription is closed or unknown", () => {
    for (const open of [false, null]) {
      mocks.checkoutOpen.mockReturnValue(open);
      const view = render(
        <PremiumFeaturePreview title="Titre" description="Description" labels={["A", "B"]} />,
      );
      const link = screen.getByRole("link", { name: "Découvrir l’offre Analyse" });
      expect(link.className).not.toContain("bg-gold");
      expect(link.className).toContain("text-action");
      view.unmount();
    }
  });
});

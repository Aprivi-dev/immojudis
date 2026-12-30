// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PremiumFeaturePreview } from "./PremiumFeaturePreview";

const mocks = vi.hoisted(() => ({ open: null as boolean | null }));
vi.mock("@/hooks/use-analysis-checkout-open", () => ({
  useAnalysisCheckoutOpen: () => mocks.open,
}));

afterEach(() => {
  cleanup();
  mocks.open = null;
});

describe("PremiumFeaturePreview", () => {
  const closed = () =>
    screen.queryByText("L’offre Analyse n’est pas encore ouverte à la souscription.");

  it("nomme la fonction et renvoie vers les offres", () => {
    render(<PremiumFeaturePreview title="Titre" description="Description" />);
    expect(screen.getByRole("region", { name: "Titre" }).textContent).toContain("Description");
    expect(
      screen.getByRole("link", { name: "Découvrir l’offre Analyse" }).getAttribute("href"),
    ).toBe("/offres");
  });

  it("dit que l'offre n'est pas ouverte seulement quand c'est établi", () => {
    for (const open of [null, true, false]) {
      mocks.open = open;
      const view = render(<PremiumFeaturePreview title="Titre" description="Description" />);
      expect(Boolean(closed())).toBe(open === false);
      view.unmount();
    }
  });
});

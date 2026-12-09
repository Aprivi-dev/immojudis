// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: { user: null as { id: string } | null, loading: false },
  track: vi.fn(),
}));

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/hooks/use-launch-offer", () => ({
  useLaunchOffer: () => ({ active: true, pending: false }),
}));
vi.mock("@/lib/product-events", () => ({ trackProductEvent: mocks.track }));

import {
  HomeBrowseWithoutAccount,
  HomeDemoActions,
  HomeHeroActions,
  HomePrimaryAction,
} from "./HomePrimaryAction";

beforeEach(() => {
  mocks.auth = { user: null, loading: false };
  mocks.track.mockClear();
});
// jsdom n'implémente pas la navigation : on la neutralise.
const keepPage = (event: Event) => event.preventDefault();
beforeEach(() => document.addEventListener("click", keepPage));
afterEach(() => {
  document.removeEventListener("click", keepPage);
  cleanup();
});

describe("HomePrimaryAction", () => {
  it("mesure le clic sur « Créer mon compte gratuit » et sur « Voir les ventes » du premier écran", () => {
    render(<HomeHeroActions />);
    // L'action principale mène à la démonstration de la page, sans mesure propre.
    expect(screen.getByRole("link", { name: /Essayer sur l’exemple/ }).getAttribute("href")).toBe(
      "#exemple",
    );
    fireEvent.click(screen.getByRole("link", { name: /Créer mon compte gratuit/ }));
    fireEvent.click(screen.getByRole("link", { name: /Voir les ventes/ }));
    expect(mocks.track.mock.calls).toEqual([
      ["home_cta_clicked", { target: "signup" }],
      ["home_cta_clicked", { target: "browse" }],
    ]);
  });

  it("mesure le lien du dernier écran, et rien pour un compte connecté", () => {
    render(<HomeBrowseWithoutAccount />);
    fireEvent.click(screen.getByRole("link", { name: /explorez les ventes sans compte/ }));
    expect(mocks.track).toHaveBeenCalledWith("home_cta_clicked", { target: "browse" });
    cleanup();
    mocks.track.mockClear();

    mocks.auth = { user: { id: "user-1" }, loading: false };
    render(<HomePrimaryAction />);
    fireEvent.click(screen.getByRole("link", { name: /Explorer les ventes/ }));
    expect(mocks.track).not.toHaveBeenCalled();
  });

  it("mesure « Faire ce calcul sur une vraie vente » sous la démonstration (cible example)", () => {
    render(<HomeDemoActions />);
    fireEvent.click(screen.getByRole("link", { name: /Faire ce calcul sur une vraie vente/ }));
    expect(mocks.track).toHaveBeenCalledWith("home_cta_clicked", { target: "example" });
    expect(
      screen.getByRole("link", { name: /analyse complète de l’exemple/ }).getAttribute("href"),
    ).toBe("/annonce-exemple");
  });
});

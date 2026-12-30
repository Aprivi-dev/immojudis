// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  auth: { user: null as { id: string } | null, loading: false },
  track: vi.fn(),
}));

vi.mock("@/hooks/use-auth", () => ({ useAuth: () => mocks.auth }));
vi.mock("@/hooks/use-launch-offer", () => ({
  useLaunchOffer: () => ({ active: false, pending: false }),
}));
vi.mock("@/lib/product-events", () => ({ trackProductEvent: mocks.track }));

import { HomeHeroActions } from "./HomeActions";

// jsdom n'implémente pas la navigation : on la neutralise.
const keepPage = (event: Event) => event.preventDefault();
beforeEach(() => {
  mocks.auth = { user: null, loading: false };
  mocks.track.mockClear();
  document.addEventListener("click", keepPage);
});
afterEach(() => {
  document.removeEventListener("click", keepPage);
  cleanup();
});

describe("actions du premier écran", () => {
  it("mesure le clic sur l'inscription et sur le catalogue", () => {
    render(<HomeHeroActions />);
    fireEvent.click(screen.getByRole("link", { name: "Créer mon compte" }));
    fireEvent.click(screen.getByRole("link", { name: "Explorer les ventes" }));
    expect(mocks.track.mock.calls).toEqual([
      ["home_cta_clicked", { target: "signup" }],
      ["home_cta_clicked", { target: "browse" }],
    ]);
  });

  it("ne propose que le catalogue à un compte connecté", () => {
    mocks.auth = { user: { id: "user-1" }, loading: false };
    render(<HomeHeroActions />);
    expect(screen.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Explorer les ventes",
    ]);
  });
});

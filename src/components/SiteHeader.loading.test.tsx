// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SiteHeader } from "./SiteHeader";

// La version de `next/dynamic` que Next.js emploie dans l'App Router : elle suspend.
vi.mock("next/dynamic", async () => ({
  default: (await import("next/dist/shared/lib/app-dynamic")).default,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/offres" }));
const session = vi.hoisted(() => ({ user: null as null | { id: string } }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: session.user, profile: null, loading: false }),
}));
vi.mock("@/hooks/use-has-analysis-access", () => ({ useHasAnalysisAccess: () => false }));
// Fichiers chargés à part qui n'arrivent jamais.
const pending = vi.hoisted(() => new Promise<never>(() => undefined));
vi.mock("@/components/AlertNotificationCenter", () => pending);
vi.mock("@/components/MobileMenuUnreadBadge", () => pending);
vi.mock("@/components/SiteHeaderAccountMenu", () => pending);

afterEach(cleanup);

it("reste affiché pendant que la cloche, la pastille et « Mon compte » se chargent", () => {
  session.user = { id: "user-1" };
  render(<SiteHeader />);
  expect(screen.getByRole("navigation", { name: "Navigation principale" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Ouvrir le menu" })).toBeTruthy();
});

it("garde le menu mobile affiché, croix comprise, quand la session arrive menu ouvert", async () => {
  session.user = null;
  const { rerender } = render(<SiteHeader />);
  fireEvent.click(screen.getByRole("button", { name: "Ouvrir le menu" }));
  await screen.findByRole("button", { name: "Fermer le menu" });

  session.user = { id: "user-1" };
  rerender(<SiteHeader />);
  // Un élément masqué par une frontière Suspense n'est plus trouvé par son rôle.
  expect(screen.getByRole("button", { name: "Fermer le menu" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Déconnexion" })).toBeTruthy();
});

// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SiteHeader } from "./SiteHeader";

// La version de `next/dynamic` que Next.js emploie dans l'App Router : elle suspend.
vi.mock("next/dynamic", async () => ({
  default: (await import("next/dist/shared/lib/app-dynamic")).default,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/offres" }));
vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "user-1" }, profile: null, loading: false }),
}));
// Fichiers chargés à part qui n'arrivent jamais.
const pending = vi.hoisted(() => new Promise<never>(() => undefined));
vi.mock("@/components/AlertNotificationCenter", () => pending);
vi.mock("@/components/MobileMenuUnreadBadge", () => pending);
vi.mock("@/components/SiteHeaderAccountMenu", () => pending);

afterEach(cleanup);

it("reste affiché pendant que la cloche, la pastille et « Mon compte » se chargent", () => {
  render(<SiteHeader />);
  expect(screen.getByRole("navigation", { name: "Navigation principale" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Ouvrir le menu" })).toBeTruthy();
});

// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";

const expiredLink = vi.hoisted(() => vi.fn());
vi.mock("@/hooks/use-expired-confirmation-link", () => ({
  useExpiredConfirmationLink: expiredLink,
}));
vi.mock("next/navigation", () => ({ usePathname: () => "/" }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/Navbar", () => ({ Navbar: () => null, showsNavbar: () => false }));
vi.mock("@/components/SiteHeader", () => ({ SitePillFallback: () => null }));
vi.mock("@/components/AuthProvider", () => ({
  AuthProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/LaunchOfferProvider", () => ({
  LaunchOfferProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("@/components/PendingAlertRunner", () => ({ PendingAlertRunner: () => null }));
vi.mock("@/components/LazyToaster", () => ({ LazyToaster: () => null }));

import { AppProviders } from "./providers";

afterEach(cleanup);

it("relève un lien de confirmation refusé sur toutes les pages", () => {
  render(<AppProviders footer={null}>Page</AppProviders>);
  expect(expiredLink).toHaveBeenCalled();
});

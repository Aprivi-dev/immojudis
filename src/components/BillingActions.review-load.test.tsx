// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";

vi.mock("@/hooks/use-auth", () => ({
  useAuth: () => ({ user: { id: "user-1" }, loading: false }),
}));
vi.mock("@/hooks/use-launch-offer", () => ({
  useLaunchOffer: () => ({ active: false, pending: false }),
}));
vi.mock("@/hooks/use-access-plan", () => ({
  useAccessPlanQuery: () => ({ data: { plan: { plan: "decouverte" } }, refetch: vi.fn() }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/components/CheckoutReviewDialogLazy", () => ({
  CheckoutReviewDialog: () => {
    throw new Error("module non téléchargé");
  },
}));

import { BillingActions } from "./BillingActions";

afterEach(cleanup);

it("récapitulatif non téléchargé : le dit sous le bouton, sans perdre la page", () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <BillingActions
        openingSource="offers_page"
        offerSource={{
          offer: {
            status: "ready",
            configured: true,
            open: true,
            trialAvailable: false,
            label: "59 € TTC / mois",
            saleUnlock: null,
            firstMonthDeductionCents: 0,
          },
          reload: vi.fn(),
        }}
      />
    </QueryClientProvider>,
  );
  const subscribe = screen.getByRole("button", { name: /Souscrire à Analyse/ });
  fireEvent.click(subscribe);

  expect(screen.getByRole("alert").textContent).toContain(
    "Le récapitulatif n’a pas pu être chargé. Rien n’a été prélevé.",
  );
  expect(screen.getByRole("button", { name: "Recharger la page" })).toBeTruthy();
  expect(subscribe.isConnected).toBe(true);
});

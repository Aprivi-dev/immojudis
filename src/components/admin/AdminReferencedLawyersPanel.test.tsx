// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LAWYER_REFERRAL_REQUESTS_QUERY_KEY } from "@/lib/admin-query-keys";

const mocks = vi.hoisted(() => ({ list: vi.fn(), save: vi.fn() }));
vi.mock("@/lib/client-api", () => ({
  fetchAdminReferencedLawyers: mocks.list,
  saveAdminReferencedLawyer: mocks.save,
}));
vi.mock("@/lib/toast", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { AdminReferencedLawyersPanel } from "./AdminReferencedLawyersPanel";

afterEach(cleanup);

it("enregistrer un avocat fait relire les mises en relation, qui affichent son barreau", async () => {
  mocks.list.mockResolvedValue({ lawyers: [] });
  mocks.save.mockResolvedValue({
    lawyer: { displayName: "Me Référencé", practiceTags: [], coverage: [] },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const referrals = [...LAWYER_REFERRAL_REQUESTS_QUERY_KEY, 0];
  client.setQueryData(referrals, { requests: [] });
  render(
    <QueryClientProvider client={client}>
      <AdminReferencedLawyersPanel />
    </QueryClientProvider>,
  );

  fireEvent.change(screen.getByRole("textbox", { name: "Nom affiché" }), {
    target: { value: "Me Référencé" },
  });
  fireEvent.submit(screen.getByRole("button", { name: "Créer" }).closest("form")!);

  await waitFor(() => expect(client.getQueryState(referrals)?.isInvalidated).toBe(true));
});

it("ne remplace pas une saisie en cours par une autre fiche sans le demander", async () => {
  mocks.list.mockResolvedValue({
    lawyers: [
      {
        id: "avocat-1",
        displayName: "Me Enregistré",
        status: "draft",
        paidPlacementStatus: "not_started",
        practiceTags: [],
        coverage: [],
        placementMetrics: { impressions: 0, ctaClicks: 0, referralRequests: 0 },
      },
    ],
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <AdminReferencedLawyersPanel />
    </QueryClientProvider>,
  );
  const edit = await screen.findByRole("button", { name: "Modifier Me Enregistré" });
  // Les statuts s'affichent en français, jamais par leur code.
  expect(screen.getByText("Fiche : brouillon")).toBeTruthy();
  expect(document.body.textContent).not.toMatch(/not_started|draft/);

  const name = screen.getByRole("textbox", { name: "Nom affiché" }) as HTMLInputElement;
  fireEvent.change(name, { target: { value: "Me Saisie" } });
  fireEvent.click(edit);
  await screen.findByRole("dialog", { name: "Abandonner les modifications ?" });
  expect(name.value).toBe("Me Saisie");
  fireEvent.click(screen.getByRole("button", { name: "Annuler" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(name.value).toBe("Me Saisie");

  fireEvent.click(edit);
  fireEvent.click(await screen.findByRole("button", { name: "Abandonner" }));
  expect(name.value).toBe("Me Enregistré");
});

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
